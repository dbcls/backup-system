package backup_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dbcls/backup-system/cli/internal/backup"
	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/exclude"
	"github.com/dbcls/backup-system/cli/internal/layout"
	"github.com/dbcls/backup-system/cli/internal/restore"
	"github.com/dbcls/backup-system/cli/internal/snapshot"
	"github.com/dbcls/backup-system/cli/internal/treetest"
)

func digestOf(content string) string {
	sum := sha256.Sum256([]byte(content))

	return hex.EncodeToString(sum[:])
}

func TestRun_FirstRun_StoresContentSnapshotManifestAndReadme(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "a.txt", "content of a", t0)
	e.write(t, "dir/100%.txt", "content of b", t0.Add(time.Second))
	if err := os.Mkdir(filepath.Join(e.src, "empty"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("a.txt", filepath.Join(e.src, "link")); err != nil {
		t.Fatal(err)
	}

	res := e.run(t)

	want := []string{
		"README.txt",
		"current/data/a.txt",
		"current/data/dir/100%25.txt",
		"manifest-sha256.txt",
		"snapshots/20261224T031500Z.jsonl.gz",
	}
	if got := e.names(t); !slices.Equal(got, want) {
		t.Fatalf("the destination has %q, want %q", got, want)
	}
	if got := e.content(t, "current/data/dir/100%25.txt"); got != "content of b" {
		t.Errorf("the stored file has %q", got)
	}
	wantManifest := digestOf("content of a") + "  current/data/a.txt\n" +
		digestOf("content of b") + "  current/data/dir/100%25.txt\n"
	if got := e.content(t, layout.ManifestName); got != wantManifest {
		t.Errorf("the manifest is %q, want %q", got, wantManifest)
	}
	readme := e.content(t, layout.ReadmeName)
	for _, text := range []string{"Example service", "0b6f1c5e-3d0a-4c58-9f0e-2a7d5c1e8b44", "Policy:      daily", "data  <-  " + e.src, "zuke 1.2.3 wrote"} {
		if !strings.Contains(readme, text) {
			t.Errorf("README.txt does not have %q", text)
		}
	}
	for obj, err := range e.dest.List(context.Background(), layout.CurrentDir) {
		if err != nil {
			t.Fatal(err)
		}
		if obj.Name == "current/data/a.txt" && !obj.MTime.Equal(t0) {
			t.Errorf("the stored file has the time %v, want the time of the source %v", obj.MTime, t0)
		}
	}
	if res.New != 2 || res.SentFiles != 2 || res.SentBytes != 24 || res.Files != 2 || res.Bytes != 24 || res.Partial() || res.AfterStoppedRun {
		t.Errorf("the result is %+v", res)
	}
	entries := e.entries(t, res.Time)
	if got := entries["data/dir/100%.txt"]; got.SHA256 != digestOf("content of b") || got.Size != 12 || !got.MTime.Equal(t0.Add(time.Second)) {
		t.Errorf("the entry of the file is %+v", got)
	}
	if got := entries["data/link"]; got.Type != snapshot.TypeSymlink || got.Target != "a.txt" {
		t.Errorf("the entry of the symbolic link is %+v", got)
	}
	for _, p := range []string{"data", "data/dir", "data/empty"} {
		if entries[p].Type != snapshot.TypeDir {
			t.Errorf("the snapshot has no directory %q", p)
		}
	}
}

func TestRun_NoChange_SendsNothing(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "a.txt", "content of a", t0)
	e.write(t, "dir/b.txt", "content of b", t0)
	first := e.run(t)

	res := e.run(t)

	if res.SentFiles != 0 || res.SentBytes != 0 || res.Unchanged != 2 || res.New+res.Changed+res.Removed != 0 || res.Files != 2 {
		t.Errorf("the result is %+v", res)
	}
	want := []string{
		"README.txt", "current/data/a.txt", "current/data/dir/b.txt", "manifest-sha256.txt",
		layout.SnapshotName(first.Time), layout.SnapshotName(res.Time),
	}
	if got := e.names(t); !slices.Equal(got, want) {
		t.Fatalf("the destination has %q, want %q", got, want)
	}
	if got := e.entries(t, res.Time)["data/a.txt"].SHA256; got != digestOf("content of a") {
		t.Errorf("the entry of an unchanged file has the digest %q", got)
	}
}

func TestRun_ChangedAndRemovedFiles_KeepsOldContentInHistory(t *testing.T) {
	t.Parallel()
	eachKind(t, testChangedAndRemovedFilesKeepsOldContentInHistory)
}

func testChangedAndRemovedFilesKeepsOldContentInHistory(t *testing.T, newEnv func(t *testing.T) *env) {
	e := newEnv(t)
	e.write(t, "changed.txt", "old content", t0)
	e.write(t, "same-size.txt", "aaaa", t0)
	e.write(t, "removed.txt", "removed content", t0)
	e.write(t, "kept.txt", "kept content", t0)
	first := e.run(t)
	e.write(t, "changed.txt", "new content!", t0.Add(time.Hour))
	// Only the time tells that this file changed.
	e.write(t, "same-size.txt", "bbbb", t0.Add(time.Hour))
	e.remove(t, "removed.txt")
	e.write(t, "new.txt", "new file", t0.Add(time.Hour))

	res := e.run(t)

	history := layout.HistoryDir + "/" + snapshot.FormatTime(res.Time) + "/data/"
	want := []string{
		"README.txt",
		"current/data/changed.txt", "current/data/kept.txt", "current/data/new.txt", "current/data/same-size.txt",
		history + "changed.txt", history + "removed.txt", history + "same-size.txt",
		"manifest-sha256.txt",
		layout.SnapshotName(first.Time), layout.SnapshotName(res.Time),
	}
	if got := e.names(t); !slices.Equal(got, want) {
		t.Fatalf("the destination has %q, want %q", got, want)
	}
	for name, content := range map[string]string{
		"current/data/changed.txt":   "new content!",
		"current/data/same-size.txt": "bbbb",
		history + "changed.txt":      "old content",
		history + "same-size.txt":    "aaaa",
		history + "removed.txt":      "removed content",
	} {
		if got := e.content(t, name); got != content {
			t.Errorf("%q has %q, want %q", name, got, content)
		}
	}
	if res.New != 1 || res.Changed != 2 || res.Removed != 1 || res.Unchanged != 1 || res.SentFiles != 3 || res.Files != 4 {
		t.Errorf("the result is %+v", res)
	}
	if _, ok := e.entries(t, res.Time)["data/removed.txt"]; ok {
		t.Error("the snapshot has the removed file")
	}
	if diff := treetest.Diff(treetest.Read(t, e.src), treetest.Read(t, e.restore(t, t.TempDir()+"/r", res.Time)), treetest.DiffOptions{}); len(diff) > 0 {
		t.Errorf("the restored newest snapshot differs from the source:\n%s", strings.Join(diff, "\n"))
	}
	old := treetest.Read(t, e.restore(t, t.TempDir()+"/r", first.Time))
	if old["changed.txt"].Content != "old content" || old["same-size.txt"].Content != "aaaa" || old["removed.txt"].Content != "removed content" {
		t.Errorf("the restored first snapshot has %q, %q, %q", old["changed.txt"].Content, old["same-size.txt"].Content, old["removed.txt"].Content)
	}
	if _, ok := old["new.txt"]; ok {
		t.Error("the restored first snapshot has a file of the second run")
	}
}

