// Package destinationtest has the tests that every type of destination must
// pass.
package destinationtest

import (
	"bytes"
	"context"
	"errors"
	"io"
	"slices"
	"strings"
	"testing"
	"time"

	"pgregory.net/rapid"

	"github.com/dbcls/backup-system/cli/internal/destination"
)

// Options describes the destination that Run tests.
type Options struct {
	// New returns a destination that has no files.
	New func(t *testing.T) destination.Destination
	// ReportsMTime tells whether List returns the time that Put received.
	ReportsMTime bool
	// StoredMTime returns the time that List returns for a time that Put
	// received. A nil StoredMTime means the same time.
	StoredMTime func(time.Time) time.Time
	// TooLongName is a valid name that is longer than the limit of the
	// destination. Run does not test the limit when TooLongName is empty.
	TooLongName string
}

// Run runs the tests.
func Run(t *testing.T, opts Options) {
	t.Helper()
	tests := map[string]func(t *testing.T, opts Options){
		"PutThenGet":            testPutThenGet,
		"PutReplaces":           testPutReplaces,
		"PutFailureKeepsOld":    testPutFailureKeepsOld,
		"PutUnusualNames":       testPutUnusualNames,
		"GetMissing":            testGetMissing,
		"ListOrderAndDirectory": testListOrderAndDirectory,
		"ListMTime":             testListMTime,
		"Copy":                  testCopy,
		"CopyMissing":           testCopyMissing,
		"Move":                  testMove,
		"MoveMissing":           testMoveMissing,
		"Remove":                testRemove,
		"InvalidNames":          testInvalidNames,
		"TooLongName":           testTooLongName,
		"CanceledContext":       testCanceledContext,
		"PropertyModel":         testPropertyModel,
	}
	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			test(t, opts)
		})
	}
}

// sameMTime reports whether List returned the time that the destination
// stores for the time want.
func (o Options) sameMTime(got, want time.Time) bool {
	if o.StoredMTime != nil {
		want = o.StoredMTime(want)
	}

	return got.Equal(want)
}

type fataler interface {
	Helper()
	Fatalf(format string, args ...any)
}

func put(t fataler, d destination.Destination, name, content string) {
	t.Helper()
	if err := d.Put(context.Background(), name, strings.NewReader(content), destination.PutOptions{}); err != nil {
		t.Fatalf("Put(%q) returned an error: %v", name, err)
	}
}

func get(t fataler, d destination.Destination, name string) string {
	t.Helper()
	rc, err := d.Get(context.Background(), name)
	if err != nil {
		t.Fatalf("Get(%q) returned an error: %v", name, err)
	}
	data, err := io.ReadAll(rc)
	if err != nil {
		t.Fatalf("reading %q returned an error: %v", name, err)
	}
	if err := rc.Close(); err != nil {
		t.Fatalf("closing %q returned an error: %v", name, err)
	}

	return string(data)
}

func mustNotExist(t fataler, d destination.Destination, name string) {
	t.Helper()
	rc, err := d.Get(context.Background(), name)
	if err == nil {
		_ = rc.Close()
		t.Fatalf("Get(%q) returned no error, want ErrNotExist", name)
	}
	if !errors.Is(err, destination.ErrNotExist) {
		t.Fatalf("Get(%q) returned the error %v, want ErrNotExist", name, err)
	}
}

func list(t fataler, d destination.Destination, dir string) []destination.Object {
	t.Helper()
	var objs []destination.Object
	for obj, err := range d.List(context.Background(), dir) {
		if err != nil {
			t.Fatalf("List(%q) returned an error: %v", dir, err)
		}
		objs = append(objs, obj)
	}

	return objs
}

func names(objs []destination.Object) []string {
	out := make([]string, 0, len(objs))
	for _, o := range objs {
		out = append(out, o.Name)
	}

	return out
}

