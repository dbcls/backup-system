package scan_test

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"pgregory.net/rapid"

	"github.com/dbcls/backup-system/cli/internal/scan"
	"github.com/dbcls/backup-system/cli/internal/treetest"
)

var scanTime = time.Date(2026, 12, 24, 3, 15, 0, 0, time.UTC)

const day = 24 * time.Hour

// old is a modification time that is in no time window of scanTime.
var old = scanTime.Add(-400 * day)

func write(t treetest.T, root, rel, content string, mtime time.Time) {
	t.Helper()
	p := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatalf("%v", err)
	}
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatalf("%v", err)
	}
	if err := os.Chtimes(p, mtime, mtime); err != nil {
		t.Fatalf("%v", err)
	}
}

func mkdir(t *testing.T, root, rel string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(root, filepath.FromSlash(rel)), 0o755); err != nil {
		t.Fatal(err)
	}
}

func options(root string) scan.Options {
	return scan.Options{Root: root, Depth: scan.AllDepths, Now: scanTime, Version: "1.2.3", Host: "host-1"}
}

// run scans and returns the summary and the bytes of the scan result.
func run(t treetest.T, opts scan.Options) (*scan.Summary, []byte) {
	t.Helper()
	var buf bytes.Buffer
	summary, err := scan.Run(context.Background(), opts, &buf)
	if err != nil {
		t.Fatalf("Run returned an error: %v", err)
	}

	return summary, buf.Bytes()
}

// parse reads a scan result. It fails when a line has a field that the
// format does not have.
func parse(t treetest.T, data []byte) (scan.Header, []scan.Directory) {
	t.Helper()
	zr, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("the scan result is not gzip: %v", err)
	}
	var header scan.Header
	var dirs []scan.Directory
	lines := bufio.NewScanner(zr)
	lines.Buffer(nil, 1<<20)
	for n := 0; lines.Scan(); n++ {
		dec := json.NewDecoder(bytes.NewReader(lines.Bytes()))
		dec.DisallowUnknownFields()
		if n == 0 {
			if err := dec.Decode(&header); err != nil {
				t.Fatalf("the first line %q is not a header: %v", lines.Text(), err)
			}

			continue
		}
		var d scan.Directory
		if err := dec.Decode(&d); err != nil {
			t.Fatalf("the line %q is not a directory: %v", lines.Text(), err)
		}
		dirs = append(dirs, d)
	}
	if err := lines.Err(); err != nil {
		t.Fatalf("read the scan result: %v", err)
	}

	return header, dirs
}

func scanDirs(t treetest.T, opts scan.Options) []scan.Directory {
	t.Helper()
	_, data := run(t, opts)
	_, dirs := parse(t, data)

	return dirs
}

// dir is the line of a directory whose files are all smaller than 128 KiB.
func dir(path string, files, size int64) scan.Directory {
	return scan.Directory{Path: path, Files: files, Size: size, Small: scan.Small{Files: files, Size: size}}
}

// text returns the JSON Lines of a scan result.
func text(t treetest.T, data []byte) string {
	t.Helper()
	zr, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("the scan result is not gzip: %v", err)
	}
	var out bytes.Buffer
	if _, err := out.ReadFrom(zr); err != nil {
		t.Fatalf("read the scan result: %v", err)
	}

	return out.String()
}

func TestRun_Tree_WritesEachDirectoryAfterTheDirectoriesUnderIt(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	write(t, root, "top.txt", "1", old)
	write(t, root, "a/one", "22", old)
	write(t, root, "a/sub/two", "333", old)
	write(t, root, "a/sub/deep/three", "4444", old)
	// The names "a-1" and "a.b" sort between "a" and the paths under "a".
	write(t, root, "a-1/four", "55555", old)
	write(t, root, "a.b/five", "666666", old)
	mkdir(t, root, "empty")

	summary, data := run(t, options(root))
	header, dirs := parse(t, data)

	want := []scan.Directory{
		dir("a-1", 1, 5),
		dir("a.b", 1, 6),
		dir("a/sub/deep", 1, 4),
		dir("a/sub", 2, 7),
		dir("a", 3, 9),
		dir("empty", 0, 0),
		dir(".", 6, 21),
	}
	if !slices.Equal(dirs, want) {
		t.Errorf("the result has the directories\n%+v\nwant\n%+v", dirs, want)
	}
	wantHeader := scan.Header{ZukeScan: 1, ZukeVersion: "1.2.3", Host: "host-1", Root: root, ScannedAt: "2026-12-24T03:15:00Z"}
	if header != wantHeader {
		t.Errorf("the header is %+v, want %+v", header, wantHeader)
	}
	if summary.Directories != 7 || summary.Total != dir(".", 6, 21) {
		t.Errorf("the summary is %+v", summary)
	}
}

