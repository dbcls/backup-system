package backup_test

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/layout"
	"github.com/dbcls/backup-system/cli/internal/snapshot"
	"github.com/dbcls/backup-system/cli/internal/treetest"
)

// newStoredOnlyEnv returns an env whose destination lists the time when it
// stored a file and not the time from Put.
func newStoredOnlyEnv(t *testing.T) (*env, *storedOnly) {
	t.Helper()
	var fake *storedOnly
	place := t.TempDir()
	e := newEnvWith(t, func(name string) destination.Destination {
		inner, err := destination.NewLocal(place, name)
		if err != nil {
			t.Fatal(err)
		}
		fake = newStoredOnly(inner)

		return fake
	})

	return e, fake
}

func sorted(names []string) []string {
	out := slices.Clone(names)
	slices.Sort(out)

	return out
}

func TestRun_AfterStoppedRun_ListWithoutTimes_ReadsOnlyTheTimesOfFilesThatTheStoppedRunSent(t *testing.T) {
	t.Parallel()
	names := []string{"a", "b", "c", "d", "e", "f"}
	changed := append(slices.Clone(names[:4]), "added")
	// A budget of 2 covers in-progress and README.txt. Each changed file then
	// needs a copy and a put, and the removed file needs a move.
	for budget := 1; budget <= 14; budget++ {
		e, fake := newStoredOnlyEnv(t)
		for _, name := range names {
			e.write(t, name, "old "+name, t0)
		}
		e.write(t, "removed", "removed", t0)
		first := e.run(t)
		firstState := treetest.Read(t, e.src)
		for _, name := range names[:4] {
			// The new content has the size of the old content, so only the
			// time tells the two apart.
			e.write(t, name, "new "+name, t0.Add(time.Hour))
		}
		e.write(t, "added", "added", t0.Add(time.Hour))
		e.remove(t, "removed")

		_, err := e.runWith(&stopping{inner: fake, budget: budget, partial: budget%2 == 1}, nil)
		if !errors.Is(err, errStopped) {
			if err != nil {
				t.Fatalf("budget %d: Run returned %v", budget, err)
			}

			continue
		}
		// sent has the files that the stopped run sent.
		var sent []string
		for _, name := range changed {
			stored := "current/data/" + name
			if slices.Contains(e.names(t), stored) && e.content(t, stored) != "old "+name {
				sent = append(sent, stored)
			}
		}
		fake.reads = nil

		res := e.run(t)

		if got := sorted(fake.reads); !slices.Equal(got, sorted(sent)) {
			t.Errorf("budget %d: the run read the times of %q, want only the files that the stopped run sent: %q", budget, got, sent)
		}
		if res.SentFiles != int64(len(changed)-len(sent)) {
			t.Errorf("budget %d: the run sent %d files, want %d, because the stopped run sent %d of %d",
				budget, res.SentFiles, len(changed)-len(sent), len(sent), len(changed))
		}
		if res.Partial() {
			t.Errorf("budget %d: the result is %+v\nlog:\n%s", budget, res, e.log.String())
		}
		if diff := treetest.Diff(treetest.Read(t, e.src), treetest.Read(t, e.restore(t, t.TempDir()+"/r", res.Time)), treetest.DiffOptions{}); len(diff) > 0 {
			t.Fatalf("budget %d: the newest snapshot differs from the source:\n%s", budget, strings.Join(diff, "\n"))
		}
		if diff := treetest.Diff(firstState, treetest.Read(t, e.restore(t, t.TempDir()+"/r", first.Time)), treetest.DiffOptions{}); len(diff) > 0 {
			t.Fatalf("budget %d: the first snapshot differs after the next run:\n%s", budget, strings.Join(diff, "\n"))
		}
	}
}

func TestRun_StoppedFirstRun_ListWithoutTimes_ReadsTheTimesOfAllSentFiles(t *testing.T) {
	t.Parallel()
	e, fake := newStoredOnlyEnv(t)
	for _, name := range []string{"a", "b", "c", "d"} {
		e.write(t, name, "content of "+name, t0)
	}
	// The budget covers in-progress, README.txt, and two files.
	if _, err := e.runWith(&stopping{inner: fake, budget: 4}, nil); !errors.Is(err, errStopped) {
		t.Fatalf("the stopped run returned %v", err)
	}

	res := e.run(t)

	if got, want := sorted(fake.reads), []string{"current/data/a", "current/data/b"}; !slices.Equal(got, want) {
		t.Errorf("the run read the times of %q, want %q", got, want)
	}
	if !res.AfterStoppedRun || res.SentFiles != 2 || res.Unchanged != 2 || res.Files != 4 {
		t.Errorf("the result is %+v", res)
	}
	if diff := treetest.Diff(treetest.Read(t, e.src), treetest.Read(t, e.restore(t, t.TempDir()+"/r", res.Time)), treetest.DiffOptions{}); len(diff) > 0 {
		t.Fatalf("the snapshot differs from the source:\n%s", strings.Join(diff, "\n"))
	}
}