func testPutThenGet(t *testing.T, opts Options) {
	d := opts.New(t)
	for name, content := range map[string]string{
		"README.txt":                          "hello",
		"current/dump/a":                      "",
		"current/dump/db/b":                   strings.Repeat("0123456789", 100_000),
		"snapshots/20261224T031500Z.jsonl.gz": "\x1f\x8b\x00binary\xff",
	} {
		put(t, d, name, content)
		if got := get(t, d, name); got != content {
			t.Errorf("Get(%q) returned %d bytes, want the %d bytes that Put stored", name, len(got), len(content))
		}
	}
}

func testPutReplaces(t *testing.T, opts Options) {
	d := opts.New(t)
	put(t, d, "current/a", "old content that is longer")
	put(t, d, "current/a", "new")
	if got := get(t, d, "current/a"); got != "new" {
		t.Fatalf("Get returned %q, want the content of the second Put", got)
	}
	objs := list(t, d, "")
	if len(objs) != 1 || objs[0].Size != 3 {
		t.Fatalf("List returned %+v, want one file of 3 bytes", objs)
	}
}

// failingReader returns some content and then an error.
type failingReader struct {
	content []byte
	err     error
}

func (f *failingReader) Read(p []byte) (int, error) {
	if len(f.content) == 0 {
		return 0, f.err
	}
	n := copy(p, f.content)
	f.content = f.content[n:]

	return n, nil
}

func testPutFailureKeepsOld(t *testing.T, opts Options) {
	d := opts.New(t)
	put(t, d, "current/keep", "old")
	readErr := errors.New("the source file cannot be read")
	for _, name := range []string{"current/keep", "current/new", "other/dir/new"} {
		r := &failingReader{content: bytes.Repeat([]byte("x"), 1<<20), err: readErr}
		err := d.Put(context.Background(), name, r, destination.PutOptions{})
		if !errors.Is(err, readErr) {
			t.Fatalf("Put(%q) returned %v, want the error of the reader", name, err)
		}
	}
	if got := get(t, d, "current/keep"); got != "old" {
		t.Fatalf("Get returned %q after a failed Put, want the old content", got)
	}
	mustNotExist(t, d, "current/new")
	if got := names(list(t, d, "")); !slices.Equal(got, []string{"current/keep"}) {
		t.Fatalf("List returned %q after failed Puts, want only the old file", got)
	}
}

func testPutUnusualNames(t *testing.T, opts Options) {
	d := opts.New(t)
	unusual := []string{
		"current/a b",
		"current/ leading and trailing ",
		"current/100%25.txt",
		"current/line%0Abreak",
		"current/back%5Cslash",
		"current/not-utf8-%FF%FE",
		"current/報告書/日本語 のファイル.txt",
		"current/🍣",
		"current/-rf",
		"current/...",
		"current/~",
		"current/a'b\"c",
		"current/a*b?c[d]",
		"current/a:b|c<d>e",
		"current/#&;$!`(){}=+,@^",
		"current/" + strings.Repeat("n", 255),
		"current/" + strings.Repeat("あ", 85),
	}
	for i, name := range unusual {
		put(t, d, name, name+string(rune('a'+i)))
	}
	for i, name := range unusual {
		if got, want := get(t, d, name), name+string(rune('a'+i)); got != want {
			t.Errorf("Get(%q) returned %q, want %q", name, got, want)
		}
	}
	want := slices.Clone(unusual)
	slices.Sort(want)
	if got := names(list(t, d, "current")); !slices.Equal(got, want) {
		t.Fatalf("List returned\n%q\nwant\n%q", got, want)
	}
}

func testGetMissing(t *testing.T, opts Options) {
	d := opts.New(t)
	mustNotExist(t, d, "current/a")
	put(t, d, "current/dir/a", "x")
	for _, name := range []string{"current/b", "current/dir", "current/dir/a/b", "current/dir/a.txt", "other"} {
		mustNotExist(t, d, name)
	}
}

