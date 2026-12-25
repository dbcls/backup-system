package source_test

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"golang.org/x/sys/unix"
	"pgregory.net/rapid"

	"github.com/dbcls/backup-system/cli/internal/exclude"
	"github.com/dbcls/backup-system/cli/internal/snapshot"
	"github.com/dbcls/backup-system/cli/internal/source"
	"github.com/dbcls/backup-system/cli/internal/storedname"
)

type result struct {
	entry   *snapshot.Entry
	readErr error
}

func walk(t interface {
	Helper()
	Fatalf(string, ...any)
}, sources ...source.Source,
) []result {
	t.Helper()
	var out []result
	err := source.Walk(context.Background(), sources, func(e *snapshot.Entry, readErr error) error {
		out = append(out, result{entry: e, readErr: readErr})

		return nil
	})
	if err != nil {
		t.Fatalf("Walk returned an error: %v", err)
	}

	return out
}

func paths(results []result) []string {
	out := make([]string, 0, len(results))
	for _, r := range results {
		out = append(out, r.entry.Path)
	}

	return out
}

func find(t *testing.T, results []result, path string) result {
	t.Helper()
	for _, r := range results {
		if r.entry.Path == path {
			return r
		}
	}
	t.Fatalf("Walk did not report %q; it reported %q", path, paths(results))

	return result{}
}

func mkdir(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(path, 0o755); err != nil {
		t.Fatal(err)
	}
}

func write(t *testing.T, path, content string) {
	t.Helper()
	mkdir(t, filepath.Dir(path))
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestWalk_Tree_ReportsEveryTypeWithAttributes(t *testing.T) {
	t.Parallel()
	root := filepath.Join(t.TempDir(), "data")
	write(t, filepath.Join(root, "db", "a.dump"), "0123456789")
	mkdir(t, filepath.Join(root, "empty"))
	if err := os.Symlink("db/a.dump", filepath.Join(root, "link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/does/not/exist", filepath.Join(root, "dangling")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("db", filepath.Join(root, "link-to-dir")); err != nil {
		t.Fatal(err)
	}
	if err := unix.Mkfifo(filepath.Join(root, "fifo"), 0o600); err != nil {
		t.Fatal(err)
	}
	// The path of a socket has a short limit, so the test uses a relative path.
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: filepath.Join(root, "s"), Net: "unix"})
	if err != nil {
		t.Skipf("the test cannot create a socket: %v", err)
	}
	defer func() { _ = listener.Close() }()
	mtime := time.Date(2026, 12, 24, 3, 10, 21, 123456789, time.UTC)
	if err := os.Chtimes(filepath.Join(root, "db", "a.dump"), mtime, mtime); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Join(root, "db", "a.dump"), 0o640); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Join(root, "empty"), 0o2750|os.ModeSetgid|os.ModeSticky); err != nil {
		t.Fatal(err)
	}

	results := walk(t, source.Source{Name: "dump", Path: root})
	want := []string{"dump", "dump/dangling", "dump/db", "dump/db/a.dump", "dump/empty", "dump/fifo", "dump/link", "dump/link-to-dir", "dump/s"}
	if got := paths(results); !slices.Equal(got, want) {
		t.Fatalf("Walk reported %q, want %q", got, want)
	}
	for _, r := range results {
		if r.readErr != nil || r.entry.Problem != "" {
			t.Errorf("%q has the problem %q and the error %v", r.entry.Path, r.entry.Problem, r.readErr)
		}
		if r.entry.UID != uint32(os.Getuid()) || r.entry.GID != uint32(os.Getgid()) {
			t.Errorf("%q has the owner %d:%d, want %d:%d", r.entry.Path, r.entry.UID, r.entry.GID, os.Getuid(), os.Getgid())
		}
		if r.entry.SHA256 != "" {
			t.Errorf("%q has a digest, but Walk does not read the content", r.entry.Path)
		}
		if r.entry.MTime.Location() != time.UTC {
			t.Errorf("%q has an mtime that is not UTC", r.entry.Path)
		}
	}

	file := find(t, results, "dump/db/a.dump").entry
	if file.Type != snapshot.TypeFile || file.Size != 10 || file.Mode != 0o640 || !file.MTime.Equal(mtime) || file.Link != 0 {
		t.Errorf("the file entry is %+v", file)
	}
	if e := find(t, results, "dump").entry; e.Type != snapshot.TypeDir || e.Size != 0 {
		t.Errorf("the entry of the source directory is %+v", e)
	}
	if e := find(t, results, "dump/empty").entry; e.Type != snapshot.TypeDir || e.Mode != 0o3750 {
		t.Errorf("the entry of the empty directory is %+v, want the mode 3750", e)
	}
	if e := find(t, results, "dump/link").entry; e.Type != snapshot.TypeSymlink || e.Target != "db/a.dump" || e.Size != 0 {
		t.Errorf("the entry of the symbolic link is %+v", e)
	}
	if e := find(t, results, "dump/dangling").entry; e.Type != snapshot.TypeSymlink || e.Target != "/does/not/exist" {
		t.Errorf("the entry of the dangling symbolic link is %+v", e)
	}
	if e := find(t, results, "dump/link-to-dir").entry; e.Type != snapshot.TypeSymlink || e.Target != "db" {
		t.Errorf("the entry of the symbolic link to a directory is %+v", e)
	}
	if e := find(t, results, "dump/fifo").entry; e.Type != snapshot.TypeFIFO || e.Mode != 0o600 {
		t.Errorf("the entry of the FIFO is %+v", e)
	}
	if e := find(t, results, "dump/s").entry; e.Type != snapshot.TypeSocket {
		t.Errorf("the entry of the socket is %+v", e)
	}
}

