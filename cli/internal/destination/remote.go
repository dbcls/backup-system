package destination

import (
	"bufio"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"iter"
	"math"
	"os"
	"os/exec"
	"path"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/pkg/sftp"
)

const (
	fileMode = 0o600
	// remoteMaxPartLength is the number of bytes that a file system of Linux
	// allows for one part of a path.
	remoteMaxPartLength = 255
	// remoteMaxPathLength is the number of bytes that Linux allows for a path,
	// with the byte that ends the path.
	remoteMaxPathLength = 4096
	// remoteWriteRequests is the number of write requests that Put sends
	// before Put waits for an answer.
	remoteWriteRequests = 64
	// remoteReadBuffer is the number of bytes that Copy asks for at once when
	// Copy reads the source.
	remoteReadBuffer = 1 << 20
	// sshStderrSize is the number of bytes of the standard error of ssh that
	// Remote keeps for error messages.
	sshStderrSize = 4 << 10
	// sshStderrLines is the number of lines of the standard error of ssh in an
	// error message.
	sshStderrLines = 5
	// sshExitWait is the time that ssh has to end after a failure, before
	// Remote kills the process.
	sshExitWait = time.Second
	// sshCloseWait is the time that ssh has to end after Close, before Remote
	// kills the process.
	sshCloseWait = 10 * time.Second

	extensionPosixRename = "posix-rename@openssh.com"
	extensionHardlink    = "hardlink@openssh.com"
	extensionFsync       = "fsync@openssh.com"
)

var errRemoteClosed = errors.New("the destination is closed")

// Remote is a destination in a directory of a host that ssh reaches.
//
// Remote starts the ssh command of the host, so that the ssh configuration of
// the user applies, and speaks SFTP with the server. Remote starts ssh again
// when the connection is lost.
type Remote struct {
	// command is the ssh command and its arguments.
	command []string
	place   string
	// root is the directory sub of the place.
	root  string
	waits []time.Duration

	mu     sync.Mutex
	conn   *sshConn
	closed bool
}

var (
	_ Destination  = (*Remote)(nil)
	_ TempRemover  = (*Remote)(nil)
	_ MTimeRounder = (*Remote)(nil)
	_ io.Closer    = (*Remote)(nil)
)

// NewRemote starts ssh, and returns the destination in the directory sub of
// the directory place of the host.
//
// place must exist. NewRemote does not create it, so that zuke does not write
// to the disk under a mount point when the file system is not mounted.
// The first Put creates sub. The caller must call Close.
func NewRemote(ctx context.Context, host, place, sub string) (*Remote, error) {
	return newRemoteSubsystem(ctx, host, place, sub, "sftp")
}

func newRemoteSubsystem(ctx context.Context, host, place, sub, subsystem string) (*Remote, error) {
	if host == "" || strings.HasPrefix(host, "-") {
		return nil, fmt.Errorf("%q is not the name of a host", host)
	}

	return newRemote(ctx, []string{
		"ssh",
		"-oBatchMode=yes",
		"-oForwardAgent=no",
		"-oForwardX11=no",
		"-oClearAllForwardings=yes",
		"-oPermitLocalCommand=no",
		// ssh ends when the host does not answer for one minute. Without the
		// two options, a request waits for hours when the network drops the
		// connection without a notice.
		"-oServerAliveInterval=15",
		"-oServerAliveCountMax=4",
		"-s", "--", host, subsystem,
	}, place, sub)
}

func newRemote(ctx context.Context, command []string, place, sub string) (*Remote, error) {
	if !path.IsAbs(place) || path.Clean(place) != place || strings.ContainsRune(place, 0) {
		return nil, fmt.Errorf("the place %q of the destination must be a clean absolute path", place)
	}
	if sub == "" || sub == "." || sub == ".." || strings.ContainsAny(sub, "/\x00") {
		return nil, fmt.Errorf("%q is not the name of one directory", sub)
	}
	r := &Remote{command: command, place: place, root: path.Join(place, sub), waits: defaultRetryWaits}
	conn, err := r.connection(ctx)
	if err != nil {
		return nil, fmt.Errorf("the destination: %w", err)
	}
	info, err := conn.client.Stat(place)
	if err == nil && !info.IsDir() {
		err = errors.New("not a directory")
	}
	if err != nil {
		_ = r.Close()

		return nil, fmt.Errorf("the place %q of the destination: %w", place, err)
	}

	return r, nil
}