func testListOrderAndDirectory(t *testing.T, opts Options) {
	d := opts.New(t)
	if got := list(t, d, ""); len(got) != 0 {
		t.Fatalf("List of an empty destination returned %+v", got)
	}
	if got := list(t, d, "current"); len(got) != 0 {
		t.Fatalf("List of a missing directory returned %+v", got)
	}
	all := []string{
		"README.txt",
		"current/a b/z",
		"current/a.b",
		"current/a/x",
		"current/a/y/deep/file",
		"current/a0",
		"current/ab/c",
		"current2/a",
		"history/20261224T031500Z/a",
		"in-progress",
	}
	for _, name := range slices.Backward(all) {
		put(t, d, name, name)
	}
	sorted := slices.Clone(all)
	slices.Sort(sorted)
	if !slices.Equal(sorted, all) {
		t.Fatalf("the test names are not in byte order")
	}
	if got := names(list(t, d, "")); !slices.Equal(got, all) {
		t.Fatalf("List(\"\") returned\n%q\nwant\n%q", got, all)
	}
	under := func(dir string) []string {
		var out []string
		for _, n := range all {
			if strings.HasPrefix(n, dir+"/") {
				out = append(out, n)
			}
		}

		return out
	}
	for _, dir := range []string{"current", "current/a", "current/a/y", "history", "current/a b"} {
		if got, want := names(list(t, d, dir)), under(dir); !slices.Equal(got, want) {
			t.Errorf("List(%q) returned %q, want %q", dir, got, want)
		}
	}
	// The name of a file is not a directory, and a directory is not a prefix
	// of text: "current" does not list "current2/a".
	for _, dir := range []string{"README.txt", "current/a.b", "curr", "missing/dir"} {
		if got := list(t, d, dir); len(got) != 0 {
			t.Errorf("List(%q) returned %q, want no files", dir, names(got))
		}
	}
	for _, obj := range list(t, d, "") {
		if obj.Size != int64(len(obj.Name)) {
			t.Errorf("List returned the size %d for %q, want %d", obj.Size, obj.Name, len(obj.Name))
		}
	}
	// A caller can stop a list before the end.
	count := 0
	for _, err := range d.List(context.Background(), "") {
		if err != nil {
			t.Fatalf("List returned an error: %v", err)
		}
		count++
		if count == 2 {
			break
		}
	}
	if count != 2 {
		t.Fatalf("the stopped list returned %d files, want 2", count)
	}
}

func testListMTime(t *testing.T, opts Options) {
	if !opts.ReportsMTime {
		t.Skip("the destination does not report the time in a list")
	}
	d := opts.New(t)
	times := map[string]time.Time{
		"current/nanoseconds": time.Date(2026, 12, 24, 3, 10, 21, 123456789, time.UTC),
		"current/old":         time.Date(1970, 1, 1, 0, 0, 1, 0, time.UTC),
		"current/before-1970": time.Date(1969, 7, 20, 20, 17, 40, 0, time.UTC),
		"current/future":      time.Date(2100, 1, 1, 0, 0, 0, 0, time.UTC),
	}
	for name, mtime := range times {
		err := d.Put(context.Background(), name, strings.NewReader("x"), destination.PutOptions{MTime: mtime})
		if err != nil {
			t.Fatalf("Put(%q) returned an error: %v", name, err)
		}
	}
	for _, obj := range list(t, d, "current") {
		if !opts.sameMTime(obj.MTime, times[obj.Name]) {
			t.Errorf("List returned the time %v for %q, want %v", obj.MTime, obj.Name, times[obj.Name])
		}
	}
	// Move keeps the time.
	if err := d.Move(context.Background(), "current/nanoseconds", "history/t/nanoseconds"); err != nil {
		t.Fatalf("Move returned an error: %v", err)
	}
	moved := list(t, d, "history")
	if len(moved) != 1 || !opts.sameMTime(moved[0].MTime, times["current/nanoseconds"]) {
		t.Fatalf("List after Move returned %+v, want the time of the source file", moved)
	}
}