func TestWalk_UnusualNames_ReportsOriginalNamesInStoredOrder(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	names := []string{
		"a b", " leading", "trailing ", "100%.txt", "a%0A", "a\nb", "a\rb", "a\tb", `back\slash`, "\xff\xfe", "caf\xe9",
		"報告書.pdf", "🍣", "-rf", "...", "~", `a'b"c`, "a*b?c[d]", "a(", "a.b", "a0", "\x01", "\x7f",
		strings.Repeat("n", 255),
	}
	for _, name := range names {
		write(t, filepath.Join(root, name), name)
	}
	write(t, filepath.Join(root, "dir\n%", "in\xffside"), "x")
	write(t, filepath.Join(root, "a", "x"), "x")

	results := walk(t, source.Source{Name: "src", Path: root})
	want := []string{"src", "src/a", "src/a/x", "src/dir\n%", "src/dir\n%/in\xffside"}
	for _, name := range names {
		want = append(want, "src/"+name)
	}
	slices.SortFunc(want, snapshot.ComparePaths)
	got := paths(results)
	if !slices.Equal(got, want) {
		t.Fatalf("Walk reported\n%q\nwant\n%q", got, want)
	}
	stored := make([]string, 0, len(results))
	for _, r := range results {
		stored = append(stored, r.entry.StoredPath())
	}
	if !slices.IsSorted(stored) {
		t.Fatalf("the stored paths are not in byte order: %q", stored)
	}
	// The order is the order of the stored names: "a(" is before "a\n" as
	// bytes, but the stored name "a%0A" is before "a(".
	if i, j := slices.Index(got, "src/a\nb"), slices.Index(got, "src/a("); i > j {
		t.Errorf("%q is at %d and %q is at %d, want the order of the stored names", "src/a\nb", i, "src/a(", j)
	}
	// A snapshot file can hold all of the names.
	var buf bytes.Buffer
	w, err := snapshot.NewWriter(&buf, snapshot.Header{
		Time: time.Now(), Service: snapshot.Service{ID: "id"}, Policy: "p",
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range results {
		if err := w.Write(r.entry); err != nil {
			t.Fatalf("the snapshot writer refused %q: %v", r.entry.Path, err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	rd, err := snapshot.NewReader(&buf)
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range results {
		back, err := rd.Next()
		if err != nil {
			t.Fatalf("the snapshot reader returned an error at %q: %v", r.entry.Path, err)
		}
		if back.Path != r.entry.Path || back.Size != r.entry.Size || !back.MTime.Equal(r.entry.MTime) {
			t.Fatalf("the snapshot reader returned %+v, want %+v", back, r.entry)
		}
	}
	if _, err := rd.Next(); !errors.Is(err, io.EOF) {
		t.Fatalf("the snapshot reader returned %v after the last entry, want io.EOF", err)
	}
}

func TestWalk_SeveralSources_ReportsInStoredOrderAcrossSources(t *testing.T) {
	t.Parallel()
	base := t.TempDir()
	for _, name := range []string{"a", "a.b", "a-c", "b"} {
		write(t, filepath.Join(base, name, "file"), name)
	}
	// The order of the arguments is not the order of the report.
	results := walk(t,
		source.Source{Name: "b", Path: filepath.Join(base, "b")},
		source.Source{Name: "a.b", Path: filepath.Join(base, "a.b")},
		source.Source{Name: "a", Path: filepath.Join(base, "a")},
		source.Source{Name: "a-c", Path: filepath.Join(base, "a-c")},
	)
	want := []string{"a", "a-c", "a-c/file", "a.b", "a.b/file", "a/file", "b", "b/file"}
	if got := paths(results); !slices.Equal(got, want) {
		t.Fatalf("Walk reported %q, want %q", got, want)
	}
}

func TestWalk_SourceIsSymbolicLink_WalksTargetDirectory(t *testing.T) {
	t.Parallel()
	base := t.TempDir()
	write(t, filepath.Join(base, "2026-12-24", "a"), "a")
	if err := os.Chmod(filepath.Join(base, "2026-12-24"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("2026-12-24", filepath.Join(base, "latest")); err != nil {
		t.Fatal(err)
	}
	results := walk(t, source.Source{Name: "backup", Path: filepath.Join(base, "latest")})
	if got := paths(results); !slices.Equal(got, []string{"backup", "backup/a"}) {
		t.Fatalf("Walk reported %q", got)
	}
	if e := find(t, results, "backup").entry; e.Type != snapshot.TypeDir || e.Mode != 0o750 {
		t.Fatalf("the entry of the source is %+v, want the directory that the link points to", e)
	}
}

func TestResolve_Sources_ReturnsDirectoriesAfterSymbolicLinks(t *testing.T) {
	t.Parallel()
	base := t.TempDir()
	dir, err := filepath.EvalSymlinks(base)
	if err != nil {
		t.Fatal(err)
	}
	mkdir(t, filepath.Join(dir, "2026-12-24"))
	if err := os.Symlink("2026-12-24", filepath.Join(dir, "latest")); err != nil {
		t.Fatal(err)
	}
	matcher, err := exclude.NewMatcher([]string{"tmp/"})
	if err != nil {
		t.Fatal(err)
	}
	sources := []source.Source{
		{Name: "a", Path: filepath.Join(dir, "latest"), Exclude: matcher},
		{Name: "b", Path: filepath.Join(dir, "2026-12-24")},
	}

	got, err := source.Resolve(sources)
	if err != nil {
		t.Fatalf("Resolve returned an error: %v", err)
	}
	want := filepath.Join(dir, "2026-12-24")
	if len(got) != 2 || got[0].Path != want || got[1].Path != want || got[0].Name != "a" || got[0].Exclude != matcher {
		t.Errorf("Resolve returned %+v, want both paths as %q", got, want)
	}
	if sources[0].Path != filepath.Join(dir, "latest") {
		t.Error("Resolve changed its argument")
	}
	// The result does not follow a later change of the link.
	mkdir(t, filepath.Join(dir, "2026-12-25"))
	if err := os.Remove(filepath.Join(dir, "latest")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("2026-12-25", filepath.Join(dir, "latest")); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(want, "file"), "content")
	if walked := paths(walk(t, got[0])); !slices.Equal(walked, []string{"a", "a/file"}) {
		t.Errorf("Walk of the resolved source reported %q", walked)
	}

	if _, err := source.Resolve([]source.Source{{Name: "missing", Path: filepath.Join(dir, "missing")}}); err == nil || !strings.Contains(err.Error(), `"missing"`) {
		t.Errorf("Resolve of a missing path returned %v, want an error that names the source", err)
	}
}

func TestWalk_DirectoryBecomesSymbolicLinkDuringWalk_ReportsNothingOfTheTarget(t *testing.T) {
	t.Parallel()
	outside := t.TempDir()
	write(t, filepath.Join(outside, "secret"), strings.Repeat("x", 100))
	write(t, filepath.Join(outside, "only-outside"), "x")
	mkdir(t, filepath.Join(outside, "sub"))
	write(t, filepath.Join(outside, "sub", "deep"), strings.Repeat("y", 200))
	for name, target := range map[string]string{"absolute link": outside, "relative link": ""} {
		root := t.TempDir()
		mkdir(t, filepath.Join(root, "d", "sub"))
		write(t, filepath.Join(root, "d", "secret"), "in")
		write(t, filepath.Join(root, "d", "sub", "deep"), "in")
		// This name sorts between the directory and the entries under it, so
		// the walker reports it after it read the list of the directory.
		write(t, filepath.Join(root, "d-x"), "x")
		if target == "" {
			var err error
			if target, err = filepath.Rel(root, outside); err != nil {
				t.Fatal(err)
			}
		}

		var got []string
		err := source.Walk(context.Background(), []source.Source{{Name: "s", Path: root}}, func(e *snapshot.Entry, _ error) error {
			got = append(got, e.Path)
			if e.Path != "s/d-x" {
				return nil
			}
			// Another process replaces the directory with a link to a
			// directory outside the source.
			if err := os.Rename(filepath.Join(root, "d"), filepath.Join(root, "moved")); err != nil {
				return err
			}

			return os.Symlink(target, filepath.Join(root, "d"))
		})
		if err != nil {
			t.Fatalf("%s: Walk returned an error: %v", name, err)
		}
		if want := []string{"s", "s/d", "s/d-x"}; !slices.Equal(got, want) {
			t.Errorf("%s: Walk reported %q, want %q without the entries of the target of the link", name, got, want)
		}
	}
}

func TestWalk_SymbolicLinkToDirectory_IsReportedAndNotFollowed(t *testing.T) {
	t.Parallel()
	outside := t.TempDir()
	write(t, filepath.Join(outside, "secret"), "outside")
	root := t.TempDir()
	mkdir(t, filepath.Join(root, "real"))
	write(t, filepath.Join(root, "real", "a"), "a")
	if err := os.Symlink(outside, filepath.Join(root, "link-out")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("real", filepath.Join(root, "link-in")); err != nil {
		t.Fatal(err)
	}

	results := walk(t, source.Source{Name: "s", Path: root})

	want := []string{"s", "s/link-in", "s/link-out", "s/real", "s/real/a"}
	if got := paths(results); !slices.Equal(got, want) {
		t.Fatalf("Walk reported %q, want %q", got, want)
	}
	if e := find(t, results, "s/link-out").entry; e.Type != snapshot.TypeSymlink || e.Target != outside {
		t.Errorf("the entry of the link is %+v", e)
	}
	if e := find(t, results, "s/link-in").entry; e.Type != snapshot.TypeSymlink || e.Target != "real" {
		t.Errorf("the entry of the link is %+v", e)
	}
}

func TestWalk_LongTargetOfSymbolicLink_ReportsWholeTarget(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	// The target is longer than the first buffer of the walker.
	for _, size := range []int{255, 256, 257, 1000, 4000} {
		target := strings.Repeat("t", size)
		if err := os.Symlink(target, filepath.Join(root, "link")); err != nil {
			t.Fatal(err)
		}
		results := walk(t, source.Source{Name: "s", Path: root})
		if e := find(t, results, "s/link"); e.readErr != nil || e.entry.Target != target {
			t.Errorf("a target of %d bytes: Walk reported %d bytes and the error %v", size, len(e.entry.Target), e.readErr)
		}
		if err := os.Remove(filepath.Join(root, "link")); err != nil {
			t.Fatal(err)
		}
	}
}

func TestWalk_SourceIsNotDirectory_ReturnsError(t *testing.T) {
	t.Parallel()
	base := t.TempDir()
	write(t, filepath.Join(base, "file"), "x")
	if err := os.Symlink("missing", filepath.Join(base, "dangling")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("file", filepath.Join(base, "link-to-file")); err != nil {
		t.Fatal(err)
	}
	mkdir(t, filepath.Join(base, "ok"))
	for _, name := range []string{"missing", "file", "dangling", "link-to-file", "file/under"} {
		called := false
		err := source.Walk(context.Background(), []source.Source{
			{Name: "ok", Path: filepath.Join(base, "ok")},
			{Name: "bad", Path: filepath.Join(base, name)},
		}, func(*snapshot.Entry, error) error {
			called = true

			return nil
		})
		if err == nil {
			t.Errorf("Walk of %q returned no error", name)
		}
		if called {
			t.Errorf("Walk of %q reported an entry before the error", name)
		}
	}
}

func TestWalk_Exclude_SkipsMatchedPathsAndDoesNotDescend(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	for _, p := range []string{
		"keep/a", "tmp/x", "tmp/deep/y", "sub/tmp/z", "a.log", "sub/b.log", "cache/c1", "cache/c2", "run/db.sock", "100%/x",
	} {
		write(t, filepath.Join(root, p), "x")
	}
	write(t, filepath.Join(root, "tmp-file"), "x")
	matcher, err := exclude.NewMatcher([]string{"tmp/", "*.log", "cache/*", "**/*.sock", "100%/", "tmp-file/"})
	if err != nil {
		t.Fatal(err)
	}
	// The excluded directory cannot be read. Walk must not try to read it.
	dropReadOverride(t)
	if err := os.Chmod(filepath.Join(root, "tmp"), 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(filepath.Join(root, "tmp"), 0o755) })

	results := walk(t, source.Source{Name: "s", Path: root, Exclude: matcher})
	want := []string{"s", "s/cache", "s/keep", "s/keep/a", "s/run", "s/sub", "s/sub/b.log", "s/sub/tmp", "s/sub/tmp/z", "s/tmp-file"}
	if got := paths(results); !slices.Equal(got, want) {
		t.Fatalf("Walk reported %q, want %q", got, want)
	}
	for _, r := range results {
		if r.readErr != nil {
			t.Errorf("%q has the error %v", r.entry.Path, r.readErr)
		}
	}
}

func TestWalk_HardLinks_ReportsSameGroupNumber(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	write(t, filepath.Join(root, "a"), "content")
	mkdir(t, filepath.Join(root, "dir"))
	if err := os.Link(filepath.Join(root, "a"), filepath.Join(root, "dir", "b")); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(filepath.Join(root, "a"), filepath.Join(root, "z")); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(root, "other1"), "other")
	if err := os.Link(filepath.Join(root, "other1"), filepath.Join(root, "other2")); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(root, "single"), "single")
	// One of the links is outside the source.
	outside := filepath.Join(t.TempDir(), "outside")
	write(t, filepath.Join(root, "half"), "half")
	if err := os.Link(filepath.Join(root, "half"), outside); err != nil {
		t.Skipf("the test cannot create a hard link to another directory: %v", err)
	}

	results := walk(t, source.Source{Name: "s", Path: root})
	link := func(path string) int { return find(t, results, path).entry.Link }
	if link("s/a") == 0 || link("s/a") != link("s/dir/b") || link("s/a") != link("s/z") {
		t.Errorf("the links of one file have the groups %d, %d, %d", link("s/a"), link("s/dir/b"), link("s/z"))
	}
	if link("s/other1") == 0 || link("s/other1") != link("s/other2") || link("s/other1") == link("s/a") {
		t.Errorf("the links of the other file have the groups %d, %d", link("s/other1"), link("s/other2"))
	}
	if link("s/single") != 0 {
		t.Errorf("a file with one link has the group %d", link("s/single"))
	}
	if link("s/half") == 0 || link("s/half") == link("s/a") || link("s/half") == link("s/other1") {
		t.Errorf("a file with a link outside the source has the group %d", link("s/half"))
	}
	if link("s/dir") != 0 {
		t.Errorf("a directory has the group %d", link("s/dir"))
	}
	// The numbers start at 1 and have no gap, in the order of the report.
	if got := []int{link("s/a"), link("s/half"), link("s/other1")}; !slices.Equal(got, []int{1, 2, 3}) {
		t.Errorf("the group numbers are %v, want 1, 2, 3", got)
	}
}

func setXattr(t *testing.T, path, name string, value []byte) {
	t.Helper()
	err := unix.Lsetxattr(path, name, value, 0)
	if errors.Is(err, unix.ENOTSUP) || errors.Is(err, unix.EOPNOTSUPP) {
		t.Skipf("the file system of the test has no extended attributes: %v", err)
	}
	if err != nil {
		t.Fatalf("set the extended attribute %q: %v", name, err)
	}
}

func TestWalk_Xattrs_ReportsUserNamespaceOnly(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	write(t, filepath.Join(root, "file"), "x")
	write(t, filepath.Join(root, "plain"), "x")
	mkdir(t, filepath.Join(root, "dir"))
	big := bytes.Repeat([]byte{0xAB}, 3000)
	setXattr(t, filepath.Join(root, "file"), "user.mime_type", []byte("text/plain"))
	setXattr(t, filepath.Join(root, "file"), "user.empty", nil)
	setXattr(t, filepath.Join(root, "file"), "user.binary\xff", []byte{0, 1, 0xff})
	setXattr(t, filepath.Join(root, "file"), "user.big", big)
	setXattr(t, filepath.Join(root, "dir"), "user.on-dir", []byte("d"))
	setXattr(t, root, "user.on-root", []byte("r"))

	results := walk(t, source.Source{Name: "s", Path: root})
	wantFile := map[string][]byte{
		"user.mime_type":  []byte("text/plain"),
		"user.empty":      {},
		"user.binary\xff": {0, 1, 0xff},
		"user.big":        big,
	}
	if got := find(t, results, "s/file").entry.Xattrs; !reflect.DeepEqual(got, wantFile) {
		t.Errorf("the file has the attributes %q, want %q", keys(got), keys(wantFile))
	}
	if got := find(t, results, "s/dir").entry.Xattrs; !reflect.DeepEqual(got, map[string][]byte{"user.on-dir": []byte("d")}) {
		t.Errorf("the directory has the attributes %q", got)
	}
	if got := find(t, results, "s").entry.Xattrs; !reflect.DeepEqual(got, map[string][]byte{"user.on-root": []byte("r")}) {
		t.Errorf("the source directory has the attributes %q", got)
	}
	if got := find(t, results, "s/plain").entry.Xattrs; got != nil {
		t.Errorf("a file without attributes has %q, want nil", got)
	}
	for _, r := range results {
		for name := range r.entry.Xattrs {
			if !strings.HasPrefix(name, "user.") {
				t.Errorf("%q has the attribute %q, which is not in the user namespace", r.entry.Path, name)
			}
		}
	}
}

func keys(m map[string][]byte) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	slices.Sort(out)

	return out
}

// linuxCapabilityVersion3 is the version of the capability data that has two
// 32-bit parts.
const linuxCapabilityVersion3 = 0x20080522

// dropReadOverride makes the permission bits apply to the test even when the
// test runs as root. Without it, root reads a directory that has no read
// permission, and the test cannot make an unreadable file.
//
// A capability belongs to a thread, so the test stays on one thread.
// Code that runs on another goroutine keeps the capability.
func dropReadOverride(t *testing.T) {
	t.Helper()
	if os.Geteuid() != 0 {
		return
	}
	runtime.LockOSThread()
	hdr := unix.CapUserHeader{Version: linuxCapabilityVersion3}
	var data [2]unix.CapUserData
	if err := unix.Capget(&hdr, &data[0]); err != nil {
		runtime.UnlockOSThread()
		t.Skipf("the test cannot read its capabilities: %v", err)
	}
	original := data
	data[0].Effective &^= 1<<unix.CAP_DAC_OVERRIDE | 1<<unix.CAP_DAC_READ_SEARCH
	if err := unix.Capset(&hdr, &data[0]); err != nil {
		runtime.UnlockOSThread()
		t.Skipf("the test cannot drop its capabilities: %v", err)
	}
	t.Cleanup(func() {
		if err := unix.Capset(&hdr, &original[0]); err != nil {
			t.Errorf("restore the capabilities: %v", err)
		}
		runtime.UnlockOSThread()
	})
}

func TestWalk_UnreadableDirectory_ReportsProblemAndContinues(t *testing.T) {
	root := t.TempDir()
	write(t, filepath.Join(root, "a", "file"), "x")
	write(t, filepath.Join(root, "locked", "secret"), "x")
	write(t, filepath.Join(root, "locked", "sub", "deep"), "x")
	write(t, filepath.Join(root, "z", "file"), "x")
	locked := filepath.Join(root, "locked")
	dropReadOverride(t)
	if err := os.Chmod(locked, 0o300); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(locked, 0o755) })
	if _, err := os.ReadDir(locked); err == nil {
		t.Skip("the test can read a directory that has no read permission")
	}

	results := walk(t, source.Source{Name: "s", Path: root})
	want := []string{"s", "s/a", "s/a/file", "s/locked", "s/z", "s/z/file"}
	if got := paths(results); !slices.Equal(got, want) {
		t.Fatalf("Walk reported %q, want %q", got, want)
	}
	for _, r := range results {
		if r.entry.Path == "s/locked" {
			if r.readErr == nil || r.entry.Problem != snapshot.ProblemUnreadable {
				t.Errorf("the unreadable directory has the problem %q and the error %v", r.entry.Problem, r.readErr)
			}
			if !errors.Is(r.readErr, syscall.EACCES) {
				t.Errorf("the error of the unreadable directory is %v, want a permission error", r.readErr)
			}
			if r.entry.Type != snapshot.TypeDir || r.entry.Mode != 0o300 {
				t.Errorf("the unreadable directory has the entry %+v, want the type and the mode", r.entry)
			}

			continue
		}
		if r.readErr != nil || r.entry.Problem != "" {
			t.Errorf("%q has the problem %q and the error %v", r.entry.Path, r.entry.Problem, r.readErr)
		}
	}
}

func TestWalk_UnsearchableDirectory_ReportsProblemForEntriesUnderIt(t *testing.T) {
	root := t.TempDir()
	write(t, filepath.Join(root, "noexec", "file"), "x")
	write(t, filepath.Join(root, "z"), "x")
	noexec := filepath.Join(root, "noexec")
	dropReadOverride(t)
	// The directory can be listed, but the files under it cannot be read.
	if err := os.Chmod(noexec, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(noexec, 0o755) })
	if _, err := os.Lstat(filepath.Join(noexec, "file")); err == nil {
		t.Skip("the test can read a file under a directory that has no search permission")
	}

	results := walk(t, source.Source{Name: "s", Path: root})
	if got, want := paths(results), []string{"s", "s/noexec", "s/noexec/file", "s/z"}; !slices.Equal(got, want) {
		t.Fatalf("Walk reported %q, want %q", got, want)
	}
	r := find(t, results, "s/noexec/file")
	if r.readErr == nil || r.entry.Problem != snapshot.ProblemUnreadable || r.entry.Type != snapshot.TypeFile {
		t.Errorf("the file under the directory has the entry %+v and the error %v", r.entry, r.readErr)
	}
	if r := find(t, results, "s/z"); r.readErr != nil || r.entry.Problem != "" {
		t.Errorf("the file after the directory has the problem %q and the error %v", r.entry.Problem, r.readErr)
	}
}

func TestWalk_UnreadableSourceDirectory_ReportsProblemOnSource(t *testing.T) {
	root := filepath.Join(t.TempDir(), "src")
	write(t, filepath.Join(root, "file"), "x")
	dropReadOverride(t)
	if err := os.Chmod(root, 0o300); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(root, 0o755) })
	if _, err := os.ReadDir(root); err == nil {
		t.Skip("the test can read a directory that has no read permission")
	}
	results := walk(t, source.Source{Name: "s", Path: root})
	if len(results) != 1 || results[0].entry.Path != "s" || results[0].readErr == nil ||
		results[0].entry.Problem != snapshot.ProblemUnreadable {
		t.Fatalf("Walk reported %q, want only the source directory with a problem", paths(results))
	}
}

