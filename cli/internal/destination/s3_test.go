package destination_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/minio/minio-go/v7"
	"pgregory.net/rapid"

	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/destination/destinationtest"
)

// s3MinPartSize is the smallest size that S3 allows for a part that is not
// the last part.
const s3MinPartSize = 5 << 20

func TestS3_Conformance(t *testing.T) {
	t.Parallel()
	destinationtest.Run(t, destinationtest.Options{
		New: func(t *testing.T) destination.Destination {
			return destinationtest.NewS3(t)
		},
		ReportsMTime: false,
		// The key has more than 1024 bytes, and no part has more than 255.
		TooLongName: "current/" + strings.Repeat(strings.Repeat("n", 100)+"/", 10) + "n",
	})
}

func TestNewS3_InvalidArgument_ReturnsError(t *testing.T) {
	dir := t.TempDir()
	writeFile := func(name, content string) string {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}

		return path
	}
	keys := "aws_access_key_id = key\naws_secret_access_key = secret\n"
	valid := destination.S3Config{
		Endpoint: "https://s3.example.org", Bucket: "bucket", Place: "service",
		CredentialsFile: writeFile("valid", "[default]\n"+keys),
	}
	if _, err := destination.NewS3(valid, "daily"); err != nil {
		t.Fatalf("NewS3 returned an error for a valid configuration: %v", err)
	}
	// The environment of the host must not select another profile.
	t.Setenv("AWS_PROFILE", "other")
	if _, err := destination.NewS3(valid, "daily"); err != nil {
		t.Fatalf("NewS3 with AWS_PROFILE returned an error: %v", err)
	}
	noDefault := writeFile("no-default", "[other]\n"+keys)
	noSecret := writeFile("no-secret", "[default]\naws_access_key_id = key\n")
	empty := writeFile("empty", "")
	tests := map[string]func(*destination.S3Config, *string){
		"endpoint without scheme": func(c *destination.S3Config, _ *string) { c.Endpoint = "s3.example.org" },
		"endpoint with a path":    func(c *destination.S3Config, _ *string) { c.Endpoint = "https://s3.example.org/path" },
		"endpoint with a query":   func(c *destination.S3Config, _ *string) { c.Endpoint = "https://s3.example.org?x=1" },
		"endpoint with a user":    func(c *destination.S3Config, _ *string) { c.Endpoint = "https://user@s3.example.org" },
		"endpoint of another scheme": func(c *destination.S3Config, _ *string) {
			c.Endpoint = "ftp://s3.example.org"
		},
		"no bucket":             func(c *destination.S3Config, _ *string) { c.Bucket = "" },
		"place with a dot part": func(c *destination.S3Config, _ *string) { c.Place = "a/../b" },
		"place with an empty part": func(c *destination.S3Config, _ *string) {
			c.Place = "a//b"
		},
		"credentials file that does not exist": func(c *destination.S3Config, _ *string) {
			c.CredentialsFile = filepath.Join(dir, "missing")
		},
		"credentials file without the default profile": func(c *destination.S3Config, _ *string) { c.CredentialsFile = noDefault },
		"credentials file without the secret key":      func(c *destination.S3Config, _ *string) { c.CredentialsFile = noSecret },
		"empty credentials file":                       func(c *destination.S3Config, _ *string) { c.CredentialsFile = empty },
		"empty sub":                                    func(_ *destination.S3Config, sub *string) { *sub = "" },
		"sub with a slash":                             func(_ *destination.S3Config, sub *string) { *sub = "a/b" },
		"sub is two dots":                              func(_ *destination.S3Config, sub *string) { *sub = ".." },
	}
	for name, change := range tests {
		t.Run(name, func(t *testing.T) {
			cfg, sub := valid, "daily"
			change(&cfg, &sub)
			if _, err := destination.NewS3(cfg, sub); err == nil {
				t.Fatal("NewS3 returned no error")
			}
		})
	}
}

// pattern returns size bytes that differ between positions, so that a part
// in a wrong place changes the digest.
func pattern(size int) []byte {
	out := make([]byte, size)
	seed := sha256.Sum256([]byte("zuke"))
	for i := 0; i < size; i += len(seed) {
		copy(out[i:], seed[:])
		seed = sha256.Sum256(seed[:])
	}

	return out
}

