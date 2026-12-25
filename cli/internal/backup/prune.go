package backup

import (
	"context"
	"fmt"
	"time"

	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/layout"
)

// Prune removes the old snapshots of a policy and the history that only the
// removed snapshots need. Prune returns the times of the removed snapshots.
//
// Prune keeps the newest keep snapshots and each snapshot that is newer than
// now minus every times keep. The second rule keeps an old snapshot when
// someone ran zuke more often than the policy tells.
func Prune(ctx context.Context, d destination.Destination, now time.Time, every time.Duration, keep int) ([]time.Time, error) {
	times, err := layout.Snapshots(ctx, d)
	if err != nil {
		return nil, err
	}
	if len(times) == 0 {
		return nil, nil
	}
	limit := now.Add(-every * time.Duration(keep))
	// first is the index of the oldest snapshot to keep.
	first := max(len(times)-keep, 0)
	for first > 0 && times[first-1].After(limit) {
		first--
	}

	var removed []time.Time
	for _, t := range times[:first] {
		if err := d.Remove(ctx, layout.SnapshotName(t)); err != nil {
			return removed, fmt.Errorf("remove the snapshot %s: %w", layout.SnapshotName(t), err)
		}
		removed = append(removed, t)
	}

	// The history of a run has the content that the run replaced. Only the
	// snapshots before the run need it. List returns the names in the order
	// of the run times, so the loop stops at the first name to keep.
	oldest := times[first]
	for obj, err := range d.List(ctx, layout.HistoryDir) {
		if err != nil {
			return removed, fmt.Errorf("list the history: %w", err)
		}
		t, _, err := layout.ParseHistoryName(obj.Name)
		if err != nil {
			return removed, fmt.Errorf("list the history: the destination has a file that zuke did not put: %w", err)
		}
		if t.After(oldest) {
			break
		}
		if err := d.Remove(ctx, obj.Name); err != nil {
			return removed, fmt.Errorf("remove the history: %w", err)
		}
	}

	return removed, nil
}
