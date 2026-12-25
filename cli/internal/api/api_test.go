package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"pgregory.net/rapid"

	"github.com/dbcls/backup-system/cli/internal/api"
)

// answer is one response of the fake Zuke server.
type answer struct {
	status     int
	body       string
	retryAfter string
	location   string
}

// received is one request that the fake Zuke server got.
type received struct {
	method string
	path   string
	header http.Header
	body   []byte
	length int64
}

// fakeServer answers each request with the next answer. It repeats the last
// answer when the answers are used up.
type fakeServer struct {
	*httptest.Server
	mu       sync.Mutex
	answers  []answer
	requests []received
}

func newFakeServer(t testing.TB, answers ...answer) *fakeServer {
	t.Helper()
	f := &fakeServer{answers: answers}
	f.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		f.mu.Lock()
		f.requests = append(f.requests, received{r.Method, r.URL.Path, r.Header.Clone(), body, r.ContentLength})
		a := f.answers[min(len(f.requests), len(f.answers))-1]
		f.mu.Unlock()
		if a.retryAfter != "" {
			w.Header().Set("Retry-After", a.retryAfter)
		}
		if a.location != "" {
			w.Header().Set("Location", a.location)
		}
		w.WriteHeader(a.status)
		_, _ = io.WriteString(w, a.body)
	}))
	t.Cleanup(f.Close)

	return f
}

func (f *fakeServer) got() []received {
	f.mu.Lock()
	defer f.mu.Unlock()

	return slices.Clone(f.requests)
}

// waits records the waits of a client and returns at once.
type waits struct {
	mu   sync.Mutex
	list []time.Duration
}

func (w *waits) wait(_ context.Context, d time.Duration) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.list = append(w.list, d)

	return nil
}

// client returns a client that does not sleep and that waits the longest
// time of each random wait.
func client(url string, w *waits) *api.Client {
	return &api.Client{
		URL:     url,
		Token:   "secret-token",
		Version: "1.2.3",
		Wait:    w.wait,
		Jitter:  func(limit time.Duration) time.Duration { return limit },
	}
}

func running() *api.Run {
	return &api.Run{
		ZukeVersion: "1.2.3",
		Host:        "host-1",
		Policy:      "daily",
		Status:      api.StatusRunning,
		StartedAt:   "2026-12-24T03:15:00Z",
		Config:      json.RawMessage(`{"service":{"id":"id-1","label":"Example"}}`),
	}
}

func TestPutRun_Success_SendsTheRecordWithTheToken(t *testing.T) {
	t.Parallel()
	srv := newFakeServer(t, answer{status: 204})
	var w waits
	c := client(srv.URL+"/", &w)

	if err := c.PutRun(context.Background(), "run-1", running()); err != nil {
		t.Fatalf("PutRun returned an error: %v", err)
	}

	got := srv.got()
	if len(got) != 1 {
		t.Fatalf("the server got %d requests, want 1", len(got))
	}
	r := got[0]
	if r.method != http.MethodPut || r.path != "/api/v1/runs/run-1" {
		t.Errorf("the request is %s %s", r.method, r.path)
	}
	if h := r.header.Get("Authorization"); h != "Bearer secret-token" {
		t.Errorf("Authorization is %q", h)
	}
	if h := r.header.Get("Content-Type"); h != "application/json" {
		t.Errorf("Content-Type is %q", h)
	}
	if h := r.header.Get("User-Agent"); h != "zuke/1.2.3" {
		t.Errorf("User-Agent is %q", h)
	}
	want := `{"zuke_version":"1.2.3","host":"host-1","policy":"daily","status":"running","started_at":"2026-12-24T03:15:00Z","config":{"service":{"id":"id-1","label":"Example"}}}`
	if string(r.body) != want {
		t.Errorf("the body is\n%s\nwant\n%s", r.body, want)
	}
	if len(w.list) != 0 {
		t.Errorf("the client waited %v", w.list)
	}
}

