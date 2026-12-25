package backup

import (
	"context"
	"fmt"
	"time"

	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/layout"
)

// Pruned describes a destination after Prune.
type Pruned struct {
	// Removed has the times of the snapshots that Prune removed.
	Removed []time.Time
	// Kept has the times of the snapshots that the destination has, the
	// oldest first.
	Kept []time.Time
	// HistoryFiles and HistoryBytes count the files that the history has.
	HistoryFiles int64
	HistoryBytes int64
}

// Prune removes the old snapshots of a policy and the history that only the
// removed snapshots need. Prune reads the list of the whole history, so it
// also counts the history that stays.
//
// Prune keeps the newest keep snapshots and each snapshot that is newer than
// now minus every times keep. The second rule keeps an old snapshot when
// someone ran zuke more often than the policy tells.
//
// When the destination has no snapshot, Prune changes nothing and counts
// nothing. When Prune returns an error, Removed has the snapshots that Prune
// removed before the error, and the other values are not complete.
func Prune(ctx context.Context, d destination.Destination, now time.Time, every time.Duration, keep int) (Pruned, error) {
	var pruned Pruned
	times, err := layout.Snapshots(ctx, d)
	if err != nil {
		return pruned, err
	}
	if len(times) == 0 {
		return pruned, nil
	}
	limit := now.Add(-every * time.Duration(keep))
	// first is the index of the oldest snapshot to keep.
	first := max(len(times)-keep, 0)
	for first > 0 && times[first-1].After(limit) {
		first--
	}

	for _, t := range times[:first] {
		if err := d.Remove(ctx, layout.SnapshotName(t)); err != nil {
			return pruned, fmt.Errorf("remove the snapshot %s: %w", layout.SnapshotName(t), err)
		}
		pruned.Removed = append(pruned.Removed, t)
	}

	// The history of a run has the content that the run replaced. Only the
	// snapshots before the run need it.
	oldest := times[first]
	for obj, err := range d.List(ctx, layout.HistoryDir) {
		if err != nil {
			return pruned, fmt.Errorf("list the history: %w", err)
		}
		t, _, err := layout.ParseHistoryName(obj.Name)
		if err != nil {
			return pruned, fmt.Errorf("list the history: the destination has a file that zuke did not put: %w", err)
		}
		if t.After(oldest) {
			pruned.HistoryFiles++
			pruned.HistoryBytes += obj.Size

			continue
		}
		if err := d.Remove(ctx, obj.Name); err != nil {
			return pruned, fmt.Errorf("remove the history: %w", err)
		}
	}
	pruned.Kept = times[first:]

	return pruned, nil
}
