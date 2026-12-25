// Package layout has the names of the files that zuke stores at a destination
// and the rule that finds the content of a file at the time of a snapshot.
package layout

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/snapshot"
)

// The names at the top of the directory of a policy.
const (
	CurrentDir     = "current"
	HistoryDir     = "history"
	SnapshotsDir   = "snapshots"
	ManifestName   = "manifest-sha256.txt"
	ReadmeName     = "README.txt"
	InProgressName = "in-progress"
)

// CurrentName returns the name of the latest content of a stored path.
func CurrentName(storedPath string) string {
	return CurrentDir + "/" + storedPath
}

// HistoryName returns the name of the content that the run at t replaced or
// removed.
func HistoryName(t time.Time, storedPath string) string {
	return HistoryDir + "/" + snapshot.FormatTime(t) + "/" + storedPath
}

// SnapshotName returns the name of the snapshot file of the run at t.
func SnapshotName(t time.Time) string {
	return SnapshotsDir + "/" + snapshot.FileName(t)
}

// ParseHistoryName returns the run time and the stored path of a name under
// the history directory.
func ParseHistoryName(name string) (time.Time, string, error) {
	rest, ok := strings.CutPrefix(name, HistoryDir+"/")
	if !ok {
		return time.Time{}, "", fmt.Errorf("%q is not a name under %s/", name, HistoryDir)
	}
	timeText, storedPath, ok := strings.Cut(rest, "/")
	if !ok || storedPath == "" {
		return time.Time{}, "", fmt.Errorf("%q has no path after the run time", name)
	}
	t, err := snapshot.ParseTime(timeText)
	if err != nil {
		return time.Time{}, "", fmt.Errorf("%q: %w", name, err)
	}

	return t, storedPath, nil
}

// Snapshots returns the times of the snapshots at the destination, from the
// oldest to the newest.
func Snapshots(ctx context.Context, d destination.Destination) ([]time.Time, error) {
	var times []time.Time
	for obj, err := range d.List(ctx, SnapshotsDir) {
		if err != nil {
			return nil, fmt.Errorf("list the snapshots: %w", err)
		}
		t, err := snapshot.ParseFileName(strings.TrimPrefix(obj.Name, SnapshotsDir+"/"))
		if err != nil {
			return nil, fmt.Errorf("list the snapshots: the destination has a file that zuke did not put: %w", err)
		}
		times = append(times, t)
	}

	return times, nil
}

// SnapshotStored returns the time when the destination stored the snapshot of
// the run at t, by the clock of the destination. SnapshotStored returns the
// zero time when the destination does not report the time.
func SnapshotStored(ctx context.Context, d destination.Destination, t time.Time) (time.Time, error) {
	name := SnapshotName(t)
	for obj, err := range d.List(ctx, SnapshotsDir) {
		if err != nil {
			return time.Time{}, fmt.Errorf("list the snapshots: %w", err)
		}
		if obj.Name == name {
			return obj.Stored, nil
		}
	}

	return time.Time{}, fmt.Errorf("%s: %w", name, destination.ErrNotExist)
}

// InProgress reports whether the destination has the file that a run puts
// before it changes the destination and removes after it stores the snapshot.
func InProgress(ctx context.Context, d destination.Destination) (bool, error) {
	rc, err := d.Get(ctx, InProgressName)
	if errors.Is(err, destination.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if err := rc.Close(); err != nil {
		return false, fmt.Errorf("get %q: %w", InProgressName, err)
	}

	return true, nil
}

// SnapshotFile is an open snapshot file of a destination.
type SnapshotFile struct {
	*snapshot.Reader
	rc io.ReadCloser
}

// Close closes the file.
func (f *SnapshotFile) Close() error {
	return f.rc.Close()
}

// OpenSnapshot opens the snapshot of the run at t.
func OpenSnapshot(ctx context.Context, d destination.Destination, t time.Time) (*SnapshotFile, error) {
	name := SnapshotName(t)
	rc, err := d.Get(ctx, name)
	if err != nil {
		return nil, err
	}
	r, err := snapshot.NewReader(rc)
	if err != nil {
		_ = rc.Close()

		return nil, fmt.Errorf("%s: %w", name, err)
	}

	return &SnapshotFile{Reader: r, rc: rc}, nil
}

// Locator finds the content of the files of one snapshot.
type Locator struct {
	// replaced maps a stored path to the time of the oldest run after the
	// snapshot that replaced or removed the file.
	replaced map[string]time.Time
}

// NewLocator reads the history directory and returns the Locator for the
// snapshot of the run at t.
func NewLocator(ctx context.Context, d destination.Destination, t time.Time) (*Locator, error) {
	l := &Locator{replaced: map[string]time.Time{}}
	// List returns the names in byte order, which is the order of the run
	// times, so the first name of a stored path has the oldest time.
	for obj, err := range d.List(ctx, HistoryDir) {
		if err != nil {
			return nil, fmt.Errorf("list the history: %w", err)
		}
		ht, storedPath, err := ParseHistoryName(obj.Name)
		if err != nil {
			return nil, fmt.Errorf("list the history: the destination has a file that zuke did not put: %w", err)
		}
		if !ht.After(t) {
			continue
		}
		if _, seen := l.replaced[storedPath]; !seen {
			l.replaced[storedPath] = ht
		}
	}

	return l, nil
}

// Name returns the name of the content that the stored path had at the time
// of the snapshot.
func (l *Locator) Name(storedPath string) string {
	if ht, ok := l.replaced[storedPath]; ok {
		return HistoryName(ht, storedPath)
	}

	return CurrentName(storedPath)
}