// Close ends the SFTP session and the ssh process.
func (r *Remote) Close() error {
	r.mu.Lock()
	conn := r.conn
	r.conn = nil
	r.closed = true
	r.mu.Unlock()
	if conn != nil {
		conn.shutdown(sshCloseWait)
	}

	return nil
}

// MTimePrecision implements MTimeRounder.
func (r *Remote) MTimePrecision() time.Duration { return time.Second }

// sshConn is one ssh process and the SFTP session on the process.
type sshConn struct {
	client *sftp.Client
	cmd    *exec.Cmd
	stdout io.Closer
	cancel context.CancelFunc
	stderr *tailBuffer
	once   sync.Once
}

// dial starts ssh and the SFTP session. The end of ctx stops dial, and does
// not stop a session that dial returned.
func dial(ctx context.Context, command []string) (*sshConn, error) {
	// The process lives longer than the call. shutdown stops the process.
	processCtx, cancel := context.WithCancel(context.WithoutCancel(ctx))
	cmd := exec.CommandContext(processCtx, command[0], command[1:]...) //nolint:gosec // The command is ssh and the host of the configuration.
	// A process that ssh starts can keep the standard error open.
	cmd.WaitDelay = sshExitWait
	stderr := &tailBuffer{}
	cmd.Stderr = stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		cancel()

		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()

		return nil, err
	}
	if err := cmd.Start(); err != nil {
		cancel()

		return nil, fmt.Errorf("start %s: %w", command[0], err)
	}
	conn := &sshConn{cmd: cmd, stdout: stdout, cancel: cancel, stderr: stderr}
	stop := context.AfterFunc(ctx, conn.kill)
	client, err := sftp.NewClientPipe(stdout, stdin, sftp.UseFstat(true))
	if err != nil {
		timer := time.AfterFunc(sshExitWait, conn.kill)
		_ = cmd.Wait()
		timer.Stop()
		stop()
		cancel()
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}

		return nil, &connectError{conn.addStderr(fmt.Errorf("connect with %s: %w", command[0], err))}
	}
	conn.client = client
	if !stop() {
		conn.shutdown(sshExitWait)

		return nil, ctx.Err()
	}

	return conn, nil
}

func (c *sshConn) kill() {
	c.cancel()
	_ = c.stdout.Close()
}

// shutdown ends the session and waits for the process. shutdown kills the
// process when the process does not end in the time wait.
func (c *sshConn) shutdown(wait time.Duration) {
	c.once.Do(func() {
		timer := time.AfterFunc(wait, c.kill)
		defer timer.Stop()
		_ = c.client.Close()
		_ = c.cmd.Wait()
		c.cancel()
	})
}

// addStderr adds the last lines of the standard error of ssh to the error.
func (c *sshConn) addStderr(err error) error {
	text := c.stderr.lastLines(sshStderrLines)
	if text == "" {
		return err
	}

	return fmt.Errorf("%w (ssh: %s)", err, text)
}

// tailBuffer keeps the last bytes that a process writes.
type tailBuffer struct {
	mu   sync.Mutex
	data []byte
}

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.data = append(t.data, p...)
	if extra := len(t.data) - sshStderrSize; extra > 0 {
		t.data = slices.Delete(t.data, 0, extra)
	}

	return len(p), nil
}

func (t *tailBuffer) lastLines(n int) string {
	t.mu.Lock()
	defer t.mu.Unlock()
	var lines []string
	for line := range strings.Lines(string(t.data)) {
		if line = strings.TrimSpace(line); line != "" {
			lines = append(lines, line)
		}
	}

	return strings.Join(lines[max(0, len(lines)-n):], "; ")
}