func TestRun_AfterStoppedRun_SourceHasTheOldFileAgain_SendsTheOldContent(t *testing.T) {
	t.Parallel()
	// The stopped run replaced a file with content of the same size. The
	// source then gets the old file back, with the old time. The previous
	// snapshot describes the source, but not the file at the destination.
	e, fake := newStoredOnlyEnv(t)
	e.write(t, "a", "old a", t0)
	e.write(t, "b", "old b", t0)
	first := e.run(t)
	e.write(t, "a", "new a", t0.Add(time.Hour))
	// The budget covers in-progress, README.txt, the copy, and the put of a.
	if _, err := e.runWith(&stopping{inner: fake, budget: 4}, nil); !errors.Is(err, errStopped) {
		t.Fatalf("the stopped run returned %v", err)
	}
	if got := e.content(t, "current/data/a"); got != "new a" {
		t.Fatalf("the stopped run left %q", got)
	}
	e.write(t, "a", "old a", t0)
	fake.reads = nil

	res := e.run(t)

	if got := e.content(t, "current/data/a"); got != "old a" {
		t.Errorf("the destination has %q for a, want the content of the source", got)
	}
	if got := e.entries(t, res.Time)["data/a"]; got.SHA256 != digestOf("old a") || got.Problem != snapshot.ProblemNone {
		t.Errorf("the entry of a is %+v", got)
	}
	if !slices.Equal(fake.reads, []string{"current/data/a"}) {
		t.Errorf("the run read the times of %q, want only a", fake.reads)
	}
	for _, at := range []time.Time{first.Time, res.Time} {
		got := treetest.Read(t, e.restore(t, t.TempDir()+"/r", at))
		if got["a"].Content != "old a" || got["b"].Content != "old b" {
			t.Errorf("the snapshot %s restores %q and %q", snapshot.FormatTime(at), got["a"].Content, got["b"].Content)
		}
	}
}

func TestRun_AfterStoppedRun_FileStoredShortlyBeforeTheSnapshot_ReadsItsTime(t *testing.T) {
	t.Parallel()
	// The clocks of the servers of a destination can differ. The run does not
	// trust the stored time of a file that is near the time of the snapshot.
	e, fake := newStoredOnlyEnv(t)
	for _, name := range []string{"long-before", "shortly-before", "changed"} {
		e.write(t, name, "old "+name, t0)
	}
	first := e.run(t)
	snapshotStored := fake.stored[layout.SnapshotName(first.Time)]
	fake.stored["current/data/long-before"] = snapshotStored.Add(-31 * time.Minute)
	fake.stored["current/data/shortly-before"] = snapshotStored.Add(-29 * time.Minute)
	e.write(t, "changed", "new changed", t0.Add(time.Hour))
	// The budget covers in-progress and README.txt.
	if _, err := e.runWith(&stopping{inner: fake, budget: 2}, nil); !errors.Is(err, errStopped) {
		t.Fatalf("the stopped run returned %v", err)
	}
	fake.reads = nil

	res := e.run(t)

	if got, want := sorted(fake.reads), []string{"current/data/shortly-before"}; !slices.Equal(got, want) {
		t.Errorf("the run read the times of %q, want %q", got, want)
	}
	if res.SentFiles != 1 || res.Unchanged != 2 || res.Partial() {
		t.Errorf("the result is %+v", res)
	}
}