func TestRun_FinishedRecord_HasTheFieldNamesOfTheAPI(t *testing.T) {
	t.Parallel()
	stopped := false
	run := running()
	run.Status = api.StatusPartial
	run.FinishedAt = api.FormatTime(time.Date(2026, 12, 24, 12, 21, 40, 5, time.FixedZone("JST", 9*3600)))
	run.Reason = "remove old snapshots: no"
	run.Snapshot = "20261224T031500Z"
	run.AfterStoppedRun = &stopped
	run.Changes = &api.Changes{New: 12, Changed: 3, Removed: 1, Unchanged: 11439}
	run.Sent = &api.Count{Files: 15, Bytes: 15728640}
	run.Problems = &api.Problems{Unreadable: 2, Changing: 0, NameTooLong: 1, MissingAtDestination: 0}
	run.HistoryAdded = &api.Count{Files: 4, Bytes: 15204352}
	run.Current = &api.Count{Files: 11454, Bytes: 2870000000000}
	run.History = &api.Count{Files: 37, Bytes: 329000000}
	run.Snapshots = &api.Snapshots{Count: 30, Oldest: "20261124T031500Z", Newest: "20261224T031500Z"}

	data, err := json.Marshal(run)
	if err != nil {
		t.Fatal(err)
	}

	want := `{"zuke_version":"1.2.3","host":"host-1","policy":"daily","status":"partial","started_at":"2026-12-24T03:15:00Z",` +
		`"config":{"service":{"id":"id-1","label":"Example"}},` +
		`"finished_at":"2026-12-24T03:21:40Z","reason":"remove old snapshots: no","snapshot":"20261224T031500Z","after_stopped_run":false,` +
		`"changes":{"new":12,"changed":3,"removed":1,"unchanged":11439},"sent":{"files":15,"bytes":15728640},` +
		`"problems":{"unreadable":2,"changing":0,"name_too_long":1,"missing_at_destination":0},` +
		`"history_added":{"files":4,"bytes":15204352},"current":{"files":11454,"bytes":2870000000000},` +
		`"history":{"files":37,"bytes":329000000},"snapshots":{"count":30,"oldest":"20261124T031500Z","newest":"20261224T031500Z"}}`
	if string(data) != want {
		t.Errorf("the record is\n%s\nwant\n%s", data, want)
	}
}

func TestPutRun_ServerCannotTakeTheRequestNow_TriesThreeTimes(t *testing.T) {
	t.Parallel()
	for _, status := range []int{408, 429, 500, 502, 503, 504} {
		srv := newFakeServer(t, answer{status: status, body: `{"error":"busy"}`})
		var w waits
		c := client(srv.URL, &w)

		err := c.PutRun(context.Background(), "run-1", running())

		var se *api.StatusError
		if !errors.As(err, &se) || se.Code != status || se.Message != "busy" {
			t.Errorf("status %d: PutRun returned %v", status, err)
		}
		got := srv.got()
		if len(got) != 3 {
			t.Errorf("status %d: the server got %d requests, want 3", status, len(got))
		}
		for i, r := range got {
			if !bytes.Equal(r.body, got[0].body) || len(r.body) == 0 {
				t.Errorf("status %d: the request %d has the body %q", status, i, r.body)
			}
		}
		if want := []time.Duration{5 * time.Second, 15 * time.Second}; !slices.Equal(w.list, want) {
			t.Errorf("status %d: the client waited %v, want %v", status, w.list, want)
		}
	}
}

func TestPutRun_SuccessAfterFailure_StopsAtTheSuccess(t *testing.T) {
	t.Parallel()
	srv := newFakeServer(t, answer{status: 503}, answer{status: 200, body: "{}"})
	var w waits

	if err := client(srv.URL, &w).PutRun(context.Background(), "run-1", running()); err != nil {
		t.Fatalf("PutRun returned an error: %v", err)
	}

	if n := len(srv.got()); n != 2 {
		t.Errorf("the server got %d requests, want 2", n)
	}
	if want := []time.Duration{5 * time.Second}; !slices.Equal(w.list, want) {
		t.Errorf("the client waited %v, want %v", w.list, want)
	}
}

