package backup_test

import (
	"context"
	"errors"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"pgregory.net/rapid"

	"github.com/dbcls/backup-system/cli/internal/layout"
	"github.com/dbcls/backup-system/cli/internal/snapshot"
	"github.com/dbcls/backup-system/cli/internal/treetest"
	"github.com/dbcls/backup-system/cli/internal/verify"
)

// TestRun_Property_EachKeptSnapshotRestoresItsState checks four properties
// with random trees, random changes, and runs that stop at a random call:
//
//   - a restored snapshot is the same as the source at the time of the run;
//   - a run that stops does not damage the older snapshots;
//   - the removal of old snapshots does not damage the kept snapshots;
//   - the numbers of a result about the history and the snapshots are the
//     numbers of the list of the destination.
func TestRun_Property_EachKeptSnapshotRestoresItsState(t *testing.T) {
	t.Parallel()
	eachKind(t, testEachKeptSnapshotRestoresItsState)
}

func testEachKeptSnapshotRestoresItsState(t *testing.T, newEnv func(t *testing.T) *env) {
	rapid.Check(t, func(rt *rapid.T) {
		e := newEnv(t)
		e.policy.KeepSnapshots = rapid.IntRange(1, 3).Draw(rt, "keep_snapshots")
		// The period of the policy is shorter than the time between two
		// runs, so only the number of snapshots decides what a run keeps.
		e.policy.Every = time.Second
		mutator := treetest.NewMutator(e.src)
		mutator.Steps(rt, rapid.IntRange(1, 15).Draw(rt, "first changes"))

		// states has the source at the time of each snapshot. kept has the
		// times of the snapshots that the destination must have.
		states := map[time.Time]treetest.Tree{}
		var kept []time.Time

		check := func(rt *rapid.T, strict bool) {
			times := mustSnapshotsOf(rt, e)
			if strict && !slices.Equal(times, kept) {
				rt.Fatalf("the destination has the snapshots %v, want %v", times, kept)
			}
			for _, at := range kept {
				if !slices.Contains(times, at) {
					rt.Fatalf("the destination lost the snapshot %s", snapshot.FormatTime(at))
				}
			}
			for _, at := range times {
				want, ok := states[at]
				if !ok {
					rt.Fatalf("the destination has the snapshot %s, which no run reported", snapshot.FormatTime(at))
				}
				dir, err := os.MkdirTemp(t.TempDir(), "restore-*")
				if err != nil {
					rt.Fatalf("%v", err)
				}
				got := treetest.Read(rt, e.restore(rt, dir+"/r", at))
				if diff := treetest.Diff(want, got, treetest.DiffOptions{}); len(diff) > 0 {
					rt.Fatalf("the restored snapshot %s differs from the source at that time:\n%s\nlog:\n%s",
						snapshot.FormatTime(at), strings.Join(diff, "\n"), e.log.String())
				}
			}
		}
		record := func(rt *rapid.T, at time.Time) {
			states[at] = treetest.Read(rt, e.src)
			kept = append(kept, at)
			if n := len(kept) - e.policy.KeepSnapshots; n > 0 {
				kept = kept[n:]
			}
		}
		empty := func() bool {
			entries, err := os.ReadDir(e.src)
			if err != nil {
				rt.Fatalf("%v", err)
			}

			return len(entries) == 0
		}

		rt.Repeat(map[string]func(*rapid.T){
			"change": func(rt *rapid.T) {
				mutator.Steps(rt, rapid.IntRange(1, 6).Draw(rt, "changes"))
			},
			"run": func(rt *rapid.T) {
				if empty() {
					rt.Skip("the source is empty")
				}
				res := e.run(rt)
				if res.Partial() {
					rt.Fatalf("the run is partial: %+v\nlog:\n%s", res, e.log.String())
				}
				record(rt, res.Time)
				check(rt, true)
				e.checkCounts(rt, res)

				// The destination has exactly the files of the snapshot.
				v, err := verify.Run(context.Background(), verify.Options{Destination: e.dest, Sample: func() bool { return true }, Log: &e.log})
				if err != nil {
					rt.Fatalf("verify returned an error: %v", err)
				}
				if !v.OK() || v.Read != v.Files {
					rt.Fatalf("verify found differences: %+v\nlog:\n%s", v, e.log.String())
				}
				if slices.Contains(e.names(rt), layout.InProgressName) {
					rt.Fatalf("the run left the in-progress file")
				}
			},
			"run that stops": func(rt *rapid.T) {
				if empty() {
					rt.Skip("the source is empty")
				}
				d := &stopping{
					inner:   e.dest,
					budget:  rapid.IntRange(0, 40).Draw(rt, "budget"),
					partial: rapid.Bool().Draw(rt, "partial"),
				}
				res, err := e.runWith(d, nil)
				switch {
				case err == nil:
					// The run stored its snapshot before the destination stopped.
					record(rt, res.Time)
				case !errors.Is(err, errStopped):
					rt.Fatalf("the stopped run returned the error %v", err)
				}
				check(rt, false)
			},
		})
	})
}

func mustSnapshotsOf(t treetest.T, e *env) []time.Time {
	t.Helper()
	times, err := layout.Snapshots(context.Background(), e.dest)
	if err != nil {
		t.Fatalf("Snapshots returned an error: %v", err)
	}

	return times
}