func TestWalk_UnreadableXattr_ReportsProblemWithAttributesOfFile(t *testing.T) {
	root := t.TempDir()
	file := filepath.Join(root, "file")
	write(t, file, "content")
	setXattr(t, file, "user.a", []byte("a"))
	dropReadOverride(t)
	if err := os.Chmod(file, 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(file, 0o644) })
	if _, err := unix.Lgetxattr(file, "user.a", nil); err == nil {
		t.Skip("the test can read an attribute of a file that has no read permission")
	}
	results := walk(t, source.Source{Name: "s", Path: root})
	r := find(t, results, "s/file")
	if r.readErr == nil || r.entry.Problem != snapshot.ProblemUnreadable {
		t.Fatalf("the file has the problem %q and the error %v", r.entry.Problem, r.readErr)
	}
	if r.entry.Type != snapshot.TypeFile || r.entry.Size != 7 || r.entry.Mode != 0 {
		t.Fatalf("the entry is %+v, want the attributes that Walk could read", r.entry)
	}
}

func TestWalk_FuncReturnsError_StopsAndReturnsThatError(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	for _, name := range []string{"a", "b", "c"} {
		write(t, filepath.Join(root, name, "file"), "x")
	}
	stop := errors.New("stop")
	var seen []string
	err := source.Walk(context.Background(), []source.Source{{Name: "s", Path: root}}, func(e *snapshot.Entry, _ error) error {
		seen = append(seen, e.Path)
		if e.Path == "s/a/file" {
			return stop
		}

		return nil
	})
	if !errors.Is(err, stop) {
		t.Fatalf("Walk returned %v, want the error of the function", err)
	}
	if !slices.Equal(seen, []string{"s", "s/a", "s/a/file"}) {
		t.Fatalf("Walk reported %q after the error", seen)
	}
}