// connectError is a failure to start a session. A later attempt can succeed.
type connectError struct{ err error }

func (e *connectError) Error() string { return e.err.Error() }
func (e *connectError) Unwrap() error { return e.err }

// sourceError is a failure of the reader of Put. The reader can return any
// error, also an error that looks like a lost connection.
type sourceError struct{ err error }

func (e *sourceError) Error() string { return e.err.Error() }
func (e *sourceError) Unwrap() error { return e.err }

// finalError is a failure after which Remote must not repeat the operation.
type finalError struct{ err error }

func (e *finalError) Error() string { return e.err.Error() }
func (e *finalError) Unwrap() error { return e.err }

// connectionLost reports whether the error means that the session ended. An
// answer of the server, such as permission denied, is not such an error.
func connectionLost(err error) bool {
	var source *sourceError
	if errors.As(err, &source) {
		return false
	}
	for _, target := range []error{sftp.ErrSSHFxConnectionLost, io.EOF, io.ErrUnexpectedEOF, io.ErrClosedPipe, os.ErrClosed, syscall.EPIPE} {
		if errors.Is(err, target) {
			return true
		}
	}

	return false
}

// remoteTemporary reports whether a later attempt can succeed after the
// error.
func remoteTemporary(err error) bool {
	var final *finalError
	if errors.As(err, &final) {
		return false
	}
	var connect *connectError

	return errors.As(err, &connect) || connectionLost(err)
}

// connection returns the current session, and starts a session when there is
// none.
func (r *Remote) connection(ctx context.Context) (*sshConn, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return nil, errRemoteClosed
	}
	if r.conn != nil {
		return r.conn, nil
	}
	conn, err := dial(ctx, r.command)
	if err != nil {
		return nil, err
	}
	// zuke must replace a file in one step. A plain SFTP rename cannot
	// replace a file.
	if _, ok := conn.client.HasExtension(extensionPosixRename); !ok {
		conn.shutdown(sshExitWait)

		return nil, fmt.Errorf("the SFTP server does not offer the extension %s", extensionPosixRename)
	}
	r.conn = conn

	return conn, nil
}

// discard ends a session that is lost.
func (r *Remote) discard(conn *sshConn) {
	r.mu.Lock()
	if r.conn == conn {
		r.conn = nil
	}
	r.mu.Unlock()
	conn.shutdown(sshExitWait)
}

// do calls fn with a session, and calls fn again with a new session when the
// connection is lost.
func (r *Remote) do(ctx context.Context, fn func(*sftp.Client) error) error {
	return retry(ctx, r.waits, remoteTemporary, func() error {
		conn, err := r.connection(ctx)
		if err != nil {
			return err
		}
		err = fn(conn.client)
		if err != nil && connectionLost(err) {
			r.discard(conn)
			err = conn.addStderr(err)
		}

		return err
	})
}

// remotePath returns the path on the host for a name.
func (r *Remote) remotePath(name string) (string, error) {
	if err := CheckName(name); err != nil {
		return "", err
	}
	if name == tempDirName || strings.HasPrefix(name, tempDirName+"/") {
		return "", fmt.Errorf("%w: %q is in the directory for files that zuke is writing", ErrInvalidName, name)
	}
	// The server answers a name that is too long with a general failure, so
	// Remote checks the length.
	for part := range strings.SplitSeq(name, "/") {
		if len(part) > remoteMaxPartLength {
			return "", fmt.Errorf("%w: a part of %q has %d bytes", ErrNameTooLong, name, len(part))
		}
	}
	p := path.Join(r.root, name)
	if len(p) >= remoteMaxPathLength {
		return "", fmt.Errorf("%w: the path of %q has %d bytes", ErrNameTooLong, name, len(p))
	}

	return p, nil
}