func TestRun_Depth_GivesLinesToTheLevelsAboveTheLimitOnly(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	write(t, root, "a/one", "22", old)
	write(t, root, "a/sub/two", "333", old)
	write(t, root, "a/sub/deep/three", "4444", old)
	write(t, root, "b/four", "1", old)

	tests := []struct {
		depth int
		want  []scan.Directory
	}{
		{0, []scan.Directory{dir(".", 4, 10)}},
		{1, []scan.Directory{dir("a", 3, 9), dir("b", 1, 1), dir(".", 4, 10)}},
		{2, []scan.Directory{dir("a/sub", 2, 7), dir("a", 3, 9), dir("b", 1, 1), dir(".", 4, 10)}},
		{3, []scan.Directory{dir("a/sub/deep", 1, 4), dir("a/sub", 2, 7), dir("a", 3, 9), dir("b", 1, 1), dir(".", 4, 10)}},
		{9, []scan.Directory{dir("a/sub/deep", 1, 4), dir("a/sub", 2, 7), dir("a", 3, 9), dir("b", 1, 1), dir(".", 4, 10)}},
	}
	for _, tt := range tests {
		opts := options(root)
		opts.Depth = tt.depth
		_, data := run(t, opts)
		header, dirs := parse(t, data)
		if !slices.Equal(dirs, tt.want) {
			t.Errorf("depth %d: the result has %+v, want %+v", tt.depth, dirs, tt.want)
		}
		if header.Depth == nil || *header.Depth != tt.depth {
			t.Errorf("depth %d: the header has the depth %v", tt.depth, header.Depth)
		}
	}
}

func TestRun_ModificationTimes_CountInEachWindowThatIncludesThem(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	// Each file has a size that is a power of ten, so a sum shows which
	// files are in it.
	write(t, root, "d/future", strings.Repeat("x", 1), scanTime.Add(time.Hour))
	write(t, root, "d/day-edge", strings.Repeat("x", 10), scanTime.Add(-day))
	write(t, root, "d/day-over", strings.Repeat("x", 100), scanTime.Add(-day-time.Second))
	write(t, root, "d/week-edge", strings.Repeat("x", 1000), scanTime.Add(-7*day))
	write(t, root, "d/week-over", strings.Repeat("x", 10000), scanTime.Add(-7*day-time.Second))
	write(t, root, "d/month-edge", strings.Repeat("x", 100000), scanTime.Add(-30*day))
	write(t, root, "d/month-over", strings.Repeat("x", 1000000), scanTime.Add(-30*day-time.Second))

	dirs := scanDirs(t, options(root))

	want := scan.Directory{
		Path: "d", Files: 7, Size: 1111111,
		Changed: scan.Changed{Day1: 11, Day7: 1111, Day30: 111111},
		Small:   scan.Small{Files: 6, Size: 111111},
	}
	if dirs[0] != want {
		t.Errorf("the directory is %+v, want %+v", dirs[0], want)
	}
	if got := dirs[len(dirs)-1].Changed; got != want.Changed {
		t.Errorf("the scanned directory has the changed sizes %+v, want %+v", got, want.Changed)
	}
}

func TestRun_FileSizes_CountsTheFilesUnder128KiBAsSmall(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	write(t, root, "a/empty", "", old)
	write(t, root, "a/sub/under", strings.Repeat("x", 131_071), old)
	write(t, root, "a/sub/deep/limit", strings.Repeat("x", 131_072), old)
	write(t, root, "a/sub/deep/one", "x", old)
	write(t, root, "big/limit", strings.Repeat("x", 131_072), old)

	line := func(path string, files, size, smallFiles, smallSize int64) scan.Directory {
		return scan.Directory{Path: path, Files: files, Size: size, Small: scan.Small{Files: smallFiles, Size: smallSize}}
	}
	deep := line("a/sub/deep", 2, 131_073, 1, 1)
	sub := line("a/sub", 3, 262_144, 2, 131_072)
	a := line("a", 4, 262_144, 3, 131_072)
	big := line("big", 1, 131_072, 0, 0)
	all := line(".", 5, 393_216, 3, 131_072)

	tests := []struct {
		depth int
		want  []scan.Directory
	}{
		{scan.AllDepths, []scan.Directory{deep, sub, a, big, all}},
		{1, []scan.Directory{a, big, all}},
		{0, []scan.Directory{all}},
	}
	for _, tt := range tests {
		opts := options(root)
		opts.Depth = tt.depth
		if dirs := scanDirs(t, opts); !slices.Equal(dirs, tt.want) {
			t.Errorf("depth %d: the result has\n%+v\nwant\n%+v", tt.depth, dirs, tt.want)
		}
	}
}