func TestWalk_CanceledContext_ReturnsContextError(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	for _, name := range []string{"a", "b", "c"} {
		write(t, filepath.Join(root, name, "file"), "x")
	}
	ctx, cancel := context.WithCancel(context.Background())
	count := 0
	err := source.Walk(ctx, []source.Source{{Name: "s", Path: root}}, func(*snapshot.Entry, error) error {
		count++
		if count == 2 {
			cancel()
		}

		return nil
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("Walk returned %v, want context.Canceled", err)
	}
	if count != 2 {
		t.Fatalf("Walk reported %d entries, want it to stop after 2", count)
	}
}

func TestWalk_FileRemovedAfterList_IsNotReported(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	write(t, filepath.Join(root, "a"), "x")
	write(t, filepath.Join(root, "b"), "x")
	write(t, filepath.Join(root, "dir", "c"), "x")
	var got []string
	err := source.Walk(context.Background(), []source.Source{{Name: "s", Path: root}}, func(e *snapshot.Entry, readErr error) error {
		got = append(got, e.Path)
		if readErr != nil {
			t.Errorf("%q has the error %v", e.Path, readErr)
		}
		if e.Path == "s/a" {
			// Walk already has the list of the source directory.
			if err := os.Remove(filepath.Join(root, "b")); err != nil {
				return err
			}

			return os.RemoveAll(filepath.Join(root, "dir"))
		}

		return nil
	})
	if err != nil {
		t.Fatalf("Walk returned an error: %v", err)
	}
	if !slices.Equal(got, []string{"s", "s/a"}) {
		t.Fatalf("Walk reported %q, want it to skip the removed entries", got)
	}
}

// anyTree generates a set of relative paths. A path that ends with a slash is
// a directory.
func anyTree() *rapid.Generator[[]string] {
	component := rapid.OneOf(
		rapid.SampledFrom([]string{"a", "b", "a b", "a.b", "a(", "a0", "100%", "%0A", "a\nb", `a\b`, "\xff", "あ", "-", "\x01"}),
		rapid.StringMatching(`[ab.%( \n-]{1,3}`),
	).Filter(func(s string) bool { return s != "." && s != ".." })

	return rapid.Custom(func(t *rapid.T) []string {
		n := rapid.IntRange(0, 12).Draw(t, "n")
		var out []string
		for range n {
			comps := rapid.SliceOfN(component, 1, 4).Draw(t, "comps")
			p := strings.Join(comps, "/")
			if rapid.Bool().Draw(t, "isDir") {
				p += "/"
			}
			out = append(out, p)
		}

		return out
	})
}

func TestWalk_Property_ReportsEachPathOneTimeInStoredOrder(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(rt *rapid.T) {
		spec := anyTree().Draw(rt, "tree")
		root, err := os.MkdirTemp(t.TempDir(), "tree")
		if err != nil {
			rt.Fatalf("create the directory of the test: %v", err)
		}
		// expected has every path that exists on the disk.
		expected := map[string]snapshot.Type{"s": snapshot.TypeDir}
		for _, p := range spec {
			isDir := strings.HasSuffix(p, "/")
			comps := strings.Split(strings.TrimSuffix(p, "/"), "/")
			conflict := false
			for i := range comps {
				prefix := "s/" + strings.Join(comps[:i+1], "/")
				last := i == len(comps)-1
				wantType := snapshot.TypeDir
				if last && !isDir {
					wantType = snapshot.TypeFile
				}
				if have, ok := expected[prefix]; ok && have != wantType {
					conflict = true

					break
				}
			}
			if conflict {
				continue
			}
			osPath := filepath.Join(root, filepath.Join(comps...))
			if isDir {
				if err := os.MkdirAll(osPath, 0o755); err != nil {
					rt.Fatalf("mkdir: %v", err)
				}
			} else {
				if err := os.MkdirAll(filepath.Dir(osPath), 0o755); err != nil {
					rt.Fatalf("mkdir: %v", err)
				}
				if err := os.WriteFile(osPath, []byte(p), 0o600); err != nil {
					rt.Fatalf("write: %v", err)
				}
			}
			for i := range comps {
				prefix := "s/" + strings.Join(comps[:i+1], "/")
				if i == len(comps)-1 && !isDir {
					expected[prefix] = snapshot.TypeFile
				} else {
					expected[prefix] = snapshot.TypeDir
				}
			}
		}

		results := walk(rt, source.Source{Name: "s", Path: root})
		got := map[string]snapshot.Type{}
		var stored []string
		for _, r := range results {
			if r.readErr != nil {
				rt.Fatalf("%q has the error %v", r.entry.Path, r.readErr)
			}
			if _, dup := got[r.entry.Path]; dup {
				rt.Fatalf("Walk reported %q two times", r.entry.Path)
			}
			got[r.entry.Path] = r.entry.Type
			stored = append(stored, r.entry.StoredPath())
			if back, err := storedname.Decode(r.entry.StoredPath()); err != nil || back != r.entry.Path {
				rt.Fatalf("the stored path of %q does not decode to the path: %q, %v", r.entry.Path, back, err)
			}
		}
		if !reflect.DeepEqual(got, expected) {
			rt.Fatalf("Walk reported %v, want %v", got, expected)
		}
		for i := 1; i < len(stored); i++ {
			if stored[i-1] >= stored[i] {
				rt.Fatalf("the stored paths are not in byte order: %q is before %q", stored[i-1], stored[i])
			}
		}
		// A snapshot writer accepts the entries in the order of the report.
		w, err := snapshot.NewWriter(io.Discard, snapshot.Header{Time: time.Now(), Service: snapshot.Service{ID: "id"}, Policy: "p"})
		if err != nil {
			rt.Fatalf("NewWriter: %v", err)
		}
		for _, r := range results {
			if err := w.Write(r.entry); err != nil {
				rt.Fatalf("the snapshot writer refused %q: %v", r.entry.Path, err)
			}
		}
	})
}