func testCopy(t *testing.T, opts Options) {
	d := opts.New(t)
	ctx := context.Background()
	mtime := time.Date(2026, 12, 24, 3, 10, 21, 123456789, time.UTC)
	if err := d.Put(ctx, "current/dir/a", strings.NewReader("old content of a"), destination.PutOptions{MTime: mtime}); err != nil {
		t.Fatalf("Put returned an error: %v", err)
	}
	put(t, d, "history/t/dir/b", "older content of b")
	if err := d.Copy(ctx, "current/dir/a", "history/t/dir/a"); err != nil {
		t.Fatalf("Copy to a new name returned an error: %v", err)
	}
	if err := d.Copy(ctx, "current/dir/a", "history/t/dir/b"); err != nil {
		t.Fatalf("Copy to the name of a file returned an error: %v", err)
	}
	// A second copy to the same name is what a retry does.
	if err := d.Copy(ctx, "current/dir/a", "history/t/dir/a"); err != nil {
		t.Fatalf("the second Copy to the same name returned an error: %v", err)
	}
	want := []string{"current/dir/a", "history/t/dir/a", "history/t/dir/b"}
	objs := list(t, d, "")
	if got := names(objs); !slices.Equal(got, want) {
		t.Fatalf("List returned %q, want %q", got, want)
	}
	for _, obj := range objs {
		if got := get(t, d, obj.Name); got != "old content of a" {
			t.Errorf("%q has %q, want the content of the source", obj.Name, got)
		}
		if opts.ReportsMTime && !opts.sameMTime(obj.MTime, mtime) {
			t.Errorf("%q has the time %v, want the time of the source %v", obj.Name, obj.MTime, mtime)
		}
	}

	// The copies keep the content when the source changes or goes away.
	put(t, d, "current/dir/a", "new content of a")
	if got := get(t, d, "history/t/dir/a"); got != "old content of a" {
		t.Errorf("Put to the source changed the copy to %q", got)
	}
	if err := d.Remove(ctx, "current/dir/a"); err != nil {
		t.Fatalf("Remove returned an error: %v", err)
	}
	if got := get(t, d, "history/t/dir/b"); got != "old content of a" {
		t.Errorf("Remove of the source changed the copy to %q", got)
	}
	// The source keeps the content when a copy changes.
	put(t, d, "current/dir/a", "newest content of a")
	if err := d.Copy(ctx, "current/dir/a", "history/u/a"); err != nil {
		t.Fatalf("Copy returned an error: %v", err)
	}
	put(t, d, "history/u/a", "another content")
	if got := get(t, d, "current/dir/a"); got != "newest content of a" {
		t.Errorf("Put to the copy changed the source to %q", got)
	}
	// A move of the source to the name of its copy removes the source.
	put(t, d, "current/dir/c", "content of c")
	if err := d.Copy(ctx, "current/dir/c", "history/u/c"); err != nil {
		t.Fatalf("Copy returned an error: %v", err)
	}
	if err := d.Move(ctx, "current/dir/c", "history/u/c"); err != nil {
		t.Fatalf("Move of the source to the name of its copy returned an error: %v", err)
	}
	mustNotExist(t, d, "current/dir/c")
	if got := get(t, d, "history/u/c"); got != "content of c" {
		t.Errorf("the moved file has %q", got)
	}
	if err := d.Remove(ctx, "history/u/c"); err != nil {
		t.Fatalf("Remove returned an error: %v", err)
	}
	// A copy to the same name keeps the file.
	if err := d.Copy(ctx, "current/dir/a", "current/dir/a"); err != nil {
		t.Fatalf("Copy to the same name returned an error: %v", err)
	}
	if got := get(t, d, "current/dir/a"); got != "newest content of a" {
		t.Fatalf("Get after a copy to the same name returned %q", got)
	}
	want = []string{"current/dir/a", "history/t/dir/a", "history/t/dir/b", "history/u/a"}
	if got := names(list(t, d, "")); !slices.Equal(got, want) {
		t.Fatalf("List returned %q, want %q", got, want)
	}
}

