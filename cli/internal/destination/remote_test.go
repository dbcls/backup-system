package destination_test

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/destination/destinationtest"
)

// noHardLink is the SFTP subsystem of the test server that cannot make a hard
// link.
const noHardLink = "sftp-no-hardlink"

const sftpServer = "/usr/lib/openssh/sftp-server"

func remoteOptions(newDestination func(t *testing.T) destination.Destination) destinationtest.Options {
	return destinationtest.Options{
		New:          newDestination,
		ReportsMTime: true,
		StoredMTime: func(t time.Time) time.Time {
			return time.Unix(min(max(t.Unix(), 0), 1<<32-1), 0)
		},
		TooLongName: "current/" + strings.Repeat("n", 256),
	}
}

func newRemoteAt(t *testing.T, host, place, subsystem string) *destination.Remote {
	t.Helper()
	d, err := destination.NewRemoteSubsystem(context.Background(), host, place, "daily", subsystem)
	if err != nil {
		t.Fatalf("NewRemote returned an error: %v", err)
	}
	d.SetRetryWaits([]time.Duration{10 * time.Millisecond, 100 * time.Millisecond})
	t.Cleanup(func() { _ = d.Close() })

	return d
}

// testRemote returns a destination with short waits, and the host and the
// directory of the policy on the host.
func testRemote(t *testing.T) (d *destination.Remote, host, root string) {
	t.Helper()
	host, place := destinationtest.RemotePlace(t)

	return newRemoteAt(t, host, place, "sftp"), host, path.Join(place, "daily")
}

// shell runs a command on the host. No argument in the tests needs quotes,
// other than the quotes of the command.
func shell(t *testing.T, host, command string) string {
	t.Helper()
	out, err := exec.Command("ssh", "-oBatchMode=yes", "--", host, command).Output()
	if err != nil {
		t.Fatalf("the command %q on the host returned an error: %v", command, err)
	}

	return strings.TrimSpace(string(out))
}

func putString(t *testing.T, d destination.Destination, name, content string) {
	t.Helper()
	if err := d.Put(context.Background(), name, strings.NewReader(content), destination.PutOptions{}); err != nil {
		t.Fatalf("Put(%q) returned an error: %v", name, err)
	}
}

func listNames(t *testing.T, d destination.Destination) []string {
	t.Helper()
	var out []string
	for obj, err := range d.List(context.Background(), "") {
		if err != nil {
			t.Fatalf("List returned an error: %v", err)
		}
		out = append(out, obj.Name)
	}

	return out
}

func assertNoTemp(t *testing.T, host, root string) {
	t.Helper()
	if got := shell(t, host, "if [ -d "+root+"/tmp ]; then ls -A "+root+"/tmp; fi"); got != "" {
		t.Errorf("tmp has the files %q, want no files", got)
	}
}

func TestRemote_Conformance(t *testing.T) {
	t.Parallel()
	destinationtest.Run(t, remoteOptions(func(t *testing.T) destination.Destination {
		return destinationtest.NewRemote(t)
	}))
}

func TestRemote_ConformanceWithoutHardLink(t *testing.T) {
	t.Parallel()
	destinationtest.Run(t, remoteOptions(func(t *testing.T) destination.Destination {
		host, place := destinationtest.RemotePlace(t)

		return newRemoteAt(t, host, place, noHardLink)
	}))
}

func TestNewRemote_PlaceDoesNotExist_ReturnsErrorAndCreatesNothing(t *testing.T) {
	t.Parallel()
	host, place := destinationtest.RemotePlace(t)
	shell(t, host, "touch "+place+"/file")
	for _, missing := range []string{place + "/missing", place + "/missing/deeper", place + "/file"} {
		d, err := destination.NewRemote(context.Background(), host, missing, "daily")
		if err == nil {
			_ = d.Close()
			t.Errorf("NewRemote(%q) returned no error", missing)
		}
	}
	if got := shell(t, host, "ls -A "+place); got != "file" {
		t.Errorf("the place has %q, want only the file of the test", got)
	}
}

func TestRemote_Put_PlaceIsGone_DoesNotCreateThePlace(t *testing.T) {
	t.Parallel()
	d, host, root := testRemote(t)
	place := path.Dir(root)
	shell(t, host, "mv "+place+" "+place+"-moved")
	t.Cleanup(func() { shell(t, host, "mv "+place+"-moved "+place) })
	if err := d.Put(context.Background(), "current/a", strings.NewReader("a"), destination.PutOptions{}); err == nil {
		t.Error("Put returned no error")
	}
	if got := shell(t, host, "test -e "+place+" && echo exists || echo gone"); got != "gone" {
		t.Errorf("the place %s after Put, want gone", got)
	}
}