func TestRun_FileBecomesDirectoryAndDirectoryBecomesFile_StoresBothStates(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "p", "p is a file", t0)
	e.write(t, "p-x", "sorts between p and p/", t0)
	e.write(t, "q/child1", "child 1", t0)
	e.write(t, "q/sub/child2", "child 2", t0)
	first := e.run(t)
	before := treetest.Read(t, e.src)
	e.remove(t, "p")
	e.write(t, "p/child", "child of p", t0.Add(time.Hour))
	e.remove(t, "q")
	e.write(t, "q", "q is a file", t0.Add(time.Hour))

	res := e.run(t)

	if res.Partial() || res.Removed != 3 || res.New != 2 {
		t.Errorf("the result is %+v", res)
	}
	if got := e.content(t, "current/data/q"); got != "q is a file" {
		t.Errorf("current/data/q has %q", got)
	}
	if got := e.content(t, "current/data/p/child"); got != "child of p" {
		t.Errorf("current/data/p/child has %q", got)
	}
	if diff := treetest.Diff(treetest.Read(t, e.src), treetest.Read(t, e.restore(t, t.TempDir()+"/r", res.Time)), treetest.DiffOptions{}); len(diff) > 0 {
		t.Errorf("the restored newest snapshot differs from the source:\n%s", strings.Join(diff, "\n"))
	}
	if diff := treetest.Diff(before, treetest.Read(t, e.restore(t, t.TempDir()+"/r", first.Time)), treetest.DiffOptions{}); len(diff) > 0 {
		t.Errorf("the restored first snapshot differs from the first state:\n%s", strings.Join(diff, "\n"))
	}
}

func TestRun_RemovedFilesAtLimit_FailsOnlyAboveMaxRemoved(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	for _, name := range []string{"a", "b", "c", "d"} {
		e.write(t, name, "content of "+name, t0)
	}
	e.run(t)
	e.policy.MaxRemoved = 50
	e.remove(t, "a")
	e.remove(t, "b")
	e.remove(t, "c")
	before := e.listing(t)

	_, err := e.runWith(e.dest, nil)

	if err == nil || !strings.Contains(err.Error(), "max_removed") {
		t.Fatalf("Run with 3 of 4 files removed returned %v, want an error about max_removed", err)
	}
	if got := e.listing(t); got != before {
		t.Errorf("the failed run changed the destination:\n%s\nbefore:\n%s", got, before)
	}

	// Exactly the limit is not above the limit.
	e.write(t, "c", "content of c", t0)
	res, err := e.runWith(e.dest, nil)
	if err != nil {
		t.Fatalf("Run with 2 of 4 files removed returned an error: %v", err)
	}
	if res.Removed != 2 {
		t.Errorf("the result is %+v", res)
	}
}

func TestRun_EmptySource_FailsAndKeepsDestination(t *testing.T) {
	t.Parallel()
	e := newEnv(t)

	_, err := e.runWith(e.dest, nil)
	if err == nil || !strings.Contains(err.Error(), "nothing to copy") {
		t.Fatalf("the first run of an empty source returned %v, want an error", err)
	}
	if _, statErr := os.Lstat(e.root()); !errors.Is(statErr, os.ErrNotExist) {
		t.Errorf("the failed run created the directory of the policy: %v", statErr)
	}

	e.write(t, "a", "content", t0)
	e.write(t, "b", "content", t0)
	e.run(t)
	before := e.listing(t)
	// A source whose file system is not mounted is an empty directory.
	e.remove(t, "a")
	e.remove(t, "b")
	_, err = e.runWith(e.dest, nil)
	if err == nil || !strings.Contains(err.Error(), "nothing to copy") {
		t.Fatalf("the run of a source that became empty returned %v, want an error", err)
	}
	if got := e.listing(t); got != before {
		t.Errorf("the failed run changed the destination:\n%s\nbefore:\n%s", got, before)
	}
}

func TestRun_OneOfTwoSourcesIsEmpty_Fails(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "a", "content", t0)
	second := t.TempDir()
	e.policy.Sources = append(e.policy.Sources, e.policy.Sources[0])
	e.policy.Sources[1].Name = "second"
	e.policy.Sources[1].Path = second

	_, err := e.runWith(e.dest, nil)

	if err == nil || !strings.Contains(err.Error(), `"second"`) {
		t.Fatalf("Run returned %v, want an error that names the empty source", err)
	}
	if _, statErr := os.Lstat(e.root()); !errors.Is(statErr, os.ErrNotExist) {
		t.Errorf("the failed run created the directory of the policy: %v", statErr)
	}
}

func TestRun_StartTimeNotAfterNewestSnapshot_FailsAndKeepsDestination(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "a", "content", t0)
	first := e.run(t)
	before := e.listing(t)
	e.write(t, "a", "changed", t0.Add(time.Hour))

	for _, now := range []time.Time{first.Time, first.Time.Add(-time.Hour), first.Time.Add(999 * time.Millisecond)} {
		_, err := e.runWith(e.dest, func(o *backup.Options) { o.Now = now })
		if err == nil || !strings.Contains(err.Error(), "clock") {
			t.Errorf("Run at %v returned %v, want an error about the clock", now, err)
		}
	}
	if got := e.listing(t); got != before {
		t.Errorf("the failed runs changed the destination:\n%s\nbefore:\n%s", got, before)
	}
}