func readAll(t *testing.T, d destination.Destination, name string) []byte {
	t.Helper()
	rc, err := d.Get(context.Background(), name)
	if err != nil {
		t.Fatalf("Get(%q) returned an error: %v", name, err)
	}
	defer func() { _ = rc.Close() }()
	data, err := io.ReadAll(rc)
	if err != nil {
		t.Fatalf("reading %q returned an error: %v", name, err)
	}

	return data
}

func uploads(t *testing.T, d *destination.S3) int {
	t.Helper()
	n, err := d.Uploads(context.Background())
	if err != nil {
		t.Fatalf("listing the uploads returned an error: %v", err)
	}

	return n
}

// oneByteReader returns one byte for each call, so that a part never comes
// from one read.
type chunkReader struct {
	r     io.Reader
	chunk int
}

func (c *chunkReader) Read(p []byte) (int, error) {
	if len(p) > c.chunk {
		p = p[:c.chunk]
	}

	return c.r.Read(p)
}

func TestS3_Put_SizesAroundThePartSize_StoresTheContent(t *testing.T) {
	t.Parallel()
	d := destinationtest.NewS3(t)
	d.SetPartSize(s3MinPartSize)
	ctx := context.Background()
	mtime := time.Date(2026, 12, 24, 3, 10, 21, 123456789, time.UTC)
	sizes := []int{0, 1, s3MinPartSize - 1, s3MinPartSize, s3MinPartSize + 1, 2*s3MinPartSize - 1, 2 * s3MinPartSize, 2*s3MinPartSize + 1}
	all := pattern(2*s3MinPartSize + 1)
	for _, size := range sizes {
		name := "current/size-" + time.Duration(size).String()
		want := all[:size]
		// The size hint is wrong on purpose: Put stores what the reader returns.
		r := &chunkReader{r: bytes.NewReader(want), chunk: 1 << 20}
		if err := d.Put(ctx, name, r, destination.PutOptions{MTime: mtime, Size: 7}); err != nil {
			t.Fatalf("Put of %d bytes returned an error: %v", size, err)
		}
		if got := readAll(t, d, name); !bytes.Equal(got, want) {
			t.Errorf("Get returned %d bytes with another content for a Put of %d bytes", len(got), size)
		}
	}
	for obj, err := range d.ListMTime(ctx, "current", time.Time{}) {
		if err != nil {
			t.Fatalf("ListMTime returned an error: %v", err)
		}
		if !obj.MTime.Equal(mtime) {
			t.Errorf("%q has the time %v, want %v", obj.Name, obj.MTime, mtime)
		}
	}
	if n := uploads(t, d); n != 0 {
		t.Errorf("the destination has %d uploads that are not complete", n)
	}
}

