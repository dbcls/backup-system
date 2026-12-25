package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"pgregory.net/rapid"

	"github.com/dbcls/backup-system/cli/internal/api"
	"github.com/dbcls/backup-system/cli/internal/config"
	"github.com/dbcls/backup-system/cli/internal/lockfile"
)

const testToken = "token-of-the-test"

// serverRequest is one request that the fake Zuke server got.
type serverRequest struct {
	method string
	path   string
	header http.Header
	body   []byte
}

// zukeServer is a fake Zuke server. It records each request and answers
// with the status that answer returns, or with a success.
type zukeServer struct {
	*httptest.Server
	mu       sync.Mutex
	requests []serverRequest
	// answer returns the status and the body for the request with the
	// number n, which starts at 0. A nil answer means a success.
	answer func(n int, r *http.Request) (int, string)
}

func newZukeServer(t testing.TB) *zukeServer {
	t.Helper()
	s := &zukeServer{}
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		s.mu.Lock()
		n := len(s.requests)
		s.requests = append(s.requests, serverRequest{r.Method, r.URL.Path, r.Header.Clone(), body})
		answer := s.answer
		s.mu.Unlock()
		status, text := http.StatusNoContent, ""
		if r.URL.Path == "/api/v1/scans" {
			status, text = http.StatusCreated, `{"url":"https://zuke.example/services/1/policies"}`
		}
		if answer != nil {
			status, text = answer(n, r)
		}
		w.WriteHeader(status)
		_, _ = io.WriteString(w, text)
	}))
	t.Cleanup(s.Close)

	return s
}

func (s *zukeServer) got() []serverRequest {
	s.mu.Lock()
	defer s.mu.Unlock()

	return slices.Clone(s.requests)
}

// runs returns the records of the runs that the server got, in order.
func (s *zukeServer) runs(t testing.TB) []api.Run {
	t.Helper()
	var out []api.Run
	for _, r := range s.got() {
		var run api.Run
		if err := json.Unmarshal(r.body, &run); err != nil {
			t.Fatalf("the body %q is not the record of a run: %v", r.body, err)
		}
		out = append(out, run)
	}

	return out
}

// fields returns the names of the top-level fields of a JSON object.
func fields(t testing.TB, data []byte) []string {
	t.Helper()
	var m map[string]json.RawMessage
	if err := json.Unmarshal(data, &m); err != nil {
		t.Fatalf("%q is not a JSON object: %v", data, err)
	}
	names := make([]string, 0, len(m))
	for name := range m {
		names = append(names, name)
	}
	slices.Sort(names)

	return names
}

// useServer writes a configuration file that has the address of the fake
// Zuke server. change can edit the configuration.
func (c *cli) useServer(url string, change func(top, policy map[string]any)) {
	c.t.Helper()
	c.writeConfig(func(top, policy map[string]any) {
		top["server"] = map[string]any{"url": url, "token": testToken}
		if change != nil {
			change(top, policy)
		}
	})
}