func TestRun_DryRun_ListsChangesAndKeepsDestination(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "changed", "old", t0)
	e.write(t, "removed", "removed", t0)
	e.write(t, "same", "same", t0)
	e.run(t)
	before := e.listing(t)
	e.write(t, "changed", "new content", t0.Add(time.Hour))
	e.remove(t, "removed")
	e.write(t, "nl\n", "new", t0)
	var list bytes.Buffer

	res, err := e.runWith(e.dest, func(o *backup.Options) {
		o.DryRun = true
		o.List = &list
	})
	if err != nil {
		t.Fatalf("the dry run returned an error: %v", err)
	}
	if got := e.listing(t); got != before {
		t.Errorf("the dry run changed the destination:\n%s\nbefore:\n%s", got, before)
	}
	if res.New != 1 || res.Changed != 1 || res.Removed != 1 || res.Unchanged != 1 || res.SentFiles != 0 {
		t.Errorf("the result is %+v", res)
	}
	want := "changed            11  data/changed\n" +
		"new                 3  data/nl%0A\n" +
		"removed                data/removed\n"
	if list.String() != want {
		t.Errorf("the list is %q, want %q", list.String(), want)
	}
}

func TestRun_ExcludeAdded_MovesExcludedFilesToHistory(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "keep/a", "a", t0)
	e.write(t, "tmp/b", "b", t0)
	e.run(t)
	matcher, err := exclude.NewMatcher([]string{"tmp/"})
	if err != nil {
		t.Fatal(err)
	}
	e.policy.Sources[0].Matcher = matcher

	res := e.run(t)

	if res.Removed != 1 || res.Files != 1 {
		t.Errorf("the result is %+v", res)
	}
	if got := e.content(t, layout.HistoryName(res.Time, "data/tmp/b")); got != "b" {
		t.Errorf("the history has %q for the excluded file", got)
	}
	if _, ok := e.entries(t, res.Time)["data/tmp"]; ok {
		t.Error("the snapshot has the excluded directory")
	}
}

func TestRun_UnreadableFile_KeepsOldContentAndMarksEntry(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "known", "old content", t0)
	e.write(t, "other", "other", t0)
	first := e.run(t)
	e.write(t, "known", "new content that zuke cannot read", t0.Add(time.Hour))
	e.write(t, "never-read", "secret", t0.Add(time.Hour))
	e.write(t, "other", "other changed", t0.Add(time.Hour))
	treetest.DropReadOverride(t)
	for _, name := range []string{"known", "never-read"} {
		if err := os.Chmod(filepath.Join(e.src, name), 0); err != nil {
			t.Fatal(err)
		}
	}

	res := e.run(t)

	if !res.Partial() || res.Unreadable != 2 || res.SentFiles != 1 || res.Files != 2 {
		t.Errorf("the result is %+v\nlog:\n%s", res, e.log.String())
	}
	if got := e.content(t, "current/data/known"); got != "old content" {
		t.Errorf("the destination has %q for the unreadable file, want the old content", got)
	}
	if got := e.content(t, "current/data/other"); got != "other changed" {
		t.Errorf("the run did not continue after the unreadable file: %q", got)
	}
	entries := e.entries(t, res.Time)
	known := entries["data/known"]
	if known.Problem != snapshot.ProblemUnreadable || known.SHA256 != digestOf("old content") || !known.MTime.Equal(t0) || known.Size != 11 {
		t.Errorf("the entry of the unreadable file is %+v, want the previous entry with the mark", known)
	}
	never := entries["data/never-read"]
	if never.Problem != snapshot.ProblemUnreadable || never.SHA256 != "" {
		t.Errorf("the entry of the file that zuke never read is %+v", never)
	}
	if slices.Contains(e.names(t), "current/data/never-read") {
		t.Error("the destination has a file for the unreadable new file")
	}
	if !strings.Contains(e.log.String(), "unreadable: data/known") {
		t.Errorf("the log does not name the unreadable file:\n%s", e.log.String())
	}
	// The first snapshot still has its content.
	old := treetest.Read(t, e.restore(t, t.TempDir()+"/r", first.Time))
	if old["known"].Content != "old content" || old["other"].Content != "other" {
		t.Errorf("the restored first snapshot has %q and %q", old["known"].Content, old["other"].Content)
	}

	// The next run sends the file when zuke can read it.
	for _, name := range []string{"known", "never-read"} {
		if err := os.Chmod(filepath.Join(e.src, name), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	next := e.run(t)
	if next.Partial() || next.SentFiles != 2 {
		t.Errorf("the result of the next run is %+v", next)
	}
	if got := e.content(t, layout.HistoryName(next.Time, "data/known")); got != "old content" {
		t.Errorf("the history has %q", got)
	}
}

func TestRun_UnreadableDirectory_KeepsFilesUnderItAndMarksEntries(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "closed/a", "a", t0)
	e.write(t, "closed/sub/b", "b", t0)
	e.write(t, "closed-x", "sorts between closed and closed/", t0)
	e.write(t, "open/c", "c", t0)
	e.run(t)
	e.remove(t, "open/c")
	e.write(t, "open/d", "d", t0)
	treetest.DropReadOverride(t)
	closed := filepath.Join(e.src, "closed")
	if err := os.Chmod(closed, 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(closed, 0o755) })

	res := e.run(t)

	if !res.Partial() || res.Unreadable != 1 || res.Removed != 1 || res.Files != 4 {
		t.Errorf("the result is %+v\nlog:\n%s", res, e.log.String())
	}
	for name, content := range map[string]string{"current/data/closed/a": "a", "current/data/closed/sub/b": "b"} {
		if got := e.content(t, name); got != content {
			t.Errorf("%q has %q", name, got)
		}
	}
	entries := e.entries(t, res.Time)
	for _, p := range []string{"data/closed", "data/closed/a", "data/closed/sub", "data/closed/sub/b"} {
		if entries[p].Problem != snapshot.ProblemUnreadable {
			t.Errorf("the entry %q is %+v, want the mark", p, entries[p])
		}
	}
	if got := entries["data/closed/sub/b"]; got.SHA256 != digestOf("b") {
		t.Errorf("the entry under the unreadable directory lost its digest: %+v", got)
	}
	if got := entries["data/closed-x"]; got.Problem != snapshot.ProblemNone {
		t.Errorf("a file next to the unreadable directory has the mark: %+v", got)
	}
	if strings.Contains(strings.Join(e.names(t), "\n"), "/data/closed/") && strings.Contains(strings.Join(e.names(t), "\n"), "history/"+snapshot.FormatTime(res.Time)+"/data/closed/") {
		t.Error("the run moved a file under the unreadable directory to the history")
	}
}

