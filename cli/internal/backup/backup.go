// Package backup performs one run of a policy: it copies the source
// directories to the destination, keeps the content that changed, and stores
// a snapshot.
package backup

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/dbcls/backup-system/cli/internal/config"
	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/layout"
	"github.com/dbcls/backup-system/cli/internal/snapshot"
	"github.com/dbcls/backup-system/cli/internal/source"
)

// Options has the input of a run.
type Options struct {
	Service     config.Service
	Policy      *config.Policy
	Destination destination.Destination
	// Now is the start time of the run.
	Now time.Time
	// DryRun makes Run report the changes and keep the destination.
	DryRun bool
	// Version is the version of zuke that README.txt shows.
	Version string
	// Log receives one line for each file that the run cannot copy and for
	// each unexpected state of the destination. Log can be nil.
	Log io.Writer
	// List receives one line for each file that the run sends or removes.
	// List can be nil.
	List io.Writer
	// TempDir is the directory for the working files of the run.
	// An empty TempDir means the default directory of the host.
	TempDir string
}

// Result has the numbers of a run.
type Result struct {
	// Time is the time of the snapshot.
	Time time.Time
	// AfterStoppedRun tells that the run before this run stopped before the
	// end.
	AfterStoppedRun bool
	// Files and Bytes count the files of the snapshot that have content at
	// the destination. A dry run does not set them.
	Files int64
	Bytes int64
	// New, Changed, Unchanged, and Removed count the files that the run
	// found in each state.
	New       int64
	Changed   int64
	Unchanged int64
	Removed   int64
	// SentFiles and SentBytes count the content that the run sent.
	SentFiles int64
	SentBytes int64
	// Unreadable, Changing, and NameTooLong count the entries that the
	// snapshot marks with each problem.
	Unreadable  int64
	Changing    int64
	NameTooLong int64
	// MissingAtDestination counts the files of the previous snapshot that
	// the destination did not have.
	MissingAtDestination int64
	// HistoryAddedFiles and HistoryAddedBytes count the content that the run
	// kept in the history: the old content of the changed files, and the
	// content of the removed files.
	HistoryAddedFiles int64
	HistoryAddedBytes int64
	// RemovedSnapshots has the times of the old snapshots that the run
	// removed.
	RemovedSnapshots []time.Time
	// Snapshots has the times of the snapshots that the destination has
	// after the run, the oldest first. HistoryFiles and HistoryBytes count
	// the files of the history after the run. The run sets the three values
	// only when FinishErr is nil.
	Snapshots    []time.Time
	HistoryFiles int64
	HistoryBytes int64
	// FinishErr is the error of the work after the run stored the snapshot:
	// the manifest, the removal of the in-progress file, and the removal of
	// old snapshots. The snapshot of the run is at the destination when
	// FinishErr is not nil.
	FinishErr error
}

// Partial reports whether the run stored a snapshot but could not do a part
// of its work.
func (r *Result) Partial() bool {
	return r.Unreadable > 0 || r.NameTooLong > 0 || r.MissingAtDestination > 0 || r.FinishErr != nil
}

type runner struct {
	opts   Options
	d      destination.Destination
	time   time.Time
	result *Result
	// roots maps the name of a source to its open directory.
	roots map[string]*os.Root
	// destFiles counts the files that the destination has before the run.
	destFiles int64
	log       io.Writer
	list      io.Writer
}

func (r *runner) logf(format string, args ...any) {
	fmt.Fprintf(r.log, format+"\n", args...)
}

func (r *runner) listf(format string, args ...any) {
	fmt.Fprintf(r.list, format+"\n", args...)
}

// Run performs one run.
//
// Run returns an error exactly when the run stores no snapshot. The
// destination can then have a part of the new content, and the next run
// sends the rest. Run returns a Result without an error when the run stores
// a snapshot, also when Result.Partial reports true.
func Run(ctx context.Context, opts Options) (*Result, error) {
	r := &runner{
		opts:   opts,
		d:      opts.Destination,
		time:   opts.Now.UTC().Truncate(time.Second),
		result: &Result{},
		roots:  map[string]*os.Root{},
		log:    opts.Log,
		list:   opts.List,
	}
	if r.log == nil {
		r.log = io.Discard
	}
	if r.list == nil {
		r.list = io.Discard
	}
	r.result.Time = r.time

	times, err := layout.Snapshots(ctx, r.d)
	if err != nil {
		return nil, err
	}
	if n := len(times); n > 0 && !r.time.After(times[n-1]) {
		return nil, fmt.Errorf(
			"the start time %s is not after the newest snapshot %s: check the clock of the host",
			snapshot.FormatTime(r.time), snapshot.FormatTime(times[n-1]),
		)
	}
	stopped, err := layout.InProgress(ctx, r.d)
	if err != nil {
		return nil, err
	}
	r.result.AfterStoppedRun = stopped

	work, err := os.MkdirTemp(opts.TempDir, "zuke-run-*")
	if err != nil {
		return nil, fmt.Errorf("create the directory for working files: %w", err)
	}
	defer func() { _ = os.RemoveAll(work) }()

	sources := make([]source.Source, 0, len(opts.Policy.Sources))
	for _, s := range opts.Policy.Sources {
		sources = append(sources, source.Source{Name: s.Name, Path: s.Path, Exclude: s.Matcher})
	}
	sources, err = source.Resolve(sources)
	if err != nil {
		return nil, err
	}
	defer func() {
		for _, root := range r.roots {
			_ = root.Close()
		}
	}()
	for _, s := range sources {
		root, err := os.OpenRoot(s.Path)
		if err != nil {
			return nil, fmt.Errorf("source %q: %w", s.Name, err)
		}
		r.roots[s.Name] = root
	}

	planPath := filepath.Join(work, "plan")
	if err := r.makePlan(ctx, planPath, sources, times, stopped); err != nil {
		return nil, err
	}
	if limit := int64(opts.Policy.MaxRemoved); r.result.Removed*100 > limit*r.destFiles {
		return nil, fmt.Errorf(
			"%d of the %d files at the destination are not in the sources, which is more than max_removed (%d%%): zuke does not change the destination",
			r.result.Removed, r.destFiles, limit,
		)
	}
	if opts.DryRun {
		return r.result, nil
	}
	if err := r.apply(ctx, work, planPath); err != nil {
		return nil, err
	}
	// The snapshot is at the destination, so a failure from here on does not
	// make the time of the run a time that zuke cannot restore.
	r.result.FinishErr = r.finish(ctx, filepath.Join(work, manifestFile))
	if r.result.FinishErr != nil {
		r.logf("after the snapshot: %v", r.result.FinishErr)
	}

	return r.result, nil
}