func TestRun_DirectoryWithoutSmallFiles_WritesSmallWithZeros(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	write(t, root, "big/limit", strings.Repeat("x", 131_072), old)
	mkdir(t, root, "empty")

	_, data := run(t, options(root))

	want := []string{
		`{"path":"big","files":1,"size":131072,"changed":{"1d":0,"7d":0,"30d":0},"small":{"files":0,"size":0}}`,
		`{"path":"empty","files":0,"size":0,"changed":{"1d":0,"7d":0,"30d":0},"small":{"files":0,"size":0}}`,
		`{"path":".","files":1,"size":131072,"changed":{"1d":0,"7d":0,"30d":0},"small":{"files":0,"size":0}}`,
	}
	lines := strings.Split(strings.TrimSuffix(text(t, data), "\n"), "\n")
	if !slices.Equal(lines[1:], want) {
		t.Errorf("the directory lines are\n%s\nwant\n%s", strings.Join(lines[1:], "\n"), strings.Join(want, "\n"))
	}
}

func TestRun_NameThatIsNotUTF8_CountsForTheDirectoryAbove(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	write(t, root, "keep/bad\xff/inner/file", "4444", old)
	write(t, root, "keep/nl\n/file", "22", old)

	_, data := run(t, options(root))
	_, dirs := parse(t, data)

	want := []scan.Directory{dir("keep/nl\n", 1, 2), dir("keep", 2, 6), dir(".", 2, 6)}
	if !slices.Equal(dirs, want) {
		t.Errorf("the result has %+v, want %+v", dirs, want)
	}
	lines := text(t, data)
	if !utf8.ValidString(lines) {
		t.Error("the scan result is not valid UTF-8")
	}
	if got := strings.Count(lines, "\n"); got != 4 {
		t.Errorf("the scan result has %d lines, want 4: a name with a newline must stay on one line", got)
	}
}

func TestRun_SymbolicLinksAndHardLinks_CountsWhatARunStores(t *testing.T) {
	t.Parallel()
	base := t.TempDir()
	root := filepath.Join(base, "real")
	write(t, base, "outside/big", strings.Repeat("x", 1000), old)
	write(t, root, "d/file", "333", old)
	if err := os.Symlink(filepath.Join(base, "outside"), filepath.Join(root, "link-to-dir")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("d/file", filepath.Join(root, "link-to-file")); err != nil {
		t.Fatal(err)
	}
	// A run stores the content of each name of a file.
	if err := os.Link(filepath.Join(root, "d", "file"), filepath.Join(root, "second-name")); err != nil {
		t.Fatal(err)
	}
	// The scanned directory can be a symbolic link. The header keeps the
	// path that the caller gave.
	link := filepath.Join(base, "latest")
	if err := os.Symlink(root, link); err != nil {
		t.Fatal(err)
	}

	_, data := run(t, options(link))
	header, dirs := parse(t, data)

	want := []scan.Directory{dir("d", 1, 3), dir(".", 2, 6)}
	if !slices.Equal(dirs, want) {
		t.Errorf("the result has %+v, want %+v", dirs, want)
	}
	if header.Root != link {
		t.Errorf("the header has the root %q, want %q", header.Root, link)
	}
}

func TestRun_DirectoryThatScanCannotList_CountsUnreadable(t *testing.T) {
	root := t.TempDir()
	write(t, root, "open/file", "22", old)
	write(t, root, "closed/inner/hidden", "4444", old)
	treetest.DropReadOverride(t)
	closed := filepath.Join(root, "closed")
	if err := os.Chmod(closed, 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(closed, 0o755) })

	var log bytes.Buffer
	opts := options(root)
	opts.Log = &log
	summary, data := run(t, opts)
	_, dirs := parse(t, data)

	want := []scan.Directory{
		{Path: "closed", Unreadable: 1},
		dir("open", 1, 2),
		{Path: ".", Files: 1, Size: 2, Small: scan.Small{Files: 1, Size: 2}, Unreadable: 1},
	}
	if !slices.Equal(dirs, want) {
		t.Errorf("the result has %+v, want %+v", dirs, want)
	}
	if summary.Total.Unreadable != 1 {
		t.Errorf("the summary has %d unreadable entries, want 1", summary.Total.Unreadable)
	}
	if !strings.HasPrefix(log.String(), "unreadable: closed: ") {
		t.Errorf("the log is %q", log.String())
	}
}

