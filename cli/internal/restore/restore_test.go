package restore_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"

	"github.com/dbcls/backup-system/cli/internal/backup"
	"github.com/dbcls/backup-system/cli/internal/config"
	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/layout"
	"github.com/dbcls/backup-system/cli/internal/restore"
	"github.com/dbcls/backup-system/cli/internal/snapshot"
	"github.com/dbcls/backup-system/cli/internal/treetest"
)

var t0 = time.Date(2026, 12, 1, 10, 0, 0, 123456789, time.UTC)

type env struct {
	src   string
	dest  *destination.Local
	root  string
	clock time.Time
}

func newEnv(t *testing.T) *env {
	t.Helper()
	base := t.TempDir()
	e := &env{src: filepath.Join(base, "src"), root: filepath.Join(base, "place", "daily"), clock: time.Date(2026, 12, 24, 3, 15, 0, 0, time.UTC)}
	for _, dir := range []string{e.src, filepath.Join(base, "place")} {
		if err := os.Mkdir(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	d, err := destination.NewLocal(filepath.Join(base, "place"), "daily")
	if err != nil {
		t.Fatal(err)
	}
	e.dest = d

	return e
}

func (e *env) write(t *testing.T, rel, content string) {
	t.Helper()
	p := filepath.Join(e.src, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(p, t0, t0); err != nil {
		t.Fatal(err)
	}
}

// run stores a snapshot of the source.
func (e *env) run(t *testing.T) *backup.Result {
	t.Helper()
	res, err := backup.Run(context.Background(), backup.Options{
		Service: config.Service{ID: "id", Label: "label"},
		Policy: &config.Policy{
			Name: "daily", Every: 24 * time.Hour, KeepSnapshots: 100, MaxRemoved: 100,
			Sources: []config.Source{{Name: "data", Path: e.src}},
		},
		Destination: e.dest,
		Now:         e.clock,
	})
	if err != nil {
		t.Fatalf("the run returned an error: %v", err)
	}
	e.clock = e.clock.Add(time.Hour)

	return res
}

func (e *env) restore(t *testing.T, opts restore.Options) (*restore.Result, string, error) {
	t.Helper()
	var log bytes.Buffer
	opts.Destination = e.dest
	opts.Log = &log
	res, err := restore.Run(context.Background(), opts)

	return res, log.String(), err
}

func TestRun_EachTypeOfEntry_RestoresContentAndAttributes(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	src := func(rel string) string { return filepath.Join(e.src, filepath.FromSlash(rel)) }
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	e.write(t, "plain", "plain content")
	e.write(t, "dir/nested/deep", "deep")
	e.write(t, "nl\n/100%", "unusual names")
	e.write(t, "setuid", "setuid")
	e.write(t, "read-only", "read only")
	e.write(t, "empty", "")
	must(os.Chmod(src("setuid"), 0o755|os.ModeSetuid|os.ModeSetgid))
	must(os.Chmod(src("read-only"), 0o400))
	must(os.Mkdir(src("sticky"), 0o700))
	must(os.Chmod(src("sticky"), 0o777|os.ModeSticky))
	must(os.Mkdir(src("closed"), 0o700))
	e.write(t, "closed/inside", "inside a directory without write permission")
	must(os.Chmod(src("closed"), 0o500))
	t.Cleanup(func() { _ = os.Chmod(src("closed"), 0o700) })
	must(os.Symlink("plain", src("link")))
	must(os.Symlink("/no/such\nfile\xff", src("dangling")))
	must(os.Link(src("plain"), src("dir/hard")))
	must(os.Link(src("plain"), src("z-hard")))
	must(unix.Mkfifo(src("fifo"), 0o640))
	if treetest.XattrsSupported(e.src) {
		must(unix.Lsetxattr(src("plain"), "user.note", []byte("a\x00b"), 0))
		must(unix.Lsetxattr(src("dir"), "user.\u65e5\u672c", []byte{}, 0))
	}
	listener, err := net.Listen("unix", src("socket"))
	must(err)
	defer func() { _ = listener.Close() }()
	for i, rel := range []string{"link", "dangling", "dir/nested", "dir", "sticky", "closed", "fifo", "."} {
		ts := unix.NsecToTimespec(t0.Add(-time.Duration(i+1) * time.Hour).UnixNano())
		must(unix.UtimesNanoAt(unix.AT_FDCWD, src(rel), []unix.Timespec{ts, ts}, unix.AT_SYMLINK_NOFOLLOW))
	}
	e.run(t)
	target := filepath.Join(t.TempDir(), "new", "target")

	res, log, err := e.restore(t, restore.Options{Target: target})
	if err != nil {
		t.Fatalf("Run returned an error: %v", err)
	}
	want := treetest.Read(t, e.src)
	delete(want, "socket")
	got := treetest.Read(t, filepath.Join(target, "data"))
	if diff := treetest.Diff(want, got, treetest.DiffOptions{}); len(diff) > 0 {
		t.Errorf("the restored tree differs from the source:\n%s", strings.Join(diff, "\n"))
	}
	if res.Files != 7 || res.HardLinks != 2 || res.Symlinks != 2 || res.FIFOs != 1 || res.Special != 1 || res.Dirs != 6 || res.Failed != 0 || res.Partial() {
		t.Errorf("the result is %+v", res)
	}
	if !strings.Contains(log, "not restored (socket): data/socket") {
		t.Errorf("the log does not name the socket:\n%s", log)
	}
	info, err := os.Lstat(target)
	if err != nil || info.Mode().Perm() != 0o700 {
		t.Errorf("the new target directory has the mode %v (error %v), want 0700", info.Mode().Perm(), err)
	}
}

func TestRun_SelectedPaths_RestoresThosePathsAndTheDirectoriesAboveThem(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "db/a.dump", "a")
	e.write(t, "db/sub/b.dump", "b")
	e.write(t, "db-old/c.dump", "c")
	e.write(t, "uploads/d", "d")
	e.write(t, "top", "top")
	if err := os.Chmod(filepath.Join(e.src, "db"), 0o750); err != nil {
		t.Fatal(err)
	}
	e.run(t)
	target := filepath.Join(t.TempDir(), "target")

	res, _, err := e.restore(t, restore.Options{Target: target, Paths: []string{"data/db", "data/top"}})
	if err != nil {
		t.Fatalf("Run returned an error: %v", err)
	}
	got := slices.Sorted(func(yield func(string) bool) {
		for p := range treetest.Read(t, target) {
			if !yield(p) {
				return
			}
		}
	})
	want := []string{".", "data", "data/db", "data/db/a.dump", "data/db/sub", "data/db/sub/b.dump", "data/top"}
	if !slices.Equal(got, want) {
		t.Fatalf("the restore created %q, want %q", got, want)
	}
	if res.Files != 3 {
		t.Errorf("the result is %+v", res)
	}
	wantTree := treetest.Read(t, e.src)
	gotTree := treetest.Read(t, filepath.Join(target, "data"))
	for _, p := range []string{".", "db", "db/a.dump", "db/sub", "db/sub/b.dump", "top"} {
		if diff := treetest.Diff(treetest.Tree{p: wantTree[p]}, treetest.Tree{p: gotTree[p]}, treetest.DiffOptions{}); len(diff) > 0 {
			t.Errorf("the restored path differs: %s", strings.Join(diff, "\n"))
		}
	}

	// One file.
	target = filepath.Join(t.TempDir(), "target")
	res, _, err = e.restore(t, restore.Options{Target: target, Paths: []string{"data/db/sub/b.dump"}})
	if err != nil || res.Files != 1 || res.Dirs != 3 {
		t.Fatalf("the restore of one file returned %+v, %v", res, err)
	}
}

func TestRun_InvalidInput_ReturnsErrorAndCreatesNoFile(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "a", "a")
	res := e.run(t)
	notEmpty := t.TempDir()
	if err := os.WriteFile(filepath.Join(notEmpty, "keep"), []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	fresh := func() string { return filepath.Join(t.TempDir(), "target") }
	tests := map[string]restore.Options{
		"target is not empty":           {Target: notEmpty},
		"target is a file":              {Target: file},
		"no target":                     {},
		"unknown snapshot":              {Target: fresh(), Time: res.Time.Add(time.Second)},
		"path is not in the snapshot":   {Target: fresh(), Paths: []string{"data/missing"}},
		"path has no name of a source":  {Target: fresh(), Paths: []string{"a"}},
		"path is absolute":              {Target: fresh(), Paths: []string{"/data/a"}},
		"path leaves the snapshot":      {Target: fresh(), Paths: []string{"../data/a"}},
		"path has a dot-dot part":       {Target: fresh(), Paths: []string{"data/../data/a"}},
		"path ends with a slash":        {Target: fresh(), Paths: []string{"data/"}},
		"path is empty":                 {Target: fresh(), Paths: []string{""}},
		"one of two paths is not there": {Target: fresh(), Paths: []string{"data/a", "data/b"}},
	}
	for name, opts := range tests {
		if _, _, err := e.restore(t, opts); err == nil {
			t.Errorf("%s: Run returned no error", name)
		}
	}
	entries, err := os.ReadDir(notEmpty)
	if err != nil || len(entries) != 1 {
		t.Errorf("the restore changed the directory that is not empty: %v, %v", entries, err)
	}

	empty := newEnv(t)
	if _, _, err := empty.restore(t, restore.Options{Target: fresh()}); err == nil || !strings.Contains(err.Error(), "no snapshot") {
		t.Errorf("Run with a destination without snapshots returned %v", err)
	}
}

func TestRun_WrongOrMissingContentAtDestination_CountsFailedAndKeepsNoFile(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "good", "good content")
	e.write(t, "same-size", "aaaa")
	e.write(t, "other-size", "bbbb")
	e.write(t, "missing", "cccc")
	e.run(t)
	current := filepath.Join(e.root, "current", "data")
	if err := os.WriteFile(filepath.Join(current, "same-size"), []byte("xxxx"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(current, "other-size"), []byte("bbbb and more"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(current, "missing")); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(t.TempDir(), "target")

	res, log, err := e.restore(t, restore.Options{Target: target})
	if err != nil {
		t.Fatalf("Run returned an error: %v", err)
	}
	if res.Failed != 3 || res.Files != 1 {
		t.Errorf("the result is %+v", res)
	}
	entries, err := os.ReadDir(filepath.Join(target, "data"))
	if err != nil || len(entries) != 1 || entries[0].Name() != "good" {
		t.Errorf("the target has %v (error %v), want only the file with the correct content", entries, err)
	}
	for _, text := range []string{"wrong content at the destination", "current/data/same-size", "current/data/other-size", "missing at the destination: current/data/missing"} {
		if !strings.Contains(log, text) {
			t.Errorf("the log does not have %q:\n%s", text, log)
		}
	}
}

func TestRun_FileWithoutContentInSnapshot_ReportsPartial(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "short", "short")
	// The destination cannot store the name, so the snapshot has no content.
	e.write(t, strings.Repeat("%", 100), "long")
	e.run(t)
	target := filepath.Join(t.TempDir(), "target")

	res, log, err := e.restore(t, restore.Options{Target: target})
	if err != nil {
		t.Fatalf("Run returned an error: %v", err)
	}
	if !res.Partial() || res.NoContent != 1 || res.Files != 1 || res.Failed != 0 {
		t.Errorf("the result is %+v", res)
	}
	if !strings.Contains(log, "no content in the snapshot (name-too-long)") {
		t.Errorf("the log is %q", log)
	}
}

// putSnapshot stores a snapshot with the entries and the content of the
// files.
func putSnapshot(t *testing.T, d destination.Destination, at time.Time, entries []snapshot.Entry, content map[string]string) {
	t.Helper()
	ctx := context.Background()
	var buf bytes.Buffer
	w, err := snapshot.NewWriter(&buf, snapshot.Header{Time: at, Service: snapshot.Service{ID: "id", Label: "label"}, Policy: "daily"})
	if err != nil {
		t.Fatal(err)
	}
	for i := range entries {
		e := entries[i]
		e.MTime = t0
		if body, ok := content[e.Path]; ok {
			sum := sha256.Sum256([]byte(body))
			e.SHA256 = hex.EncodeToString(sum[:])
			e.Size = int64(len(body))
			if err := d.Put(ctx, layout.CurrentName(e.StoredPath()), strings.NewReader(body), destination.PutOptions{}); err != nil {
				t.Fatal(err)
			}
		}
		if err := w.Write(&e); err != nil {
			t.Fatalf("write the entry %q: %v", e.Path, err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	if err := d.Put(ctx, layout.SnapshotName(at), &buf, destination.PutOptions{}); err != nil {
		t.Fatal(err)
	}
}

func TestRun_SnapshotWithPathThroughSymbolicLink_WritesNothingOutsideTarget(t *testing.T) {
	t.Parallel()
	outside := t.TempDir()
	at := time.Date(2026, 12, 24, 3, 15, 0, 0, time.UTC)
	uid, gid := uint32(os.Geteuid()), uint32(os.Getegid())
	for name, target := range map[string]string{"absolute target": outside, "relative target": "../../" + filepath.Base(outside)} {
		e := newEnv(t)
		// A snapshot that zuke did not write: a file under a symbolic link
		// that points outside the directory of the restore.
		putSnapshot(t, e.dest, at, []snapshot.Entry{
			{Path: "data", Type: snapshot.TypeDir, Mode: 0o755, UID: uid, GID: gid},
			{Path: "data/link", Type: snapshot.TypeSymlink, Target: target, UID: uid, GID: gid},
			{Path: "data/link/evil", Type: snapshot.TypeFile, Mode: 0o644, UID: uid, GID: gid},
		}, map[string]string{"data/link/evil": "evil"})
		restoreDir := filepath.Join(filepath.Dir(outside), "restore-"+strings.ReplaceAll(name, " ", "-"))
		t.Cleanup(func() { _ = os.RemoveAll(restoreDir) })

		_, _, err := e.restore(t, restore.Options{Target: restoreDir})

		if err == nil {
			t.Errorf("%s: Run returned no error for a path through a symbolic link", name)
		}
		entries, readErr := os.ReadDir(outside)
		if readErr != nil || len(entries) != 0 {
			t.Errorf("%s: the restore wrote %v outside the target (error %v)", name, entries, readErr)
		}
	}
}

func TestRun_HardLinkGroupWithDifferentContent_RestoresSeparateFiles(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	at := time.Date(2026, 12, 24, 3, 15, 0, 0, time.UTC)
	uid, gid := uint32(os.Geteuid()), uint32(os.Getegid())
	// One name of the group has older content, as after a run that could not
	// read it.
	putSnapshot(t, e.dest, at, []snapshot.Entry{
		{Path: "data", Type: snapshot.TypeDir, Mode: 0o755, UID: uid, GID: gid},
		{Path: "data/a", Type: snapshot.TypeFile, Mode: 0o644, UID: uid, GID: gid, Link: 1},
		{Path: "data/b", Type: snapshot.TypeFile, Mode: 0o644, UID: uid, GID: gid, Link: 1},
		{Path: "data/c", Type: snapshot.TypeFile, Mode: 0o644, UID: uid, GID: gid, Link: 1},
	}, map[string]string{"data/a": "new", "data/b": "old", "data/c": "new"})
	target := filepath.Join(t.TempDir(), "target")

	res, _, err := e.restore(t, restore.Options{Target: target})
	if err != nil {
		t.Fatalf("Run returned an error: %v", err)
	}
	got := treetest.Read(t, filepath.Join(target, "data"))
	if got["a"].Content != "new" || got["b"].Content != "old" || got["c"].Content != "new" {
		t.Errorf("the restored files have %q, %q, %q", got["a"].Content, got["b"].Content, got["c"].Content)
	}
	if !slices.Equal(got["a"].Links, []string{"a", "c"}) || got["b"].Links != nil {
		t.Errorf("the hard links are %q and %q, want a and c as one file", got["a"].Links, got["b"].Links)
	}
	if res.Files != 2 || res.HardLinks != 1 {
		t.Errorf("the result is %+v", res)
	}
}

func TestRun_CanceledContext_ReturnsContextError(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "a", "a")
	e.run(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := restore.Run(ctx, restore.Options{Destination: e.dest, Target: filepath.Join(t.TempDir(), "target")})
	if err == nil {
		t.Fatal("Run with a canceled context returned no error")
	}
}