func TestRun_HardLinksUnderUnreadableDirectory_KeepsGroupsSeparate(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	link := func(from, to string) {
		t.Helper()
		if err := os.Link(filepath.Join(e.src, from), filepath.Join(e.src, to)); err != nil {
			t.Fatal(err)
		}
	}
	e.write(t, "closed/x", "closed content", t0)
	link("closed/x", "closed/y")
	e.write(t, "open/p", "old content", t0)
	link("open/p", "open/q")
	e.run(t)
	// The walk of the second run gives the new group the number that the
	// group under the unreadable directory has in the first snapshot.
	e.remove(t, "open/p")
	e.remove(t, "open/q")
	e.write(t, "open/r", "new content", t0.Add(time.Hour))
	link("open/r", "open/s")
	treetest.DropReadOverride(t)
	closed := filepath.Join(e.src, "closed")
	if err := os.Chmod(closed, 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(closed, 0o755) })

	res := e.run(t)

	entries := e.entries(t, res.Time)
	x, y, r, s := entries["data/closed/x"].Link, entries["data/closed/y"].Link, entries["data/open/r"].Link, entries["data/open/s"].Link
	if x == 0 || x != y || r == 0 || r != s || x == r {
		t.Fatalf("the hard link groups are closed/x=%d closed/y=%d open/r=%d open/s=%d, want two groups", x, y, r, s)
	}
	var log bytes.Buffer
	target := filepath.Join(t.TempDir(), "r")
	if _, err := restore.Run(context.Background(), restore.Options{Destination: e.dest, Target: target, Log: &log}); err != nil {
		t.Fatalf("restore returned an error: %v", err)
	}
	got := treetest.Read(t, filepath.Join(target, sourceName))
	if !slices.Equal(got["closed/x"].Links, []string{"closed/x", "closed/y"}) || !slices.Equal(got["open/r"].Links, []string{"open/r", "open/s"}) {
		t.Errorf("the restored hard links are %q and %q", got["closed/x"].Links, got["open/r"].Links)
	}
	if got["closed/y"].Content != "closed content" || got["open/s"].Content != "new content" {
		t.Errorf("the restored files have %q and %q", got["closed/y"].Content, got["open/s"].Content)
	}
}

func TestRun_PathBecomesSymbolicLinkAfterWalk_DoesNotStoreTheTargetOfTheLink(t *testing.T) {
	t.Parallel()
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "secret"), []byte("content outside the source"), 0o644); err != nil {
		t.Fatal(err)
	}
	tests := map[string]func(e *env) error{
		// A directory of the path becomes a link to a directory outside.
		"dir/secret": func(e *env) error {
			if err := os.Rename(filepath.Join(e.src, "dir"), filepath.Join(e.src, "dir-moved")); err != nil {
				return err
			}

			return os.Symlink(outside, filepath.Join(e.src, "dir"))
		},
		// The same with a relative link.
		"rel/secret": func(e *env) error {
			if err := os.Rename(filepath.Join(e.src, "rel"), filepath.Join(e.src, "rel-moved")); err != nil {
				return err
			}
			target, err := filepath.Rel(e.src, outside)
			if err != nil {
				return err
			}

			return os.Symlink(target, filepath.Join(e.src, "rel"))
		},
		// The file becomes a link to a file outside.
		"file": func(e *env) error {
			if err := os.Remove(filepath.Join(e.src, "file")); err != nil {
				return err
			}

			return os.Symlink(filepath.Join(outside, "secret"), filepath.Join(e.src, "file"))
		},
		// The file becomes a link to another file of the source.
		"inside": func(e *env) error {
			if err := os.Remove(filepath.Join(e.src, "inside")); err != nil {
				return err
			}

			return os.Symlink("0-first", filepath.Join(e.src, "inside"))
		},
	}
	for victim, replace := range tests {
		e := newEnv(t)
		e.write(t, "0-first", "the run sends this file first", t0)
		e.write(t, victim, "content at the time of the walk", t0)
		e.write(t, "z-last", "the run continues", t0)
		// The hook runs after the walk and before the run opens the victim.
		var hookErr error
		d := &hooked{Destination: e.dest, beforePut: func(name string) {
			if name == "current/data/0-first" {
				hookErr = replace(e)
			}
		}}

		res, err := e.runWith(d, nil)

		if err != nil || hookErr != nil {
			t.Fatalf("%s: Run returned %v, the replacement returned %v", victim, err, hookErr)
		}
		if res.Unreadable != 1 || !res.Partial() || res.Files != 2 {
			t.Errorf("%s: the result is %+v\nlog:\n%s", victim, res, e.log.String())
		}
		for _, name := range e.names(t) {
			if !strings.HasPrefix(name, "current/") {
				continue
			}
			if got := e.content(t, name); strings.Contains(got, "outside") || name == "current/data/"+victim {
				t.Errorf("%s: the destination has %q with %q", victim, name, got)
			}
		}
		if got := e.entries(t, res.Time)["data/"+victim]; got.Problem != snapshot.ProblemUnreadable || got.SHA256 != "" {
			t.Errorf("%s: the entry is %+v", victim, got)
		}
		if got := e.content(t, "current/data/z-last"); got != "the run continues" {
			t.Errorf("%s: the run did not continue: %q", victim, got)
		}
	}
}

func TestRun_FileChangesDuringFirstRead_ReadsAgain(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "log", "line 1\n", t0)
	path := filepath.Join(e.src, "log")
	puts := 0
	d := &hooked{Destination: e.dest, beforePut: func(name string) {
		if name != "current/data/log" {
			return
		}
		puts++
		if puts == 1 {
			e.write(t, "log", "line 1\nline 2\n", t0.Add(time.Minute))
		}
	}}

	res, err := e.runWith(d, nil)
	if err != nil {
		t.Fatalf("Run returned an error: %v", err)
	}
	if puts != 2 || res.Changing != 0 || res.SentFiles != 1 || res.Partial() {
		t.Errorf("the run put the file %d times; the result is %+v", puts, res)
	}
	want, _ := os.ReadFile(path)
	if got := e.content(t, "current/data/log"); got != string(want) {
		t.Errorf("the destination has %q, want the content after the change %q", got, want)
	}
	entry := e.entries(t, res.Time)["data/log"]
	if entry.Problem != snapshot.ProblemNone || entry.SHA256 != digestOf(string(want)) || entry.Size != int64(len(want)) || !entry.MTime.Equal(t0.Add(time.Minute)) {
		t.Errorf("the entry is %+v", entry)
	}
}