func testCopyMissing(t *testing.T, opts Options) {
	d := opts.New(t)
	put(t, d, "current/dir/a", "a")
	put(t, d, "history/t/x", "x")
	for _, src := range []string{"current/missing", "current/dir", "current/dir/a/b", "missing/dir/a"} {
		err := d.Copy(context.Background(), src, "history/t/x")
		if !errors.Is(err, destination.ErrNotExist) {
			t.Errorf("Copy(%q) returned %v, want ErrNotExist", src, err)
		}
	}
	if got := get(t, d, "history/t/x"); got != "x" {
		t.Fatalf("a failed Copy changed the target to %q", got)
	}
	if got := names(list(t, d, "")); !slices.Equal(got, []string{"current/dir/a", "history/t/x"}) {
		t.Fatalf("List returned %q after failed copies", got)
	}
}

func testMove(t *testing.T, opts Options) {
	d := opts.New(t)
	put(t, d, "current/dir/a", "content of a")
	put(t, d, "current/dir/b", "content of b")
	put(t, d, "history/t/dir/b", "older content of b")
	ctx := context.Background()
	if err := d.Move(ctx, "current/dir/a", "history/t/dir/a"); err != nil {
		t.Fatalf("Move to a new name returned an error: %v", err)
	}
	if err := d.Move(ctx, "current/dir/b", "history/t/dir/b"); err != nil {
		t.Fatalf("Move to the name of a file returned an error: %v", err)
	}
	mustNotExist(t, d, "current/dir/a")
	mustNotExist(t, d, "current/dir/b")
	if got := get(t, d, "history/t/dir/a"); got != "content of a" {
		t.Errorf("the moved file has %q", got)
	}
	if got := get(t, d, "history/t/dir/b"); got != "content of b" {
		t.Errorf("the moved file has %q, want the content of the source", got)
	}
	want := []string{"history/t/dir/a", "history/t/dir/b"}
	if got := names(list(t, d, "")); !slices.Equal(got, want) {
		t.Fatalf("List returned %q, want %q", got, want)
	}
	// The directory of the source can receive a file again.
	put(t, d, "current/dir/a", "new")
	if got := get(t, d, "current/dir/a"); got != "new" {
		t.Fatalf("Get returned %q", got)
	}
	// A move to the same name keeps the file.
	if err := d.Move(ctx, "current/dir/a", "current/dir/a"); err != nil {
		t.Fatalf("Move to the same name returned an error: %v", err)
	}
	if got := get(t, d, "current/dir/a"); got != "new" {
		t.Fatalf("Get after a move to the same name returned %q", got)
	}
}

func testMoveMissing(t *testing.T, opts Options) {
	d := opts.New(t)
	put(t, d, "current/dir/a", "a")
	put(t, d, "history/t/x", "x")
	for _, src := range []string{"current/missing", "current/dir", "current/dir/a/b", "missing/dir/a"} {
		err := d.Move(context.Background(), src, "history/t/x")
		if !errors.Is(err, destination.ErrNotExist) {
			t.Errorf("Move(%q) returned %v, want ErrNotExist", src, err)
		}
	}
	if got := get(t, d, "history/t/x"); got != "x" {
		t.Fatalf("a failed Move changed the target to %q", got)
	}
	if got := names(list(t, d, "")); !slices.Equal(got, []string{"current/dir/a", "history/t/x"}) {
		t.Fatalf("List returned %q after failed moves", got)
	}
}

