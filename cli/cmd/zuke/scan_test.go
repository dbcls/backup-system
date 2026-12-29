package main

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dbcls/backup-system/cli/internal/scan"
	"github.com/dbcls/backup-system/cli/internal/treetest"
)

// readScan reads a scan result.
func readScan(t *testing.T, data []byte) (scan.Header, []scan.Directory) {
	t.Helper()
	zr, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("the scan result is not gzip: %v", err)
	}
	var header scan.Header
	var dirs []scan.Directory
	lines := bufio.NewScanner(zr)
	for n := 0; lines.Scan(); n++ {
		if n == 0 {
			if err := json.Unmarshal(lines.Bytes(), &header); err != nil {
				t.Fatalf("the first line %q is not a header: %v", lines.Text(), err)
			}

			continue
		}
		var d scan.Directory
		if err := json.Unmarshal(lines.Bytes(), &d); err != nil {
			t.Fatalf("the line %q is not a directory: %v", lines.Text(), err)
		}
		dirs = append(dirs, d)
	}
	if err := lines.Err(); err != nil {
		t.Fatalf("read the scan result: %v", err)
	}

	return header, dirs
}

func paths(dirs []scan.Directory) []string {
	out := make([]string, 0, len(dirs))
	for _, d := range dirs {
		out = append(out, d.Path)
	}

	return out
}

func TestScan_ServerInTheConfiguration_SendsTheResultAndPrintsTheAddress(t *testing.T) {
	t.Parallel()
	srv := newZukeServer(t)
	c := newCLI(t)
	// The first configuration file has no policy.
	c.writeConfig(func(top, _ map[string]any) {
		top["server"] = map[string]any{"url": srv.URL, "token": testToken}
		delete(top, "policies")
	})
	c.write("db/dump", "333")
	c.write("uploads/public/one", "22")
	// The scan starts at 04:15 on 2026-12-24.
	for rel, mtime := range map[string]time.Time{
		"db/dump":            time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC),
		"uploads/public/one": time.Date(2026, 12, 20, 0, 0, 0, 0, time.UTC),
	} {
		if err := os.Chtimes(filepath.Join(c.src, filepath.FromSlash(rel)), mtime, mtime); err != nil {
			t.Fatal(err)
		}
	}

	code, stdout, stderr := c.zuke("scan", c.src)

	if code != 0 || stderr != "" {
		t.Fatalf("scan returned %d, stderr %q", code, stderr)
	}
	want := "scanned " + c.src + ": 4 directories, 2 files, 5 bytes\n" +
		"changed in the last day: 3 bytes, in the last 7 days: 5 bytes, in the last 30 days: 5 bytes\n" +
		"sent the scan result to the Zuke server\n" +
		"adjust the policies at https://zuke.example/services/1/policies\n"
	if stdout != want {
		t.Errorf("scan printed\n%s\nwant\n%s", stdout, want)
	}
	got := srv.got()
	if len(got) != 1 {
		t.Fatalf("the server got %d requests, want 1", len(got))
	}
	r := got[0]
	if r.method != http.MethodPost || r.path != "/api/v1/scans" {
		t.Errorf("the request is %s %s", r.method, r.path)
	}
	if r.header.Get("Authorization") != "Bearer "+testToken || r.header.Get("Content-Type") != "application/x-ndjson" ||
		r.header.Get("Content-Encoding") != "gzip" {
		t.Errorf("the request has the headers %v", r.header)
	}
	header, dirs := readScan(t, r.body)
	host, _ := os.Hostname()
	wantHeader := scan.Header{ZukeScan: 1, ZukeVersion: version, Host: host, Root: c.src, ScannedAt: "2026-12-24T04:15:00Z"}
	if header != wantHeader {
		t.Errorf("the header is %+v, want %+v", header, wantHeader)
	}
	if want := []string{"db", "uploads/public", "uploads", "."}; !slices.Equal(paths(dirs), want) {
		t.Errorf("the result has the directories %q, want %q", paths(dirs), want)
	}
	wantRoot := scan.Directory{Path: ".", Files: 2, Size: 5, Changed: scan.Changed{Day1: 3, Day7: 5, Day30: 5}, Small: scan.Small{Files: 2, Size: 5}}
	if root := dirs[len(dirs)-1]; root != wantRoot {
		t.Errorf("the scanned directory is %+v, want %+v", root, wantRoot)
	}
}

