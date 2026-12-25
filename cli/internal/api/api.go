// Package api sends the scan results and the run records of zuke to the Zuke
// server.
package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const (
	// runTimeout and scanTimeout are the times that one attempt waits for
	// the response. A scan result has a large body.
	runTimeout  = 10 * time.Second
	scanTimeout = 5 * time.Minute
	// maxRetryAfter is the longest wait that the client accepts from the
	// Zuke server.
	maxRetryAfter = 60 * time.Second
	// maxResponse is the number of bytes of a response that the client reads.
	maxResponse = 64 << 10
)

// retryWaits has the longest wait before each attempt after the first one.
// The number of attempts is one more than the number of waits.
var retryWaits = [...]time.Duration{5 * time.Second, 15 * time.Second}

// Status is the state of a run.
type Status string

// The states of a run.
const (
	StatusRunning Status = "running"
	StatusSuccess Status = "success"
	StatusPartial Status = "partial"
	StatusFailure Status = "failure"
	// StatusSkipped means that another run of the policy was working, so
	// the run copied nothing.
	StatusSkipped Status = "skipped"
)

// Run is the record of one run. zuke sends it at the start of the run and
// again at the end. The fields after Config have a value only in the states
// that have them.
type Run struct {
	ZukeVersion string `json:"zuke_version"`
	Host        string `json:"host"`
	Policy      string `json:"policy"`
	Status      Status `json:"status"`
	// StartedAt and FinishedAt are values of FormatTime.
	StartedAt string `json:"started_at"`
	// Config is the configuration file without its secrets.
	Config json.RawMessage `json:"config"`

	FinishedAt string `json:"finished_at,omitempty"`
	Reason     string `json:"reason,omitempty"`
	// Snapshot is the name of the snapshot that the run stored.
	Snapshot        string    `json:"snapshot,omitempty"`
	AfterStoppedRun *bool     `json:"after_stopped_run,omitempty"`
	Changes         *Changes  `json:"changes,omitempty"`
	Sent            *Count    `json:"sent,omitempty"`
	Problems        *Problems `json:"problems,omitempty"`
	// HistoryAdded counts the content that the run kept in the history.
	HistoryAdded *Count `json:"history_added,omitempty"`
	// Current, History, and Snapshots describe the destination after the
	// run.
	Current   *Count     `json:"current,omitempty"`
	History   *Count     `json:"history,omitempty"`
	Snapshots *Snapshots `json:"snapshots,omitempty"`
}

// Changes counts the files that the run found in each state.
type Changes struct {
	New       int64 `json:"new"`
	Changed   int64 `json:"changed"`
	Removed   int64 `json:"removed"`
	Unchanged int64 `json:"unchanged"`
}

// Count is a number of files and the sum of their sizes.
type Count struct {
	Files int64 `json:"files"`
	Bytes int64 `json:"bytes"`
}

// Problems counts the files that the run could not copy, for each reason.
type Problems struct {
	Unreadable           int64 `json:"unreadable"`
	Changing             int64 `json:"changing"`
	NameTooLong          int64 `json:"name_too_long"`
	MissingAtDestination int64 `json:"missing_at_destination"`
}

// Snapshots describes the snapshots that the destination has. Oldest and
// Newest are names of snapshots.
type Snapshots struct {
	Count  int    `json:"count"`
	Oldest string `json:"oldest"`
	Newest string `json:"newest"`
}

// FormatTime returns t in the form that the Zuke server reads.
func FormatTime(t time.Time) string {
	return t.UTC().Format(time.RFC3339)
}

// StatusError is a response of the Zuke server that is not a success.
type StatusError struct {
	Code int
	// Message is the reason that the Zuke server gave. It can be empty.
	Message string
}

func (e *StatusError) Error() string {
	text := http.StatusText(e.Code)
	if e.Message == "" {
		return fmt.Sprintf("the Zuke server answered %d %s", e.Code, text)
	}

	return fmt.Sprintf("the Zuke server answered %d %s: %s", e.Code, text, e.Message)
}

// TooLarge reports whether err means that the Zuke server does not accept a
// body of the size that the client sent.
func TooLarge(err error) bool {
	var se *StatusError

	return errors.As(err, &se) && se.Code == http.StatusRequestEntityTooLarge
}

// Client sends requests to one Zuke server with the token of one service.
type Client struct {
	// URL is the address of the Zuke server, as the configuration file has
	// it.
	URL   string
	Token string
	// Version is the version of zuke. The client sends it as the user agent.
	Version string
	// HTTP sends the requests. A nil HTTP means a client that follows no
	// redirect.
	HTTP *http.Client
	// Timeout is the time that one attempt waits for the response. A zero
	// Timeout means 10 seconds for a run and 5 minutes for a scan result.
	Timeout time.Duration
	// Wait waits for d or until ctx is done. A nil Wait means the clock of
	// the host.
	Wait func(ctx context.Context, d time.Duration) error
	// Jitter returns a random time from zero to limit. A nil Jitter means the
	// random numbers of the host.
	Jitter func(limit time.Duration) time.Duration
}