func testRemove(t *testing.T, opts Options) {
	d := opts.New(t)
	ctx := context.Background()
	put(t, d, "current/dir/a", "a")
	put(t, d, "current/dir/b", "b")
	if err := d.Remove(ctx, "current/dir/a"); err != nil {
		t.Fatalf("Remove returned an error: %v", err)
	}
	mustNotExist(t, d, "current/dir/a")
	if got := names(list(t, d, "")); !slices.Equal(got, []string{"current/dir/b"}) {
		t.Fatalf("List returned %q", got)
	}
	// Remove of a missing file, and of a directory, changes nothing.
	for _, name := range []string{"current/dir/a", "current/missing/file", "current/dir", "current"} {
		if err := d.Remove(ctx, name); err != nil {
			t.Errorf("Remove(%q) returned an error: %v", name, err)
		}
	}
	if got := get(t, d, "current/dir/b"); got != "b" {
		t.Fatalf("Get returned %q", got)
	}
	if err := d.Remove(ctx, "current/dir/b"); err != nil {
		t.Fatalf("Remove returned an error: %v", err)
	}
	if got := list(t, d, ""); len(got) != 0 {
		t.Fatalf("List returned %+v, want no files", got)
	}
	put(t, d, "current/dir", "a file with the name of the old directory")
	if got := get(t, d, "current/dir"); got == "" {
		t.Fatal("Put to the name of an old directory stored nothing")
	}
}

func testInvalidNames(t *testing.T, opts Options) {
	d := opts.New(t)
	put(t, d, "current/a", "a")
	ctx := context.Background()
	invalid := []string{
		"", "/", "/current/a", "current/a/", "current//a", ".", "..", "./current/a", "current/./a", "current/../a",
		"../outside", "current/..", "current/a\nb", "current/a\\b", "current/a\x00", "current/\xff",
		"current/a%0a", "current/%41", "current/100%", "current/a\tb",
	}
	for _, name := range invalid {
		if err := d.Put(ctx, name, strings.NewReader("x"), destination.PutOptions{}); !errors.Is(err, destination.ErrInvalidName) {
			t.Errorf("Put(%q) returned %v, want ErrInvalidName", name, err)
		}
		if rc, err := d.Get(ctx, name); !errors.Is(err, destination.ErrInvalidName) {
			if err == nil {
				_ = rc.Close()
			}
			t.Errorf("Get(%q) returned %v, want ErrInvalidName", name, err)
		}
		if err := d.Copy(ctx, name, "current/b"); !errors.Is(err, destination.ErrInvalidName) {
			t.Errorf("Copy from %q returned %v, want ErrInvalidName", name, err)
		}
		if err := d.Copy(ctx, "current/a", name); !errors.Is(err, destination.ErrInvalidName) {
			t.Errorf("Copy to %q returned %v, want ErrInvalidName", name, err)
		}
		if err := d.Move(ctx, name, "current/b"); !errors.Is(err, destination.ErrInvalidName) {
			t.Errorf("Move from %q returned %v, want ErrInvalidName", name, err)
		}
		if err := d.Move(ctx, "current/a", name); !errors.Is(err, destination.ErrInvalidName) {
			t.Errorf("Move to %q returned %v, want ErrInvalidName", name, err)
		}
		if err := d.Remove(ctx, name); !errors.Is(err, destination.ErrInvalidName) {
			t.Errorf("Remove(%q) returned %v, want ErrInvalidName", name, err)
		}
		if name == "" {
			continue
		}
		var listErr error
		for _, err := range d.List(ctx, name) {
			listErr = err
		}
		if !errors.Is(listErr, destination.ErrInvalidName) {
			t.Errorf("List(%q) returned %v, want ErrInvalidName", name, listErr)
		}
	}
	if got := names(list(t, d, "")); !slices.Equal(got, []string{"current/a"}) {
		t.Fatalf("List returned %q after calls with invalid names", got)
	}
}

func testTooLongName(t *testing.T, opts Options) {
	if opts.TooLongName == "" {
		t.Skip("the test has no name that is too long for the destination")
	}
	d := opts.New(t)
	put(t, d, "current/a", "a")
	ctx := context.Background()
	err := d.Put(ctx, opts.TooLongName, strings.NewReader("x"), destination.PutOptions{})
	if !errors.Is(err, destination.ErrNameTooLong) {
		t.Errorf("Put returned %v, want ErrNameTooLong", err)
	}
	if err := d.Move(ctx, "current/a", opts.TooLongName); !errors.Is(err, destination.ErrNameTooLong) {
		t.Errorf("Move returned %v, want ErrNameTooLong", err)
	}
	if err := d.Copy(ctx, "current/a", opts.TooLongName); !errors.Is(err, destination.ErrNameTooLong) {
		t.Errorf("Copy returned %v, want ErrNameTooLong", err)
	}
	if got := get(t, d, "current/a"); got != "a" {
		t.Errorf("a failed Move or Copy changed the source to %q", got)
	}
	if got := names(list(t, d, "")); !slices.Equal(got, []string{"current/a"}) {
		t.Fatalf("List returned %q after calls with a name that is too long", got)
	}
}