// mkdirAll creates the directory dir, which is root or a directory under
// root. mkdirAll never creates the place.
func (r *Remote) mkdirAll(c *sftp.Client, dir string) error {
	err := c.Mkdir(dir)
	if errors.Is(err, fs.ErrNotExist) && dir != r.root {
		if err := r.mkdirAll(c, path.Dir(dir)); err != nil {
			return err
		}
		err = c.Mkdir(dir)
	}
	if err == nil {
		// The server creates a directory with its own mode.
		return c.Chmod(dir, dirMode)
	}
	if connectionLost(err) {
		return err
	}
	info, statErr := c.Lstat(dir)
	if statErr == nil && info.IsDir() {
		return nil
	}
	if statErr != nil && connectionLost(statErr) {
		return statErr
	}

	return fmt.Errorf("create the directory %q: %w", dir, err)
}

// renameInto renames from to to and creates the parent directory of to.
func (r *Remote) renameInto(c *sftp.Client, from, to string) error {
	err := c.PosixRename(from, to)
	for range renameAttempts {
		if !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		if _, statErr := c.Lstat(from); statErr != nil {
			if connectionLost(statErr) {
				return statErr
			}

			return err
		}
		// Remove can delete an empty parent directory between the two steps.
		if mkErr := r.mkdirAll(c, path.Dir(to)); mkErr != nil && !errors.Is(mkErr, fs.ErrNotExist) {
			return mkErr
		}
		err = c.PosixRename(from, to)
	}

	return err
}

// commit gives the temporary file temp of size bytes the name to. sent tells
// whether an earlier attempt sent the rename request. After a lost
// connection, the server can still do the rename of the earlier attempt, also
// while a later attempt works.
func (r *Remote) commit(c *sftp.Client, temp, to string, size int64, sent *bool) error {
	earlier := *sent
	*sent = true
	err := r.renameInto(c, temp, to)
	if err == nil || !earlier || !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if _, statErr := c.Lstat(temp); !errors.Is(statErr, fs.ErrNotExist) {
		if statErr != nil && connectionLost(statErr) {
			return statErr
		}

		return err
	}
	// The temporary file is gone, so the server did the rename of the earlier
	// attempt.
	info, statErr := c.Lstat(to)
	if statErr != nil {
		return statErr
	}
	if !info.Mode().IsRegular() || info.Size() != size {
		return errors.New("the temporary file is gone, and the file with the name has another size")
	}

	return nil
}

// createTemp creates a new file in the directory for temporary files.
func (r *Remote) createTemp(c *sftp.Client, temp string) (*sftp.File, error) {
	const flags = os.O_WRONLY | os.O_CREATE | os.O_EXCL
	f, err := c.OpenFile(temp, flags)
	if errors.Is(err, fs.ErrNotExist) {
		if err := r.mkdirAll(c, path.Dir(temp)); err != nil {
			return nil, err
		}
		f, err = c.OpenFile(temp, flags)
	}

	return f, err
}

func (r *Remote) tempPath(prefix string) string {
	return path.Join(r.root, tempDirName, prefix+rand.Text())
}

// guardedReader keeps the error of a reader. The SFTP library takes every
// error that wraps io.EOF as the end of the content, so the library must not
// see the error of the reader.
type guardedReader struct {
	r   io.Reader
	err error
	// used tells that Read was called.
	used bool
}

var errReadFailed = errors.New("the reader failed")

func (g *guardedReader) Read(p []byte) (int, error) {
	g.used = true
	n, err := g.r.Read(p)
	if err != nil && err != io.EOF { //nolint:errorlint // Only io.EOF itself ends the content.
		g.err = err

		return n, errReadFailed
	}

	return n, err
}