func TestWalk_Property_ExcludedPathsAndPathsUnderThemAreNotReported(t *testing.T) {
	t.Parallel()
	patterns := rapid.SliceOfN(rapid.SampledFrom([]string{
		"a", "a/", "b/", "*", "a*", "**/a", "**/b/", "a/**/b", "*/a", "a b", "**/*.b", "?", "**/a(",
	}), 0, 3)
	rapid.Check(t, func(rt *rapid.T) {
		spec := anyTree().Draw(rt, "tree")
		raw := patterns.Draw(rt, "patterns")
		matcher, err := exclude.NewMatcher(raw)
		if err != nil {
			rt.Fatalf("NewMatcher(%q): %v", raw, err)
		}
		root, err := os.MkdirTemp(t.TempDir(), "tree")
		if err != nil {
			rt.Fatalf("create the directory of the test: %v", err)
		}
		for _, p := range spec {
			osPath := filepath.Join(root, filepath.FromSlash(strings.TrimSuffix(p, "/")))
			if strings.HasSuffix(p, "/") {
				// A path can already be a file. The test ignores the conflict.
				_ = os.MkdirAll(osPath, 0o755)

				continue
			}
			if err := os.MkdirAll(filepath.Dir(osPath), 0o755); err == nil {
				_ = os.WriteFile(osPath, []byte(p), 0o600)
			}
		}

		all := walk(rt, source.Source{Name: "s", Path: root})
		filtered := walk(rt, source.Source{Name: "s", Path: root, Exclude: matcher})

		// excluded tells whether the path, or a directory above it, matches.
		types := map[string]snapshot.Type{}
		for _, r := range all {
			types[r.entry.Path] = r.entry.Type
		}
		excluded := func(path string) bool {
			rel := strings.TrimPrefix(path, "s/")
			if path == "s" {
				return false
			}
			comps := strings.Split(rel, "/")
			for i := range comps {
				prefix := strings.Join(comps[:i+1], "/")
				if matcher.Match(prefix, types["s/"+prefix] == snapshot.TypeDir) {
					return true
				}
			}

			return false
		}
		var want []string
		for _, r := range all {
			if !excluded(r.entry.Path) {
				want = append(want, r.entry.Path)
			}
		}
		if got := paths(filtered); !slices.Equal(got, want) {
			rt.Fatalf("with the patterns %q, Walk reported %q, want %q", raw, got, want)
		}
	})
}