func TestRun_FileChangesDuringEachRead_StoresLastReadAndMarksEntry(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "log", "old", t0)
	e.write(t, "stable", "stable", t0)
	first := e.run(t)
	e.write(t, "log", "1", t0.Add(time.Minute))
	var read []string
	d := &hooked{Destination: e.dest, beforePut: func(name string) {
		if name != "current/data/log" {
			return
		}
		current, _ := os.ReadFile(filepath.Join(e.src, "log"))
		read = append(read, string(current))
		e.write(t, "log", string(current)+"+", t0.Add(time.Duration(len(read)+1)*time.Minute))
	}}

	res, err := e.runWith(d, nil)
	if err != nil {
		t.Fatalf("Run returned an error: %v", err)
	}
	if len(read) != 3 || res.Changing != 1 || res.Partial() {
		t.Fatalf("the run read the file %d times; the result is %+v", len(read), res)
	}
	last := read[2]
	if got := e.content(t, "current/data/log"); got != last {
		t.Errorf("the destination has %q, want the last read %q", got, last)
	}
	entry := e.entries(t, res.Time)["data/log"]
	if entry.Problem != snapshot.ProblemChanging || entry.SHA256 != digestOf(last) || entry.Size != int64(len(last)) {
		t.Errorf("the entry is %+v", entry)
	}
	// The history has the content of the first snapshot one time.
	if got := e.content(t, layout.HistoryName(res.Time, "data/log")); got != "old" {
		t.Errorf("the history has %q, want the content before the run", got)
	}
	old := treetest.Read(t, e.restore(t, t.TempDir()+"/r", first.Time))
	if old["log"].Content != "old" {
		t.Errorf("the restored first snapshot has %q", old["log"].Content)
	}

	// The next run reads a file with the mark again, also when the size and
	// the time are the same as in the snapshot.
	final := last
	e.write(t, "log", final, entry.MTime)
	next := e.run(t)
	if next.SentFiles != 1 || next.Changing != 0 {
		t.Errorf("the result of the next run is %+v", next)
	}
	if got := e.entries(t, next.Time)["data/log"]; got.Problem != snapshot.ProblemNone {
		t.Errorf("the entry of the next run is %+v", got)
	}
}

func TestRun_NameTooLongForDestination_MarksEntryAndContinues(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	// Each percent sign becomes three bytes, so the stored name is longer
	// than a directory of the host accepts.
	long := strings.Repeat("%", 100)
	e.write(t, long, "content", t0)
	e.write(t, "short", "short", t0)

	res := e.run(t)

	if !res.Partial() || res.NameTooLong != 1 || res.Files != 1 {
		t.Errorf("the result is %+v", res)
	}
	entry := e.entries(t, res.Time)["data/"+long]
	if entry.Problem != snapshot.ProblemNameTooLong || entry.SHA256 != "" || entry.Size != 7 {
		t.Errorf("the entry is %+v", entry)
	}
	if got := e.content(t, "current/data/short"); got != "short" {
		t.Errorf("the run did not store the other file: %q", got)
	}
	if got := e.content(t, layout.ManifestName); got != digestOf("short")+"  current/data/short\n" {
		t.Errorf("the manifest is %q", got)
	}

	next := e.run(t)
	if !next.Partial() || next.NameTooLong != 1 || next.Removed != 0 {
		t.Errorf("the result of the next run is %+v", next)
	}
}

func TestRun_DestinationMissesFile_ReportsAndStoresNewContent(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "changed", "old", t0)
	e.write(t, "removed", "old", t0)
	e.run(t)
	// Someone removed files at the destination.
	for _, name := range []string{"changed", "removed"} {
		if err := os.Remove(filepath.Join(e.root(), "current", "data", name)); err != nil {
			t.Fatal(err)
		}
	}
	e.write(t, "changed", "new", t0.Add(time.Hour))
	e.remove(t, "removed")
	e.write(t, "kept", "kept", t0)

	res := e.run(t)

	if !res.Partial() || res.MissingAtDestination != 2 {
		t.Errorf("the result is %+v", res)
	}
	if got := e.content(t, "current/data/changed"); got != "new" {
		t.Errorf("the destination has %q", got)
	}
	if !strings.Contains(e.log.String(), "missing at the destination: current/data/changed") {
		t.Errorf("the log does not name the missing file:\n%s", e.log.String())
	}
}

func TestRun_AfterStoppedRun_SendsOnlyMissingFilesAndKeepsOldSnapshot(t *testing.T) {
	t.Parallel()
	eachKind(t, testAfterStoppedRunSendsOnlyMissingFiles)
}