// writeTemp writes the content of src to the new file temp, sets the time of
// the file, and returns the size of the file. The content is on the disk of
// the host when the server offers fsync.
func (r *Remote) writeTemp(c *sftp.Client, temp string, src *guardedReader, mtime time.Time) (_ int64, err error) {
	f, err := r.createTemp(c, temp)
	if err != nil {
		return 0, err
	}
	defer func() {
		if err != nil {
			_ = f.Close()
		}
	}()
	if err := f.Chmod(fileMode); err != nil {
		return 0, err
	}
	// The order of the writes does not matter, because Remote deletes the
	// temporary file after a failure.
	written, err := f.ReadFromWithConcurrency(src, remoteWriteRequests)
	if src.err != nil {
		return 0, src.err
	}
	if err != nil {
		return 0, err
	}
	info, err := f.Stat()
	if err != nil {
		return 0, err
	}
	if info.Size() != written {
		return 0, fmt.Errorf("the file has %d bytes after zuke wrote %d bytes", info.Size(), written)
	}
	if _, ok := c.HasExtension(extensionFsync); ok {
		if err := f.Sync(); err != nil {
			return 0, err
		}
	}
	if err := f.Close(); err != nil {
		return 0, err
	}
	if !mtime.IsZero() {
		t := clampSFTPTime(mtime)
		if err := c.Chtimes(temp, t, t); err != nil {
			return 0, err
		}
	}

	return written, nil
}

// clampSFTPTime returns the time that SFTP can store: whole seconds in an
// unsigned 32-bit number.
func clampSFTPTime(t time.Time) time.Time {
	return time.Unix(min(max(t.Unix(), 0), math.MaxUint32), 0)
}

// staged is the temporary file of one operation, over all attempts.
type staged struct {
	temp string
	size int64
	// complete tells that the temporary file has the whole content.
	complete bool
	// sent tells that the rename request was sent.
	sent bool
	// left has temporary files that a lost connection did not let Remote
	// delete.
	left []string
}

// discardTemp deletes the temporary file of a failed attempt.
func (s *staged) discardTemp(c *sftp.Client) {
	if s.temp != "" {
		s.left = append(s.left, s.temp)
		s.temp = ""
	}
	s.complete, s.sent = false, false
	s.removeLeft(c)
}

func (s *staged) removeLeft(c *sftp.Client) {
	s.left = slices.DeleteFunc(s.left, func(p string) bool {
		err := c.Remove(p)

		return err == nil || !connectionLost(err)
	})
}

// cleanup makes one attempt to delete the temporary files after the operation
// failed. RemoveTemp deletes the files that cleanup cannot delete.
func (r *Remote) cleanup(ctx context.Context, s *staged) {
	if s.temp == "" && len(s.left) == 0 {
		return
	}
	conn, err := r.connection(ctx)
	if err != nil {
		return
	}
	s.discardTemp(conn.client)
}

// Put implements Destination.
// Put writes to a temporary file and then renames it, so that a file with a
// part of the content never has the name.
//
// After a lost connection, Put writes the content again only when r can seek
// back to the position that r had at the call.
func (r *Remote) Put(ctx context.Context, name string, content io.Reader, opts PutOptions) error {
	final, err := r.remotePath(name)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	seeker, _ := content.(io.Seeker)
	var start int64
	if seeker != nil {
		// A pipe has the method Seek, but cannot seek.
		if start, err = seeker.Seek(0, io.SeekCurrent); err != nil {
			seeker = nil
		}
	}
	src := &guardedReader{r: &contextReader{ctx: ctx, r: content}}
	var s staged
	err = r.do(ctx, func(c *sftp.Client) error {
		s.removeLeft(c)
		if !s.complete {
			if src.used {
				if _, err := seeker.Seek(start, io.SeekStart); err != nil {
					return &finalError{fmt.Errorf("read the content again: %w", err)}
				}
				src.used = false
			}
			s.temp = r.tempPath("put-")
			size, err := r.writeTemp(c, s.temp, src, opts.MTime)
			if err != nil {
				if src.err != nil {
					err = &sourceError{err}
				}
				if src.used && seeker == nil {
					err = &finalError{err}
				}
				s.discardTemp(c)

				return err
			}
			s.size, s.complete = size, true
		}
		err := r.commit(c, s.temp, final, s.size, &s.sent)
		if err != nil && !connectionLost(err) {
			s.discardTemp(c)
		}
		if err == nil {
			s.temp = ""
		}

		return err
	})
	if err != nil {
		r.cleanup(ctx, &s)

		return fmt.Errorf("put %q: %w", name, err)
	}

	return nil
}