func testCanceledContext(t *testing.T, opts Options) {
	d := opts.New(t)
	put(t, d, "current/a", "a")
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := d.Put(ctx, "current/b", strings.NewReader("b"), destination.PutOptions{}); !errors.Is(err, context.Canceled) {
		t.Errorf("Put returned %v, want context.Canceled", err)
	}
	if err := d.Put(ctx, "current/a", strings.NewReader("new"), destination.PutOptions{}); !errors.Is(err, context.Canceled) {
		t.Errorf("Put returned %v, want context.Canceled", err)
	}
	if rc, err := d.Get(ctx, "current/a"); !errors.Is(err, context.Canceled) {
		if err == nil {
			_ = rc.Close()
		}
		t.Errorf("Get returned %v, want context.Canceled", err)
	}
	if err := d.Copy(ctx, "current/a", "current/c"); !errors.Is(err, context.Canceled) {
		t.Errorf("Copy returned %v, want context.Canceled", err)
	}
	if err := d.Move(ctx, "current/a", "current/c"); !errors.Is(err, context.Canceled) {
		t.Errorf("Move returned %v, want context.Canceled", err)
	}
	if err := d.Remove(ctx, "current/a"); !errors.Is(err, context.Canceled) {
		t.Errorf("Remove returned %v, want context.Canceled", err)
	}
	var listErr error
	for _, err := range d.List(ctx, "") {
		listErr = err
	}
	if !errors.Is(listErr, context.Canceled) {
		t.Errorf("List returned %v, want context.Canceled", listErr)
	}
	if got := get(t, d, "current/a"); got != "a" {
		t.Errorf("a call with a canceled context changed the file to %q", got)
	}
	if got := names(list(t, d, "")); !slices.Equal(got, []string{"current/a"}) {
		t.Fatalf("List returned %q after calls with a canceled context", got)
	}

	// A context that ends during a copy stops Put and keeps the old file.
	during, cancelDuring := context.WithCancel(context.Background())
	r := &cancelingReader{cancel: cancelDuring, chunk: bytes.Repeat([]byte("x"), 64<<10), remaining: 64}
	if err := d.Put(during, "current/a", r, destination.PutOptions{}); !errors.Is(err, context.Canceled) {
		t.Errorf("Put with a context that ends during the copy returned %v, want context.Canceled", err)
	}
	if got := get(t, d, "current/a"); got != "a" {
		t.Errorf("a stopped Put changed the file to %d bytes", len(got))
	}
}

// cancelingReader cancels a context after the first read.
type cancelingReader struct {
	cancel    context.CancelFunc
	chunk     []byte
	remaining int
}

func (c *cancelingReader) Read(p []byte) (int, error) {
	if c.remaining == 0 {
		return 0, io.EOF
	}
	c.remaining--
	c.cancel()

	return copy(p, c.chunk), nil
}

// modelNames are the names that the model test uses. No name is a directory
// of another name, because a directory of the host cannot have a file and a
// directory with the same name.
var modelNames = []string{
	"a", "b c", "d/e", "d/f%25", "d/g/h", "d/g/i", "あ/%0A", "x.y", "x/z", "x0",
}