func testAfterStoppedRunSendsOnlyMissingFiles(t *testing.T, newEnv func(t *testing.T) *env) {
	names := []string{"a", "b", "c", "d", "e", "f"}
	// A budget of 0 stops before the run changes the destination. A budget
	// of 2 stops after in-progress and README.txt.
	for budget := 0; budget <= 14; budget++ {
		e := newEnv(t)
		for _, name := range names {
			e.write(t, name, "old "+name, t0)
		}
		e.write(t, "removed", "removed", t0)
		first := e.run(t)
		firstState := treetest.Read(t, e.src)
		for _, name := range names[:4] {
			e.write(t, name, "new content of "+name, t0.Add(time.Hour))
		}
		e.write(t, "added", "added", t0.Add(time.Hour))
		e.remove(t, "removed")

		_, err := e.runWith(&stopping{inner: e.dest, budget: budget, partial: budget%2 == 1}, nil)

		if !errors.Is(err, errStopped) {
			// The whole run needs fewer calls than the budget.
			if err != nil {
				t.Fatalf("budget %d: Run returned %v", budget, err)
			}

			continue
		}
		stoppedNames := e.names(t)
		if budget >= 1 && !slices.Contains(stoppedNames, layout.InProgressName) {
			t.Errorf("budget %d: the stopped run left no in-progress file", budget)
		}
		if got := len(mustSnapshots(t, e)); got != 1 {
			t.Errorf("budget %d: Run returned an error, but the destination has %d snapshots", budget, got)
		}
		if diff := treetest.Diff(firstState, treetest.Read(t, e.restore(t, t.TempDir()+"/r", first.Time)), treetest.DiffOptions{}); len(diff) > 0 {
			t.Fatalf("budget %d: the first snapshot differs after the stopped run:\n%s", budget, strings.Join(diff, "\n"))
		}
		// already counts the changed and new files that the stopped run sent.
		already := 0
		for _, name := range append(slices.Clone(names[:4]), "added") {
			want, _ := os.ReadFile(filepath.Join(e.src, name))
			if slices.Contains(stoppedNames, "current/data/"+name) && e.content(t, "current/data/"+name) == string(want) {
				already++
			}
		}

		res := e.run(t)

		if res.AfterStoppedRun != (budget >= 1) {
			t.Errorf("budget %d: AfterStoppedRun = %v", budget, res.AfterStoppedRun)
		}
		if res.SentFiles != int64(5-already) {
			t.Errorf("budget %d: the run sent %d files, want %d, because the stopped run sent %d of 5", budget, res.SentFiles, 5-already, already)
		}
		if res.Partial() || slices.Contains(e.names(t), layout.InProgressName) {
			t.Errorf("budget %d: the result is %+v, names %q", budget, res, e.names(t))
		}
		if diff := treetest.Diff(treetest.Read(t, e.src), treetest.Read(t, e.restore(t, t.TempDir()+"/r", res.Time)), treetest.DiffOptions{}); len(diff) > 0 {
			t.Fatalf("budget %d: the newest snapshot differs from the source:\n%s", budget, strings.Join(diff, "\n"))
		}
		if diff := treetest.Diff(firstState, treetest.Read(t, e.restore(t, t.TempDir()+"/r", first.Time)), treetest.DiffOptions{}); len(diff) > 0 {
			t.Fatalf("budget %d: the first snapshot differs after the next run:\n%s", budget, strings.Join(diff, "\n"))
		}
		entries := e.entries(t, res.Time)
		for _, name := range names[:4] {
			if got := entries["data/"+name]; got.SHA256 != digestOf("new content of "+name) || got.Problem != snapshot.ProblemNone {
				t.Errorf("budget %d: the entry of %q is %+v", budget, name, got)
			}
		}
	}
}

func mustSnapshots(t *testing.T, e *env) []time.Time {
	t.Helper()
	times, err := layout.Snapshots(context.Background(), e.dest)
	if err != nil {
		t.Fatalf("Snapshots returned an error: %v", err)
	}

	return times
}

func TestRun_StoppedFirstRun_NextRunSendsTheRest(t *testing.T) {
	t.Parallel()
	eachKind(t, testStoppedFirstRunNextRunSendsTheRest)
}

func testStoppedFirstRunNextRunSendsTheRest(t *testing.T, newEnv func(t *testing.T) *env) {
	e := newEnv(t)
	for _, name := range []string{"a", "b", "c", "d"} {
		e.write(t, name, "content of "+name, t0)
	}
	// The budget covers in-progress, README.txt, and two files.
	_, err := e.runWith(&stopping{inner: e.dest, budget: 4}, nil)
	if !errors.Is(err, errStopped) {
		t.Fatalf("the stopped run returned %v", err)
	}
	if got := mustSnapshots(t, e); len(got) != 0 {
		t.Fatalf("the stopped run left the snapshots %v", got)
	}

	res := e.run(t)

	if !res.AfterStoppedRun || res.SentFiles != 2 || res.Unchanged != 2 || res.Files != 4 {
		t.Errorf("the result is %+v", res)
	}
	if diff := treetest.Diff(treetest.Read(t, e.src), treetest.Read(t, e.restore(t, t.TempDir()+"/r", res.Time)), treetest.DiffOptions{}); len(diff) > 0 {
		t.Fatalf("the snapshot differs from the source:\n%s", strings.Join(diff, "\n"))
	}
}

func TestRun_StoppedRunAddedFilesThatAreGoneNow_CountsRemovedAgainstTheDestination(t *testing.T) {
	t.Parallel()
	eachKind(t, testStoppedRunAddedFilesThatAreGoneNow)
}

func testStoppedRunAddedFilesThatAreGoneNow(t *testing.T, newEnv func(t *testing.T) *env) {
	e := newEnv(t)
	e.write(t, "kept", "kept", t0)
	first := e.run(t)
	firstState := treetest.Read(t, e.src)
	for _, name := range []string{"n1", "n2", "n3", "n4"} {
		e.write(t, name, "new "+name, t0)
	}
	// The budget covers in-progress, README.txt, and three of the new files.
	if _, err := e.runWith(&stopping{inner: e.dest, budget: 5}, nil); !errors.Is(err, errStopped) {
		t.Fatalf("the stopped run returned %v", err)
	}
	for _, name := range []string{"n1", "n2", "n3", "n4"} {
		e.remove(t, name)
	}

	// The destination has 4 files, and 3 of them are not in the source.
	// The previous snapshot has 1 file.
	e.policy.MaxRemoved = 74
	if _, err := e.runWith(e.dest, nil); err == nil || !strings.Contains(err.Error(), "3 of the 4 files") {
		t.Fatalf("Run with max_removed 74%% returned %v, want an error about 3 of the 4 files", err)
	}
	e.policy.MaxRemoved = 75
	res := e.run(t)

	if res.Removed != 3 || res.Partial() || res.Files != 1 {
		t.Errorf("the result is %+v", res)
	}
	for _, name := range []string{"n1", "n2", "n3"} {
		if got := e.content(t, layout.HistoryName(res.Time, "data/"+name)); got != "new "+name {
			t.Errorf("the history has %q for %s", got, name)
		}
	}
	if diff := treetest.Diff(firstState, treetest.Read(t, e.restore(t, t.TempDir()+"/r", first.Time)), treetest.DiffOptions{}); len(diff) > 0 {
		t.Errorf("the first snapshot differs:\n%s", strings.Join(diff, "\n"))
	}
}

func TestRun_KeepSnapshots_RemovesOldSnapshotsAndTheirHistory(t *testing.T) {
	t.Parallel()
	eachKind(t, testKeepSnapshotsRemovesOldSnapshotsAndTheirHistory)
}