var (
	runPath       = regexp.MustCompile(`^/api/v1/runs/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
	baseFields    = []string{"config", "host", "policy", "started_at", "status", "zuke_version"}
	failureFields = []string{"config", "finished_at", "host", "policy", "reason", "started_at", "status", "zuke_version"}
	successFields = []string{
		"after_stopped_run", "changes", "config", "current", "finished_at", "history", "history_added", "host",
		"policy", "problems", "sent", "snapshot", "snapshots", "started_at", "status", "zuke_version",
	}
)

func TestRunPolicy_ServerInTheConfiguration_SendsTheStartAndTheResult(t *testing.T) {
	t.Parallel()
	srv := newZukeServer(t)
	c := newCLI(t)
	c.useServer(srv.URL, func(top, _ map[string]any) {
		top["before"] = []any{map[string]any{"command": []any{"/bin/true"}, "env": map[string]any{"PGPASSWORD": "secret-of-the-test"}}}
	})
	c.write("a.txt", "first content")
	c.write("dir/b.txt", "b")

	code, _, stderr := c.zuke("run", "--policy", "daily")

	if code != 0 || stderr != "" {
		t.Fatalf("run returned %d, stderr %q", code, stderr)
	}
	got := srv.got()
	if len(got) != 2 {
		t.Fatalf("the server got %d requests, want the start and the result", len(got))
	}
	for i, r := range got {
		if r.method != http.MethodPut || !runPath.MatchString(r.path) || r.path != got[0].path {
			t.Errorf("request %d is %s %s", i, r.method, r.path)
		}
		if h := r.header.Get("Authorization"); h != "Bearer "+testToken {
			t.Errorf("request %d has the Authorization %q", i, h)
		}
		if strings.Contains(string(r.body), testToken) || strings.Contains(string(r.body), "secret-of-the-test") {
			t.Errorf("request %d has a secret in its body: %s", i, r.body)
		}
	}
	if names := fields(t, got[0].body); !slices.Equal(names, baseFields) {
		t.Errorf("the start has the fields %q, want %q", names, baseFields)
	}
	if names := fields(t, got[1].body); !slices.Equal(names, successFields) {
		t.Errorf("the result has the fields %q, want %q", names, successFields)
	}

	runs := srv.runs(t)
	host, _ := os.Hostname()
	start := runs[0]
	if start.Status != api.StatusRunning || start.Policy != "daily" || start.Host != host || start.ZukeVersion != version ||
		start.StartedAt != "2026-12-24T04:15:00Z" {
		t.Errorf("the start is %+v", start)
	}
	var cfg struct {
		Service struct{ ID string }
		Server  map[string]string
		Before  []struct {
			Command []string
			Env     map[string]*string
		}
		Policies []struct{ Name string }
	}
	if err := json.Unmarshal(start.Config, &cfg); err != nil {
		t.Fatalf("the copy of the configuration file is not JSON: %v", err)
	}
	if cfg.Service.ID == "" || len(cfg.Policies) != 1 || cfg.Policies[0].Name != "daily" ||
		!slices.Equal(cfg.Before[0].Command, []string{"/bin/true"}) {
		t.Errorf("the copy of the configuration file is %s", start.Config)
	}
	if len(cfg.Server) != 1 || cfg.Server["url"] != srv.URL {
		t.Errorf("the copy has the server %v, want the address only", cfg.Server)
	}
	if value, ok := cfg.Before[0].Env["PGPASSWORD"]; !ok || value != nil {
		t.Errorf("the copy has the environment %v, want null for PGPASSWORD", cfg.Before[0].Env)
	}

	end := runs[1]
	if end.Status != api.StatusSuccess || end.StartedAt != start.StartedAt || end.FinishedAt != "2026-12-24T05:15:00Z" ||
		end.Snapshot != "20261224T041500Z" || *end.AfterStoppedRun || string(end.Config) != string(start.Config) {
		t.Errorf("the result is %+v", end)
	}
	if *end.Changes != (api.Changes{New: 2}) || *end.Sent != (api.Count{Files: 2, Bytes: 14}) || *end.Problems != (api.Problems{}) {
		t.Errorf("the result has the changes %+v, sent %+v, and the problems %+v", *end.Changes, *end.Sent, *end.Problems)
	}
	if *end.HistoryAdded != (api.Count{}) || *end.Current != (api.Count{Files: 2, Bytes: 14}) || *end.History != (api.Count{}) {
		t.Errorf("the result has the history_added %+v, current %+v, and history %+v", *end.HistoryAdded, *end.Current, *end.History)
	}
	if *end.Snapshots != (api.Snapshots{Count: 1, Oldest: "20261224T041500Z", Newest: "20261224T041500Z"}) {
		t.Errorf("the result has the snapshots %+v", *end.Snapshots)
	}
}

func TestRunPolicy_SecondRun_SendsTheChangesAndTheHistory(t *testing.T) {
	t.Parallel()
	srv := newZukeServer(t)
	c := newCLI(t)
	c.useServer(srv.URL, nil)
	c.write("changed", "333")
	c.write("removed", "55555")
	c.write("kept", "7777777")
	if code, _, stderr := c.zuke("run", "--policy", "daily"); code != 0 {
		t.Fatalf("the first run returned %d, stderr %q", code, stderr)
	}
	c.write("changed", "a longer content")
	c.write("new", "1")
	if err := os.Remove(filepath.Join(c.src, "removed")); err != nil {
		t.Fatal(err)
	}

	if code, _, stderr := c.zuke("run", "--policy", "daily"); code != 0 {
		t.Fatalf("the second run returned %d, stderr %q", code, stderr)
	}

	got := srv.got()
	if len(got) != 4 || got[2].path != got[3].path || got[2].path == got[0].path {
		t.Fatalf("the server got %d requests, want two runs with two ids", len(got))
	}
	end := srv.runs(t)[3]
	if *end.Changes != (api.Changes{New: 1, Changed: 1, Removed: 1, Unchanged: 1}) {
		t.Errorf("the result has the changes %+v", *end.Changes)
	}
	if *end.Sent != (api.Count{Files: 2, Bytes: 17}) || *end.Current != (api.Count{Files: 3, Bytes: 24}) {
		t.Errorf("the result has sent %+v and current %+v", *end.Sent, *end.Current)
	}
	if *end.HistoryAdded != (api.Count{Files: 2, Bytes: 8}) || *end.History != (api.Count{Files: 2, Bytes: 8}) {
		t.Errorf("the result has the history_added %+v and the history %+v", *end.HistoryAdded, *end.History)
	}
	if *end.Snapshots != (api.Snapshots{Count: 2, Oldest: "20261224T041500Z", Newest: "20261224T061500Z"}) {
		t.Errorf("the result has the snapshots %+v", *end.Snapshots)
	}
}

func TestRunPolicy_FileThatDestinationCannotStore_SendsPartialWithTheProblem(t *testing.T) {
	t.Parallel()
	srv := newZukeServer(t)
	c := newCLI(t)
	c.useServer(srv.URL, nil)
	c.write("a", "a")
	c.write(strings.Repeat("%", 100), "long")

	if code, _, _ := c.zuke("run", "--policy", "daily"); code != 2 {
		t.Fatalf("run returned %d, want 2", code)
	}

	runs := srv.runs(t)
	if len(runs) != 2 {
		t.Fatalf("the server got %d requests, want 2", len(runs))
	}
	end := runs[1]
	if end.Status != api.StatusPartial || *end.Problems != (api.Problems{NameTooLong: 1}) || end.Reason != "" {
		t.Errorf("the result has the status %q, the problems %+v, and the reason %q", end.Status, *end.Problems, end.Reason)
	}
	if *end.Current != (api.Count{Files: 1, Bytes: 1}) || end.Snapshots == nil {
		t.Errorf("the result has current %+v and the snapshots %v", *end.Current, end.Snapshots)
	}
}

func TestRunPolicy_FailureAfterTheSnapshot_SendsPartialWithTheReason(t *testing.T) {
	t.Parallel()
	srv := newZukeServer(t)
	c := newCLI(t)
	c.useServer(srv.URL, nil)
	c.write("a", "a")
	// The run cannot replace a directory that has a file with the manifest.
	blocker := filepath.Join(c.place, "daily", "manifest-sha256.txt", "file")
	if err := os.MkdirAll(filepath.Dir(blocker), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(blocker, nil, 0o644); err != nil {
		t.Fatal(err)
	}

	code, stdout, _ := c.zuke("run", "--policy", "daily")

	if code != 2 || !strings.Contains(stdout, "the snapshot is stored, but the work after it failed") {
		t.Fatalf("run returned %d, stdout %q", code, stdout)
	}
	got := srv.got()
	end := srv.runs(t)[1]
	if end.Status != api.StatusPartial || end.Reason == "" || end.Snapshot != "20261224T041500Z" {
		t.Errorf("the result is %+v", end)
	}
	// The run did not count what stays at the destination.
	want := slices.DeleteFunc(slices.Clone(successFields), func(name string) bool { return name == "history" || name == "snapshots" })
	want = append(want, "reason")
	slices.Sort(want)
	if names := fields(t, got[1].body); !slices.Equal(names, want) {
		t.Errorf("the result has the fields %q, want %q", names, want)
	}
}

func TestRunPolicy_RunThatStoresNoSnapshot_SendsFailureWithTheReason(t *testing.T) {
	t.Parallel()
	tests := map[string]struct {
		change func(c *cli, top, policy map[string]any)
		reason string
	}{
		"a command before the copy fails": {
			func(_ *cli, top, _ map[string]any) {
				top["before"] = []any{map[string]any{"command": []any{"/bin/sh", "-c", "exit 3"}}}
			},
			"zuke copies nothing",
		},
		"the source has nothing to copy": {
			func(c *cli, _, policy map[string]any) {
				empty := filepath.Join(c.dir, "empty")
				if err := os.Mkdir(empty, 0o755); err != nil {
					c.t.Fatal(err)
				}
				policy["sources"] = []any{map[string]any{"name": "data", "path": empty}}
			},
			"has nothing to copy",
		},
		"zuke cannot open the destination": {
			func(_ *cli, _, policy map[string]any) {
				policy["destination"] = map[string]any{
					"name": "s3", "type": "s3", "endpoint": "https://s3.invalid", "bucket": "bucket",
					"credentials_file": "/nonexistent/credentials",
				}
			},
			"credentials file",
		},
		"zuke cannot create the lock file": {
			func(c *cli, _, policy map[string]any) {
				policy["lock_file"] = filepath.Join(c.dir, "missing", "daily.lock")
			},
			"open the lock file",
		},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			srv := newZukeServer(t)
			c := newCLI(t)
			c.write("a", "a")
			c.useServer(srv.URL, func(top, policy map[string]any) { tt.change(c, top, policy) })

			code, _, stderr := c.zuke("run", "--policy", "daily")

			if code != 1 {
				t.Fatalf("run returned %d, want 1", code)
			}
			got := srv.got()
			runs := srv.runs(t)
			end := runs[len(runs)-1]
			if end.Status != api.StatusFailure || !strings.Contains(end.Reason, tt.reason) || end.FinishedAt == "" {
				t.Errorf("the result is %+v, want a failure with %q in the reason", end, tt.reason)
			}
			if !strings.Contains(stderr, "zuke run: "+end.Reason+"\n") {
				t.Errorf("stderr is %q, want the reason %q of the result", stderr, end.Reason)
			}
			if names := fields(t, got[len(got)-1].body); !slices.Equal(names, failureFields) {
				t.Errorf("the result has the fields %q, want %q", names, failureFields)
			}
			// A run that cannot take the lock did not start.
			wantRequests := 2
			if name == "zuke cannot create the lock file" {
				wantRequests = 1
			}
			if len(got) != wantRequests {
				t.Errorf("the server got %d requests, want %d", len(got), wantRequests)
			}
			if wantRequests == 2 && (runs[0].Status != api.StatusRunning || got[0].path != got[1].path) {
				t.Errorf("the first request is %+v at %s, want the start of the same run", runs[0], got[0].path)
			}
		})
	}
}

func TestRunPolicy_LockIsHeld_SendsSkippedOneTime(t *testing.T) {
	t.Parallel()
	srv := newZukeServer(t)
	c := newCLI(t)
	c.useServer(srv.URL, nil)
	c.write("a", "a")
	lock, err := lockfile.Acquire(filepath.Join(c.dir, "daily.lock"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = lock.Release() }()

	code, _, stderr := c.zuke("run", "--policy", "daily")

	if code != 0 || !strings.Contains(stderr, "this run copies nothing") {
		t.Fatalf("run returned %d, stderr %q", code, stderr)
	}
	got := srv.got()
	if len(got) != 1 || got[0].method != http.MethodPut || !runPath.MatchString(got[0].path) {
		t.Fatalf("the server got the requests %+v, want one record", got)
	}
	if run := srv.runs(t)[0]; run.Status != api.StatusSkipped || run.StartedAt != "2026-12-24T04:15:00Z" {
		t.Errorf("the record is %+v", run)
	}
	if names := fields(t, got[0].body); !slices.Equal(names, baseFields) {
		t.Errorf("the record has the fields %q, want %q", names, baseFields)
	}
}

func TestRunPolicy_ServerThatDoesNotListen_CopiesAndKeepsTheExitStatus(t *testing.T) {
	t.Parallel()
	srv := newZukeServer(t)
	c := newCLI(t)
	c.useServer(srv.URL, nil)
	srv.Close()
	c.write("a", "a")

	code, stdout, stderr := c.zuke("run", "--policy", "daily")

	if code != 0 || !strings.Contains(stdout, "snapshot 20261224T041500Z: 1 files, 1 bytes\n") {
		t.Errorf("run returned %d, stdout %q", code, stdout)
	}
	for _, what := range []string{"start", "result"} {
		if !strings.Contains(stderr, "zuke run: the Zuke server did not get the "+what+" of the run: ") {
			t.Errorf("stderr is %q, want a line about the %s", stderr, what)
		}
	}
	if !c.exists("place/daily/snapshots/20261224T041500Z.jsonl.gz") {
		t.Error("the run stored no snapshot")
	}
}

func TestRunPolicy_ServerThatRefusesOrFails_SendsAgainOnlyAfterAFailureThatCanPass(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name     string
		answer   func(n int, r *http.Request) (int, string)
		requests int
		stderr   string
	}{
		{
			"the token is not valid",
			func(int, *http.Request) (int, string) { return 401, `{"error":"the token is not valid"}` },
			2, "the Zuke server answered 401 Unauthorized: the token is not valid",
		},
		{
			"the first request fails",
			func(n int, _ *http.Request) (int, string) {
				if n == 0 {
					return 503, ""
				}

				return 204, ""
			},
			3, "",
		},
		{
			"every request fails",
			func(int, *http.Request) (int, string) { return 500, "" },
			6, "the Zuke server answered 500 Internal Server Error",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			srv := newZukeServer(t)
			srv.answer = tt.answer
			c := newCLI(t)
			c.useServer(srv.URL, nil)
			c.write("a", "a")

			code, _, stderr := c.zuke("run", "--policy", "daily")

			if code != 0 || !strings.Contains(stderr, tt.stderr) || (tt.stderr == "" && stderr != "") {
				t.Errorf("run returned %d, stderr %q", code, stderr)
			}
			if n := len(srv.got()); n != tt.requests {
				t.Errorf("the server got %d requests, want %d", n, tt.requests)
			}
		})
	}
}

func TestRunPolicy_DryRun_SendsNothing(t *testing.T) {
	t.Parallel()
	srv := newZukeServer(t)
	c := newCLI(t)
	c.useServer(srv.URL, nil)
	c.write("a", "a")

	if code, _, stderr := c.zuke("run", "--policy", "daily", "--dry-run"); code != 0 {
		t.Fatalf("the dry run returned %d, stderr %q", code, stderr)
	}

	if got := srv.got(); len(got) != 0 {
		t.Errorf("the server got %d requests", len(got))
	}
}

func TestRunPolicy_AfterRunThatStopped_SendsAfterStoppedRun(t *testing.T) {
	t.Parallel()
	srv := newZukeServer(t)
	c := newCLI(t)
	c.useServer(srv.URL, nil)
	c.write("a", "a")
	mark := filepath.Join(c.place, "daily", "in-progress")
	if err := os.MkdirAll(filepath.Dir(mark), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(mark, []byte("a run that stopped\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	if code, _, stderr := c.zuke("run", "--policy", "daily"); code != 0 {
		t.Fatalf("run returned %d, stderr %q", code, stderr)
	}

	if end := srv.runs(t)[1]; !*end.AfterStoppedRun || end.Status != api.StatusSuccess {
		t.Errorf("the result is %+v", end)
	}
}

func TestReporter_RunThatASignalStopped_StillSendsTheFailure(t *testing.T) {
	t.Parallel()
	srv := newZukeServer(t)
	c := newCLI(t)
	c.useServer(srv.URL, nil)
	cfg, err := config.Load(c.config)
	if err != nil {
		t.Fatal(err)
	}
	var stderr bytes.Buffer
	a := &app{stdout: io.Discard, stderr: &stderr, now: func() time.Time { return c.clock }}
	rep := a.newReporter(&invocation{config: cfg, policy: &cfg.Policies[0]}, c.clock)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	cause := errors.New("list the source: context canceled")

	if got := rep.failed(ctx, cause); !errors.Is(got, cause) {
		t.Errorf("failed returned %v, want the cause", got)
	}

	runs := srv.runs(t)
	if len(runs) != 1 || runs[0].Status != api.StatusFailure || runs[0].Reason != cause.Error() {
		t.Errorf("the server got %+v, want one failure with the reason", runs)
	}
	if stderr.Len() != 0 {
		t.Errorf("stderr is %q", stderr.String())
	}
}

func TestReporter_NoServerInTheConfiguration_SendsNothing(t *testing.T) {
	t.Parallel()
	c := newCLI(t)
	cfg, err := config.Load(c.config)
	if err != nil {
		t.Fatal(err)
	}
	a := &app{stdout: io.Discard, stderr: io.Discard, now: func() time.Time { return c.clock }}

	rep := a.newReporter(&invocation{config: cfg, policy: &cfg.Policies[0]}, c.clock)

	if rep != nil {
		t.Fatal("newReporter returned a reporter for a configuration file without server.url")
	}
	// A nil reporter accepts each call.
	rep.started(context.Background())
	rep.skipped(context.Background())
	cause := errors.New("cause")
	if got := rep.failed(context.Background(), cause); !errors.Is(got, cause) {
		t.Errorf("failed returned %v, want the cause", got)
	}
}

func TestTruncate_LongText_KeepsWholeCharactersUpToTheLimit(t *testing.T) {
	t.Parallel()
	tests := []struct {
		text  string
		limit int
		want  string
	}{
		{"short", 10, "short"},
		{"exact", 5, "exact"},
		{"too long", 3, "too"},
		{"\u65e5\u672c\u8a9e", 4, "\u65e5"},
		{"\u65e5\u672c\u8a9e", 6, "\u65e5\u672c"},
		{"\u65e5\u672c\u8a9e", 2, ""},
		{"", 0, ""},
	}
	for _, tt := range tests {
		if got := truncate(tt.text, tt.limit); got != tt.want {
			t.Errorf("truncate(%q, %d) = %q, want %q", tt.text, tt.limit, got, tt.want)
		}
	}
	rapid.Check(t, func(rt *rapid.T) {
		text := rapid.String().Draw(rt, "text")
		limit := rapid.IntRange(0, 40).Draw(rt, "limit")
		got := truncate(text, limit)
		if len(got) > limit || !strings.HasPrefix(text, got) || !utf8.ValidString(got) {
			rt.Fatalf("truncate(%q, %d) = %q", text, limit, got)
		}
		// The result is as long as the limit allows.
		if rest := text[len(got):]; rest != "" {
			_, size := utf8.DecodeRuneInString(rest)
			if len(got)+size <= limit {
				rt.Fatalf("truncate(%q, %d) = %q, which leaves out a character that fits", text, limit, got)
			}
		}
	})
}

func TestNewRunID_ManyCalls_ReturnDifferentUUIDs(t *testing.T) {
	t.Parallel()
	seen := map[string]bool{}
	for range 1000 {
		id := newRunID()
		if !runPath.MatchString("/api/v1/runs/"+id) || seen[id] {
			t.Fatalf("newRunID returned %q", id)
		}
		seen[id] = true
	}
}

func TestOtherCommands_ServerInTheConfiguration_SendNothing(t *testing.T) {
	t.Parallel()
	srv := newZukeServer(t)
	c := newCLI(t)
	c.useServer(srv.URL, nil)
	c.write("a", "a")
	if code, _, stderr := c.zuke("run", "--policy", "daily"); code != 0 {
		t.Fatalf("run returned %d, stderr %q", code, stderr)
	}
	before := len(srv.got())

	for _, args := range [][]string{
		{"snapshots", "--policy", "daily"},
		{"verify", "--policy", "daily"},
		{"restore", "--policy", "daily", "--to", filepath.Join(c.dir, "restored")},
	} {
		if code, _, stderr := c.zuke(args...); code != 0 {
			t.Errorf("%s returned %d, stderr %q", args[0], code, stderr)
		}
	}

	if n := len(srv.got()); n != before {
		t.Errorf("the server got %d more requests", n-before)
	}
}

// TestRunPolicy_Property_ServerNeverChangesTheCopy performs the same runs on
// two hosts. One host has no Zuke server, and the other has a Zuke server
// that gives random answers. The exit status, the output, and the
// destination must be the same.
func TestRunPolicy_Property_ServerNeverChangesTheCopy(t *testing.T) {
	t.Parallel()
	statuses := []int{200, 204, 301, 400, 401, 403, 404, 408, 413, 429, 500, 503}
	rapid.Check(t, func(rt *rapid.T) {
		answers := rapid.SliceOfN(rapid.SampledFrom(statuses), 1, 8).Draw(rt, "answers")
		srv := newZukeServer(t)
		defer srv.Close()
		srv.answer = func(n int, _ *http.Request) (int, string) { return answers[n%len(answers)], "" }
		if rapid.Bool().Draw(rt, "the server does not listen") {
			srv.Close()
		}
		plain, reporting := newCLI(t), newCLI(t)
		reporting.useServer(srv.URL, nil)

		for range rapid.IntRange(1, 3).Draw(rt, "runs") {
			for range rapid.IntRange(1, 4).Draw(rt, "changes") {
				name := rapid.SampledFrom([]string{"a", "b", "dir/c", strings.Repeat("%", 100)}).Draw(rt, "name")
				content := rapid.StringMatching(`[a-z]{0,8}`).Draw(rt, "content")
				plain.write(name, content)
				reporting.write(name, content)
			}
			wantCode, wantOut, wantErr := plain.zuke("run", "--policy", "daily")
			// A run that reports reads the clock one more time, for the end
			// of the run. The two hosts start each run at the same time.
			reporting.clock = plain.clock.Add(-time.Hour)
			code, out, errOut := reporting.zuke("run", "--policy", "daily")
			plain.clock = reporting.clock
			if code != wantCode || out != wantOut {
				rt.Fatalf("the run with a Zuke server returned %d and printed %q, want %d and %q", code, out, wantCode, wantOut)
			}
			var kept []string
			for _, line := range strings.SplitAfter(errOut, "\n") {
				if !strings.HasPrefix(line, "zuke run: the Zuke server did not get the ") {
					kept = append(kept, line)
				}
			}
			// A message can have a path of the host and the name of a
			// working file.
			got := workingFile.ReplaceAllString(strings.ReplaceAll(strings.Join(kept, ""), reporting.dir, "<dir>"), "put-N")
			want := workingFile.ReplaceAllString(strings.ReplaceAll(wantErr, plain.dir, "<dir>"), "put-N")
			if got != want {
				rt.Fatalf("the run with a Zuke server wrote %q to stderr, want %q and lines about the Zuke server", got, want)
			}
			if want, got := placeNames(rt, plain), placeNames(rt, reporting); !slices.Equal(got, want) {
				rt.Fatalf("the destination has %q, want %q", got, want)
			}
		}
	})
}

// workingFile matches the name of a file that a destination writes before
// it gives the file its name.
var workingFile = regexp.MustCompile(`put-[0-9]+`)

// placeNames returns the paths of all files at the destination.
func placeNames(rt *rapid.T, c *cli) []string {
	var names []string
	err := filepath.WalkDir(c.place, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel, err := filepath.Rel(c.place, p)
		names = append(names, rel)

		return err
	})
	if err != nil {
		rt.Fatalf("list the destination: %v", err)
	}

	return names
}