// finish does the work after the run stored the snapshot.
func (r *runner) finish(ctx context.Context, manifestPath string) error {
	if err := r.putFile(ctx, layout.ManifestName, manifestPath); err != nil {
		return err
	}
	if err := r.d.Remove(ctx, layout.InProgressName); err != nil {
		return err
	}
	pruned, err := Prune(ctx, r.d, r.time, r.opts.Policy.Every, r.opts.Policy.KeepSnapshots)
	r.result.RemovedSnapshots = pruned.Removed
	if err != nil {
		return fmt.Errorf("remove old snapshots: %w", err)
	}
	r.result.Snapshots = pruned.Kept
	r.result.HistoryFiles, r.result.HistoryBytes = pruned.HistoryFiles, pruned.HistoryBytes

	return nil
}

// makePlan reads the state before the run and writes the plan.
func (r *runner) makePlan(ctx context.Context, planPath string, sources []source.Source, times []time.Time, stopped bool) error {
	var prev *snapshot.Reader
	if len(times) > 0 {
		f, err := layout.OpenSnapshot(ctx, r.d, times[len(times)-1])
		if err != nil {
			return fmt.Errorf("read the previous snapshot: %w", err)
		}
		defer func() { _ = f.Close() }()
		prev = f.Reader
	}
	old := newOldState(prev, nil)
	if stopped {
		// A run that stopped changed the destination, so the previous
		// snapshot does not describe it.
		var err error
		if old, err = r.oldStateAfterStop(ctx, prev, times); err != nil {
			return err
		}
	}
	defer old.close()

	return r.plan(ctx, planPath, sources, old)
}

// storedMargin is the largest difference that zuke expects between the
// clocks of the servers of one destination. S3 refuses a request when the
// clock of the client differs from the clock of the server by more than 15
// minutes, so two servers that accept the requests of one run do not differ
// by more than 30 minutes.
const storedMargin = 30 * time.Minute

// oldStateAfterStop returns the state before a run that follows a run that
// stopped. The state has the list of the latest content at the destination.
func (r *runner) oldStateAfterStop(ctx context.Context, prev *snapshot.Reader, times []time.Time) (*oldState, error) {
	reader, ok := r.d.(destination.MTimeReader)
	if !ok {
		old := newOldState(prev, r.d.List(ctx, layout.CurrentDir))
		old.precision = destination.MTimePrecision(r.d)

		return old, nil
	}
	// The list of the destination does not have the times of the files, and
	// one request for each file reads them. The destination stored the files
	// of a run that stopped after it stored the previous snapshot, so the run
	// reads the times of those files only.
	var untouched time.Time
	if len(times) > 0 {
		stored, err := layout.SnapshotStored(ctx, r.d, times[len(times)-1])
		if err != nil {
			return nil, err
		}
		if !stored.IsZero() {
			untouched = stored.Add(-storedMargin)
		}
	}
	old := newOldState(prev, reader.ListMTime(ctx, layout.CurrentDir, untouched))
	old.untouched = untouched

	return old, nil
}

// errReplaced means that the path of a file is another file or a symbolic
// link after the walk.
var errReplaced = errors.New("another file or a symbolic link replaced the file after zuke listed it")

// open opens the file of an entry for reading.
//
// open resolves the path inside the open directory of the source. Another
// process can replace a directory of the path with a symbolic link after the
// walk. The run then must not read a file outside the source and store it at
// the destination.
func (r *runner) open(entryPath string) (*os.File, error) {
	name, rel, _ := strings.Cut(entryPath, "/")
	root, ok := r.roots[name]
	if !ok || rel == "" {
		return nil, errors.New("the path is not a file of a source")
	}
	rel = filepath.FromSlash(rel)
	// O_NONBLOCK keeps the open from waiting when a FIFO replaced the file.
	f, err := root.OpenFile(rel, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	// The open follows a symbolic link that stays inside the source. The file
	// must be the file that has the name, not the target of a link.
	opened, err := f.Stat()
	if err == nil {
		var named os.FileInfo
		named, err = root.Lstat(rel)
		if err == nil && !os.SameFile(opened, named) {
			err = errReplaced
		}
	}
	if err != nil {
		_ = f.Close()

		return nil, err
	}

	return f, nil
}