func testKeepSnapshotsRemovesOldSnapshotsAndTheirHistory(t *testing.T, newEnv func(t *testing.T) *env) {
	e := newEnv(t)
	e.policy.KeepSnapshots = 2
	e.policy.Every = time.Minute
	var times []time.Time
	states := map[time.Time]treetest.Tree{}
	for i := range 4 {
		e.write(t, "a", strings.Repeat("x", i+1), t0.Add(time.Duration(i)*time.Hour))
		res := e.run(t)
		times = append(times, res.Time)
		states[res.Time] = treetest.Read(t, e.src)
		if i >= 2 && !slices.Equal(res.RemovedSnapshots, []time.Time{times[i-2]}) {
			t.Errorf("run %d removed the snapshots %v, want %v", i, res.RemovedSnapshots, times[i-2])
		}
	}

	if got := mustSnapshots(t, e); !slices.Equal(got, times[2:]) {
		t.Fatalf("the destination has the snapshots %v, want %v", got, times[2:])
	}
	// The history of a run has the content that only older snapshots need.
	want := []string{
		"README.txt", "current/data/a",
		layout.HistoryName(times[3], "data/a"),
		"manifest-sha256.txt",
		layout.SnapshotName(times[2]), layout.SnapshotName(times[3]),
	}
	if got := e.names(t); !slices.Equal(got, want) {
		t.Fatalf("the destination has %q, want %q", got, want)
	}
	for _, at := range times[2:] {
		if diff := treetest.Diff(states[at], treetest.Read(t, e.restore(t, t.TempDir()+"/r", at)), treetest.DiffOptions{}); len(diff) > 0 {
			t.Errorf("the snapshot %v differs:\n%s", at, strings.Join(diff, "\n"))
		}
	}
}

func TestPrune_ExtraRuns_KeepsSnapshotsInsideThePeriod(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	offsets := []time.Duration{-72 * time.Hour, -48 * time.Hour, -47 * time.Hour, -24 * time.Hour, -12 * time.Hour, 0}
	put := func(name string) {
		if err := e.dest.Put(ctx, name, strings.NewReader("x"), destination.PutOptions{}); err != nil {
			t.Fatal(err)
		}
	}
	for _, off := range offsets {
		put(layout.SnapshotName(now.Add(off)))
		put(layout.HistoryName(now.Add(off), "data/a"))
	}
	// A run that stored no snapshot has a history too.
	put(layout.HistoryName(now.Add(-47*time.Hour-30*time.Minute), "data/b"))
	put(layout.HistoryName(now.Add(-30*time.Hour), "data/b"))

	// The policy keeps 2 snapshots of 1 day each: the period is 48 hours.
	pruned, err := backup.Prune(ctx, e.dest, now, 24*time.Hour, 2)
	if err != nil {
		t.Fatalf("Prune returned an error: %v", err)
	}
	wantRemoved := []time.Time{now.Add(-72 * time.Hour), now.Add(-48 * time.Hour)}
	if !slices.Equal(pruned.Removed, wantRemoved) {
		t.Errorf("Prune removed %v, want %v", pruned.Removed, wantRemoved)
	}
	wantKept := []time.Time{now.Add(-47 * time.Hour), now.Add(-24 * time.Hour), now.Add(-12 * time.Hour), now}
	if !slices.Equal(pruned.Kept, wantKept) {
		t.Errorf("Prune kept %v, want %v", pruned.Kept, wantKept)
	}
	// Each file of the history has one byte.
	if pruned.HistoryFiles != 4 || pruned.HistoryBytes != 4 {
		t.Errorf("Prune counted %d files and %d bytes in the history, want 4 and 4", pruned.HistoryFiles, pruned.HistoryBytes)
	}
	var want []string
	for _, off := range []time.Duration{-30 * time.Hour, -24 * time.Hour, -12 * time.Hour, 0} {
		name := "data/a"
		if off == -30*time.Hour {
			name = "data/b"
		}
		want = append(want, layout.HistoryName(now.Add(off), name))
	}
	for _, off := range offsets[2:] {
		want = append(want, layout.SnapshotName(now.Add(off)))
	}
	slices.Sort(want)
	if got := e.names(t); !slices.Equal(got, want) {
		t.Fatalf("the destination has %q, want %q", got, want)
	}

	// A second call removes nothing.
	again, err := backup.Prune(ctx, e.dest, now, 24*time.Hour, 2)
	if err != nil || len(again.Removed) != 0 {
		t.Errorf("the second Prune returned %v, %v", again.Removed, err)
	}
	if !slices.Equal(again.Kept, wantKept) || again.HistoryFiles != 4 || again.HistoryBytes != 4 {
		t.Errorf("the second Prune reported %+v", again)
	}
	if got := e.names(t); !slices.Equal(got, want) {
		t.Fatalf("the second Prune changed the destination to %q", got)
	}
}

func TestPrune_NoSnapshots_RemovesNothing(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	ctx := context.Background()
	name := layout.HistoryName(time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC), "data/a")
	if err := e.dest.Put(ctx, name, strings.NewReader("x"), destination.PutOptions{}); err != nil {
		t.Fatal(err)
	}

	pruned, err := backup.Prune(ctx, e.dest, time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC), time.Hour, 1)

	if err != nil || len(pruned.Removed) != 0 || len(pruned.Kept) != 0 {
		t.Fatalf("Prune returned %+v, %v", pruned, err)
	}
	if got := e.names(t); !slices.Equal(got, []string{name}) {
		t.Fatalf("Prune changed the destination to %q", got)
	}
}

func TestRun_FailureAfterSnapshot_StoresSnapshotAndReportsPartial(t *testing.T) {
	t.Parallel()
	// The second run makes these changing calls: in-progress, README.txt,
	// the copy to the history, the file, the snapshot, the manifest, the
	// removal of in-progress, and the removal of the old snapshot.
	for budget, step := range map[int]string{5: "the manifest", 6: "the removal of in-progress", 7: "the removal of the old snapshot"} {
		e := newEnv(t)
		e.policy.KeepSnapshots = 1
		e.policy.Every = time.Minute
		e.write(t, "a", "1", t0)
		first := e.run(t)
		e.write(t, "a", "22", t0.Add(time.Hour))

		res, err := e.runWith(&stopping{inner: e.dest, budget: budget}, nil)
		if err != nil {
			t.Fatalf("%s fails: Run returned an error: %v", step, err)
		}
		if !res.Partial() || !errors.Is(res.FinishErr, errStopped) {
			t.Errorf("%s fails: the result is %+v", step, res)
		}
		if got := mustSnapshots(t, e); !slices.Equal(got, []time.Time{first.Time, res.Time}) {
			t.Errorf("%s fails: the destination has the snapshots %v", step, got)
		}
		if diff := treetest.Diff(treetest.Read(t, e.src), treetest.Read(t, e.restore(t, t.TempDir()+"/r", res.Time)), treetest.DiffOptions{}); len(diff) > 0 {
			t.Errorf("%s fails: the snapshot differs from the source:\n%s", step, strings.Join(diff, "\n"))
		}

		// The next run completes the work.
		next := e.run(t)
		if next.Partial() || next.SentFiles != 0 || next.AfterStoppedRun != (budget < 7) {
			t.Errorf("%s fails: the result of the next run is %+v", step, next)
		}
		if got := mustSnapshots(t, e); !slices.Equal(got, []time.Time{next.Time}) {
			t.Errorf("%s fails: the destination has the snapshots %v after the next run", step, got)
		}
		if got := e.content(t, layout.ManifestName); got != digestOf("22")+"  current/data/a\n" {
			t.Errorf("%s fails: the manifest is %q after the next run", step, got)
		}
		if slices.Contains(e.names(t), layout.InProgressName) {
			t.Errorf("%s fails: the next run left the in-progress file", step)
		}
	}
}