// lstatRegular returns the information of the file p. A directory counts as
// no file, because a destination has no directories of its own.
func lstatRegular(c *sftp.Client, p string) (os.FileInfo, error) {
	info, err := c.Lstat(p)
	if err != nil {
		return nil, wrapNotExist(err)
	}
	if info.IsDir() {
		return nil, ErrNotExist
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("the destination has something that is not a regular file")
	}

	return info, nil
}

// remoteFile reads a file of the host. remoteFile returns an error when the
// content that it read does not have the size of the file. The SFTP library
// does not report every answer that has fewer bytes than the request.
type remoteFile struct {
	f    *sftp.File
	name string
	size int64
	read int64
}

// openRemoteFile opens the regular file p.
func openRemoteFile(c *sftp.Client, p, name string) (*remoteFile, os.FileInfo, error) {
	// The server follows a symbolic link, which zuke never creates.
	if _, err := lstatRegular(c, p); err != nil {
		return nil, nil, err
	}
	f, err := c.Open(p)
	if err != nil {
		return nil, nil, wrapNotExist(err)
	}
	info, err := f.Stat()
	if err == nil && !info.Mode().IsRegular() {
		err = errors.New("the destination has something that is not a regular file")
	}
	if err != nil {
		_ = f.Close()

		return nil, nil, err
	}

	return &remoteFile{f: f, name: name, size: info.Size()}, info, nil
}

// Read implements io.Reader.
func (f *remoteFile) Read(p []byte) (int, error) {
	n, err := f.f.Read(p)
	f.read += int64(n)
	// The error of a lost connection wraps io.EOF, and is not the end of the
	// file.
	if errors.Is(err, io.EOF) && !errors.Is(err, sftp.ErrSSHFxConnectionLost) {
		if sizeErr := f.checkSize(); sizeErr != nil {
			return n, sizeErr
		}

		return n, io.EOF
	}

	return n, f.wrapError(err)
}

// WriteTo implements io.WriterTo. WriteTo sends many read requests at the
// same time.
func (f *remoteFile) WriteTo(w io.Writer) (int64, error) {
	n, err := f.f.WriteTo(w)
	f.read += n
	if err != nil {
		return n, f.wrapError(err)
	}

	return n, f.checkSize()
}

// Close implements io.Closer.
func (f *remoteFile) Close() error {
	err := f.f.Close()
	// The server closes the file when the connection ends.
	if err != nil && connectionLost(err) {
		return nil
	}

	return err
}

func (f *remoteFile) checkSize() error {
	if f.read != f.size {
		return fmt.Errorf("get %q: zuke read %d bytes of a file that has %d bytes", f.name, f.read, f.size)
	}

	return nil
}

// wrapError hides io.EOF in the error of a lost connection, so that a caller
// cannot take the error as the end of the file.
func (f *remoteFile) wrapError(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, sftp.ErrSSHFxConnectionLost) {
		return fmt.Errorf("get %q: %w: %v", f.name, sftp.ErrSSHFxConnectionLost, err) //nolint:errorlint // The cause wraps io.EOF.
	}

	return err
}

// Get implements Destination.
// The reader that Get returns does not start ssh again. A read fails when the
// connection is lost.
func (r *Remote) Get(ctx context.Context, name string) (io.ReadCloser, error) {
	p, err := r.remotePath(name)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var file *remoteFile
	err = r.do(ctx, func(c *sftp.Client) error {
		var err error
		file, _, err = openRemoteFile(c, p, name)

		return err
	})
	if err != nil {
		return nil, fmt.Errorf("get %q: %w", name, err)
	}

	return file, nil
}

// List implements Destination.
func (r *Remote) List(ctx context.Context, dir string) iter.Seq2[Object, error] {
	return func(yield func(Object, error) bool) {
		start := r.root
		if dir != "" {
			p, err := r.remotePath(dir)
			if err != nil {
				yield(Object{}, err)

				return
			}
			start = p
		}
		r.list(ctx, start, dir, yield)
	}
}