func TestS3_Put_ReaderFailsAfterAPart_KeepsOldAndLeavesNoUpload(t *testing.T) {
	t.Parallel()
	d := destinationtest.NewS3(t)
	d.SetPartSize(s3MinPartSize)
	ctx := context.Background()
	if err := d.Put(ctx, "current/a", strings.NewReader("old"), destination.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	readErr := errors.New("the source file cannot be read")
	r := io.MultiReader(bytes.NewReader(pattern(s3MinPartSize+s3MinPartSize/2)), &errReader{err: readErr})
	if err := d.Put(ctx, "current/a", r, destination.PutOptions{}); !errors.Is(err, readErr) {
		t.Fatalf("Put returned %v, want the error of the reader", err)
	}
	if got := string(readAll(t, d, "current/a")); got != "old" {
		t.Errorf("Get returned %d bytes after a failed Put, want the old content", len(got))
	}
	if n := uploads(t, d); n != 0 {
		t.Errorf("the destination has %d uploads that are not complete", n)
	}
}

type errReader struct{ err error }

func (e *errReader) Read([]byte) (int, error) { return 0, e.err }

func TestS3_Put_ContextEndsAfterAPart_KeepsOldAndLeavesNoUpload(t *testing.T) {
	t.Parallel()
	d := destinationtest.NewS3(t)
	d.SetPartSize(s3MinPartSize)
	if err := d.Put(context.Background(), "current/a", strings.NewReader("old"), destination.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	r := io.MultiReader(bytes.NewReader(pattern(s3MinPartSize+1)), &cancelReader{cancel: cancel}, bytes.NewReader(pattern(s3MinPartSize)))
	if err := d.Put(ctx, "current/a", r, destination.PutOptions{}); !errors.Is(err, context.Canceled) {
		t.Fatalf("Put returned %v, want context.Canceled", err)
	}
	if got := string(readAll(t, d, "current/a")); got != "old" {
		t.Errorf("Get returned %d bytes after a stopped Put, want the old content", len(got))
	}
	if n := uploads(t, d); n != 0 {
		t.Errorf("the destination has %d uploads that are not complete", n)
	}
}

// cancelReader cancels a context when Put reaches it.
type cancelReader struct{ cancel context.CancelFunc }

func (c *cancelReader) Read([]byte) (int, error) {
	c.cancel()

	return 0, io.EOF
}

func TestS3_RemoveTemp_UploadsOfAStoppedRun_CancelsThem(t *testing.T) {
	t.Parallel()
	d := destinationtest.NewS3(t)
	ctx := context.Background()
	if err := d.Put(ctx, "current/a", strings.NewReader("a"), destination.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"current/a", "current/b", "history/t/c"} {
		if err := d.StartUpload(ctx, name); err != nil {
			t.Fatalf("starting an upload returned an error: %v", err)
		}
	}
	if n := uploads(t, d); n != 3 {
		t.Fatalf("the destination has %d uploads before RemoveTemp, want 3", n)
	}
	if err := d.RemoveTemp(ctx); err != nil {
		t.Fatalf("RemoveTemp returned an error: %v", err)
	}
	if n := uploads(t, d); n != 0 {
		t.Errorf("the destination has %d uploads after RemoveTemp", n)
	}
	if got := string(readAll(t, d, "current/a")); got != "a" {
		t.Errorf("RemoveTemp changed a file to %q", got)
	}
	if err := d.RemoveTemp(ctx); err != nil {
		t.Fatalf("the second RemoveTemp returned an error: %v", err)
	}
}

func TestS3_CopyParts_LargeObject_CopiesContentAndTime(t *testing.T) {
	t.Parallel()
	d := destinationtest.NewS3(t)
	d.SetPartSize(s3MinPartSize)
	d.SetCopyPartSize(s3MinPartSize)
	ctx := context.Background()
	mtime := time.Date(2026, 12, 24, 3, 10, 21, 123456789, time.UTC)
	for _, size := range []int{2 * s3MinPartSize, 2*s3MinPartSize + 1} {
		want := pattern(size)
		if err := d.Put(ctx, "current/large", bytes.NewReader(want), destination.PutOptions{MTime: mtime}); err != nil {
			t.Fatalf("Put returned an error: %v", err)
		}
		if err := d.Put(ctx, "history/t/large", strings.NewReader("older"), destination.PutOptions{}); err != nil {
			t.Fatalf("Put returned an error: %v", err)
		}
		if err := d.CopyParts(ctx, "current/large", "history/t/large"); err != nil {
			t.Fatalf("the copy of %d bytes returned an error: %v", size, err)
		}
		if got := readAll(t, d, "history/t/large"); !bytes.Equal(got, want) {
			t.Errorf("the copy has %d bytes with another content, want the %d bytes of the source", len(got), size)
		}
		for obj, err := range d.ListMTime(ctx, "history", time.Time{}) {
			if err != nil {
				t.Fatalf("ListMTime returned an error: %v", err)
			}
			if !obj.MTime.Equal(mtime) {
				t.Errorf("the copy has the time %v, want the time of the source %v", obj.MTime, mtime)
			}
		}
	}
	if n := uploads(t, d); n != 0 {
		t.Errorf("the destination has %d uploads that are not complete", n)
	}
}

func TestS3_ListMTime_Since_ReadsOnlyTheFilesStoredLater(t *testing.T) {
	t.Parallel()
	d := destinationtest.NewS3(t)
	ctx := context.Background()
	times := map[string]time.Time{
		"current/a/nanoseconds": time.Date(2026, 12, 24, 3, 10, 21, 123456789, time.UTC),
		"current/b":             time.Date(1970, 1, 1, 0, 0, 1, 0, time.UTC),
		"current/before-1970":   time.Date(1969, 7, 20, 20, 17, 40, 500, time.UTC),
		"current/future":        time.Date(2100, 1, 1, 0, 0, 0, 0, time.UTC),
	}
	for name, mtime := range times {
		if err := d.Put(ctx, name, strings.NewReader("x"), destination.PutOptions{MTime: mtime}); err != nil {
			t.Fatalf("Put(%q) returned an error: %v", name, err)
		}
	}
	if err := d.PutWithoutMTime(ctx, "current/no-time", "x"); err != nil {
		t.Fatalf("Put returned an error: %v", err)
	}
	times["current/no-time"] = time.Time{}
	want := make([]string, 0, len(times))
	for name := range times {
		want = append(want, name)
	}
	slices.Sort(want)

	var listed []destination.Object
	for obj, err := range d.List(ctx, "current") {
		if err != nil {
			t.Fatalf("List returned an error: %v", err)
		}
		if !obj.MTime.IsZero() {
			t.Errorf("List returned the time %v for %q, want no time", obj.MTime, obj.Name)
		}
		if time.Since(obj.Stored).Abs() > time.Hour {
			t.Errorf("List returned the stored time %v for %q, want a time near now", obj.Stored, obj.Name)
		}
		listed = append(listed, obj)
	}

	var got []string
	for obj, err := range d.ListMTime(ctx, "current", time.Time{}) {
		if err != nil {
			t.Fatalf("ListMTime returned an error: %v", err)
		}
		got = append(got, obj.Name)
		if !obj.MTime.Equal(times[obj.Name]) {
			t.Errorf("ListMTime returned the time %v for %q, want %v", obj.MTime, obj.Name, times[obj.Name])
		}
	}
	if !slices.Equal(got, want) {
		t.Fatalf("ListMTime returned %q, want %q", got, want)
	}

	// No file is as new as a time after the newest stored time.
	later := listed[0].Stored
	for _, obj := range listed {
		if obj.Stored.After(later) {
			later = obj.Stored
		}
	}
	got = got[:0]
	for obj, err := range d.ListMTime(ctx, "current", later.Add(time.Second)) {
		if err != nil {
			t.Fatalf("ListMTime returned an error: %v", err)
		}
		got = append(got, obj.Name)
		if !obj.MTime.IsZero() {
			t.Errorf("ListMTime returned the time %v for %q, which the destination stored before since", obj.MTime, obj.Name)
		}
	}
	if !slices.Equal(got, want) {
		t.Fatalf("ListMTime with a later since returned %q, want %q", got, want)
	}

	// A caller can stop the list before the end.
	count := 0
	for _, err := range d.ListMTime(ctx, "current", time.Time{}) {
		if err != nil {
			t.Fatalf("ListMTime returned an error: %v", err)
		}
		count++
		if count == 2 {
			break
		}
	}
	if count != 2 {
		t.Fatalf("the stopped list returned %d files, want 2", count)
	}

	canceled, cancel := context.WithCancel(ctx)
	cancel()
	var listErr error
	for _, err := range d.ListMTime(canceled, "current", time.Time{}) {
		listErr = err
	}
	if !errors.Is(listErr, context.Canceled) {
		t.Errorf("ListMTime with a canceled context returned %v, want context.Canceled", listErr)
	}
}

func TestS3_ListMTime_ManyFiles_KeepsTheOrderOfList(t *testing.T) {
	t.Parallel()
	d := destinationtest.NewS3(t)
	ctx := context.Background()
	const n = 300
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for i := range n {
		name := "current/" + strings.Repeat("d/", i%3) + time.Duration(i).String()
		if err := d.Put(ctx, name, strings.NewReader("x"), destination.PutOptions{MTime: base.Add(time.Duration(i) * time.Second)}); err != nil {
			t.Fatalf("Put returned an error: %v", err)
		}
	}
	var want []string
	for obj, err := range d.List(ctx, "") {
		if err != nil {
			t.Fatalf("List returned an error: %v", err)
		}
		want = append(want, obj.Name)
	}
	var got []string
	for obj, err := range d.ListMTime(ctx, "", time.Time{}) {
		if err != nil {
			t.Fatalf("ListMTime returned an error: %v", err)
		}
		got = append(got, obj.Name)
		i, err := time.ParseDuration(obj.Name[strings.LastIndex(obj.Name, "/")+1:])
		if err != nil {
			t.Fatal(err)
		}
		if wantTime := base.Add(i * time.Second); !obj.MTime.Equal(wantTime) {
			t.Errorf("ListMTime returned the time %v for %q, want %v", obj.MTime, obj.Name, wantTime)
		}
	}
	if len(want) != n || !slices.Equal(got, want) {
		t.Fatalf("ListMTime returned %d files in another order than the %d files of List", len(got), len(want))
	}
}

func TestS3_Put_PartOfTheNameIsTooLongForTheServer_ReturnsErrNameTooLong(t *testing.T) {
	t.Parallel()
	// The S3 server of the development environment allows 255 bytes for one
	// part of a key. Its answer must become ErrNameTooLong, so that a run
	// marks the file and continues.
	d := destinationtest.NewS3(t)
	ctx := context.Background()
	if err := d.Put(ctx, "current/a", strings.NewReader("a"), destination.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	name := "current/" + strings.Repeat("n", 256)
	if err := d.Put(ctx, name, strings.NewReader("x"), destination.PutOptions{}); !errors.Is(err, destination.ErrNameTooLong) {
		t.Errorf("Put returned %v, want ErrNameTooLong", err)
	}
	if err := d.Copy(ctx, "current/a", name); !errors.Is(err, destination.ErrNameTooLong) {
		t.Errorf("Copy returned %v, want ErrNameTooLong", err)
	}
	if err := d.Move(ctx, "current/a", name); !errors.Is(err, destination.ErrNameTooLong) {
		t.Errorf("Move returned %v, want ErrNameTooLong", err)
	}
	if got := string(readAll(t, d, "current/a")); got != "a" {
		t.Errorf("a failed Move changed the source to %q", got)
	}
}

func TestS3MTime_KnownTimes_UsesSecondsWithFraction(t *testing.T) {
	t.Parallel()
	tests := map[string]time.Time{
		"1700000000.123456789": time.Unix(1700000000, 123456789),
		"1700000000":           time.Unix(1700000000, 0),
		"1.5":                  time.Unix(1, 500000000),
		"0":                    time.Unix(0, 0),
		"0.000000001":          time.Unix(0, 1),
		"-0.5":                 time.Unix(-1, 500000000),
		"-14182940":            time.Unix(-14182940, 0),
		"-14182939.75":         time.Unix(-14182940, 250000000),
	}
	for text, tm := range tests {
		if got := destination.FormatS3MTime(tm); got != text {
			t.Errorf("FormatS3MTime(%v) = %q, want %q", tm.UTC(), got, text)
		}
		if got := destination.ParseS3MTime(text); !got.Equal(tm) {
			t.Errorf("ParseS3MTime(%q) = %v, want %v", text, got.UTC(), tm.UTC())
		}
	}
	// A time with more digits than a nanosecond loses the rest.
	if got := destination.ParseS3MTime("1.1234567894"); !got.Equal(time.Unix(1, 123456789)) {
		t.Errorf("ParseS3MTime with ten digits = %v", got)
	}
	for _, text := range []string{"", "abc", "1.x", "--1", "1.-5", "+1", " 1", "1e9", "."} {
		if got := destination.ParseS3MTime(text); !got.IsZero() {
			t.Errorf("ParseS3MTime(%q) = %v, want the zero time", text, got)
		}
	}
}

func TestS3MTime_AnyTime_ParseReturnsTheFormattedTime(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(rt *rapid.T) {
		// The range covers the years 0001 to 9999.
		sec := rapid.Int64Range(-62135596800, 253402300799).Draw(rt, "sec")
		nsec := rapid.Int64Range(0, 999999999).Draw(rt, "nsec")
		tm := time.Unix(sec, nsec)
		text := destination.FormatS3MTime(tm)
		if got := destination.ParseS3MTime(text); !got.Equal(tm) {
			rt.Fatalf("ParseS3MTime(FormatS3MTime(%v)) = %v (text %q)", tm.UTC(), got.UTC(), text)
		}
	})
}

func TestS3Temporary_Errors_TellsWhichCanPass(t *testing.T) {
	t.Parallel()
	temporary := map[string]error{
		"internal error":      minio.ErrorResponse{StatusCode: http.StatusInternalServerError, Code: "InternalError"},
		"service unavailable": minio.ErrorResponse{StatusCode: http.StatusServiceUnavailable, Code: "ServiceUnavailable"},
		"slow down":           minio.ErrorResponse{StatusCode: http.StatusServiceUnavailable, Code: "SlowDown"},
		"too many requests":   minio.ErrorResponse{StatusCode: http.StatusTooManyRequests},
		"request timeout":     minio.ErrorResponse{StatusCode: http.StatusBadRequest, Code: "RequestTimeout"},
		"connection refused":  &url.Error{Op: "Put", URL: "http://s3", Err: errors.New("connection refused")},
		"unexpected end":      io.ErrUnexpectedEOF,
	}
	for name, err := range temporary {
		if !destination.S3Temporary(err) {
			t.Errorf("%s: S3Temporary returned false", name)
		}
	}
	permanent := map[string]error{
		"no such key":     minio.ErrorResponse{StatusCode: http.StatusNotFound, Code: "NoSuchKey"},
		"access denied":   minio.ErrorResponse{StatusCode: http.StatusForbidden, Code: "AccessDenied"},
		"bad digest":      minio.ErrorResponse{StatusCode: http.StatusBadRequest, Code: "BadDigest"},
		"not implemented": minio.ErrorResponse{StatusCode: http.StatusNotImplemented, Code: "NotImplemented"},
		"other error":     errors.New("the name is not valid"),
	}
	for name, err := range permanent {
		if destination.S3Temporary(err) {
			t.Errorf("%s: S3Temporary returned true", name)
		}
	}
}

func TestRetry_Failures_CallsAgainOnlyWhileTheErrorCanPass(t *testing.T) {
	t.Parallel()
	errTemporary := errors.New("temporary")
	errPermanent := errors.New("permanent")
	isTemporary := func(err error) bool { return errors.Is(err, errTemporary) }
	waits := []time.Duration{time.Millisecond, time.Millisecond}
	tests := map[string]struct {
		results   []error
		wantCalls int
		wantErr   error
	}{
		"success":                    {[]error{nil}, 1, nil},
		"success after two failures": {[]error{errTemporary, errTemporary, nil}, 3, nil},
		"gives up after the waits":   {[]error{errTemporary, errTemporary, errTemporary, nil}, 3, errTemporary},
		"permanent error":            {[]error{errPermanent, nil}, 1, errPermanent},
		"permanent after temporary":  {[]error{errTemporary, errPermanent, nil}, 2, errPermanent},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			calls := 0
			err := destination.Retry(context.Background(), waits, isTemporary, func() error {
				calls++

				return tt.results[calls-1]
			})
			if calls != tt.wantCalls || !errors.Is(err, tt.wantErr) {
				t.Fatalf("Retry called the function %d times and returned %v, want %d calls and %v", calls, err, tt.wantCalls, tt.wantErr)
			}
		})
	}

	t.Run("canceled context", func(t *testing.T) {
		t.Parallel()
		ctx, cancel := context.WithCancel(context.Background())
		calls := 0
		err := destination.Retry(ctx, []time.Duration{time.Hour}, isTemporary, func() error {
			calls++
			cancel()

			return errTemporary
		})
		if calls != 1 || err == nil {
			t.Fatalf("Retry called the function %d times and returned %v, want 1 call and an error", calls, err)
		}
	})
}

func TestS3_PartSizeFor_AnySize_NeedsNoMorePartsThanS3Allows(t *testing.T) {
	t.Parallel()
	d := destinationtest.NewS3(t)
	const defaultPart, maxParts = 64 << 20, 10000
	rapid.Check(t, func(rt *rapid.T) {
		// S3 allows objects of up to 50 TiB.
		size := rapid.Int64Range(0, 50<<40).Draw(rt, "size")
		part := d.PartSizeFor(size)
		if part < defaultPart {
			rt.Fatalf("PartSizeFor(%d) = %d, want %d or more", size, part, defaultPart)
		}
		if parts := (size + part - 1) / part; parts > maxParts {
			rt.Fatalf("PartSizeFor(%d) = %d, which needs %d parts", size, part, parts)
		}
		if size < defaultPart*maxParts && part != defaultPart {
			rt.Fatalf("PartSizeFor(%d) = %d, want the default size for content that fits in %d parts", size, part, maxParts)
		}
	})
}