func TestPutRun_RequestThatTheServerRefuses_DoesNotTryAgain(t *testing.T) {
	t.Parallel()
	tests := []struct {
		answer  answer
		message string
	}{
		{answer{status: 400, body: `{"error":"the field policy is missing"}`}, "the field policy is missing"},
		{answer{status: 401, body: `{"error":"the token is not valid"}`}, "the token is not valid"},
		{answer{status: 403, body: "not JSON"}, ""},
		{answer{status: 404}, ""},
		{answer{status: 413, body: `{"error":"too large"}`}, "too large"},
		{answer{status: 301, location: "https://other.example/"}, "the address redirects to https://other.example/"},
	}
	for _, tt := range tests {
		srv := newFakeServer(t, tt.answer)
		var w waits

		err := client(srv.URL, &w).PutRun(context.Background(), "run-1", running())

		var se *api.StatusError
		if !errors.As(err, &se) || se.Code != tt.answer.status || se.Message != tt.message {
			t.Errorf("status %d: PutRun returned %v", tt.answer.status, err)
		}
		if api.TooLarge(err) != (tt.answer.status == 413) {
			t.Errorf("status %d: TooLarge reported %v", tt.answer.status, api.TooLarge(err))
		}
		if n := len(srv.got()); n != 1 {
			t.Errorf("status %d: the server got %d requests, want 1", tt.answer.status, n)
		}
		if len(w.list) != 0 {
			t.Errorf("status %d: the client waited %v", tt.answer.status, w.list)
		}
	}
}

func TestPutRun_RetryAfter_WaitsTheTimeOfTheServerUpToOneMinute(t *testing.T) {
	t.Parallel()
	date := time.Now().Add(30 * time.Second).UTC().Format(http.TimeFormat)
	tests := []struct {
		name       string
		retryAfter string
		requests   int
		check      func(time.Duration) bool
	}{
		{"seconds", "7", 2, func(d time.Duration) bool { return d == 7*time.Second }},
		{"the longest time", "60", 2, func(d time.Duration) bool { return d == time.Minute }},
		{"too long", "61", 1, nil},
		{"a date", date, 2, func(d time.Duration) bool { return d > 20*time.Second && d <= 30*time.Second }},
		{"a date that passed", "Wed, 21 Oct 2015 07:28:00 GMT", 2, func(d time.Duration) bool { return d == 5*time.Second }},
		{"zero", "0", 2, func(d time.Duration) bool { return d == 5*time.Second }},
		{"not a time", "soon", 2, func(d time.Duration) bool { return d == 5*time.Second }},
		{"negative", "-5", 2, func(d time.Duration) bool { return d == 5*time.Second }},
	}
	for _, tt := range tests {
		srv := newFakeServer(t, answer{status: 503, retryAfter: tt.retryAfter}, answer{status: 204})
		var w waits

		err := client(srv.URL, &w).PutRun(context.Background(), "run-1", running())

		if n := len(srv.got()); n != tt.requests {
			t.Errorf("%s: the server got %d requests, want %d", tt.name, n, tt.requests)
		}
		if tt.check == nil {
			if err == nil || len(w.list) != 0 {
				t.Errorf("%s: PutRun returned %v after the waits %v", tt.name, err, w.list)
			}

			continue
		}
		if err != nil || len(w.list) != 1 || !tt.check(w.list[0]) {
			t.Errorf("%s: PutRun returned %v after the waits %v", tt.name, err, w.list)
		}
	}
}

func TestPutRun_ServerThatDoesNotListen_TriesThreeTimesAndReturnsError(t *testing.T) {
	t.Parallel()
	srv := newFakeServer(t, answer{status: 204})
	url := srv.URL
	srv.Close()
	var w waits

	err := client(url, &w).PutRun(context.Background(), "run-1", running())

	if err == nil || !strings.Contains(err.Error(), "send to the Zuke server") {
		t.Errorf("PutRun returned %v", err)
	}
	if len(w.list) != 2 {
		t.Errorf("the client waited %v, want 2 waits", w.list)
	}
}