func TestScan_ServerAndTokenArguments_NeedNoConfigurationFile(t *testing.T) {
	t.Parallel()
	srv := newZukeServer(t)
	c := newCLI(t)
	c.write("a/file", "1")
	if err := os.Remove(c.config); err != nil {
		t.Fatal(err)
	}

	code, stdout, stderr := c.zuke("scan", "--server", srv.URL, "--token", "token-of-the-page", "--depth", "0", c.src)

	if code != 0 || stderr != "" || !strings.Contains(stdout, "sent the scan result to the Zuke server\n") {
		t.Fatalf("scan returned %d, stdout %q, stderr %q", code, stdout, stderr)
	}
	got := srv.got()
	if len(got) != 1 || got[0].header.Get("Authorization") != "Bearer token-of-the-page" {
		t.Fatalf("the server got the requests %+v", got)
	}
	header, dirs := readScan(t, got[0].body)
	if header.Depth == nil || *header.Depth != 0 || !slices.Equal(paths(dirs), []string{"."}) {
		t.Errorf("the result has the depth %v and the directories %q", header.Depth, paths(dirs))
	}
	if dirs[0].Files != 1 {
		t.Errorf("the scanned directory has %d files, want the file under the directory that has no line", dirs[0].Files)
	}
}

func TestScan_Output_WritesTheFileAndSendsNothing(t *testing.T) {
	t.Parallel()
	srv := newZukeServer(t)
	c := newCLI(t)
	c.useServer(srv.URL, nil)
	c.write("a/b/file", "1")
	out := filepath.Join(c.dir, "scan.jsonl.gz")
	if err := os.WriteFile(out, []byte("an older file"), 0o600); err != nil {
		t.Fatal(err)
	}

	code, stdout, stderr := c.zuke("scan", "--output", out, "--depth", "1", c.src)

	if code != 0 || stderr != "" || !strings.Contains(stdout, "wrote the scan result to "+out) {
		t.Fatalf("scan returned %d, stdout %q, stderr %q", code, stdout, stderr)
	}
	if n := len(srv.got()); n != 0 {
		t.Errorf("the server got %d requests", n)
	}
	data, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	header, dirs := readScan(t, data)
	if header.Root != c.src || *header.Depth != 1 || !slices.Equal(paths(dirs), []string{"a", "."}) {
		t.Errorf("the file has the header %+v and the directories %q", header, paths(dirs))
	}
	entries, err := os.ReadDir(c.dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".zuke-scan-") {
			t.Errorf("scan left the working file %s", e.Name())
		}
	}
}

func TestScan_RelativeDirectory_SendsTheAbsolutePath(t *testing.T) {
	c := newCLI(t)
	c.write("a/file", "1")
	out := filepath.Join(c.dir, "scan.jsonl.gz")
	t.Chdir(c.dir)

	if code, _, stderr := c.zuke("scan", "--output", out, "src/../src"); code != 0 {
		t.Fatalf("scan returned %d, stderr %q", code, stderr)
	}

	data, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	// The directory of the test can be behind a symbolic link.
	dir, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if header, _ := readScan(t, data); header.Root != filepath.Join(dir, "src") {
		t.Errorf("the header has the root %q, want %q", header.Root, filepath.Join(dir, "src"))
	}
}

func TestScan_DirectoryThatScanCannotRead_SendsTheResultAndExits2(t *testing.T) {
	srv := newZukeServer(t)
	c := newCLI(t)
	c.useServer(srv.URL, nil)
	c.write("open/file", "1")
	c.write("closed/file", "22")
	treetest.DropReadOverride(t)
	closed := filepath.Join(c.src, "closed")
	if err := os.Chmod(closed, 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(closed, 0o755) })

	code, stdout, stderr := c.zuke("scan", c.src)

	if code != 2 || !strings.Contains(stdout, "zuke could not read 1 directories or files: the numbers can be too small\n") {
		t.Errorf("scan returned %d, stdout %q", code, stdout)
	}
	if !strings.Contains(stderr, "unreadable: closed: ") {
		t.Errorf("stderr is %q", stderr)
	}
	got := srv.got()
	if len(got) != 1 {
		t.Fatalf("the server got %d requests, want 1", len(got))
	}
	_, dirs := readScan(t, got[0].body)
	if root := dirs[len(dirs)-1]; root.Unreadable != 1 || root.Files != 1 {
		t.Errorf("the scanned directory is %+v", root)
	}
}