func TestRun_RootThatIsNotADirectory_ReturnsError(t *testing.T) {
	t.Parallel()
	base := t.TempDir()
	write(t, base, "file", "1", old)

	for _, root := range []string{filepath.Join(base, "file"), filepath.Join(base, "missing")} {
		var buf bytes.Buffer
		if _, err := scan.Run(context.Background(), options(root), &buf); err == nil {
			t.Errorf("Run of %q returned no error", root)
		}
	}
}

func TestRun_CanceledContext_ReturnsError(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	write(t, root, "a/file", "1", old)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	var buf bytes.Buffer
	if _, err := scan.Run(ctx, options(root), &buf); err == nil {
		t.Error("Run returned no error")
	}
}

// TestRun_Property_EachLineHasTheSumOfTheFilesUnderTheDirectory compares the
// scan result of a random tree with sums that the test computes from a list
// of all files.
func TestRun_Property_EachLineHasTheSumOfTheFilesUnderTheDirectory(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(rt *rapid.T) {
		root, err := os.MkdirTemp(t.TempDir(), "tree")
		if err != nil {
			rt.Fatalf("%v", err)
		}
		// The mutator starts its clock here and moves it up to 100,000
		// seconds for each change.
		const mutatorStart = 1_700_000_000
		steps := rapid.IntRange(0, 40).Draw(rt, "changes")
		treetest.NewMutator(root).Steps(rt, steps)
		opts := options(root)
		opts.Depth = rapid.IntRange(scan.AllDepths, 4).Draw(rt, "depth")
		opts.Now = time.Unix(mutatorStart+rapid.Int64Range(0, int64(steps+1)*100_000+40*86_400).Draw(rt, "scan time"), 0)
		// The mutator writes short files only, so the test adds files with
		// sizes around the limit of a small file.
		var parents []string
		for p, n := range treetest.Read(rt, root) {
			if n.Type == "dir" {
				parents = append(parents, p)
			}
		}
		slices.Sort(parents)
		for i := range rapid.IntRange(0, 5).Draw(rt, "large files") {
			parent := rapid.SampledFrom(parents).Draw(rt, "parent")
			size := rapid.SampledFrom([]int{0, 131_071, 131_072, 131_073, 300_000}).Draw(rt, "size")
			write(rt, root, path.Join(parent, fmt.Sprintf("sized-%d", i)), strings.Repeat("x", size), old)
		}

		summary, data := run(rt, opts)
		_, dirs := parse(rt, data)

		tree := treetest.Read(rt, root)
		want := map[string]scan.Directory{}
		for p, n := range tree {
			if n.Type != "dir" || !utf8.ValidString(p) {
				continue
			}
			if opts.Depth >= 0 && p != "." && strings.Count(p, "/")+1 > opts.Depth {
				continue
			}
			line := scan.Directory{Path: p}
			for fp, fn := range tree {
				if fn.Type != "file" || (p != "." && !strings.HasPrefix(fp, p+"/")) {
					continue
				}
				size := int64(len(fn.Content))
				line.Files++
				line.Size += size
				if size < 131_072 {
					line.Small.Files++
					line.Small.Size += size
				}
				age := opts.Now.Sub(fn.MTime)
				if age <= day {
					line.Changed.Day1 += size
				}
				if age <= 7*day {
					line.Changed.Day7 += size
				}
				if age <= 30*day {
					line.Changed.Day30 += size
				}
			}
			want[p] = line
		}

		got := map[string]scan.Directory{}
		for i, d := range dirs {
			if _, twice := got[d.Path]; twice {
				rt.Fatalf("the result has the directory %q two times", d.Path)
			}
			got[d.Path] = d
			if d != want[d.Path] {
				rt.Fatalf("the line of %q is %+v, want %+v", d.Path, d, want[d.Path])
			}
			for _, later := range dirs[i+1:] {
				if d.Path == "." || strings.HasPrefix(later.Path, d.Path+"/") {
					rt.Fatalf("the line of %q comes before the line of %q, which is under it", d.Path, later.Path)
				}
			}
		}
		if len(got) != len(want) {
			rt.Fatalf("the result has %d directories, want %d", len(got), len(want))
		}
		if summary.Directories != int64(len(want)) || summary.Total != want["."] {
			rt.Fatalf("the summary is %+v, want %d directories and the total %+v", summary, len(want), want["."])
		}
	})
}