func TestPutRun_ServerThatDoesNotAnswer_StopsEachAttemptAfterTheTimeout(t *testing.T) {
	t.Parallel()
	var mu sync.Mutex
	requests := 0
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		mu.Lock()
		requests++
		mu.Unlock()
		select {
		case <-r.Context().Done():
		case <-release:
		}
	}))
	t.Cleanup(srv.Close)
	t.Cleanup(func() { close(release) })
	var w waits
	c := client(srv.URL, &w)
	c.Timeout = 50 * time.Millisecond

	start := time.Now()
	err := c.PutRun(context.Background(), "run-1", running())

	if !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("PutRun returned %v, want a timeout", err)
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Errorf("PutRun took %v", elapsed)
	}
	mu.Lock()
	defer mu.Unlock()
	if requests != 3 {
		t.Errorf("the server got %d requests, want 3", requests)
	}
}

func TestPutRun_ContextThatIsDone_DoesNotTryAgain(t *testing.T) {
	t.Parallel()
	srv := newFakeServer(t, answer{status: 503})
	ctx, cancel := context.WithCancel(context.Background())
	c := client(srv.URL, &waits{})
	// The caller stops while the client waits for the next attempt.
	c.Wait = func(ctx context.Context, _ time.Duration) error {
		cancel()

		return ctx.Err()
	}

	err := c.PutRun(ctx, "run-1", running())

	var se *api.StatusError
	if !errors.As(err, &se) || se.Code != 503 {
		t.Errorf("PutRun returned %v, want the answer of the server", err)
	}
	if n := len(srv.got()); n != 1 {
		t.Errorf("the server got %d requests, want 1", n)
	}
}

func TestClient_DefaultWaitAndJitter_WaitARandomTimeUpToTheLimit(t *testing.T) {
	t.Parallel()
	srv := newFakeServer(t, answer{status: 503, retryAfter: "1"}, answer{status: 204})
	c := &api.Client{URL: srv.URL, Token: "t"}

	start := time.Now()
	err := c.PutRun(context.Background(), "run-1", running())

	if elapsed := time.Since(start); err != nil || elapsed < time.Second || elapsed > 10*time.Second {
		t.Errorf("PutRun returned %v after %v, want no error after 1 second", err, elapsed)
	}
}

func TestPostScan_Success_SendsTheBodyAndReturnsTheAddress(t *testing.T) {
	t.Parallel()
	srv := newFakeServer(t, answer{status: 500}, answer{status: 201, body: `{"url":"https://zuke.example/services/id-1/policies","more":1}`})
	var w waits
	body := []byte("\x1f\x8b compressed lines")
	reader := bytes.NewReader(body)
	// The caller can pass a reader that is not at its first byte.
	if _, err := reader.Seek(5, io.SeekStart); err != nil {
		t.Fatal(err)
	}

	url, err := client(srv.URL, &w).PostScan(context.Background(), reader, int64(len(body)))

	if err != nil || url != "https://zuke.example/services/id-1/policies" {
		t.Fatalf("PostScan returned %q, %v", url, err)
	}
	got := srv.got()
	if len(got) != 2 {
		t.Fatalf("the server got %d requests, want 2", len(got))
	}
	for i, r := range got {
		if r.method != http.MethodPost || r.path != "/api/v1/scans" {
			t.Errorf("request %d is %s %s", i, r.method, r.path)
		}
		if !bytes.Equal(r.body, body) || r.length != int64(len(body)) {
			t.Errorf("request %d has the body %q with the length %d", i, r.body, r.length)
		}
		if r.header.Get("Content-Type") != "application/x-ndjson" || r.header.Get("Content-Encoding") != "gzip" {
			t.Errorf("request %d has the headers %v", i, r.header)
		}
		if r.header.Get("Authorization") != "Bearer secret-token" {
			t.Errorf("request %d has the Authorization %q", i, r.header.Get("Authorization"))
		}
	}
}