func TestNewRemote_InvalidArgument_ReturnsError(t *testing.T) {
	t.Parallel()
	tests := map[string]struct{ host, place, sub string }{
		"empty host":                {"", "/srv", "daily"},
		"host starts with a hyphen": {"-oProxyCommand=false", "/srv", "daily"},
		"relative place":            {"host", "srv/backup", "daily"},
		"empty place":               {"host", "", "daily"},
		"place with two dots":       {"host", "/srv/../etc", "daily"},
		"place with a slash at end": {"host", "/srv/", "daily"},
		"empty sub":                 {"host", "/srv", ""},
		"sub with a slash":          {"host", "/srv", "a/b"},
		"sub is two dots":           {"host", "/srv", ".."},
		"sub has the byte zero":     {"host", "/srv", "a\x00"},
		"place has the byte zero":   {"host", "/srv\x00", "daily"},
	}
	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			_, err := destination.NewRemote(context.Background(), test.host, test.place, test.sub)
			if err == nil || strings.Contains(err.Error(), "ssh") {
				t.Fatalf("NewRemote returned %v, want an error of the argument check", err)
			}
		})
	}
}

func TestNewRemote_UnknownHost_ReturnsTheMessageOfSSH(t *testing.T) {
	t.Parallel()
	start := time.Now()
	_, err := destination.NewRemote(context.Background(), "zuke-no-such-host.invalid", "/srv", "daily")
	if err == nil || !strings.Contains(err.Error(), "Could not resolve hostname") {
		t.Fatalf("NewRemote returned %v, want the message of ssh", err)
	}
	if elapsed := time.Since(start); elapsed > 20*time.Second {
		t.Errorf("NewRemote needed %v", elapsed)
	}
}

func TestNewRemote_ServerDoesNotAnswer_StopsWhenTheContextEnds(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := destination.NewRemoteCommand(ctx, []string{"sleep", "60"}, "/srv", "daily")
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("NewRemote returned %v, want context.DeadlineExceeded", err)
	}
	if elapsed := time.Since(start); elapsed > 10*time.Second {
		t.Errorf("NewRemote needed %v", elapsed)
	}
}

// serverWithout returns a command that runs an SFTP server that refuses the
// request.
func serverWithout(host, request string) []string {
	return []string{"ssh", "-oBatchMode=yes", "--", host, sftpServer, "-P", request}
}

func TestNewRemote_ServerHasNoPosixRename_ReturnsError(t *testing.T) {
	t.Parallel()
	host, place := destinationtest.RemotePlace(t)
	d, err := destination.NewRemoteCommand(context.Background(), serverWithout(host, "posix-rename"), place, "daily")
	if err == nil {
		_ = d.Close()
		t.Fatal("NewRemote returned no error")
	}
	if !strings.Contains(err.Error(), "posix-rename@openssh.com") {
		t.Errorf("NewRemote returned %v, want the name of the extension", err)
	}
}