func TestScan_ServerDoesNotTakeTheResult_Exits1WithWhatToDo(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name   string
		answer func(int, *http.Request) (int, string)
		closed bool
		want   []string
	}{
		{
			"the result is too large",
			func(int, *http.Request) (int, string) { return 413, `{"error":"the scan result has too many lines"}` },
			false,
			[]string{"413 Request Entity Too Large: the scan result has too many lines", "scan again with --depth <n>"},
		},
		{
			"the token is not valid",
			func(int, *http.Request) (int, string) { return 401, `{"error":"the token is not valid"}` },
			false,
			[]string{"401 Unauthorized: the token is not valid", "scan again with --output <file>"},
		},
		{"the server does not listen", nil, true, []string{"send to the Zuke server", "scan again with --output <file>"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			srv := newZukeServer(t)
			srv.answer = tt.answer
			c := newCLI(t)
			c.useServer(srv.URL, nil)
			c.write("a/file", "1")
			if tt.closed {
				srv.Close()
			}

			code, stdout, stderr := c.zuke("scan", c.src)

			if code != 1 || strings.Contains(stdout, "sent the scan result") {
				t.Errorf("scan returned %d, stdout %q", code, stdout)
			}
			for _, want := range tt.want {
				if !strings.Contains(stderr, want) {
					t.Errorf("stderr is %q, want %q in it", stderr, want)
				}
			}
			if !strings.HasPrefix(stderr, "zuke scan: ") {
				t.Errorf("stderr is %q", stderr)
			}
		})
	}
}

func TestScan_InvalidArguments_Exit1WithTheReason(t *testing.T) {
	t.Parallel()
	srv := newZukeServer(t)
	c := newCLI(t)
	c.write("a", "a")
	file := filepath.Join(c.src, "a")
	out := filepath.Join(c.dir, "scan.jsonl.gz")
	tests := []struct {
		name string
		args []string
		want string
	}{
		{"no directory", []string{"scan"}, "<directory> is required"},
		{"two directories", []string{"scan", "--output", out, c.src, c.src}, "unexpected argument"},
		{"a flag after the directory", []string{"scan", c.src, "--depth", "1"}, "unexpected argument"},
		{"unknown flag", []string{"scan", "--policy", "daily", c.src}, "flag provided but not defined: -policy"},
		{"negative depth", []string{"scan", "--output", out, "--depth", "-1", c.src}, "--depth: the number of levels must be 0 or more"},
		{"depth that is not a number", []string{"scan", "--output", out, "--depth", "all", c.src}, "invalid value"},
		{"output with server", []string{"scan", "--output", out, "--server", srv.URL, "--token", "t", c.src}, "--output writes a file and sends nothing"},
		{"server without token", []string{"scan", "--server", srv.URL, c.src}, "--server <url> and --token <token> are required together"},
		{"token without server", []string{"scan", "--token", "t", c.src}, "--server <url> and --token <token> are required together"},
		{"server that is not an address", []string{"scan", "--server", "zuke.example", "--token", "t", c.src}, "--server: "},
		{"configuration file without server", []string{"scan", c.src}, "has no server.url: use --server and --token, or --output"},
		{"file in place of a directory", []string{"scan", "--output", out, file}, "is not a directory"},
		{"directory that does not exist", []string{"scan", "--output", out, filepath.Join(c.dir, "missing")}, "no such file or directory"},
		{"output in a directory that does not exist", []string{"scan", "--output", filepath.Join(c.dir, "missing", "scan"), c.src}, "no such file or directory"},
	}
	for _, tc := range tests {
		code, stdout, stderr := c.zuke(tc.args...)
		if code != 1 || stdout != "" || !strings.HasPrefix(stderr, "zuke scan: ") || !strings.Contains(stderr, tc.want) {
			t.Errorf("%s: returned %d, stdout %q, stderr %q, want 1 and %q", tc.name, code, stdout, stderr, tc.want)
		}
	}
	if n := len(srv.got()); n != 0 {
		t.Errorf("the server got %d requests", n)
	}
	if c.exists("scan.jsonl.gz") {
		t.Error("a scan that failed left the output file")
	}
}

func TestScan_NoConfigurationFile_Exits1WithTheOtherWays(t *testing.T) {
	t.Parallel()
	c := newCLI(t)
	c.env["ZUKE_CONFIG"] = filepath.Join(c.dir, "missing.json")

	code, _, stderr := c.zuke("scan", c.src)

	if code != 1 || !strings.HasPrefix(stderr, "zuke scan: ") {
		t.Errorf("scan returned %d, stderr %q", code, stderr)
	}
}