func TestRun_CanceledContext_ReturnsContextError(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "a", "content", t0)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	_, err := backup.Run(ctx, e.options(e.dest))

	if !errors.Is(err, context.Canceled) {
		t.Fatalf("Run returned %v, want context.Canceled", err)
	}
}

func TestRun_SourceIsSymbolicLink_CopiesTheDirectoryOfTheLink(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "2026-12-24/dump", "dump of the day", t0)
	link := filepath.Join(filepath.Dir(e.src), "latest")
	if err := os.Symlink(filepath.Join(e.src, "2026-12-24"), link); err != nil {
		t.Fatal(err)
	}
	e.policy.Sources[0].Path = link

	res := e.run(t)

	if got := e.content(t, "current/data/dump"); got != "dump of the day" {
		t.Errorf("the destination has %q", got)
	}
	if res.Files != 1 {
		t.Errorf("the result is %+v", res)
	}
	if !strings.Contains(e.content(t, layout.ReadmeName), "data  <-  "+link) {
		t.Error("README.txt does not show the path of the configuration file")
	}
}

func TestRun_ChangedAndRemovedFiles_CountsTheHistoryAndTheSnapshots(t *testing.T) {
	t.Parallel()
	eachKind(t, func(t *testing.T, newEnv func(t *testing.T) *env) {
		e := newEnv(t)
		e.policy.KeepSnapshots = 2
		e.policy.Every = time.Second
		e.write(t, "changed", "333", t0)
		e.write(t, "removed", "55555", t0)
		e.write(t, "kept", "7777777", t0)

		first := e.run(t)
		if first.HistoryAddedFiles != 0 || first.HistoryAddedBytes != 0 || first.HistoryFiles != 0 || first.HistoryBytes != 0 {
			t.Errorf("the first run counts a history: %+v", first)
		}
		if !slices.Equal(first.Snapshots, []time.Time{first.Time}) {
			t.Errorf("the first run has the snapshots %v", first.Snapshots)
		}

		e.write(t, "changed", "a longer content", t0.Add(time.Hour))
		e.remove(t, "removed")
		second := e.run(t)
		if second.HistoryAddedFiles != 2 || second.HistoryAddedBytes != 8 {
			t.Errorf("the second run kept %d files and %d bytes in the history, want 2 and 8", second.HistoryAddedFiles, second.HistoryAddedBytes)
		}
		if second.HistoryFiles != 2 || second.HistoryBytes != 8 {
			t.Errorf("the second run counts %d files and %d bytes in the history, want 2 and 8", second.HistoryFiles, second.HistoryBytes)
		}
		if !slices.Equal(second.Snapshots, []time.Time{first.Time, second.Time}) {
			t.Errorf("the second run has the snapshots %v", second.Snapshots)
		}
		e.checkCounts(t, second)

		// The third run removes the first snapshot and the history that only
		// the first snapshot needs.
		e.write(t, "kept", "x", t0.Add(2*time.Hour))
		third := e.run(t)
		if third.HistoryAddedFiles != 1 || third.HistoryAddedBytes != 7 {
			t.Errorf("the third run kept %d files and %d bytes in the history, want 1 and 7", third.HistoryAddedFiles, third.HistoryAddedBytes)
		}
		if third.HistoryFiles != 1 || third.HistoryBytes != 7 {
			t.Errorf("the third run counts %d files and %d bytes in the history, want 1 and 7", third.HistoryFiles, third.HistoryBytes)
		}
		if !slices.Equal(third.Snapshots, []time.Time{second.Time, third.Time}) {
			t.Errorf("the third run has the snapshots %v", third.Snapshots)
		}
		e.checkCounts(t, third)
	})
}

func TestRun_AfterStoppedRun_CountsTheSizeThatTheDestinationHas(t *testing.T) {
	t.Parallel()
	eachKind(t, func(t *testing.T, newEnv func(t *testing.T) *env) {
		e := newEnv(t)
		e.write(t, "a", "333", t0)
		e.write(t, "z", "1", t0)
		e.run(t)

		// The run that stops replaces "a" with 10 bytes and then stops, so
		// the previous snapshot does not describe the file at the
		// destination.
		e.write(t, "a", "0123456789", t0.Add(time.Hour))
		e.write(t, "z", "22", t0.Add(time.Hour))
		// The calls of the run are: in-progress, README.txt, the copy of "a"
		// to the history, and the new content of "a".
		if _, err := e.runWith(&stopping{inner: e.dest, budget: 4}, nil); !errors.Is(err, errStopped) {
			t.Fatalf("the run returned %v, want the error of the stopped destination", err)
		}

		e.write(t, "a", "a third content of 29 bytes!!", t0.Add(2*time.Hour))
		res := e.run(t)

		if !res.AfterStoppedRun {
			t.Fatal("the run did not find the run that stopped")
		}
		// The run keeps the 10 bytes of "a" and the 1 byte of "z".
		if res.HistoryAddedFiles != 2 || res.HistoryAddedBytes != 11 {
			t.Errorf("the run kept %d files and %d bytes in the history, want 2 and 11\nlog:\n%s",
				res.HistoryAddedFiles, res.HistoryAddedBytes, e.log.String())
		}
		// The history also has the 3 bytes that the stopped run kept.
		if res.HistoryFiles != 3 || res.HistoryBytes != 14 {
			t.Errorf("the run counts %d files and %d bytes in the history, want 3 and 14", res.HistoryFiles, res.HistoryBytes)
		}
		e.checkCounts(t, res)
	})
}