func TestRun_AfterStoppedRun_TimesInWholeSeconds_SendsOnlyMissingFiles(t *testing.T) {
	t.Parallel()
	var dest *wholeSeconds
	place := t.TempDir()
	e := newEnvWith(t, func(name string) destination.Destination {
		inner, err := destination.NewLocal(place, name)
		if err != nil {
			t.Fatal(err)
		}
		dest = &wholeSeconds{Local: inner}

		return dest
	})
	if t0.Nanosecond() == 0 {
		t.Fatal("the test needs a time with a part of a second")
	}
	for _, name := range []string{"a", "b", "c", "d"} {
		e.write(t, name, "old "+name, t0)
	}
	first := e.run(t)
	firstState := treetest.Read(t, e.src)
	e.write(t, "a", "new a", t0.Add(time.Hour))
	e.write(t, "b", "new b", t0.Add(time.Hour))
	// The file c changes inside one second. The size tells that it changed.
	e.write(t, "c", "new c with another size", t0.Add(time.Millisecond))
	// The budget covers in-progress, README.txt, and the copy and the put of
	// a.
	if _, err := e.runWith(&stopping{inner: dest, budget: 4}, nil); !errors.Is(err, errStopped) {
		t.Fatalf("the stopped run returned %v", err)
	}

	res := e.run(t)

	if res.SentFiles != 2 || res.Unchanged != 2 || res.Partial() {
		t.Errorf("the run sent %d files and found %d files that did not change, want 2 and 2: %+v", res.SentFiles, res.Unchanged, res)
	}
	if diff := treetest.Diff(treetest.Read(t, e.src), treetest.Read(t, e.restore(t, t.TempDir()+"/r", res.Time)), treetest.DiffOptions{}); len(diff) > 0 {
		t.Fatalf("the newest snapshot differs from the source:\n%s", strings.Join(diff, "\n"))
	}
	if diff := treetest.Diff(firstState, treetest.Read(t, e.restore(t, t.TempDir()+"/r", first.Time)), treetest.DiffOptions{}); len(diff) > 0 {
		t.Fatalf("the first snapshot differs after the next run:\n%s", strings.Join(diff, "\n"))
	}
}

func TestRun_AfterStoppedRun_NewFileAtDestinationHasNoTime_SendsTheFile(t *testing.T) {
	t.Parallel()
	// The destination stored a file after the previous snapshot, and the file
	// has no time from Put. The size of the file is the size in the previous
	// snapshot, but the run cannot know that the content is the same.
	e, fake := newStoredOnlyEnv(t)
	e.write(t, "a", "old a", t0)
	e.write(t, "b", "old b", t0)
	first := e.run(t)
	e.write(t, "a", "new a", t0.Add(time.Hour))
	// The budget covers in-progress, README.txt, the copy, and the put of a.
	if _, err := e.runWith(&stopping{inner: fake, budget: 4}, nil); !errors.Is(err, errStopped) {
		t.Fatalf("the stopped run returned %v", err)
	}
	fake.noTime = map[string]bool{"current/data/a": true}
	e.write(t, "a", "old a", t0)

	res := e.run(t)

	if got := e.content(t, "current/data/a"); got != "old a" {
		t.Errorf("the destination has %q for a, want the content of the source", got)
	}
	if res.SentFiles != 1 || res.Unchanged != 1 {
		t.Errorf("the run sent %d files and found %d files that did not change, want 1 and 1", res.SentFiles, res.Unchanged)
	}
	for _, at := range []time.Time{first.Time, res.Time} {
		if got := treetest.Read(t, e.restore(t, t.TempDir()+"/r", at)); got["a"].Content != "old a" {
			t.Errorf("the snapshot %s restores %q for a", snapshot.FormatTime(at), got["a"].Content)
		}
	}
}

func TestRun_DestinationReadsTheContentAgain_StoresTheDigestAndTheSizeOfOneRead(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	contents := map[string]string{"a": "content of a", "dir/b": strings.Repeat("b", 100_000), "empty": ""}
	var bytes int64
	for name, content := range contents {
		e.write(t, name, content, t0)
		bytes += int64(len(content))
	}
	dest := &rereading{Destination: e.dest}

	res, err := e.runWith(dest, nil)
	if err != nil {
		t.Fatalf("Run returned an error: %v", err)
	}

	// A destination can send content again only when it can seek.
	if len(dest.notSeekable) > 0 {
		t.Errorf("the run called Put with a reader that cannot seek for %q", dest.notSeekable)
	}
	if res.SentFiles != int64(len(contents)) || res.SentBytes != bytes || res.Bytes != bytes || res.Partial() {
		t.Errorf("the run sent %d files and %d bytes, want %d files and %d bytes: %+v", res.SentFiles, res.SentBytes, len(contents), bytes, res)
	}
	entries := e.entries(t, res.Time)
	for name, content := range contents {
		if got := entries["data/"+name]; got.SHA256 != digestOf(content) || got.Size != int64(len(content)) {
			t.Errorf("the entry of %q has the digest %s and the size %d, want the digest and the size of the content", name, got.SHA256, got.Size)
		}
	}
	if diff := treetest.Diff(treetest.Read(t, e.src), treetest.Read(t, e.restore(t, t.TempDir()+"/r", res.Time)), treetest.DiffOptions{}); len(diff) > 0 {
		t.Fatalf("the snapshot differs from the source:\n%s", strings.Join(diff, "\n"))
	}
}
