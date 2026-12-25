package layout_test

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/layout"
)

func newDestination(t *testing.T) *destination.Local {
	t.Helper()
	d, err := destination.NewLocal(t.TempDir(), "daily")
	if err != nil {
		t.Fatal(err)
	}

	return d
}

func put(t *testing.T, d destination.Destination, name, content string) {
	t.Helper()
	if err := d.Put(context.Background(), name, strings.NewReader(content), destination.PutOptions{}); err != nil {
		t.Fatalf("Put(%q) returned an error: %v", name, err)
	}
}

func at(hour int) time.Time {
	return time.Date(2026, 12, 24, hour, 15, 0, 0, time.UTC)
}

func TestNames_TimeAndStoredPath_ReturnNamesOfTheLayout(t *testing.T) {
	t.Parallel()
	if got := layout.CurrentName("dump/a%25"); got != "current/dump/a%25" {
		t.Errorf("CurrentName returned %q", got)
	}
	if got := layout.HistoryName(at(3), "dump/a%25"); got != "history/20261224T031500Z/dump/a%25" {
		t.Errorf("HistoryName returned %q", got)
	}
	if got := layout.SnapshotName(at(3)); got != "snapshots/20261224T031500Z.jsonl.gz" {
		t.Errorf("SnapshotName returned %q", got)
	}
}

func TestParseHistoryName_Names_ReturnsTimeAndPathOrError(t *testing.T) {
	t.Parallel()
	got, stored, err := layout.ParseHistoryName("history/20261224T031500Z/dump/20261224T031500Z/a")
	if err != nil || !got.Equal(at(3)) || stored != "dump/20261224T031500Z/a" {
		t.Errorf("ParseHistoryName returned %v, %q, %v", got, stored, err)
	}
	for _, name := range []string{
		"", "history", "history/", "history/20261224T031500Z", "history/20261224T031500Z/", "history/2026-12-24/a",
		"current/20261224T031500Z/a", "history/20261224T031500/a", "history/20261232T031500Z/a",
	} {
		if _, _, err := layout.ParseHistoryName(name); err == nil {
			t.Errorf("ParseHistoryName(%q) returned no error", name)
		}
	}
}

func TestSnapshots_Files_ReturnsTimesFromTheOldest(t *testing.T) {
	t.Parallel()
	d := newDestination(t)
	ctx := context.Background()
	if got, err := layout.Snapshots(ctx, d); err != nil || len(got) != 0 {
		t.Fatalf("Snapshots of an empty destination returned %v, %v", got, err)
	}
	for _, hour := range []int{12, 3, 7} {
		put(t, d, layout.SnapshotName(at(hour)), "x")
	}
	put(t, d, "current/dump/a", "a")
	got, err := layout.Snapshots(ctx, d)
	if err != nil || !slices.Equal(got, []time.Time{at(3), at(7), at(12)}) {
		t.Fatalf("Snapshots returned %v, %v", got, err)
	}
	// A file that zuke did not put is an error, not a snapshot.
	put(t, d, "snapshots/notes.txt", "x")
	if _, err := layout.Snapshots(ctx, d); err == nil {
		t.Fatal("Snapshots returned no error for a file that is not a snapshot")
	}
}

func TestInProgress_File_ReportsWhetherItExists(t *testing.T) {
	t.Parallel()
	d := newDestination(t)
	ctx := context.Background()
	if got, err := layout.InProgress(ctx, d); err != nil || got {
		t.Fatalf("InProgress of an empty destination returned %v, %v", got, err)
	}
	put(t, d, layout.InProgressName, "x")
	if got, err := layout.InProgress(ctx, d); err != nil || !got {
		t.Fatalf("InProgress returned %v, %v", got, err)
	}
}

func TestLocator_History_ReturnsTheOldestContentAfterTheSnapshot(t *testing.T) {
	t.Parallel()
	d := newDestination(t)
	ctx := context.Background()
	// The file a changed in the runs at 3, 7, and 12. The file b changed at 12.
	for _, hour := range []int{3, 7, 12} {
		put(t, d, layout.HistoryName(at(hour), "dump/a"), "x")
	}
	put(t, d, layout.HistoryName(at(12), "dump/b"), "x")
	tests := []struct {
		snapshot int
		a, b     string
	}{
		{1, "history/20261224T031500Z/dump/a", "history/20261224T121500Z/dump/b"},
		// The history of a run has the content before that run, so the
		// snapshot of the same run does not use it.
		{3, "history/20261224T071500Z/dump/a", "history/20261224T121500Z/dump/b"},
		{7, "history/20261224T121500Z/dump/a", "history/20261224T121500Z/dump/b"},
		{12, "current/dump/a", "current/dump/b"},
		{13, "current/dump/a", "current/dump/b"},
	}
	for _, tc := range tests {
		l, err := layout.NewLocator(ctx, d, at(tc.snapshot))
		if err != nil {
			t.Fatalf("NewLocator returned an error: %v", err)
		}
		if got := l.Name("dump/a"); got != tc.a {
			t.Errorf("snapshot at %d: the content of a is at %q, want %q", tc.snapshot, got, tc.a)
		}
		if got := l.Name("dump/b"); got != tc.b {
			t.Errorf("snapshot at %d: the content of b is at %q, want %q", tc.snapshot, got, tc.b)
		}
		if got := l.Name("dump/never-changed"); got != "current/dump/never-changed" {
			t.Errorf("snapshot at %d: the content of a file without history is at %q", tc.snapshot, got)
		}
	}
	put(t, d, "history/notes.txt", "x")
	if _, err := layout.NewLocator(ctx, d, at(1)); err == nil {
		t.Fatal("NewLocator returned no error for a file that zuke did not put")
	}
}
