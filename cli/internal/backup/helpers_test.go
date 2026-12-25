package backup_test

import (
	"bytes"
	"context"
	"errors"
	"io"
	"iter"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dbcls/backup-system/cli/internal/backup"
	"github.com/dbcls/backup-system/cli/internal/config"
	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/destination/destinationtest"
	"github.com/dbcls/backup-system/cli/internal/layout"
	"github.com/dbcls/backup-system/cli/internal/restore"
	"github.com/dbcls/backup-system/cli/internal/snapshot"
	"github.com/dbcls/backup-system/cli/internal/treetest"
)

const sourceName = "data"

// env is one policy with a source directory and a destination.
type env struct {
	src string
	// place is the directory of the destination of newEnv. It is empty when
	// the destination is not a directory of the host.
	place  string
	dest   destination.Destination
	policy *config.Policy
	// clock is the start time of the next run.
	clock time.Time
	log   bytes.Buffer
}

// newEnv returns an env with a destination in a directory of the host.
func newEnv(t *testing.T) *env {
	t.Helper()
	place := t.TempDir()
	e := newEnvWith(t, func(name string) destination.Destination {
		d, err := destination.NewLocal(place, name)
		if err != nil {
			t.Fatal(err)
		}

		return d
	})
	e.place = place

	return e
}

// newEnvWith returns an env with the destination that open returns for the
// name of the policy.
func newEnvWith(t *testing.T, open func(policy string) destination.Destination) *env {
	t.Helper()
	e := &env{
		src:   t.TempDir(),
		clock: time.Date(2026, 12, 24, 3, 15, 0, 0, time.UTC),
	}
	e.policy = &config.Policy{
		Name:          destinationtest.PolicyName,
		Every:         24 * time.Hour,
		KeepSnapshots: 100,
		Sources:       []config.Source{{Name: sourceName, Path: e.src}},
		MaxRemoved:    100,
	}
	e.dest = open(e.policy.Name)

	return e
}

