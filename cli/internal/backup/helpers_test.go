package backup_test

import (
	"bytes"
	"context"
	"errors"
	"io"
	"iter"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/dbcls/backup-system/cli/internal/backup"
	"github.com/dbcls/backup-system/cli/internal/config"
	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/layout"
	"github.com/dbcls/backup-system/cli/internal/restore"
	"github.com/dbcls/backup-system/cli/internal/snapshot"
	"github.com/dbcls/backup-system/cli/internal/treetest"
)

const sourceName = "data"

// env is one policy with a source directory and a destination in a
// directory of the host.
type env struct {
	src    string
	place  string
	dest   *destination.Local
	policy *config.Policy
	// clock is the start time of the next run.
	clock time.Time
	log   bytes.Buffer
}

func newEnv(t *testing.T) *env {
	t.Helper()
	base := t.TempDir()
	e := &env{
		src:   filepath.Join(base, "src"),
		place: filepath.Join(base, "place"),
		clock: time.Date(2026, 12, 24, 3, 15, 0, 0, time.UTC),
	}
	for _, dir := range []string{e.src, e.place} {
		if err := os.Mkdir(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	e.policy = &config.Policy{
		Name:          "daily",
		Every:         24 * time.Hour,
		KeepSnapshots: 100,
		Sources:       []config.Source{{Name: sourceName, Path: e.src}},
		MaxRemoved:    100,
	}
	d, err := destination.NewLocal(e.place, e.policy.Name)
	if err != nil {
		t.Fatal(err)
	}
	e.dest = d

	return e
}

// root returns the directory of the policy at the destination.
func (e *env) root() string {
	return filepath.Join(e.place, e.policy.Name)
}

func (e *env) options(d destination.Destination) backup.Options {
	return backup.Options{
		Service:     config.Service{ID: "0b6f1c5e-3d0a-4c58-9f0e-2a7d5c1e8b44", Label: "Example service"},
		Policy:      e.policy,
		Destination: d,
		Now:         e.clock,
		Version:     "1.2.3",
		Log:         &e.log,
	}
}

// runWith performs one run with the destination d and moves the clock.
func (e *env) runWith(d destination.Destination, change func(*backup.Options)) (*backup.Result, error) {
	opts := e.options(d)
	if change != nil {
		change(&opts)
	}
	e.clock = e.clock.Add(time.Hour)

	return backup.Run(context.Background(), opts)
}

// run performs one run that must store a snapshot.
func (e *env) run(t treetest.T) *backup.Result {
	t.Helper()
	res, err := e.runWith(e.dest, nil)
	if err != nil {
		t.Fatalf("Run returned an error: %v\nlog:\n%s", err, e.log.String())
	}

	return res
}

// restore restores the snapshot of the time at into a new directory and
// returns the directory of the source.
func (e *env) restore(t treetest.T, dir string, at time.Time) string {
	t.Helper()
	var log bytes.Buffer
	res, err := restore.Run(context.Background(), restore.Options{Destination: e.dest, Time: at, Target: dir, Log: &log})
	if err != nil {
		t.Fatalf("restore of %s returned an error: %v", snapshot.FormatTime(at), err)
	}
	if res.Failed > 0 || res.Partial() {
		t.Fatalf("restore of %s did not restore every file: %+v\n%s", snapshot.FormatTime(at), res, log.String())
	}

	return filepath.Join(dir, sourceName)
}

// listing returns the names, the sizes, and the times of all files at the
// destination, as text.
func (e *env) listing(t treetest.T) string {
	t.Helper()
	var b strings.Builder
	for obj, err := range e.dest.List(context.Background(), "") {
		if err != nil {
			t.Fatalf("List returned an error: %v", err)
		}
		b.WriteString(obj.Name)
		if !strings.HasPrefix(obj.Name, layout.CurrentDir+"/") && !strings.HasPrefix(obj.Name, layout.HistoryDir+"/") {
			b.WriteString("\n")

			continue
		}
		b.WriteString(" " + obj.MTime.UTC().Format(time.RFC3339Nano) + " " + e.content(t, obj.Name) + "\n")
	}

	return b.String()
}

func (e *env) names(t treetest.T) []string {
	t.Helper()
	var out []string
	for obj, err := range e.dest.List(context.Background(), "") {
		if err != nil {
			t.Fatalf("List returned an error: %v", err)
		}
		out = append(out, obj.Name)
	}

	return out
}

func (e *env) content(t treetest.T, name string) string {
	t.Helper()
	rc, err := e.dest.Get(context.Background(), name)
	if err != nil {
		t.Fatalf("Get(%q) returned an error: %v", name, err)
	}
	defer func() { _ = rc.Close() }()
	data, err := io.ReadAll(rc)
	if err != nil {
		t.Fatalf("reading %q returned an error: %v", name, err)
	}

	return string(data)
}

// entries returns the entries of the snapshot of the time at by path.
func (e *env) entries(t treetest.T, at time.Time) map[string]snapshot.Entry {
	t.Helper()
	f, err := layout.OpenSnapshot(context.Background(), e.dest, at)
	if err != nil {
		t.Fatalf("OpenSnapshot returned an error: %v", err)
	}
	defer func() { _ = f.Close() }()
	out := map[string]snapshot.Entry{}
	for {
		entry, err := f.Next()
		if errors.Is(err, io.EOF) {
			return out
		}
		if err != nil {
			t.Fatalf("the snapshot is not correct: %v", err)
		}
		out[entry.Path] = *entry
	}
}

// write writes a file under the source with a modification time.
func (e *env) write(t treetest.T, rel, content string, mtime time.Time) {
	t.Helper()
	p := filepath.Join(e.src, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatalf("%v", err)
	}
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatalf("%v", err)
	}
	if err := os.Chtimes(p, mtime, mtime); err != nil {
		t.Fatalf("%v", err)
	}
}

func (e *env) remove(t treetest.T, rel string) {
	t.Helper()
	if err := os.RemoveAll(filepath.Join(e.src, filepath.FromSlash(rel))); err != nil {
		t.Fatalf("%v", err)
	}
}

var t0 = time.Date(2026, 12, 1, 10, 0, 0, 123456789, time.UTC)

// errStopped is the error of a destination after the run stopped.
var errStopped = errors.New("the destination stopped")

// stopping is a destination that works for a number of changing calls and
// then fails every call, like a host that loses the connection.
type stopping struct {
	inner destination.Destination
	// budget is the number of changing calls that still work.
	budget int
	// partial makes the call that stops a Put read a part of the content
	// before it fails.
	partial bool
	dead    bool
}

func (s *stopping) spend() error {
	if s.dead {
		return errStopped
	}
	if s.budget == 0 {
		s.dead = true

		return errStopped
	}
	s.budget--

	return nil
}

func (s *stopping) Put(ctx context.Context, name string, r io.Reader, opts destination.PutOptions) error {
	if err := s.spend(); err != nil {
		if s.partial {
			_, _ = io.CopyN(io.Discard, r, 3)
		}

		return err
	}

	return s.inner.Put(ctx, name, r, opts)
}

func (s *stopping) Get(ctx context.Context, name string) (io.ReadCloser, error) {
	if s.dead {
		return nil, errStopped
	}

	return s.inner.Get(ctx, name)
}

func (s *stopping) List(ctx context.Context, dir string) iter.Seq2[destination.Object, error] {
	if s.dead {
		return func(yield func(destination.Object, error) bool) {
			yield(destination.Object{}, errStopped)
		}
	}

	return s.inner.List(ctx, dir)
}

func (s *stopping) Copy(ctx context.Context, src, dst string) error {
	if err := s.spend(); err != nil {
		return err
	}

	return s.inner.Copy(ctx, src, dst)
}

func (s *stopping) Move(ctx context.Context, src, dst string) error {
	if err := s.spend(); err != nil {
		return err
	}

	return s.inner.Move(ctx, src, dst)
}

func (s *stopping) Remove(ctx context.Context, name string) error {
	if err := s.spend(); err != nil {
		return err
	}

	return s.inner.Remove(ctx, name)
}

// hooked is a destination that calls a function before each Put.
type hooked struct {
	destination.Destination
	beforePut func(name string)
}

func (h *hooked) Put(ctx context.Context, name string, r io.Reader, opts destination.PutOptions) error {
	// The hook runs after the run read the content, like a change of the
	// source file during the read.
	data, err := io.ReadAll(r)
	if err != nil {
		return err
	}
	h.beforePut(name)

	return h.Destination.Put(ctx, name, bytes.NewReader(data), opts)
}