// list yields the files under dir. list returns false when the caller must
// stop.
func (r *Remote) list(ctx context.Context, dir, prefix string, yield func(Object, error) bool) bool {
	if err := ctx.Err(); err != nil {
		yield(Object{}, err)

		return false
	}
	var entries []os.FileInfo
	err := r.do(ctx, func(c *sftp.Client) error {
		var err error
		entries, err = c.ReadDirContext(ctx, dir)

		return err
	})
	if err != nil {
		// The server answers in the same way for a missing directory and for a
		// file where the caller expects a directory.
		if errors.Is(err, fs.ErrNotExist) {
			return true
		}
		yield(Object{}, fmt.Errorf("list %q: %w", prefix, err))

		return false
	}
	type item struct {
		info os.FileInfo
		// key is the name, with a slash after the name of a directory.
		// The order of the keys is the byte order of the full names under
		// this directory.
		key string
	}
	items := make([]item, 0, len(entries))
	for _, e := range entries {
		if prefix == "" && e.Name() == tempDirName {
			continue
		}
		key := e.Name()
		if e.IsDir() {
			key += "/"
		}
		items = append(items, item{info: e, key: key})
	}
	slices.SortFunc(items, func(a, b item) int { return strings.Compare(a.key, b.key) })
	for _, it := range items {
		name := it.info.Name()
		if prefix != "" {
			name = prefix + "/" + name
		}
		if it.info.IsDir() {
			if !r.list(ctx, path.Join(dir, it.info.Name()), name, yield) {
				return false
			}

			continue
		}
		obj, err := remoteObject(name, it.info)
		if !yield(obj, err) || err != nil {
			return false
		}
	}

	return true
}

func remoteObject(name string, info os.FileInfo) (Object, error) {
	if err := CheckName(name); err != nil {
		return Object{}, fmt.Errorf("list: the destination has a file that zuke did not put: %w", err)
	}
	if !info.Mode().IsRegular() {
		return Object{}, fmt.Errorf("list %q: the destination has something that is not a regular file", name)
	}

	return Object{Name: name, Size: info.Size(), MTime: info.ModTime()}, nil
}

// Copy implements Destination.
// Copy makes a hard link, so that the copy needs no time and no space.
// The link is safe because Put never changes the content of a file that has
// a name: Put writes a new file and renames it. Copy reads and writes the
// content when the server cannot make a hard link.
func (r *Remote) Copy(ctx context.Context, src, dst string) error {
	from, err := r.remotePath(src)
	if err != nil {
		return err
	}
	to, err := r.remotePath(dst)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	var s staged
	err = r.do(ctx, func(c *sftp.Client) error {
		s.removeLeft(c)
		if !s.complete {
			info, err := lstatRegular(c, from)
			if err != nil {
				return err
			}
			s.temp = r.tempPath("copy-")
			s.size = info.Size()
			linked, err := r.link(c, from, s.temp)
			if err == nil && !linked {
				s.size, err = r.copyToTemp(ctx, c, from, src, s.temp)
			}
			if err != nil {
				s.discardTemp(c)

				return err
			}
			s.complete = true
		}
		err := r.commit(c, s.temp, to, s.size, &s.sent)
		if err != nil {
			if !connectionLost(err) {
				s.discardTemp(c)
			}

			return err
		}
		// A rename does nothing when the two names are already the same file.
		if _, err := c.Lstat(s.temp); err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				s.temp = ""

				return nil
			}

			return err
		}
		if err := c.Remove(s.temp); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		s.temp = ""

		return nil
	})
	if err != nil {
		r.cleanup(ctx, &s)

		return fmt.Errorf("copy %q to %q: %w", src, dst, err)
	}

	return nil
}