func testPropertyModel(t *testing.T, opts Options) {
	rapid.Check(t, func(rt *rapid.T) {
		d := opts.New(t)
		ctx := context.Background()
		type file struct {
			content string
			mtime   time.Time
		}
		model := map[string]file{}
		name := rapid.SampledFrom(modelNames)
		rt.Repeat(map[string]func(*rapid.T){
			"put": func(rt *rapid.T) {
				n := name.Draw(rt, "name")
				content := string(rapid.SliceOfN(rapid.Byte(), 0, 64).Draw(rt, "content"))
				mtime := time.Unix(rapid.Int64Range(0, 4102444800).Draw(rt, "sec"), rapid.Int64Range(0, 999999999).Draw(rt, "nsec"))
				if err := d.Put(ctx, n, strings.NewReader(content), destination.PutOptions{MTime: mtime}); err != nil {
					rt.Fatalf("Put(%q) returned an error: %v", n, err)
				}
				model[n] = file{content: content, mtime: mtime}
			},
			"put that fails": func(rt *rapid.T) {
				n := name.Draw(rt, "name")
				readErr := errors.New("read error")
				r := &failingReader{content: rapid.SliceOfN(rapid.Byte(), 0, 64).Draw(rt, "content"), err: readErr}
				if err := d.Put(ctx, n, r, destination.PutOptions{}); !errors.Is(err, readErr) {
					rt.Fatalf("Put(%q) returned %v, want the error of the reader", n, err)
				}
			},
			"get": func(rt *rapid.T) {
				n := name.Draw(rt, "name")
				want, ok := model[n]
				if !ok {
					mustNotExist(rt, d, n)

					return
				}
				if got := get(rt, d, n); got != want.content {
					rt.Fatalf("Get(%q) returned %q, want %q", n, got, want.content)
				}
			},
			"copy": func(rt *rapid.T) {
				src := name.Draw(rt, "src")
				dst := name.Draw(rt, "dst")
				err := d.Copy(ctx, src, dst)
				f, ok := model[src]
				if !ok {
					if !errors.Is(err, destination.ErrNotExist) {
						rt.Fatalf("Copy(%q, %q) returned %v, want ErrNotExist", src, dst, err)
					}

					return
				}
				if err != nil {
					rt.Fatalf("Copy(%q, %q) returned an error: %v", src, dst, err)
				}
				model[dst] = f
			},
			"move": func(rt *rapid.T) {
				src := name.Draw(rt, "src")
				dst := name.Draw(rt, "dst")
				err := d.Move(ctx, src, dst)
				f, ok := model[src]
				if !ok {
					if !errors.Is(err, destination.ErrNotExist) {
						rt.Fatalf("Move(%q, %q) returned %v, want ErrNotExist", src, dst, err)
					}

					return
				}
				if err != nil {
					rt.Fatalf("Move(%q, %q) returned an error: %v", src, dst, err)
				}
				delete(model, src)
				model[dst] = f
			},
			"remove": func(rt *rapid.T) {
				n := name.Draw(rt, "name")
				if err := d.Remove(ctx, n); err != nil {
					rt.Fatalf("Remove(%q) returned an error: %v", n, err)
				}
				delete(model, n)
			},
			"": func(rt *rapid.T) {
				want := make([]string, 0, len(model))
				for n := range model {
					want = append(want, n)
				}
				slices.Sort(want)
				objs := list(rt, d, "")
				if got := names(objs); !slices.Equal(got, want) {
					rt.Fatalf("List returned %q, want %q", got, want)
				}
				for _, obj := range objs {
					f := model[obj.Name]
					if obj.Size != int64(len(f.content)) {
						rt.Fatalf("List returned the size %d for %q, want %d", obj.Size, obj.Name, len(f.content))
					}
					if opts.ReportsMTime && !opts.sameMTime(obj.MTime, f.mtime) {
						rt.Fatalf("List returned the time %v for %q, want %v", obj.MTime, obj.Name, f.mtime)
					}
				}
				var wantUnderD []string
				for _, n := range want {
					if strings.HasPrefix(n, "d/") {
						wantUnderD = append(wantUnderD, n)
					}
				}
				if got := names(list(rt, d, "d")); !slices.Equal(got, wantUnderD) {
					rt.Fatalf("List(\"d\") returned %q, want %q", got, wantUnderD)
				}
			},
		})
	})
}
