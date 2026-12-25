package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/dbcls/backup-system/cli/internal/lockfile"
)

// cli is a host with one source directory, one destination, and a
// configuration file.
type cli struct {
	t      *testing.T
	dir    string
	src    string
	place  string
	config string
	clock  time.Time
	env    map[string]string
}

func newCLI(t *testing.T) *cli {
	t.Helper()
	dir := t.TempDir()
	c := &cli{
		t:      t,
		dir:    dir,
		src:    filepath.Join(dir, "src"),
		place:  filepath.Join(dir, "place"),
		config: filepath.Join(dir, "zuke.json"),
		clock:  time.Date(2026, 12, 24, 3, 15, 0, 0, time.UTC),
		env:    map[string]string{},
	}
	for _, d := range []string{c.src, c.place} {
		if err := os.Mkdir(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	c.writeConfig(nil)

	return c
}

// writeConfig writes the configuration file. change can edit the top level
// and the policy.
func (c *cli) writeConfig(change func(top, policy map[string]any)) {
	c.t.Helper()
	policy := map[string]any{
		"name":           "daily",
		"every":          "1d",
		"keep_snapshots": 30,
		"sources":        []any{map[string]any{"name": "data", "path": c.src}},
		"destination":    map[string]any{"name": "disk", "type": "local", "path": c.place},
	}
	top := map[string]any{
		"service":  map[string]any{"id": "0b6f1c5e-3d0a-4c58-9f0e-2a7d5c1e8b44", "label": "Example service"},
		"policies": []any{policy},
	}
	if change != nil {
		change(top, policy)
	}
	data, err := json.Marshal(top)
	if err != nil {
		c.t.Fatal(err)
	}
	if err := os.WriteFile(c.config, data, 0o600); err != nil {
		c.t.Fatal(err)
	}
}

func (c *cli) write(rel, content string) {
	c.t.Helper()
	p := filepath.Join(c.src, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		c.t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		c.t.Fatal(err)
	}
}

// zuke runs a subcommand with the configuration file. Each call is one hour
// after the call before it.
func (c *cli) zuke(args ...string) (code int, stdout, stderr string) {
	c.t.Helper()
	var out, errOut bytes.Buffer
	a := &app{
		stdout: &out,
		stderr: &errOut,
		getenv: func(name string) string { return c.env[name] },
		now: func() time.Time {
			c.clock = c.clock.Add(time.Hour)

			return c.clock
		},
		// A test does not wait for the next attempt to reach the Zuke server.
		wait: func(context.Context, time.Duration) error { return nil },
	}
	if len(args) > 0 && c.env["ZUKE_CONFIG"] == "" {
		args = append([]string{args[0], "--config", c.config}, args[1:]...)
	}
	code = a.run(args)

	return code, out.String(), errOut.String()
}

func (c *cli) exists(rel string) bool {
	_, err := os.Lstat(filepath.Join(c.dir, filepath.FromSlash(rel)))

	return err == nil
}

func TestCommands_RunSnapshotsVerifyRestore_WorkTogether(t *testing.T) {
	t.Parallel()
	c := newCLI(t)
	c.write("a.txt", "first content")
	c.write("dir/b.txt", "b")

	code, stdout, stderr := c.zuke("run", "--policy", "daily")
	if code != 0 || stderr != "" {
		t.Fatalf("run returned %d, stderr %q", code, stderr)
	}
	want := "snapshot 20261224T041500Z: 2 files, 14 bytes\nsent 2 files, 14 bytes (2 new, 0 changed, 0 removed, 0 unchanged)\n"
	if stdout != want {
		t.Errorf("run printed %q, want %q", stdout, want)
	}
	if !c.exists("daily.lock") {
		t.Error("run did not create the lock file next to the configuration file")
	}

	c.write("a.txt", "second content, longer")
	if code, _, stderr := c.zuke("run", "--policy", "daily"); code != 0 {
		t.Fatalf("the second run returned %d, stderr %q", code, stderr)
	}

	code, stdout, stderr = c.zuke("snapshots", "--policy", "daily")
	if code != 0 || stdout != "20261224T041500Z\n20261224T051500Z\n" || stderr != "" {
		t.Errorf("snapshots returned %d, stdout %q, stderr %q", code, stdout, stderr)
	}

	code, stdout, stderr = c.zuke("verify", "--policy", "daily", "--sample", "100%")
	if code != 0 || stderr != "" || !strings.Contains(stdout, "snapshot 20261224T051500Z: 2 files, 2 read\n") {
		t.Errorf("verify returned %d, stdout %q, stderr %q", code, stdout, stderr)
	}

	code, stdout, stderr = c.zuke("restore", "--policy", "daily", "--to", filepath.Join(c.dir, "newest"))
	if code != 0 || stderr != "" || !strings.Contains(stdout, "restored the snapshot 20261224T051500Z to ") {
		t.Errorf("restore returned %d, stdout %q, stderr %q", code, stdout, stderr)
	}
	if got, _ := os.ReadFile(filepath.Join(c.dir, "newest", "data", "a.txt")); string(got) != "second content, longer" {
		t.Errorf("the restored file has %q", got)
	}

	code, _, stderr = c.zuke("restore", "--policy", "daily", "--snapshot", "20261224T041500Z", "--to", filepath.Join(c.dir, "first"), "data/a.txt")
	if code != 0 || stderr != "" {
		t.Errorf("restore of one path of the first snapshot returned %d, stderr %q", code, stderr)
	}
	if got, _ := os.ReadFile(filepath.Join(c.dir, "first", "data", "a.txt")); string(got) != "first content" {
		t.Errorf("the restored file of the first snapshot has %q", got)
	}
	if c.exists("first/data/dir") {
		t.Error("restore of one path restored another path")
	}
}

func TestRunPolicy_FileThatDestinationCannotStore_Exits2(t *testing.T) {
	t.Parallel()
	c := newCLI(t)
	c.write("a", "a")
	c.write(strings.Repeat("%", 100), "long")

	code, stdout, stderr := c.zuke("run", "--policy", "daily")

	if code != 2 {
		t.Errorf("run returned %d, want 2", code)
	}
	if !strings.Contains(stdout, "problems: 0 unreadable, 0 changing, 1 name too long, 0 missing at the destination\n") {
		t.Errorf("run printed %q", stdout)
	}
	if !strings.Contains(stderr, "name too long: current/data/%25") {
		t.Errorf("stderr is %q", stderr)
	}

	// restore reports the file without content with the same exit status.
	code, stdout, _ = c.zuke("restore", "--policy", "daily", "--to", filepath.Join(c.dir, "r"))
	if code != 2 || !strings.Contains(stdout, "not restored: 1 files without content in the snapshot") {
		t.Errorf("restore returned %d, stdout %q", code, stdout)
	}
}

func TestRunPolicy_LockIsHeld_CopiesNothingAndExits0(t *testing.T) {
	t.Parallel()
	c := newCLI(t)
	c.write("a", "a")
	marker := filepath.Join(c.dir, "before-ran")
	c.writeConfig(func(top, _ map[string]any) {
		top["before"] = []any{map[string]any{"command": []any{"/bin/sh", "-c", "touch " + marker}}}
	})
	lock, err := lockfile.Acquire(filepath.Join(c.dir, "daily.lock"))
	if err != nil {
		t.Fatal(err)
	}

	code, stdout, stderr := c.zuke("run", "--policy", "daily")

	if code != 0 || stdout != "" || !strings.Contains(stderr, `another run of the policy "daily" is working`) {
		t.Errorf("run returned %d, stdout %q, stderr %q", code, stdout, stderr)
	}
	if c.exists("place/daily") || c.exists("before-ran") {
		t.Error("run changed the destination or ran a command while another run held the lock")
	}

	if err := lock.Release(); err != nil {
		t.Fatal(err)
	}
	if code, _, stderr := c.zuke("run", "--policy", "daily"); code != 0 || !c.exists("place/daily/current/data/a") {
		t.Errorf("run after the release of the lock returned %d, stderr %q", code, stderr)
	}
}

func TestRunPolicy_BeforeCommands_RunTopLevelFirstAndStopTheRunOnFailure(t *testing.T) {
	t.Parallel()
	c := newCLI(t)
	c.write("a", "a")
	order := filepath.Join(c.dir, "order")
	sh := func(script string) map[string]any {
		return map[string]any{"command": []any{"/bin/sh", "-c", script}}
	}
	c.writeConfig(func(top, policy map[string]any) {
		top["before"] = []any{sh("echo top >> " + order)}
		// The command of the policy creates the file that the run copies.
		policy["before"] = []any{sh("echo policy >> " + order + "; echo dumped > " + filepath.Join(c.src, "dump"))}
	})

	code, _, stderr := c.zuke("run", "--policy", "daily")
	if code != 0 {
		t.Fatalf("run returned %d, stderr %q", code, stderr)
	}
	if got, _ := os.ReadFile(order); string(got) != "top\npolicy\n" {
		t.Errorf("the commands ran in the order %q", got)
	}
	if !c.exists("place/daily/current/data/dump") {
		t.Error("the run did not copy the file that the command created")
	}

	c.writeConfig(func(top, policy map[string]any) {
		top["before"] = []any{sh("exit 7"), sh("echo after-failure >> " + order)}
		policy["name"] = "weekly"
	})
	code, stdout, stderr := c.zuke("run", "--policy", "weekly")
	if code != 1 || stdout != "" || !strings.Contains(stderr, "exit status 7") || !strings.Contains(stderr, "zuke copies nothing") {
		t.Errorf("run with a failing command returned %d, stdout %q, stderr %q", code, stdout, stderr)
	}
	if c.exists("place/weekly") {
		t.Error("run changed the destination after a command failed")
	}
	if got, _ := os.ReadFile(order); strings.Contains(string(got), "after-failure") {
		t.Error("run ran a command after the failed command")
	}
}

func TestRunPolicy_DryRun_ListsChangesAndChangesNothing(t *testing.T) {
	t.Parallel()
	c := newCLI(t)
	c.write("a b", "content")
	marker := filepath.Join(c.dir, "before-ran")
	c.writeConfig(func(top, _ map[string]any) {
		top["before"] = []any{map[string]any{"command": []any{"/bin/sh", "-c", "touch " + marker}}}
	})

	code, stdout, stderr := c.zuke("run", "--policy", "daily", "--dry-run")

	want := "new                 7  data/a b\n" +
		"dry run: 1 new, 0 changed, 0 removed, 0 unchanged files; the destination is not changed\n"
	if code != 0 || stdout != want || stderr != "" {
		t.Errorf("the dry run returned %d, stdout %q, stderr %q", code, stdout, stderr)
	}
	for _, rel := range []string{"place/daily", "before-ran", "daily.lock"} {
		if c.exists(rel) {
			t.Errorf("the dry run created %s", rel)
		}
	}
}

func TestRunPolicy_RunFails_Exits1WithTheReason(t *testing.T) {
	t.Parallel()
	c := newCLI(t)

	code, stdout, stderr := c.zuke("run", "--policy", "daily")

	if code != 1 || stdout != "" || !strings.HasPrefix(stderr, "zuke run: ") || !strings.Contains(stderr, "has nothing to copy") {
		t.Errorf("run of an empty source returned %d, stdout %q, stderr %q", code, stdout, stderr)
	}
}

func TestCommands_InvalidArguments_Exit1WithTheReason(t *testing.T) {
	t.Parallel()
	c := newCLI(t)
	c.write("a", "a")
	if code, _, stderr := c.zuke("run", "--policy", "daily"); code != 0 {
		t.Fatalf("run returned %d, stderr %q", code, stderr)
	}
	tests := []struct {
		name string
		args []string
		want string
	}{
		{"no policy", []string{"run"}, "zuke run: --policy <name> is required\n"},
		{"empty policy", []string{"verify", "--policy", ""}, "zuke verify: --policy <name> is required\n"},
		{"unknown policy", []string{"run", "--policy", "weekly"}, `no policy "weekly" (it has: daily)`},
		{"unknown flag", []string{"run", "--policy", "daily", "--force"}, "flag provided but not defined: -force"},
		{"flag without value", []string{"snapshots", "--policy"}, "flag needs an argument"},
		{"argument of run", []string{"run", "--policy", "daily", "extra"}, `unexpected argument "extra"`},
		{"argument of snapshots", []string{"snapshots", "--policy", "daily", "extra"}, `unexpected argument "extra"`},
		{"argument of verify", []string{"verify", "--policy", "daily", "extra"}, `unexpected argument "extra"`},
		{"restore without target", []string{"restore", "--policy", "daily"}, "--to <directory> is required"},
		{"restore with a wrong time", []string{"restore", "--policy", "daily", "--to", filepath.Join(c.dir, "r1"), "--snapshot", "2026-12-24"}, "--snapshot: "},
		{"restore of a time without snapshot", []string{"restore", "--policy", "daily", "--to", filepath.Join(c.dir, "r2"), "--snapshot", "20200101T000000Z"}, "no snapshot of the time 20200101T000000Z"},
		{"restore of a path that is not there", []string{"restore", "--policy", "daily", "--to", filepath.Join(c.dir, "r3"), "data/missing"}, `no path "data/missing"`},
		{"verify with a wrong sample", []string{"verify", "--policy", "daily", "--sample", "150%"}, "--sample: "},
	}
	for _, tc := range tests {
		code, stdout, stderr := c.zuke(tc.args...)
		if code != 1 || stdout != "" || !strings.Contains(stderr, tc.want) {
			t.Errorf("%s: returned %d, stdout %q, stderr %q, want 1 and %q", tc.name, code, stdout, stderr, tc.want)
		}
	}
}

func TestCommands_ConfigurationFile_ComesFromFlagOrEnvironment(t *testing.T) {
	t.Parallel()
	c := newCLI(t)
	c.write("a", "a")

	c.env["ZUKE_CONFIG"] = c.config
	if code, _, stderr := c.zuke("run", "--policy", "daily"); code != 0 {
		t.Errorf("run with ZUKE_CONFIG returned %d, stderr %q", code, stderr)
	}
	c.env["ZUKE_CONFIG"] = filepath.Join(c.dir, "missing.json")
	if code, _, stderr := c.zuke("snapshots", "--policy", "daily"); code != 1 || !strings.Contains(stderr, "missing.json") {
		t.Errorf("snapshots with a missing configuration file returned %d, stderr %q", code, stderr)
	}
	delete(c.env, "ZUKE_CONFIG")
	if err := os.WriteFile(c.config, []byte(`{"service":{"id":"x","label":"x"},"unknown":1}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if code, _, stderr := c.zuke("snapshots", "--policy", "daily"); code != 1 || !strings.Contains(stderr, "unknown") {
		t.Errorf("snapshots with a wrong configuration file returned %d, stderr %q", code, stderr)
	}
}

func TestCommands_DestinationThatZukeCannotOpen_Exits1(t *testing.T) {
	t.Parallel()
	tests := map[string]struct {
		destination map[string]any
		want        string
	}{
		"remote host that ssh cannot use": {
			map[string]any{"name": "remote", "type": "remote", "host": "host.invalid", "path": "/data/zuke/x"},
			"ssh:",
		},
		"s3 without a credentials file": {
			map[string]any{
				"name": "s3", "type": "s3", "endpoint": "https://s3.invalid", "bucket": "bucket",
				"credentials_file": "/nonexistent/credentials",
			},
			"credentials file",
		},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			c := newCLI(t)
			c.write("a", "a")
			c.writeConfig(func(_, policy map[string]any) { policy["destination"] = tt.destination })

			code, stdout, stderr := c.zuke("run", "--policy", "daily")

			if code != 1 || stdout != "" || !strings.Contains(stderr, tt.want) {
				t.Errorf("run returned %d, stdout %q, stderr %q, want 1 and a message with %q", code, stdout, stderr, tt.want)
			}
		})
	}
}

func TestVerify_ChangedDestinationOrStoppedRun_Exits1(t *testing.T) {
	t.Parallel()
	c := newCLI(t)
	c.write("a", "aaaa")
	if code, _, stderr := c.zuke("run", "--policy", "daily"); code != 0 {
		t.Fatalf("run returned %d, stderr %q", code, stderr)
	}
	stored := filepath.Join(c.place, "daily", "current", "data", "a")
	if err := os.WriteFile(stored, []byte("xxxx"), 0o600); err != nil {
		t.Fatal(err)
	}

	// Other content of the same size needs a read.
	if code, _, _ := c.zuke("verify", "--policy", "daily"); code != 0 {
		t.Errorf("verify without a sample returned %d, want 0", code)
	}
	code, stdout, stderr := c.zuke("verify", "--policy", "daily", "--sample", "100")
	if code != 1 || !strings.Contains(stdout, "differences: 0 missing, 0 not in the snapshot, 0 with another size, 1 with another content\n") || !strings.Contains(stderr, "wrong content") {
		t.Errorf("verify returned %d, stdout %q, stderr %q", code, stdout, stderr)
	}
	// restore does not keep the file with wrong content.
	code, stdout, _ = c.zuke("restore", "--policy", "daily", "--to", filepath.Join(c.dir, "r"))
	if code != 1 || !strings.Contains(stdout, "1 files with wrong or missing content at the destination") || c.exists("r/data/a") {
		t.Errorf("restore returned %d, stdout %q", code, stdout)
	}

	if err := os.WriteFile(filepath.Join(c.place, "daily", "in-progress"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	code, _, stderr = c.zuke("verify", "--policy", "daily")
	if code != 1 || !strings.Contains(stderr, "a run is working or stopped before the end") {
		t.Errorf("verify with the in-progress file returned %d, stderr %q", code, stderr)
	}
	code, stdout, stderr = c.zuke("snapshots", "--policy", "daily")
	if code != 0 || stdout != "20261224T041500Z\n" || !strings.Contains(stderr, "a run is working or stopped before the end") {
		t.Errorf("snapshots with the in-progress file returned %d, stdout %q, stderr %q", code, stdout, stderr)
	}
}