func TestPostScan_AnswerWithoutAddress_ReturnsNoAddress(t *testing.T) {
	t.Parallel()
	for _, body := range []string{"", "not JSON", `{"other":1}`, `[1]`} {
		srv := newFakeServer(t, answer{status: 200, body: body})

		url, err := client(srv.URL, &waits{}).PostScan(context.Background(), strings.NewReader("x"), 1)

		if err != nil || url != "" {
			t.Errorf("body %q: PostScan returned %q, %v", body, url, err)
		}
	}
}

func TestPostScan_ResultThatIsTooLarge_ReturnsErrorThatTooLargeReports(t *testing.T) {
	t.Parallel()
	srv := newFakeServer(t, answer{status: 413, body: `{"error":"the scan result has more than 1000000 lines"}`})

	_, err := client(srv.URL, &waits{}).PostScan(context.Background(), strings.NewReader("x"), 1)

	if !api.TooLarge(err) || !strings.Contains(err.Error(), "the scan result has more than 1000000 lines") {
		t.Errorf("PostScan returned %v", err)
	}
	if api.TooLarge(nil) || api.TooLarge(errors.New("other")) {
		t.Error("TooLarge reported true for an error that is not a 413 answer")
	}
}

func TestStatusError_Error_HasTheStatusAndTheReason(t *testing.T) {
	t.Parallel()
	with := (&api.StatusError{Code: 401, Message: "the token is not valid"}).Error()
	if with != "the Zuke server answered 401 Unauthorized: the token is not valid" {
		t.Errorf("the message is %q", with)
	}
	without := (&api.StatusError{Code: 502}).Error()
	if without != "the Zuke server answered 502 Bad Gateway" {
		t.Errorf("the message is %q", without)
	}
}

// TestPutRun_Property_RequestsAndWaitsFollowTheAnswers compares the client
// with a model for random answers of the Zuke server.
func TestPutRun_Property_RequestsAndWaitsFollowTheAnswers(t *testing.T) {
	t.Parallel()
	statuses := []int{200, 204, 301, 400, 401, 403, 404, 408, 413, 429, 500, 502, 503, 599}
	rapid.Check(t, func(rt *rapid.T) {
		var answers []answer
		for range rapid.IntRange(1, 4).Draw(rt, "answers") {
			a := answer{status: rapid.SampledFrom(statuses).Draw(rt, "status")}
			if rapid.Bool().Draw(rt, "has Retry-After") {
				a.retryAfter = strconv.Itoa(rapid.IntRange(-2, 90).Draw(rt, "Retry-After"))
			}
			answers = append(answers, a)
		}
		srv := newFakeServer(t, answers...)
		defer srv.Close()
		var w waits

		err := client(srv.URL, &w).PutRun(context.Background(), "run-1", running())

		// The model sends up to three requests.
		limits := []time.Duration{5 * time.Second, 15 * time.Second}
		var wantWaits []time.Duration
		wantRequests, wantStatus := 0, 0
		for i := range 3 {
			a := answers[min(i, len(answers)-1)]
			wantRequests++
			wantStatus = a.status
			retry := a.status == 408 || a.status == 429 || a.status >= 500
			if !retry || i == 2 {
				break
			}
			wait := limits[i]
			if seconds, _ := strconv.Atoi(a.retryAfter); seconds > 60 {
				break
			} else if seconds > 0 {
				wait = time.Duration(seconds) * time.Second
			}
			wantWaits = append(wantWaits, wait)
		}

		if n := len(srv.got()); n != wantRequests {
			rt.Fatalf("the server got %d requests, want %d", n, wantRequests)
		}
		if !slices.Equal(w.list, wantWaits) {
			rt.Fatalf("the client waited %v, want %v", w.list, wantWaits)
		}
		if wantStatus < 300 {
			if err != nil {
				rt.Fatalf("PutRun returned %v, want no error", err)
			}

			return
		}
		var se *api.StatusError
		if !errors.As(err, &se) || se.Code != wantStatus {
			rt.Fatalf("PutRun returned %v, want the status %d", err, wantStatus)
		}
	})
}

func ExampleFormatTime() {
	fmt.Println(api.FormatTime(time.Date(2026, 12, 24, 12, 15, 0, 0, time.FixedZone("JST", 9*3600))))
	// Output: 2026-12-24T03:15:00Z
}
