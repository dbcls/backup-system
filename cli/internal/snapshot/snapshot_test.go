package snapshot_test

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"io"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"pgregory.net/rapid"

	"github.com/dbcls/backup-system/cli/internal/snapshot"
	"github.com/dbcls/backup-system/cli/internal/storedname"
)

func testHeader() snapshot.Header {
	return snapshot.Header{
		Time:    time.Date(2026, 12, 24, 3, 15, 0, 0, time.UTC),
		Service: snapshot.Service{ID: "0b0e6f6c", Label: "My <Service> & Co"},
		Policy:  "daily",
		Sources: []snapshot.Source{{Name: "dump", Path: "/path/to/dump"}},
	}
}

func writeAll(t interface {
	Helper()
	Fatalf(string, ...any)
}, h snapshot.Header, entries []*snapshot.Entry,
) []byte {
	t.Helper()
	var buf bytes.Buffer
	w, err := snapshot.NewWriter(&buf, h)
	if err != nil {
		t.Fatalf("NewWriter returned an error: %v", err)
	}
	for _, e := range entries {
		if err := w.Write(e); err != nil {
			t.Fatalf("Write(%q) returned an error: %v", e.Path, err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatalf("Close returned an error: %v", err)
	}

	return buf.Bytes()
}

func readAll(data []byte) (snapshot.Header, []*snapshot.Entry, error) {
	r, err := snapshot.NewReader(bytes.NewReader(data))
	if err != nil {
		return snapshot.Header{}, nil, err
	}
	var entries []*snapshot.Entry
	for {
		e, err := r.Next()
		if errors.Is(err, io.EOF) {
			return r.Header(), entries, nil
		}
		if err != nil {
			return r.Header(), entries, err
		}
		entries = append(entries, e)
	}
}

// lines returns the JSON lines of a snapshot file.
func lines(t interface {
	Helper()
	Fatalf(string, ...any)
}, data []byte,
) []string {
	t.Helper()
	gz, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("the snapshot file is not gzip: %v", err)
	}
	raw, err := io.ReadAll(gz)
	if err != nil {
		t.Fatalf("read the gzip stream: %v", err)
	}
	if len(raw) == 0 || raw[len(raw)-1] != '\n' {
		t.Fatalf("the snapshot file does not end with a newline")
	}

	return strings.Split(strings.TrimSuffix(string(raw), "\n"), "\n")
}

func gzipLines(t *testing.T, ls ...string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	for _, l := range ls {
		if _, err := gz.Write([]byte(l + "\n")); err != nil {
			t.Fatal(err)
		}
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}

	return buf.Bytes()
}

const (
	headerLine = `{"zuke_snapshot":1,"time":"20261224T031500Z","service":{"id":"0b0e6f6c","label":"My <Service> & Co"},"policy":"daily","sources":[{"name":"dump","path":"/path/to/dump"}]}`
	digest     = "5feceb66ffc86f38d952786c6d696c79c2dbc239dd4e91b46729d73a27fb57e9"
)

func TestWriter_Entries_WritesDocumentedLines(t *testing.T) {
	t.Parallel()
	mtime := time.Date(2026, 12, 24, 3, 10, 21, 123456789, time.UTC)
	entries := []*snapshot.Entry{
		{Path: "dump", Type: snapshot.TypeDir, Mode: 0o2750, UID: 1000, GID: 1000, User: "svc", Group: "svc", MTime: mtime},
		{
			Path: "dump/db/a.dump", Type: snapshot.TypeFile, Mode: 0o640, UID: 1000, GID: 1000, User: "svc", Group: "svc",
			MTime: mtime, Size: 15728640, SHA256: digest,
		},
		{
			Path: "dump/db/b\n100%.txt", Type: snapshot.TypeFile, Mode: 0o600, UID: 0, GID: 0,
			MTime: time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC), Size: 0, SHA256: digest, Link: 1,
			Xattrs: map[string][]byte{"user.mime_type": []byte("text/plain"), "user.b\xff": {0x00, 0xff}},
		},
		{
			Path: "dump/db/link", Type: snapshot.TypeSymlink, Mode: 0o777, UID: 1000, GID: 1000,
			MTime: mtime, Target: "../a\\b",
		},
		{
			Path: "dump/db/locked", Type: snapshot.TypeFile, Mode: 0, UID: 1000, GID: 1000,
			MTime: mtime, Size: 5, Problem: snapshot.ProblemUnreadable,
		},
	}
	got := lines(t, writeAll(t, testHeader(), entries))
	want := []string{
		headerLine,
		`{"path":"dump","type":"dir","mode":"2750","uid":1000,"gid":1000,"user":"svc","group":"svc","mtime":"2026-12-24T03:10:21.123456789Z"}`,
		`{"path":"dump/db/a.dump","type":"file","mode":"0640","uid":1000,"gid":1000,"user":"svc","group":"svc","mtime":"2026-12-24T03:10:21.123456789Z","size":15728640,"sha256":"` + digest + `"}`,
		`{"path":"dump/db/b%0A100%25.txt","type":"file","mode":"0600","uid":0,"gid":0,"mtime":"2026-01-02T03:04:05.000000000Z","xattrs":{"user.b%FF":"AP8=","user.mime_type":"dGV4dC9wbGFpbg=="},"size":0,"sha256":"` + digest + `","link":1}`,
		`{"path":"dump/db/link","type":"symlink","mode":"0777","uid":1000,"gid":1000,"mtime":"2026-12-24T03:10:21.123456789Z","target":"../a%5Cb"}`,
		`{"path":"dump/db/locked","type":"file","mode":"0000","uid":1000,"gid":1000,"mtime":"2026-12-24T03:10:21.123456789Z","size":5,"problem":"unreadable"}`,
	}
	if !slices.Equal(got, want) {
		t.Fatalf("lines:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

func TestReader_WrittenFile_ReturnsSameHeaderAndEntries(t *testing.T) {
	t.Parallel()
	mtime := time.Date(2026, 12, 24, 3, 10, 21, 123456789, time.UTC)
	entries := []*snapshot.Entry{
		{Path: "dump", Type: snapshot.TypeDir, Mode: 0o755, UID: 1000, GID: 1000, User: "svc", Group: "svc", MTime: mtime},
		{Path: "dump/a\xff", Type: snapshot.TypeFile, Mode: 0o644, UID: 1, GID: 2, MTime: mtime, Size: 3, SHA256: digest, Link: 2},
		{Path: "dump/fifo", Type: snapshot.TypeFIFO, Mode: 0o600, MTime: mtime},
		{Path: "dump/link", Type: snapshot.TypeSymlink, Mode: 0o777, MTime: mtime, Target: "a\xff"},
	}
	h, got, err := readAll(writeAll(t, testHeader(), entries))
	if err != nil {
		t.Fatalf("reading returned an error: %v", err)
	}
	if !reflect.DeepEqual(h, testHeader()) {
		t.Errorf("header = %+v, want %+v", h, testHeader())
	}
	if !reflect.DeepEqual(got, entries) {
		t.Errorf("entries = %+v, want %+v", got, entries)
	}
}

func TestWriter_NoEntries_FileHasOnlyHeader(t *testing.T) {
	t.Parallel()
	h := testHeader()
	h.Sources = nil
	data := writeAll(t, h, nil)
	want := `{"zuke_snapshot":1,"time":"20261224T031500Z","service":{"id":"0b0e6f6c","label":"My <Service> & Co"},"policy":"daily","sources":[]}`
	if got := lines(t, data); !slices.Equal(got, []string{want}) {
		t.Fatalf("lines = %q, want %q", got, want)
	}
	_, entries, err := readAll(data)
	if err != nil || len(entries) != 0 {
		t.Fatalf("reading returned %d entries and the error %v", len(entries), err)
	}
}

func TestWriter_SameInput_WritesSameBytes(t *testing.T) {
	t.Parallel()
	entries := []*snapshot.Entry{{Path: "a", Type: snapshot.TypeDir, Mode: 0o755, MTime: time.Unix(1, 2).UTC()}}
	if !bytes.Equal(writeAll(t, testHeader(), entries), writeAll(t, testHeader(), entries)) {
		t.Fatal("two files of the same input are different")
	}
}

func TestNewWriter_IncompleteHeader_ReturnsError(t *testing.T) {
	t.Parallel()
	tests := map[string]func(h *snapshot.Header){
		"no time":    func(h *snapshot.Header) { h.Time = time.Time{} },
		"no policy":  func(h *snapshot.Header) { h.Policy = "" },
		"no service": func(h *snapshot.Header) { h.Service.ID = "" },
	}
	for label, change := range tests {
		t.Run(label, func(t *testing.T) {
			t.Parallel()
			h := testHeader()
			change(&h)
			if _, err := snapshot.NewWriter(io.Discard, h); err == nil {
				t.Fatal("NewWriter returned no error")
			}
		})
	}
}

func TestWriter_InvalidEntry_ReturnsError(t *testing.T) {
	t.Parallel()
	mtime := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	file := func(change func(e *snapshot.Entry)) *snapshot.Entry {
		e := &snapshot.Entry{Path: "s/a", Type: snapshot.TypeFile, Mode: 0o644, MTime: mtime, Size: 1, SHA256: digest}
		change(e)

		return e
	}
	tests := map[string]*snapshot.Entry{
		"empty path":            file(func(e *snapshot.Entry) { e.Path = "" }),
		"absolute path":         file(func(e *snapshot.Entry) { e.Path = "/s/a" }),
		"trailing slash":        file(func(e *snapshot.Entry) { e.Path = "s/a/" }),
		"double slash":          file(func(e *snapshot.Entry) { e.Path = "s//a" }),
		"dot":                   file(func(e *snapshot.Entry) { e.Path = "s/./a" }),
		"dot dot":               file(func(e *snapshot.Entry) { e.Path = "s/../a" }),
		"nul":                   file(func(e *snapshot.Entry) { e.Path = "s/a\x00" }),
		"no type":               file(func(e *snapshot.Entry) { e.Type = "" }),
		"unknown type":          file(func(e *snapshot.Entry) { e.Type = "door" }),
		"file type bits":        file(func(e *snapshot.Entry) { e.Mode = 0o100644 }),
		"negative size":         file(func(e *snapshot.Entry) { e.Size = -1 }),
		"negative link":         file(func(e *snapshot.Entry) { e.Link = -1 }),
		"unknown problem":       file(func(e *snapshot.Entry) { e.Problem = "lost" }),
		"short digest":          file(func(e *snapshot.Entry) { e.SHA256 = "abc" }),
		"uppercase digest":      file(func(e *snapshot.Entry) { e.SHA256 = strings.ToUpper(digest) }),
		"target on file":        file(func(e *snapshot.Entry) { e.Target = "x" }),
		"year 10000":            file(func(e *snapshot.Entry) { e.MTime = time.Date(10000, 1, 1, 0, 0, 0, 0, time.UTC) }),
		"year -1":               file(func(e *snapshot.Entry) { e.MTime = time.Date(-1, 1, 1, 0, 0, 0, 0, time.UTC) }),
		"user not utf8":         file(func(e *snapshot.Entry) { e.User = "a\xff" }),
		"group not utf8":        file(func(e *snapshot.Entry) { e.Group = "a\xff" }),
		"size on directory":     {Path: "s/d", Type: snapshot.TypeDir, Mode: 0o755, MTime: mtime, Size: 1},
		"digest on symlink":     {Path: "s/l", Type: snapshot.TypeSymlink, Mode: 0o777, MTime: mtime, SHA256: digest},
		"link on directory":     {Path: "s/d", Type: snapshot.TypeDir, Mode: 0o755, MTime: mtime, Link: 1},
		"target on directory":   {Path: "s/d", Type: snapshot.TypeDir, Mode: 0o755, MTime: mtime, Target: "x"},
		"target on unix socket": {Path: "s/d", Type: snapshot.TypeSocket, Mode: 0o755, MTime: mtime, Target: "x"},
	}
	for label, e := range tests {
		t.Run(label, func(t *testing.T) {
			t.Parallel()
			w, err := snapshot.NewWriter(io.Discard, testHeader())
			if err != nil {
				t.Fatal(err)
			}
			if err := w.Write(e); err == nil {
				t.Fatalf("Write(%+v) returned no error", e)
			}
			valid := &snapshot.Entry{Path: "z", Type: snapshot.TypeDir, Mode: 0o755, MTime: mtime}
			if err := w.Write(valid); err == nil {
				t.Fatal("Write after an error returned no error")
			}
			if err := w.Close(); err == nil {
				t.Fatal("Close after an error returned no error")
			}
		})
	}
}

func TestWriter_EntriesOutOfOrder_ReturnsError(t *testing.T) {
	t.Parallel()
	mtime := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	dir := func(path string) *snapshot.Entry {
		return &snapshot.Entry{Path: path, Type: snapshot.TypeDir, Mode: 0o755, MTime: mtime}
	}
	tests := map[string][2]string{
		"same path":                       {"s/a", "s/a"},
		"parent after child":              {"s/a", "s"},
		"byte order":                      {"s/b", "s/a"},
		"slash is after dot":              {"s/a/x", "s/a.b"},
		"stored name order, not original": {"s/a(", "s/a\n"},
	}
	for label, paths := range tests {
		t.Run(label, func(t *testing.T) {
			t.Parallel()
			w, err := snapshot.NewWriter(io.Discard, testHeader())
			if err != nil {
				t.Fatal(err)
			}
			if err := w.Write(dir(paths[0])); err != nil {
				t.Fatalf("Write(%q) returned an error: %v", paths[0], err)
			}
			if err := w.Write(dir(paths[1])); err == nil {
				t.Fatalf("Write(%q) after %q returned no error", paths[1], paths[0])
			}
		})
	}
}

func TestWriter_AfterClose_ReturnsError(t *testing.T) {
	t.Parallel()
	w, err := snapshot.NewWriter(io.Discard, testHeader())
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatalf("Close returned an error: %v", err)
	}
	e := &snapshot.Entry{Path: "a", Type: snapshot.TypeDir, Mode: 0o755, MTime: time.Unix(0, 0).UTC()}
	if err := w.Write(e); err == nil {
		t.Fatal("Write after Close returned no error")
	}
}

func TestComparePaths_Paths_UsesByteOrderOfStoredPaths(t *testing.T) {
	t.Parallel()
	sorted := []string{"s", "s/a", "s/a\n", "s/a(", "s/a.b", "s/a/x", "s/a0", "s/b", "s/あ", "s/\xff"}
	for i := range sorted {
		for j := range sorted {
			got := snapshot.ComparePaths(sorted[i], sorted[j])
			want := 0
			if i < j {
				want = -1
			} else if i > j {
				want = 1
			}
			// "\xff" becomes "%FF", which comes before most characters.
			if strings.Contains(sorted[i]+sorted[j], "\xff") {
				want = strings.Compare(storedname.Encode(sorted[i]), storedname.Encode(sorted[j]))
			}
			if got != want {
				t.Errorf("ComparePaths(%q, %q) = %d, want %d", sorted[i], sorted[j], got, want)
			}
		}
	}
}

func TestNewReader_NotSnapshotFile_ReturnsError(t *testing.T) {
	t.Parallel()
	tests := map[string][]byte{
		"empty":                 {},
		"not gzip":              []byte(headerLine + "\n"),
		"empty gzip":            gzipLines(t),
		"empty first line":      gzipLines(t, ""),
		"not json":              gzipLines(t, "zuke"),
		"array":                 gzipLines(t, "[]"),
		"entry first":           gzipLines(t, `{"path":"a","type":"dir","mode":"0755","uid":0,"gid":0,"mtime":"2026-01-01T00:00:00.000000000Z"}`),
		"newer version":         gzipLines(t, strings.Replace(headerLine, `"zuke_snapshot":1`, `"zuke_snapshot":2`, 1)),
		"version zero":          gzipLines(t, strings.Replace(headerLine, `"zuke_snapshot":1`, `"zuke_snapshot":0`, 1)),
		"version string":        gzipLines(t, strings.Replace(headerLine, `"zuke_snapshot":1`, `"zuke_snapshot":"1"`, 1)),
		"unknown header field":  gzipLines(t, strings.Replace(headerLine, `"policy"`, `"host":"h","policy"`, 1)),
		"time with offset":      gzipLines(t, strings.Replace(headerLine, "20261224T031500Z", "20261224T031500+0900", 1)),
		"time with dashes":      gzipLines(t, strings.Replace(headerLine, "20261224T031500Z", "2026-12-24T03:15:00Z", 1)),
		"time that is not real": gzipLines(t, strings.Replace(headerLine, "20261224T031500Z", "20261232T031500Z", 1)),
		"two values on a line":  gzipLines(t, headerLine+headerLine),
	}
	for label, data := range tests {
		t.Run(label, func(t *testing.T) {
			t.Parallel()
			if _, err := snapshot.NewReader(bytes.NewReader(data)); err == nil {
				t.Fatal("NewReader returned no error")
			} else if errors.Is(err, io.EOF) {
				t.Fatalf("NewReader returned io.EOF, which means a correct end: %v", err)
			}
		})
	}
}

func TestReader_InvalidEntryLine_ReturnsError(t *testing.T) {
	t.Parallel()
	const valid = `{"path":"s/a","type":"file","mode":"0644","uid":1,"gid":2,"mtime":"2026-01-01T00:00:00.000000000Z","size":1,"sha256":"` + digest + `"}`
	replace := func(old, replacement string) string {
		if !strings.Contains(valid, old) {
			panic("the test line does not have " + old)
		}

		return strings.Replace(valid, old, replacement, 1)
	}
	tests := map[string]string{
		"empty line":             "",
		"not json":               "s/a",
		"unknown field":          replace(`"type"`, `"kind":"x","type"`),
		"two values":             valid + valid,
		"path not encoded":       replace(`"s/a"`, `"s/a\n"`),
		"path with lowercase":    replace(`"s/a"`, `"s/a%0a"`),
		"path with letter code":  replace(`"s/a"`, `"s/%41"`),
		"path empty":             replace(`"s/a"`, `""`),
		"path absolute":          replace(`"s/a"`, `"/s/a"`),
		"path with dot dot":      replace(`"s/a"`, `"s/../a"`),
		"no path":                replace(`"path":"s/a",`, ``),
		"unknown type":           replace(`"file"`, `"door"`),
		"no type":                replace(`"type":"file",`, ``),
		"mode number":            replace(`"0644"`, `644`),
		"mode three digits":      replace(`"0644"`, `"644"`),
		"mode not octal":         replace(`"0644"`, `"0888"`),
		"mode with type bits":    replace(`"0644"`, `"100644"`),
		"no mode":                replace(`"mode":"0644",`, ``),
		"no uid":                 replace(`"uid":1,`, ``),
		"no gid":                 replace(`"gid":2,`, ``),
		"negative uid":           replace(`"uid":1,`, `"uid":-1,`),
		"mtime without fraction": replace(`00:00:00.000000000Z`, `00:00:00Z`),
		"mtime with offset":      replace(`00:00:00.000000000Z`, `00:00:00.000000000+09:00`),
		"mtime number":           replace(`"2026-01-01T00:00:00.000000000Z"`, `1767225600`),
		"no mtime":               replace(`"mtime":"2026-01-01T00:00:00.000000000Z",`, ``),
		"file without size":      replace(`"size":1,`, ``),
		"null size":              replace(`"size":1,`, `"size":null,`),
		"negative size":          replace(`"size":1,`, `"size":-1,`),
		"fraction size":          replace(`"size":1,`, `"size":1.5,`),
		"short digest":           replace(digest, "abc"),
		"unknown problem":        replace(`"size":1,`, `"size":1,"problem":"lost",`),
		"xattr not base64":       replace(`"size":1,`, `"xattrs":{"user.a":"***"},"size":1,`),
		"xattr name not encoded": replace(`"size":1,`, `"xattrs":{"user.a\n":"AA=="},"size":1,`),
		"target on file":         replace(`"size":1,`, `"size":1,"target":"x",`),
		"size on directory":      replace(`"file"`, `"dir"`),
	}
	for label, line := range tests {
		t.Run(label, func(t *testing.T) {
			t.Parallel()
			_, entries, err := readAll(gzipLines(t, headerLine, line))
			if err == nil {
				t.Fatalf("reading returned no error, entries = %+v", entries)
			}
			if len(entries) != 0 {
				t.Fatalf("reading returned the entry %+v before the error", entries[0])
			}
		})
	}
	t.Run("the test line is valid", func(t *testing.T) {
		t.Parallel()
		_, entries, err := readAll(gzipLines(t, headerLine, valid))
		if err != nil || len(entries) != 1 {
			t.Fatalf("reading returned %d entries and the error %v", len(entries), err)
		}
	})
}

func TestReader_EntriesOutOfOrder_ReturnsError(t *testing.T) {
	t.Parallel()
	line := func(path string) string {
		return `{"path":"` + path + `","type":"dir","mode":"0755","uid":0,"gid":0,"mtime":"2026-01-01T00:00:00.000000000Z"}`
	}
	for label, paths := range map[string][2]string{
		"same path":          {"s/a", "s/a"},
		"byte order":         {"s/b", "s/a"},
		"slash is after dot": {"s/a/x", "s/a.b"},
	} {
		t.Run(label, func(t *testing.T) {
			t.Parallel()
			_, entries, err := readAll(gzipLines(t, headerLine, line(paths[0]), line(paths[1])))
			if err == nil || len(entries) != 1 {
				t.Fatalf("reading returned %d entries and the error %v, want 1 entry and an error", len(entries), err)
			}
		})
	}
}

func TestReader_LastLineWithoutNewline_ReturnsError(t *testing.T) {
	t.Parallel()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	line := `{"path":"s","type":"dir","mode":"0755","uid":0,"gid":0,"mtime":"2026-01-01T00:00:00.000000000Z"}`
	if _, err := gz.Write([]byte(headerLine + "\n" + line)); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	_, entries, err := readAll(buf.Bytes())
	if err == nil || len(entries) != 0 {
		t.Fatalf("reading returned %d entries and the error %v, want an error", len(entries), err)
	}
}

func TestReader_AfterError_ReturnsSameError(t *testing.T) {
	t.Parallel()
	r, err := snapshot.NewReader(bytes.NewReader(gzipLines(t, headerLine, "x")))
	if err != nil {
		t.Fatal(err)
	}
	_, first := r.Next()
	_, second := r.Next()
	if first == nil || second == nil || first.Error() != second.Error() {
		t.Fatalf("errors = %v, %v, want the same error two times", first, second)
	}
}

func TestFileName_Time_RoundTrips(t *testing.T) {
	t.Parallel()
	jst := time.FixedZone("JST", 9*3600)
	at := time.Date(2026, 12, 24, 12, 15, 0, 999, jst)
	name := snapshot.FileName(at)
	if name != "20261224T031500Z.jsonl.gz" {
		t.Fatalf("FileName = %q, want the UTC time 20261224T031500Z.jsonl.gz", name)
	}
	back, err := snapshot.ParseFileName(name)
	if err != nil || !back.Equal(at.Truncate(time.Second)) {
		t.Fatalf("ParseFileName = %v, %v", back, err)
	}
}

func TestParseFileName_OtherName_ReturnsError(t *testing.T) {
	t.Parallel()
	for _, name := range []string{
		"", "20261224T031500Z", "20261224T031500Z.jsonl", "20261224T031500Z.json.gz", "2026-12-24T03:15:00Z.jsonl.gz",
		"20261224T031500.jsonl.gz", "20261224T0315Z.jsonl.gz", "20261224T031500Z.jsonl.gz.tmp", "x20261224T031500Z.jsonl.gz",
		"20261224t031500z.jsonl.gz", "20261224T031500Z .jsonl.gz", "20261324T031500Z.jsonl.gz", "20261224T031560Z.jsonl.gz",
	} {
		if got, err := snapshot.ParseFileName(name); err == nil {
			t.Errorf("ParseFileName(%q) = %v, want an error", name, got)
		}
	}
}

func TestNormalizeMTime_Time_ReturnsUTCInsideYears0To9999(t *testing.T) {
	t.Parallel()
	jst := time.FixedZone("JST", 9*3600)
	in := time.Date(2026, 12, 24, 12, 0, 0, 5, jst)
	got := snapshot.NormalizeMTime(in)
	if !got.Equal(in) || got.Location() != time.UTC {
		t.Errorf("NormalizeMTime(%v) = %v, want the same instant in UTC", in, got)
	}
	low := snapshot.NormalizeMTime(time.Unix(-1<<40, 0))
	if low.Year() != 0 {
		t.Errorf("NormalizeMTime of a time before year 0 = %v", low)
	}
	high := snapshot.NormalizeMTime(time.Unix(1<<40, 0))
	if high.Year() != 9999 || high.Nanosecond() != 999999999 {
		t.Errorf("NormalizeMTime of a time after year 9999 = %v", high)
	}
}

// anyComponent generates one name of a file. Many names have bytes that the
// stored name replaces.
func anyComponent() *rapid.Generator[string] {
	return rapid.OneOf(
		rapid.SampledFrom([]string{
			"a", "b", "a b", "a.b", "a(", "100%", "%0A", "a\nb", "a\\b", "\xff", "a\xe3\x81", "あ", "🍣", "-", "~", "a\tb", "\x7f",
		}),
		rapid.StringMatching(`[a-c.% \n\\-]{1,4}`),
		rapid.Map(rapid.SliceOfN(rapid.ByteRange(1, 255), 1, 3), func(b []byte) string { return string(b) }),
	).Filter(func(s string) bool {
		return s != "." && s != ".." && !strings.Contains(s, "/")
	})
}

func anyMTime() *rapid.Generator[time.Time] {
	return rapid.OneOf(
		rapid.Map(rapid.Int64Range(-62167219200, 253402300799), func(sec int64) time.Time { return time.Unix(sec, 0).UTC() }),
		rapid.Custom(func(t *rapid.T) time.Time {
			sec := rapid.Int64Range(0, 4102444800).Draw(t, "sec")
			nsec := rapid.Int64Range(0, 999999999).Draw(t, "nsec")

			return time.Unix(sec, nsec).UTC()
		}),
	)
}

// anyEntries generates valid entries in the order of a snapshot file.
func anyEntries() *rapid.Generator[[]*snapshot.Entry] {
	return rapid.Custom(func(t *rapid.T) []*snapshot.Entry {
		paths := rapid.SliceOfNDistinct(
			rapid.Map(rapid.SliceOfN(anyComponent(), 1, 4), func(c []string) string { return strings.Join(c, "/") }),
			0, 12, storedname.Encode,
		).Draw(t, "paths")
		slices.SortFunc(paths, snapshot.ComparePaths)
		entries := make([]*snapshot.Entry, 0, len(paths))
		for _, p := range paths {
			e := &snapshot.Entry{
				Path:    p,
				Type:    rapid.SampledFrom([]snapshot.Type{snapshot.TypeFile, snapshot.TypeFile, snapshot.TypeDir, snapshot.TypeSymlink, snapshot.TypeFIFO, snapshot.TypeSocket, snapshot.TypeChar, snapshot.TypeBlock}).Draw(t, "type"),
				Mode:    rapid.Uint32Range(0, 0o7777).Draw(t, "mode"),
				UID:     rapid.Uint32().Draw(t, "uid"),
				GID:     rapid.Uint32().Draw(t, "gid"),
				User:    rapid.SampledFrom([]string{"", "svc", "ユーザー", `a"b`}).Draw(t, "user"),
				Group:   rapid.SampledFrom([]string{"", "svc", "<g>&"}).Draw(t, "group"),
				MTime:   anyMTime().Draw(t, "mtime"),
				Problem: rapid.SampledFrom([]snapshot.Problem{"", "", "", snapshot.ProblemUnreadable, snapshot.ProblemChanging, snapshot.ProblemNameTooLong}).Draw(t, "problem"),
			}
			if rapid.Bool().Draw(t, "hasXattrs") {
				e.Xattrs = map[string][]byte{}
				for range rapid.IntRange(1, 3).Draw(t, "xattrs") {
					name := "user." + anyComponent().Draw(t, "xattrName")
					e.Xattrs[name] = rapid.SliceOfN(rapid.Byte(), 0, 8).Draw(t, "xattrValue")
				}
			}
			switch e.Type {
			case snapshot.TypeFile:
				e.Size = rapid.Int64Range(0, 1<<50).Draw(t, "size")
				if rapid.Bool().Draw(t, "hasDigest") {
					e.SHA256 = rapid.StringMatching(`[0-9a-f]{64}`).Draw(t, "sha256")
				}
				e.Link = rapid.IntRange(0, 3).Draw(t, "link")
			case snapshot.TypeSymlink:
				e.Target = rapid.OneOf(anyComponent(), rapid.Just("../a/b"), rapid.Just("/abs/\xff")).Draw(t, "target")
			}
			entries = append(entries, e)
		}

		return entries
	})
}

// normalize makes an empty map equal to a nil map for a comparison.
func normalize(entries []*snapshot.Entry) []snapshot.Entry {
	out := make([]snapshot.Entry, 0, len(entries))
	for _, e := range entries {
		c := *e
		if len(c.Xattrs) == 0 {
			c.Xattrs = nil
		}
		for k, v := range c.Xattrs {
			if len(v) == 0 {
				c.Xattrs[k] = []byte{}
			}
		}
		out = append(out, c)
	}

	return out
}

func TestWriter_Property_ReaderReturnsSameEntries(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(t *rapid.T) {
		entries := anyEntries().Draw(t, "entries")
		data := writeAll(t, testHeader(), entries)
		h, got, err := readAll(data)
		if err != nil {
			t.Fatalf("reading returned an error: %v", err)
		}
		if !reflect.DeepEqual(h, testHeader()) {
			t.Fatalf("header = %+v, want %+v", h, testHeader())
		}
		if !reflect.DeepEqual(normalize(got), normalize(entries)) {
			t.Fatalf("entries = %+v, want %+v", normalize(got), normalize(entries))
		}
	})
}

func TestWriter_Property_LinesAreJSONWithStoredPathsInByteOrder(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(t *rapid.T) {
		entries := anyEntries().Draw(t, "entries")
		ls := lines(t, writeAll(t, testHeader(), entries))
		if len(ls) != len(entries)+1 {
			t.Fatalf("the file has %d lines, want %d", len(ls), len(entries)+1)
		}
		var paths []string
		for i, l := range ls {
			if !utf8.ValidString(l) {
				t.Fatalf("line %d is not valid UTF-8: %q", i+1, l)
			}
			for _, r := range l {
				if r < 0x20 || r == 0x7f {
					t.Fatalf("line %d has a control character: %q", i+1, l)
				}
			}
			var obj map[string]any
			if err := json.Unmarshal([]byte(l), &obj); err != nil {
				t.Fatalf("line %d is not a JSON object: %v", i+1, err)
			}
			if i == 0 {
				continue
			}
			p, _ := obj["path"].(string)
			if want := storedname.Encode(entries[i-1].Path); p != want {
				t.Fatalf("line %d has the path %q, want the stored name %q", i+1, p, want)
			}
			paths = append(paths, p)
		}
		if !slices.IsSorted(paths) {
			t.Fatalf("the paths are not in byte order: %q", paths)
		}
	})
}

