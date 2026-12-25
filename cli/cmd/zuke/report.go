package main

import (
	"context"
	"crypto/rand"
	"fmt"
	"os"
	"time"
	"unicode/utf8"

	"github.com/dbcls/backup-system/cli/internal/api"
	"github.com/dbcls/backup-system/cli/internal/backup"
	"github.com/dbcls/backup-system/cli/internal/snapshot"
)

const (
	// lastSendTimeout is the time that a run has to tell the Zuke server
	// its result after a signal stopped it.
	lastSendTimeout = 10 * time.Second
	// maxReason is the number of bytes of the reason of a failure that zuke
	// sends.
	maxReason = 2000
)

// client returns the client for the Zuke server.
func (a *app) client(url, token string) *api.Client {
	return &api.Client{URL: url, Token: token, Version: version, Wait: a.wait}
}

// reporter sends the records of one run to the Zuke server.
// A nil reporter sends nothing.
//
// A record that the Zuke server does not get never stops the run and never
// changes its exit status: the reporter writes the reason to stderr.
type reporter struct {
	a      *app
	client *api.Client
	// id identifies the run at the Zuke server.
	id string
	// base has the values that each record of the run has.
	base api.Run
}

// newReporter returns the reporter of a run that starts at now. It returns
// nil when the configuration file has no address of the Zuke server.
func (a *app) newReporter(inv *invocation, now time.Time) *reporter {
	server := inv.config.Server
	if server.URL == "" {
		return nil
	}
	host, _ := os.Hostname()

	return &reporter{
		a:      a,
		client: a.client(server.URL, server.Token),
		id:     newRunID(),
		base: api.Run{
			ZukeVersion: version,
			Host:        host,
			Policy:      inv.policy.Name,
			StartedAt:   api.FormatTime(now),
			Config:      inv.config.ServerCopy,
		},
	}
}

// newRunID returns a random UUID.
func newRunID() string {
	var b [16]byte
	// Read fills the buffer or stops the process.
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80

	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// started tells the Zuke server that the run started.
func (r *reporter) started(ctx context.Context) {
	r.send(ctx, "start", func(run *api.Run) { run.Status = api.StatusRunning })
}

// skipped tells the Zuke server that the run copied nothing, because
// another run of the policy is working.
func (r *reporter) skipped(ctx context.Context) {
	r.send(ctx, "result", func(run *api.Run) { run.Status = api.StatusSkipped })
}

// failed tells the Zuke server that the run stored no snapshot, and returns
// the cause.
func (r *reporter) failed(ctx context.Context, cause error) error {
	r.send(ctx, "result", func(run *api.Run) {
		run.Status = api.StatusFailure
		run.FinishedAt = api.FormatTime(r.a.now())
		run.Reason = truncate(cause.Error(), maxReason)
	})

	return cause
}

// finished tells the Zuke server the numbers of a run that stored a
// snapshot.
func (r *reporter) finished(ctx context.Context, res *backup.Result) {
	r.send(ctx, "result", func(run *api.Run) {
		run.Status = api.StatusSuccess
		if res.Partial() {
			run.Status = api.StatusPartial
		}
		run.FinishedAt = api.FormatTime(r.a.now())
		run.Snapshot = snapshot.FormatTime(res.Time)
		run.AfterStoppedRun = &res.AfterStoppedRun
		run.Changes = &api.Changes{New: res.New, Changed: res.Changed, Removed: res.Removed, Unchanged: res.Unchanged}
		run.Sent = &api.Count{Files: res.SentFiles, Bytes: res.SentBytes}
		run.Problems = &api.Problems{
			Unreadable:           res.Unreadable,
			Changing:             res.Changing,
			NameTooLong:          res.NameTooLong,
			MissingAtDestination: res.MissingAtDestination,
		}
		run.HistoryAdded = &api.Count{Files: res.HistoryAddedFiles, Bytes: res.HistoryAddedBytes}
		run.Current = &api.Count{Files: res.Files, Bytes: res.Bytes}
		if res.FinishErr != nil {
			// The run did not remove the old snapshots, so it did not count
			// the history and the snapshots that stay.
			run.Reason = truncate(res.FinishErr.Error(), maxReason)

			return
		}
		run.History = &api.Count{Files: res.HistoryFiles, Bytes: res.HistoryBytes}
		if n := len(res.Snapshots); n > 0 {
			run.Snapshots = &api.Snapshots{
				Count:  n,
				Oldest: snapshot.FormatTime(res.Snapshots[0]),
				Newest: snapshot.FormatTime(res.Snapshots[n-1]),
			}
		}
	})
}

// send sends one record. what names the record in a message.
func (r *reporter) send(ctx context.Context, what string, fill func(*api.Run)) {
	if r == nil {
		return
	}
	run := r.base
	fill(&run)
	if ctx.Err() != nil {
		// A signal stopped the run. The run still tells the Zuke server its
		// result, and it does not wait for a later attempt.
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(context.WithoutCancel(ctx), lastSendTimeout)
		defer cancel()
	}
	if err := r.client.PutRun(ctx, r.id, &run); err != nil {
		fmt.Fprintf(r.a.stderr, "zuke run: the Zuke server did not get the %s of the run: %v\n", what, err)
	}
}

// truncate returns s with at most limit bytes and does not cut a character.
func truncate(s string, limit int) string {
	if len(s) <= limit {
		return s
	}
	for limit > 0 && !utf8.RuneStart(s[limit]) {
		limit--
	}

	return s[:limit]
}