// link makes a hard link to from with the name temp. link returns false and
// no error when the server cannot make the link.
func (r *Remote) link(c *sftp.Client, from, temp string) (bool, error) {
	if _, ok := c.HasExtension(extensionHardlink); !ok {
		return false, nil
	}
	err := c.Link(from, temp)
	if errors.Is(err, fs.ErrNotExist) {
		if err := r.mkdirAll(c, path.Dir(temp)); err != nil {
			return false, err
		}
		err = c.Link(from, temp)
	}
	switch {
	case err == nil:
		return true, nil
	case connectionLost(err):
		return false, err
	case errors.Is(err, fs.ErrNotExist):
		return false, wrapNotExist(err)
	}
	// SFTP does not tell why the server refused the link.
	return false, nil
}

// copyToTemp writes the content and the time of from to the new file temp.
func (r *Remote) copyToTemp(ctx context.Context, c *sftp.Client, from, name, temp string) (int64, error) {
	in, info, err := openRemoteFile(c, from, name)
	if err != nil {
		return 0, err
	}
	defer func() { _ = in.Close() }()
	// The buffer makes the library send many read requests at the same time.
	// contextReader hides WriteTo of the file.
	buffered := bufio.NewReaderSize(&contextReader{ctx: ctx, r: in}, remoteReadBuffer)

	return r.writeTemp(c, temp, &guardedReader{r: buffered}, info.ModTime())
}

// Move implements Destination.
func (r *Remote) Move(ctx context.Context, src, dst string) error {
	from, err := r.remotePath(src)
	if err != nil {
		return err
	}
	to, err := r.remotePath(dst)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	sent := false
	err = r.do(ctx, func(c *sftp.Client) error {
		_, err := lstatRegular(c, from)
		if err == nil {
			if from == to {
				return nil
			}
			earlier := sent
			sent = true
			err = wrapNotExist(r.renameInto(c, from, to))
			if err != nil && !earlier {
				return err
			}
		}
		if err != nil {
			// After a lost connection, the server can still do the rename of
			// an earlier attempt, also while this attempt works. The source is
			// then gone, and the file has the new name.
			if !sent || !errors.Is(err, ErrNotExist) {
				return err
			}
			if _, toErr := lstatRegular(c, to); toErr != nil {
				return toErr
			}

			return r.removeEmptyParents(c, from)
		}
		// A rename does nothing when the two names are hard links to one
		// file, which Copy makes. The name src then still exists.
		if _, err := c.Lstat(from); err == nil {
			if err := c.Remove(from); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return err
			}
		} else if !errors.Is(err, fs.ErrNotExist) {
			return err
		}

		return r.removeEmptyParents(c, from)
	})
	if err != nil {
		return fmt.Errorf("move %q to %q: %w", src, dst, err)
	}

	return nil
}

// Remove implements Destination.
func (r *Remote) Remove(ctx context.Context, name string) error {
	p, err := r.remotePath(name)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	sent := false
	err = r.do(ctx, func(c *sftp.Client) error {
		if _, err := lstatRegular(c, p); err != nil {
			if !errors.Is(err, ErrNotExist) {
				return err
			}
			// An earlier attempt can delete the file and lose the answer.
			if sent {
				return r.removeEmptyParents(c, p)
			}

			return nil
		}
		sent = true
		if err := c.Remove(p); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}

		return r.removeEmptyParents(c, p)
	})
	if err != nil {
		return fmt.Errorf("remove %q: %w", name, err)
	}

	return nil
}

// removeEmptyParents deletes the directories above p that have no files.
// A directory at a destination exists only while a file is under it.
// removeEmptyParents returns only the error of a lost connection.
func (r *Remote) removeEmptyParents(c *sftp.Client, p string) error {
	for dir := path.Dir(p); strings.HasPrefix(dir, r.root+"/"); dir = path.Dir(dir) {
		if err := c.RemoveDirectory(dir); err != nil {
			if connectionLost(err) {
				return err
			}

			return nil
		}
	}

	return nil
}

// RemoveTemp implements TempRemover.
func (r *Remote) RemoveTemp(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	err := r.do(ctx, func(c *sftp.Client) error {
		err := c.RemoveAll(path.Join(r.root, tempDirName))
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}

		return err
	})
	if err != nil {
		return fmt.Errorf("remove the files that a stopped run left: %w", err)
	}

	return nil
}