func TestReader_Property_TruncatedFileNeverEndsWithoutError(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(t *rapid.T) {
		entries := anyEntries().Draw(t, "entries")
		data := writeAll(t, testHeader(), entries)
		cut := rapid.IntRange(0, len(data)-1).Draw(t, "cut")
		_, got, err := readAll(data[:cut])
		if err == nil {
			t.Fatalf("reading the first %d of %d bytes returned no error and %d entries", cut, len(data), len(got))
		}
		if errors.Is(err, io.EOF) {
			t.Fatalf("reading a truncated file returned io.EOF, which means a correct end")
		}
	})
}

func TestReader_Property_CorruptedFileNeverReturnsDifferentEntriesWithoutError(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(t *rapid.T) {
		entries := anyEntries().Draw(t, "entries")
		data := slices.Clone(writeAll(t, testHeader(), entries))
		pos := rapid.IntRange(0, len(data)-1).Draw(t, "pos")
		data[pos] ^= byte(rapid.IntRange(1, 255).Draw(t, "flip"))
		h, got, err := readAll(data)
		if err != nil {
			return
		}
		if !reflect.DeepEqual(h, testHeader()) || !reflect.DeepEqual(normalize(got), normalize(entries)) {
			t.Fatalf("a changed byte at %d gave different content without an error", pos)
		}
	})
}

func TestReader_LargeXattrValue_ReadsLongLine(t *testing.T) {
	t.Parallel()
	value := bytes.Repeat([]byte{0xAB}, 200<<10)
	entries := []*snapshot.Entry{{
		Path: "s", Type: snapshot.TypeDir, Mode: 0o755, MTime: time.Unix(0, 0).UTC(),
		Xattrs: map[string][]byte{"user.big": value},
	}}
	data := writeAll(t, testHeader(), entries)
	_, got, err := readAll(data)
	if err != nil {
		t.Fatalf("reading returned an error: %v", err)
	}
	if len(got) != 1 || !bytes.Equal(got[0].Xattrs["user.big"], value) {
		t.Fatal("the long line did not round-trip")
	}
	// A line is longer than the default buffer of bufio.Scanner.
	gz, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	br := bufio.NewReader(gz)
	if _, err := br.ReadString('\n'); err != nil {
		t.Fatal(err)
	}
	long, err := br.ReadString('\n')
	if err != nil || len(long) < bufio.MaxScanTokenSize {
		t.Fatalf("the entry line has %d bytes, want more than %d", len(long), bufio.MaxScanTokenSize)
	}
}