// noRedirect answers each request itself. A redirect changes a POST to a GET,
// and a redirect to another address means that server.url is not the address
// of the Zuke server.
var noRedirect = &http.Client{
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// PutRun sends the record of the run that has the id. The Zuke server keeps
// one record for each id, so PutRun can send the same record again.
func (c *Client) PutRun(ctx context.Context, id string, run *Run) error {
	data, err := json.Marshal(run)
	if err != nil {
		return fmt.Errorf("encode the record of the run: %w", err)
	}
	_, err = c.do(ctx, &request{
		method:      http.MethodPut,
		path:        "/api/v1/runs/" + id,
		contentType: "application/json",
		body:        bytes.NewReader(data),
		size:        int64(len(data)),
		timeout:     runTimeout,
	})

	return err
}

// PostScan sends a scan result. body is the gzip-compressed JSON Lines of
// size bytes. PostScan returns the address of the page of the Zuke server
// that shows the result. The address is empty when the Zuke server gives
// none.
func (c *Client) PostScan(ctx context.Context, body io.ReadSeeker, size int64) (string, error) {
	data, err := c.do(ctx, &request{
		method:          http.MethodPost,
		path:            "/api/v1/scans",
		contentType:     "application/x-ndjson",
		contentEncoding: "gzip",
		body:            body,
		size:            size,
		timeout:         scanTimeout,
	})
	if err != nil {
		return "", err
	}
	var answer struct {
		URL string `json:"url"`
	}
	// A server that returns another body still accepted the result.
	_ = json.Unmarshal(data, &answer)

	return answer.URL, nil
}

type request struct {
	method          string
	path            string
	contentType     string
	contentEncoding string
	// body starts at its first byte for each attempt.
	body    io.ReadSeeker
	size    int64
	timeout time.Duration
}

// do sends the request and returns the body of a successful response.
//
// do tries again when the Zuke server cannot take the request now: the
// connection fails, no response comes in time, or the status is 408, 429, or
// 5xx. It waits a random time before each new attempt, so that the hosts that
// start at the same time do not come back at the same time.
func (c *Client) do(ctx context.Context, req *request) ([]byte, error) {
	var lastErr error
	for attempt := 0; ; attempt++ {
		data, retryAfter, err := c.attempt(ctx, req)
		if err == nil {
			return data, nil
		}
		lastErr = err
		if ctx.Err() != nil || !retryable(err) || attempt == len(retryWaits) {
			return nil, lastErr
		}
		wait := c.jitter(retryWaits[attempt])
		if retryAfter > 0 {
			if retryAfter > maxRetryAfter {
				return nil, lastErr
			}
			wait = retryAfter
		}
		if err := c.wait(ctx, wait); err != nil {
			return nil, lastErr
		}
	}
}

// attempt sends the request one time. retryAfter is the wait that the Zuke
// server asked for, or zero.
func (c *Client) attempt(ctx context.Context, req *request) (data []byte, retryAfter time.Duration, err error) {
	if _, err := req.body.Seek(0, io.SeekStart); err != nil {
		return nil, 0, &permanentError{fmt.Errorf("read the body of the request again: %w", err)}
	}
	timeout := req.timeout
	if c.Timeout > 0 {
		timeout = c.Timeout
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	// NopCloser keeps the HTTP client from closing a file that the next
	// attempt reads again.
	httpReq, err := http.NewRequestWithContext(ctx, req.method, strings.TrimRight(c.URL, "/")+req.path, io.NopCloser(req.body))
	if err != nil {
		return nil, 0, &permanentError{err}
	}
	httpReq.ContentLength = req.size
	httpReq.Header.Set("Authorization", "Bearer "+c.Token)
	httpReq.Header.Set("Content-Type", req.contentType)
	if req.contentEncoding != "" {
		httpReq.Header.Set("Content-Encoding", req.contentEncoding)
	}
	httpReq.Header.Set("User-Agent", "zuke/"+c.Version)

	client := c.HTTP
	if client == nil {
		client = noRedirect
	}
	resp, err := client.Do(httpReq)
	if err != nil {
		return nil, 0, fmt.Errorf("send to the Zuke server: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	data, readErr := io.ReadAll(io.LimitReader(resp.Body, maxResponse))
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		if readErr != nil {
			// The Zuke server accepted the request before the response broke.
			return nil, 0, nil
		}

		return data, 0, nil
	}
	se := &StatusError{Code: resp.StatusCode}
	var answer struct {
		Error string `json:"error"`
	}
	if json.Unmarshal(data, &answer) == nil {
		se.Message = answer.Error
	}
	if location := resp.Header.Get("Location"); location != "" && se.Message == "" {
		se.Message = "the address redirects to " + location
	}

	return nil, parseRetryAfter(resp.Header.Get("Retry-After"), time.Now()), se
}

// permanentError is a failure that another attempt cannot change.
type permanentError struct {
	err error
}

func (e *permanentError) Error() string { return e.err.Error() }

func (e *permanentError) Unwrap() error { return e.err }

// retryable reports whether another attempt can succeed.
func retryable(err error) bool {
	var pe *permanentError
	if errors.As(err, &pe) {
		return false
	}
	var se *StatusError
	if errors.As(err, &se) {
		return se.Code == http.StatusRequestTimeout || se.Code == http.StatusTooManyRequests || se.Code >= 500
	}

	return true
}

// parseRetryAfter returns the wait of a Retry-After header, or zero when the
// header has no wait that zuke can use.
func parseRetryAfter(value string, now time.Time) time.Duration {
	if value == "" {
		return 0
	}
	if seconds, err := strconv.ParseInt(value, 10, 32); err == nil {
		return max(time.Duration(seconds)*time.Second, 0)
	}
	if t, err := http.ParseTime(value); err == nil {
		return max(t.Sub(now), 0)
	}

	return 0
}

func (c *Client) jitter(limit time.Duration) time.Duration {
	if c.Jitter != nil {
		return c.Jitter(limit)
	}

	return rand.N(limit + 1) //nolint:gosec // The wait needs no secret.
}

func (c *Client) wait(ctx context.Context, d time.Duration) error {
	if c.Wait != nil {
		return c.Wait(ctx, d)
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-timer.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