func TestRemote_Put_ServerHasNoFsync_StoresTheContent(t *testing.T) {
	t.Parallel()
	host, place := destinationtest.RemotePlace(t)
	d, err := destination.NewRemoteCommand(context.Background(), serverWithout(host, "fsync"), place, "daily")
	if err != nil {
		t.Fatalf("NewRemote returned an error: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	putString(t, d, "current/a", "content")
	if got := string(readAll(t, d, "current/a")); got != "content" {
		t.Errorf("Get returned %q", got)
	}
}

func TestRemote_PutAndGet_LargeContent_KeepsEveryByte(t *testing.T) {
	t.Parallel()
	d, _, _ := testRemote(t)
	ctx := context.Background()
	all := pattern(9<<20 + 7)
	for _, size := range []int{32<<10 - 1, 32 << 10, 32<<10 + 1, 64 << 15, len(all)} {
		want := all[:size]
		name := "current/size-" + strconv.Itoa(size)
		// The size hint is wrong, and the reader returns a few bytes for each
		// call.
		r := &chunkReader{r: bytes.NewReader(want), chunk: 7001}
		if err := d.Put(ctx, name, r, destination.PutOptions{Size: 3}); err != nil {
			t.Fatalf("Put of %d bytes returned an error: %v", size, err)
		}
		// io.ReadAll calls Read.
		if got := readAll(t, d, name); !bytes.Equal(got, want) {
			t.Errorf("Read returned other content for %d bytes", size)
		}
		// io.Copy calls WriteTo.
		rc, err := d.Get(ctx, name)
		if err != nil {
			t.Fatal(err)
		}
		var out bytes.Buffer
		if _, err := io.Copy(&out, rc); err != nil {
			t.Fatalf("io.Copy returned an error: %v", err)
		}
		_ = rc.Close()
		if !bytes.Equal(out.Bytes(), want) {
			t.Errorf("WriteTo returned other content for %d bytes", size)
		}
	}
}

func TestRemote_Put_ReaderPartlyRead_StoresTheRestAfterALostConnection(t *testing.T) {
	t.Parallel()
	d, _, _ := testRemote(t)
	putString(t, d, "current/a", "old")
	content := strings.NewReader("skip-content")
	if _, err := content.Seek(5, io.SeekStart); err != nil {
		t.Fatal(err)
	}
	r := &killingReader{r: content, kill: d.KillSSH}
	if err := d.Put(context.Background(), "current/a", r, destination.PutOptions{}); err != nil {
		t.Fatalf("Put returned an error: %v", err)
	}
	if got := string(readAll(t, d, "current/a")); got != "content" {
		t.Errorf("Get returned %q, want the content from the position at the call", got)
	}
}

// killingReader calls kill before the first read. killingReader can seek.
type killingReader struct {
	r    io.ReadSeeker
	kill func()
	once sync.Once
	// reads is the number of calls of Read.
	reads int
}

func (k *killingReader) Read(p []byte) (int, error) {
	k.once.Do(k.kill)
	k.reads++

	return k.r.Read(p)
}

func (k *killingReader) Seek(offset int64, whence int) (int64, error) {
	return k.r.Seek(offset, whence)
}

// onlyReader hides every method of a reader but Read.
type onlyReader struct{ r io.Reader }

func (o onlyReader) Read(p []byte) (int, error) { return o.r.Read(p) }

func TestRemote_Put_ConnectionLostDuringTheCopy_RepeatsWithASeekableReader(t *testing.T) {
	t.Parallel()
	d, host, root := testRemote(t)
	putString(t, d, "current/a", "old")
	want := pattern(3 << 20)
	r := &killingReader{r: bytes.NewReader(want), kill: d.KillSSH}
	if err := d.Put(context.Background(), "current/a", r, destination.PutOptions{}); err != nil {
		t.Fatalf("Put returned an error: %v", err)
	}
	if got := readAll(t, d, "current/a"); !bytes.Equal(got, want) {
		t.Errorf("Get returned %d bytes with other content", len(got))
	}
	assertNoTemp(t, host, root)
}

func TestRemote_Put_ConnectionLostDuringTheCopy_KeepsOldWithAReaderThatCannotSeek(t *testing.T) {
	t.Parallel()
	d, host, root := testRemote(t)
	putString(t, d, "current/a", "old")
	r := &killingReader{r: bytes.NewReader(pattern(3 << 20)), kill: d.KillSSH}
	err := d.Put(context.Background(), "current/a", onlyReader{r}, destination.PutOptions{})
	if err == nil {
		t.Fatal("Put returned no error")
	}
	if got := string(readAll(t, d, "current/a")); got != "old" {
		t.Errorf("Get returned %d bytes, want the old content", len(got))
	}
	assertNoTemp(t, host, root)
}

func TestRemote_Put_ReaderReturnsAnErrorLikeTheEnd_KeepsOld(t *testing.T) {
	t.Parallel()
	d, host, root := testRemote(t)
	putString(t, d, "current/a", "old")
	// The SFTP library takes these errors as the end of the content, or as a
	// lost connection.
	for _, readErr := range []error{
		fmt.Errorf("the source file: %w", io.EOF),
		io.ErrUnexpectedEOF,
		syscall.EPIPE,
		os.ErrClosed,
	} {
		for _, size := range []int{0, 10, 100 << 10} {
			source := bytes.NewReader(pattern(size))
			end := &countingErrReader{err: readErr}
			err := d.Put(context.Background(), "current/a", onlyReader{io.MultiReader(source, end)}, destination.PutOptions{})
			if !errors.Is(err, readErr) {
				t.Fatalf("Put returned %v, want %v", err, readErr)
			}
			if end.calls != 1 {
				t.Errorf("Put read %d times after the error %v, want 1", end.calls, readErr)
			}
		}
	}
	if got := string(readAll(t, d, "current/a")); got != "old" {
		t.Errorf("Get returned %d bytes, want the old content", len(got))
	}
	assertNoTemp(t, host, root)
}

type countingErrReader struct {
	err   error
	calls int
}

func (c *countingErrReader) Read([]byte) (int, error) {
	c.calls++

	return 0, c.err
}

func TestRemote_Operations_AfterSSHEnds_StartSSHAgain(t *testing.T) {
	t.Parallel()
	d, host, root := testRemote(t)
	ctx := context.Background()
	putString(t, d, "current/a", "a")
	putString(t, d, "current/dir/b", "b")
	operations := []struct {
		name string
		run  func() error
	}{
		{"List", func() error {
			for _, err := range d.List(ctx, "") {
				if err != nil {
					return err
				}
			}

			return nil
		}},
		{"Get", func() error {
			rc, err := d.Get(ctx, "current/a")
			if err != nil {
				return err
			}

			return rc.Close()
		}},
		{"Copy", func() error { return d.Copy(ctx, "current/a", "history/t/a") }},
		{"Move", func() error { return d.Move(ctx, "current/dir/b", "history/t/b") }},
		{"Remove", func() error { return d.Remove(ctx, "history/t/a") }},
		{"Put", func() error {
			return d.Put(ctx, "current/c", strings.NewReader("c"), destination.PutOptions{})
		}},
		{"Put with a reader that cannot seek", func() error {
			return d.Put(ctx, "current/d", onlyReader{strings.NewReader("d")}, destination.PutOptions{})
		}},
		{"RemoveTemp", func() error { return d.RemoveTemp(ctx) }},
	}
	for _, op := range operations {
		before := d.PID()
		d.KillSSH()
		if err := op.run(); err != nil {
			t.Fatalf("%s returned an error: %v", op.name, err)
		}
		if after := d.PID(); after == before || after == 0 {
			t.Errorf("%s: the process ID is %d before and %d after", op.name, before, after)
		}
	}
	want := []string{"current/a", "current/c", "current/d", "history/t/b"}
	if got := listNames(t, d); !slices.Equal(got, want) {
		t.Errorf("List returned %q, want %q", got, want)
	}
	assertNoTemp(t, host, root)
}

func TestRemote_Operations_SSHEndsAgainAndAgain_Succeed(t *testing.T) {
	t.Parallel()
	d, _, _ := testRemote(t)
	// A new connection needs a large part of the time between two ends of
	// ssh, so an operation can need many attempts.
	d.SetRetryWaits(slices.Repeat([]time.Duration{20 * time.Millisecond}, 100))
	ctx := context.Background()
	// The workers continue until ssh ended this number of times.
	const wantKills = 5
	var kills atomic.Int64
	stop := make(chan struct{})
	var killer, workers sync.WaitGroup
	killer.Go(func() {
		for {
			select {
			case <-stop:
				return
			case <-time.After(250 * time.Millisecond):
				d.KillSSH()
				kills.Add(1)
			}
		}
	})
	for i := range 4 {
		workers.Go(func() {
			// Each worker has its own directories. zuke does not call a
			// destination from two goroutines for one directory.
			a, b := "current/dir"+strconv.Itoa(i)+"/a", "history/t"+strconv.Itoa(i)+"/a"
			for round := 0; round < 2000 && (round < 10 || kills.Load() < wantKills); round++ {
				if err := d.Put(ctx, a, strings.NewReader(a), destination.PutOptions{}); err != nil {
					t.Errorf("Put returned an error: %v", err)
				}
				if err := d.Copy(ctx, a, b); err != nil {
					t.Errorf("Copy returned an error: %v", err)
				}
				if err := d.Move(ctx, a, b); err != nil {
					t.Errorf("Move returned an error: %v", err)
				}
				if err := d.Remove(ctx, b); err != nil {
					t.Errorf("Remove returned an error: %v", err)
				}
				if t.Failed() {
					return
				}
			}
		})
	}
	workers.Wait()
	close(stop)
	killer.Wait()
	if got := kills.Load(); got < wantKills && !t.Failed() {
		t.Errorf("ssh ended %d times during the test, want %d or more", got, wantKills)
	}
	if got := listNames(t, d); len(got) != 0 {
		t.Errorf("List returned %q, want no files", got)
	}
}

func TestRemote_Operations_HostStaysUnreachable_ReturnErrorAfterTheWaits(t *testing.T) {
	t.Parallel()
	host, place := destinationtest.RemotePlace(t)
	// The command works only while the file exists.
	allow := t.TempDir() + "/allow"
	if err := os.WriteFile(allow, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	command := []string{
		"sh", "-c", `test -e "$0" || { echo "the test refuses the connection" >&2; exit 1; }; exec ssh -oBatchMode=yes -s -- "$1" sftp`,
		allow, host,
	}
	d, err := destination.NewRemoteCommand(context.Background(), command, place, "daily")
	if err != nil {
		t.Fatalf("NewRemote returned an error: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	d.SetRetryWaits([]time.Duration{time.Millisecond, time.Millisecond})
	if err := os.Remove(allow); err != nil {
		t.Fatal(err)
	}
	d.KillSSH()
	err = d.Move(context.Background(), "current/a", "current/b")
	if err == nil || !strings.Contains(err.Error(), "the test refuses the connection") {
		t.Fatalf("Move returned %v, want the message of the command", err)
	}

	// The end of the context stops the waits.
	d.SetRetryWaits([]time.Duration{time.Hour})
	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	if err := d.Remove(ctx, "current/a"); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("Remove returned %v, want context.DeadlineExceeded", err)
	}

	if err := os.WriteFile(allow, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	putString(t, d, "current/a", "a")
}

func TestRemote_Get_ConnectionLostDuringTheRead_ReturnsAnErrorThatIsNotTheEnd(t *testing.T) {
	t.Parallel()
	d, _, _ := testRemote(t)
	ctx := context.Background()
	if err := d.Put(ctx, "current/a", bytes.NewReader(pattern(8<<20)), destination.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	for _, size := range []int{100, 1 << 20} {
		rc, err := d.Get(ctx, "current/a")
		if err != nil {
			t.Fatal(err)
		}
		buf := make([]byte, size)
		if _, err := io.ReadFull(rc, buf); err != nil {
			t.Fatal(err)
		}
		d.KillSSH()
		for err == nil {
			_, err = rc.Read(buf)
		}
		if errors.Is(err, io.EOF) {
			t.Errorf("Read returned %v, want an error that is not the end", err)
		}
		if err := rc.Close(); err != nil {
			t.Errorf("Close returned an error: %v", err)
		}
	}
}

func TestRemote_Copy_HardLink_DependsOnTheExtension(t *testing.T) {
	t.Parallel()
	host, place := destinationtest.RemotePlace(t)
	for subsystem, links := range map[string]string{"sftp": "2", noHardLink: "1"} {
		sub := path.Join(place, subsystem)
		shell(t, host, "mkdir "+sub)
		d := newRemoteAt(t, host, sub, subsystem)
		mtime := time.Date(2026, 12, 24, 3, 10, 21, 0, time.UTC)
		if err := d.Put(context.Background(), "current/a", strings.NewReader("a"), destination.PutOptions{MTime: mtime}); err != nil {
			t.Fatal(err)
		}
		if err := d.Copy(context.Background(), "current/a", "history/t/a"); err != nil {
			t.Fatalf("Copy returned an error: %v", err)
		}
		got := shell(t, host, "stat -c '%h %a %Y' "+sub+"/daily/history/t/a")
		if want := links + " 600 " + strconv.FormatInt(mtime.Unix(), 10); got != want {
			t.Errorf("%s: stat returned %q, want %q", subsystem, got, want)
		}
		assertNoTemp(t, host, sub+"/daily")
	}
}

func TestRemote_Put_NewFiles_HaveTheModesOfZuke(t *testing.T) {
	t.Parallel()
	d, host, root := testRemote(t)
	putString(t, d, "current/a/b/c", "x")
	if err := d.Move(context.Background(), "current/a/b/c", "history/t/c"); err != nil {
		t.Fatal(err)
	}
	putString(t, d, "current/a/b/c", "x")
	got := shell(t, host, "cd "+root+" && stat -c '%a %n' . tmp current current/a current/a/b current/a/b/c history history/t")
	want := "700 .\n700 tmp\n700 current\n700 current/a\n700 current/a/b\n600 current/a/b/c\n700 history\n700 history/t"
	if got != want {
		t.Errorf("stat returned\n%s\nwant\n%s", got, want)
	}
}

func TestRemote_Put_TimeOutsideTheRange_StoresTheNearestTime(t *testing.T) {
	t.Parallel()
	d, host, root := testRemote(t)
	times := map[string]struct {
		mtime time.Time
		want  int64
	}{
		"before":  {time.Date(1900, 1, 1, 0, 0, 0, 0, time.UTC), 0},
		"just":    {time.Unix(-1, 999999999), 0},
		"largest": {time.Unix(1<<32-1, 999999999), 1<<32 - 1},
		"after":   {time.Unix(1<<32, 0), 1<<32 - 1},
		"far":     {time.Date(3000, 1, 1, 0, 0, 0, 0, time.UTC), 1<<32 - 1},
		"signed":  {time.Unix(1<<31, 0), 1 << 31},
	}
	for name, test := range times {
		if err := d.Put(context.Background(), name, strings.NewReader("x"), destination.PutOptions{MTime: test.mtime}); err != nil {
			t.Fatalf("Put(%q) returned an error: %v", name, err)
		}
		if got := shell(t, host, "stat -c %Y "+root+"/"+name); got != strconv.FormatInt(test.want, 10) {
			t.Errorf("%q has the time %s, want %d", name, got, test.want)
		}
	}
	for obj, err := range d.List(context.Background(), "") {
		if err != nil {
			t.Fatal(err)
		}
		if got := obj.MTime.Unix(); got != times[obj.Name].want {
			t.Errorf("List returned the time %d for %q, want %d", got, obj.Name, times[obj.Name].want)
		}
	}
}

func TestRemote_RemoveTemp_FilesOfAStoppedCall_AreDeletedAndNeverListed(t *testing.T) {
	t.Parallel()
	d, host, root := testRemote(t)
	ctx := context.Background()
	if err := d.RemoveTemp(ctx); err != nil {
		t.Fatalf("RemoveTemp of an empty destination returned an error: %v", err)
	}
	putString(t, d, "current/a", "a")
	shell(t, host, "cd "+root+"/tmp && echo part > put-1 && mkdir sub && echo part > sub/2 && ln -s ../current link")
	if got := listNames(t, d); !slices.Equal(got, []string{"current/a"}) {
		t.Errorf("List returned %q", got)
	}
	for _, name := range []string{"tmp", "tmp/put-1"} {
		if _, err := d.Get(ctx, name); !errors.Is(err, destination.ErrInvalidName) {
			t.Errorf("Get(%q) returned %v, want ErrInvalidName", name, err)
		}
	}
	if err := d.RemoveTemp(ctx); err != nil {
		t.Fatalf("RemoveTemp returned an error: %v", err)
	}
	assertNoTemp(t, host, root)
	// RemoveTemp does not follow the link.
	if got := string(readAll(t, d, "current/a")); got != "a" {
		t.Errorf("Get returned %q", got)
	}
}

func TestRemote_SymbolicLinkAtTheDestination_IsNotFollowed(t *testing.T) {
	t.Parallel()
	d, host, root := testRemote(t)
	ctx := context.Background()
	putString(t, d, "current/a", "a")
	shell(t, host, "ln -s a "+root+"/current/link && mkfifo "+root+"/current/pipe")
	for _, name := range []string{"current/link", "current/pipe"} {
		if rc, err := d.Get(ctx, name); err == nil || errors.Is(err, destination.ErrNotExist) {
			if err == nil {
				_ = rc.Close()
			}
			t.Errorf("Get(%q) returned %v, want an error of the type of the file", name, err)
		}
		for what, err := range map[string]error{
			"Copy":   d.Copy(ctx, name, "current/b"),
			"Move":   d.Move(ctx, name, "current/b"),
			"Remove": d.Remove(ctx, name),
		} {
			if err == nil || errors.Is(err, destination.ErrNotExist) {
				t.Errorf("%s(%q) returned %v, want an error of the type of the file", what, name, err)
			}
		}
	}
	var listErr error
	for _, err := range d.List(ctx, "current") {
		listErr = err
	}
	if listErr == nil {
		t.Error("List returned no error")
	}
}

func TestRemote_Put_PathNearTheLimit_ReturnsErrNameTooLong(t *testing.T) {
	t.Parallel()
	d, _, root := testRemote(t)
	// The path of the name has exactly the given number of bytes.
	name := func(length int) string {
		rest := length - len(root) - 1
		var parts []string
		for rest > 201 {
			parts = append(parts, strings.Repeat("d", 200))
			rest -= 201
		}

		return strings.Join(append(parts, strings.Repeat("f", rest)), "/")
	}
	longest := name(4095)
	putString(t, d, longest, "x")
	if got := string(readAll(t, d, longest)); got != "x" {
		t.Errorf("Get returned %q", got)
	}
	if got := listNames(t, d); !slices.Equal(got, []string{longest}) {
		t.Errorf("List returned %d files", len(got))
	}
	err := d.Put(context.Background(), name(4096), strings.NewReader("x"), destination.PutOptions{})
	if !errors.Is(err, destination.ErrNameTooLong) {
		t.Errorf("Put returned %v, want ErrNameTooLong", err)
	}
}

func TestRemote_Close_EndsTheProcess(t *testing.T) {
	t.Parallel()
	d, _, _ := testRemote(t)
	pid := d.PID()
	if err := d.Close(); err != nil {
		t.Fatalf("Close returned an error: %v", err)
	}
	// A process that nobody waited for still receives the signal 0.
	if err := syscall.Kill(pid, 0); !errors.Is(err, syscall.ESRCH) {
		t.Errorf("the process %d still exists: %v", pid, err)
	}
	if err := d.Close(); err != nil {
		t.Errorf("the second Close returned an error: %v", err)
	}
	if err := d.Remove(context.Background(), "current/a"); err == nil {
		t.Error("Remove after Close returned no error")
	}
	if d.PID() != 0 {
		t.Error("an operation after Close started a process")
	}
}

// The tests below put a proxy between the destination and ssh. The proxy is
// the test program itself. The proxy changes one answer of the server.
const (
	proxyMarker = "zuke-sftp-proxy"
	// The types of SFTP packets.
	packetRemove   = 13
	packetData     = 103
	packetExtended = 200
)

// TestRemoteProxyProcess is not a test. It runs the proxy.
func TestRemoteProxyProcess(t *testing.T) {
	args := flag.Args()
	if len(args) != 4 || args[0] != proxyMarker {
		return
	}
	runProxy(args[1], args[2], args[3])
}

// proxied returns a destination that speaks with the server through the
// proxy. The proxy changes an answer one time, when the file flagFile exists.
func proxied(t *testing.T, mode string) (d *destination.Remote, host, root string, arm func()) {
	t.Helper()
	host, place := destinationtest.RemotePlace(t)
	flagFile := t.TempDir() + "/armed"
	command := []string{os.Args[0], "-test.run=^TestRemoteProxyProcess$", "--", proxyMarker, mode, flagFile, host}
	d, err := destination.NewRemoteCommand(context.Background(), command, place, "daily")
	if err != nil {
		t.Fatalf("NewRemote returned an error: %v", err)
	}
	d.SetRetryWaits([]time.Duration{10 * time.Millisecond})
	t.Cleanup(func() { _ = d.Close() })

	return d, host, path.Join(place, "daily"), func() {
		if err := os.WriteFile(flagFile, nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

func readPacket(r io.Reader) ([]byte, error) {
	head := make([]byte, 4)
	if _, err := io.ReadFull(r, head); err != nil {
		return nil, err
	}
	body := make([]byte, binary.BigEndian.Uint32(head))
	_, err := io.ReadFull(r, body)

	return append(head, body...), err
}

// runProxy passes packets between its standard streams and ssh. In the mode
// "lose-rename" or "lose-remove", the server does the request, and the proxy
// ends without the answer. In the mode "short-data", the proxy deletes the
// last byte of the content of one answer.
func runProxy(mode, flagFile, host string) {
	cmd := exec.Command("ssh", "-oBatchMode=yes", "-s", "--", host, "sftp")
	toServer, err1 := cmd.StdinPipe()
	fromServer, err2 := cmd.StdoutPipe()
	if err := errors.Join(err1, err2, cmd.Start()); err != nil {
		os.Exit(1)
	}
	var mu sync.Mutex
	var lost []byte // the identifier of the request whose answer is lost
	go func() {
		for {
			p, err := readPacket(os.Stdin)
			if err != nil {
				_ = toServer.Close()

				return
			}
			rename := p[4] == packetExtended && bytes.Contains(p, []byte("posix-rename@openssh.com"))
			if (mode == "lose-rename" && rename) || (mode == "lose-remove" && p[4] == packetRemove) {
				if os.Remove(flagFile) == nil {
					mu.Lock()
					lost = slices.Clone(p[5:9])
					mu.Unlock()
				}
			}
			if _, err := toServer.Write(p); err != nil {
				return
			}
		}
	}()
	for {
		p, err := readPacket(fromServer)
		if err != nil {
			os.Exit(0)
		}
		mu.Lock()
		isLost := lost != nil && bytes.Equal(p[5:9], lost)
		mu.Unlock()
		if isLost {
			os.Exit(0)
		}
		// A data packet has the length, the type, the identifier, the length
		// of the content, and the content.
		if mode == "short-data" && p[4] == packetData && len(p) > 14 && os.Remove(flagFile) == nil {
			p = p[:len(p)-1]
			binary.BigEndian.PutUint32(p, uint32(len(p)-4))
			binary.BigEndian.PutUint32(p[9:], uint32(len(p)-13))
		}
		if _, err := os.Stdout.Write(p); err != nil {
			os.Exit(0)
		}
	}
}

func TestRemote_Move_AnswerOfTheRenameIsLost_Succeeds(t *testing.T) {
	t.Parallel()
	d, _, _, arm := proxied(t, "lose-rename")
	putString(t, d, "current/dir/a", "a")
	arm()
	before := d.PID()
	if err := d.Move(context.Background(), "current/dir/a", "history/t/a"); err != nil {
		t.Fatalf("Move returned an error: %v", err)
	}
	if d.PID() == before {
		t.Error("the proxy did not end the connection")
	}
	if got := listNames(t, d); !slices.Equal(got, []string{"history/t/a"}) {
		t.Errorf("List returned %q", got)
	}
}

func TestRemote_Put_AnswerOfTheRenameIsLost_SucceedsWithoutASecondRead(t *testing.T) {
	t.Parallel()
	d, host, root, arm := proxied(t, "lose-rename")
	putString(t, d, "current/a", "old")
	arm()
	before := d.PID()
	if err := d.Put(context.Background(), "current/a", onlyReader{strings.NewReader("new")}, destination.PutOptions{}); err != nil {
		t.Fatalf("Put returned an error: %v", err)
	}
	if d.PID() == before {
		t.Error("the proxy did not end the connection")
	}
	if got := string(readAll(t, d, "current/a")); got != "new" {
		t.Errorf("Get returned %q", got)
	}
	assertNoTemp(t, host, root)
}

func TestRemote_Copy_AnswerOfTheRenameIsLost_Succeeds(t *testing.T) {
	t.Parallel()
	d, host, root, arm := proxied(t, "lose-rename")
	putString(t, d, "current/a", "a")
	// The second copy has the same file at both names, so the rename does
	// nothing.
	for _, call := range []string{"first", "second"} {
		arm()
		if err := d.Copy(context.Background(), "current/a", "history/t/a"); err != nil {
			t.Fatalf("the %s Copy returned an error: %v", call, err)
		}
		if got := string(readAll(t, d, "history/t/a")); got != "a" {
			t.Errorf("Get returned %q", got)
		}
		assertNoTemp(t, host, root)
	}
}

func TestRemote_Remove_AnswerIsLost_DeletesTheEmptyDirectories(t *testing.T) {
	t.Parallel()
	d, host, root, arm := proxied(t, "lose-remove")
	putString(t, d, "current/x/y/a", "a")
	arm()
	before := d.PID()
	if err := d.Remove(context.Background(), "current/x/y/a"); err != nil {
		t.Fatalf("Remove returned an error: %v", err)
	}
	if d.PID() == before {
		t.Error("the proxy did not end the connection")
	}
	if got := shell(t, host, "ls -A "+root); got != "tmp" {
		t.Errorf("the directory of the policy has %q, want only tmp", got)
	}
}

func TestRemote_Get_ServerSendsFewerBytes_ReturnsError(t *testing.T) {
	t.Parallel()
	d, _, _, arm := proxied(t, "short-data")
	ctx := context.Background()
	if err := d.Put(ctx, "current/a", bytes.NewReader(pattern(1<<20)), destination.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	reads := map[string]func(io.Reader) error{
		"WriteTo": func(r io.Reader) error {
			_, err := io.Copy(io.Discard, r)

			return err
		},
		"Read with a small buffer": func(r io.Reader) error {
			_, err := io.ReadAll(onlyReader{r})

			return err
		},
		"Read with a large buffer": func(r io.Reader) error {
			buf := make([]byte, 2<<20)
			total := 0
			for {
				n, err := r.Read(buf)
				total += n
				if err != nil {
					if errors.Is(err, io.EOF) && total == 1<<20 {
						return nil
					}

					return err
				}
			}
		},
	}
	for name, read := range reads {
		arm()
		rc, err := d.Get(ctx, "current/a")
		if err != nil {
			t.Fatal(err)
		}
		err = read(rc)
		_ = rc.Close()
		// A small read asks for the rest again, so the content is whole.
		if name == "Read with a small buffer" {
			if err != nil {
				t.Errorf("%s returned an error: %v", name, err)
			}

			continue
		}
		if err == nil {
			t.Errorf("%s returned no error for content that has one byte less", name)
		}
	}
}