// eachKind runs the test with an env for each type of destination.
func eachKind(t *testing.T, test func(t *testing.T, newEnv func(t *testing.T) *env)) {
	t.Helper()
	for _, kind := range destinationtest.Kinds() {
		t.Run(kind.Name, func(t *testing.T) {
			t.Parallel()
			test(t, func(t *testing.T) *env {
				t.Helper()

				return newEnvWith(t, func(string) destination.Destination { return kind.New(t) })
			})
		})
	}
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

// checkCounts compares the numbers of a result about the history and the
// snapshots with the list of the destination after the run.
func (e *env) checkCounts(t treetest.T, res *backup.Result) {
	t.Helper()
	if res.FinishErr != nil {
		t.Fatalf("the run did not finish its work after the snapshot: %v", res.FinishErr)
	}
	// own is the directory of the history of this run.
	own := layout.HistoryName(res.Time, "")
	var files, bytes, ownFiles, ownBytes int64
	for obj, err := range e.dest.List(context.Background(), layout.HistoryDir) {
		if err != nil {
			t.Fatalf("List returned an error: %v", err)
		}
		files++
		bytes += obj.Size
		if strings.HasPrefix(obj.Name, own) {
			ownFiles++
			ownBytes += obj.Size
		}
	}
	if res.HistoryFiles != files || res.HistoryBytes != bytes {
		t.Fatalf("the result counts %d files and %d bytes in the history, and the destination has %d files and %d bytes\nlog:\n%s",
			res.HistoryFiles, res.HistoryBytes, files, bytes, e.log.String())
	}
	times, err := layout.Snapshots(context.Background(), e.dest)
	if err != nil {
		t.Fatalf("Snapshots returned an error: %v", err)
	}
	if !slices.Equal(res.Snapshots, times) {
		t.Fatalf("the result has the snapshots %v, and the destination has %v", res.Snapshots, times)
	}
	// The run removes its own history when its snapshot is the oldest one
	// that it keeps.
	if len(times) > 1 && (res.HistoryAddedFiles != ownFiles || res.HistoryAddedBytes != ownBytes) {
		t.Fatalf("the result counts %d files and %d bytes that the run kept in the history, and %s has %d files and %d bytes\nlog:\n%s",
			res.HistoryAddedFiles, res.HistoryAddedBytes, own, ownFiles, ownBytes, e.log.String())
	}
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

// storedOnly is a destination in a directory of the host whose list has the
// time when the destination stored a file and not the time from Put, like
// S3. It counts the requests that read the time of one file.
type storedOnly struct {
	*destination.Local
	// now is the clock of the destination. Each call that stores a file
	// moves the clock by one hour.
	now    time.Time
	stored map[string]time.Time
	// reads has the names of the files whose time ListMTime read.
	reads []string
	// noTime has the names of the files that have no time from Put.
	noTime map[string]bool
}

func newStoredOnly(inner *destination.Local) *storedOnly {
	return &storedOnly{
		Local:  inner,
		now:    time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC),
		stored: map[string]time.Time{},
	}
}

func (s *storedOnly) store(name string) {
	s.now = s.now.Add(time.Hour)
	s.stored[name] = s.now
}

func (s *storedOnly) Put(ctx context.Context, name string, r io.Reader, opts destination.PutOptions) error {
	err := s.Local.Put(ctx, name, r, opts)
	if err == nil {
		s.store(name)
	}

	return err
}

func (s *storedOnly) Copy(ctx context.Context, src, dst string) error {
	err := s.Local.Copy(ctx, src, dst)
	if err == nil {
		s.store(dst)
	}

	return err
}

func (s *storedOnly) Move(ctx context.Context, src, dst string) error {
	err := s.Local.Move(ctx, src, dst)
	if err == nil {
		s.store(dst)
		if src != dst {
			delete(s.stored, src)
		}
	}

	return err
}

func (s *storedOnly) List(ctx context.Context, dir string) iter.Seq2[destination.Object, error] {
	return s.list(ctx, dir, nil)
}

func (s *storedOnly) ListMTime(ctx context.Context, dir string, since time.Time) iter.Seq2[destination.Object, error] {
	return s.list(ctx, dir, &since)
}

func (s *storedOnly) list(ctx context.Context, dir string, since *time.Time) iter.Seq2[destination.Object, error] {
	return func(yield func(destination.Object, error) bool) {
		for obj, err := range s.Local.List(ctx, dir) {
			if err == nil {
				mtime := obj.MTime
				obj.MTime = time.Time{}
				obj.Stored = s.stored[obj.Name]
				if since != nil && !obj.Stored.Before(*since) {
					s.reads = append(s.reads, obj.Name)
					if !s.noTime[obj.Name] {
						obj.MTime = mtime
					}
				}
			}
			if !yield(obj, err) {
				return
			}
		}
	}
}

// wholeSeconds is a destination in a directory of the host that stores the
// time from Put in whole seconds, like a destination that ssh reaches.
type wholeSeconds struct {
	*destination.Local
}

func (w *wholeSeconds) MTimePrecision() time.Duration { return time.Second }

func (w *wholeSeconds) List(ctx context.Context, dir string) iter.Seq2[destination.Object, error] {
	return func(yield func(destination.Object, error) bool) {
		for obj, err := range w.Local.List(ctx, dir) {
			obj.MTime = obj.MTime.Truncate(time.Second)
			if !yield(obj, err) {
				return
			}
		}
	}
}

// rereading is a destination that reads the first bytes of the content of
// each Put, seeks back to the position at the call, and then stores the
// content. A destination does the same when it sends content again after a
// lost connection.
type rereading struct {
	destination.Destination
	// notSeekable has the names of the calls whose reader cannot seek.
	notSeekable []string
}

func (d *rereading) Put(ctx context.Context, name string, r io.Reader, opts destination.PutOptions) error {
	seeker, ok := r.(io.Seeker)
	if !ok {
		d.notSeekable = append(d.notSeekable, name)

		return d.Destination.Put(ctx, name, r, opts)
	}
	start, err := seeker.Seek(0, io.SeekCurrent)
	if err != nil {
		return err
	}
	if _, err := io.CopyN(io.Discard, r, 3); err != nil && !errors.Is(err, io.EOF) {
		return err
	}
	if _, err := seeker.Seek(start, io.SeekStart); err != nil {
		return err
	}

	return d.Destination.Put(ctx, name, r, opts)
}
