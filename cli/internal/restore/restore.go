// Package restore copies the files of one snapshot from a destination to a
// directory of the host.
package restore

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"strings"
	"time"

	"golang.org/x/sys/unix"

	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/layout"
	"github.com/dbcls/backup-system/cli/internal/snapshot"
)

// Options has the input of a restore.
type Options struct {
	Destination destination.Destination
	// Time is the time of the snapshot. A zero Time means the newest
	// snapshot.
	Time time.Time
	// Target is the directory that receives the files. Target must be empty
	// or must not exist. The files of the source <name> go to Target/<name>.
	Target string
	// Paths limits the restore to these paths of the snapshot and to the
	// paths under them. Each path starts with the name of a source.
	// An empty Paths means all paths.
	Paths []string
	// Log receives one line for each path that Run cannot restore.
	// Log can be nil.
	Log io.Writer
}

// Result has the numbers of a restore.
type Result struct {
	// Time is the time of the snapshot.
	Time time.Time
	// Files and Bytes count the files that have their content.
	Files int64
	Bytes int64
	// Dirs, Symlinks, HardLinks, and FIFOs count the other restored entries.
	Dirs      int64
	Symlinks  int64
	HardLinks int64
	FIFOs     int64
	// NoContent counts the files that the snapshot lists without content.
	NoContent int64
	// Problems counts the restored files that the snapshot marks with a
	// problem.
	Problems int64
	// Special counts the sockets and the devices, which Run does not
	// restore.
	Special int64
	// Failed counts the files whose content the destination does not have
	// or has with another digest.
	Failed int64
	// OwnersKept and XattrsKept count the entries that keep the owner or the
	// extended attributes of the restore, because the account or the file
	// system does not permit the values of the snapshot.
	OwnersKept int64
	XattrsKept int64
}

// Partial reports whether the snapshot lists paths that Run did not restore.
func (r *Result) Partial() bool {
	return r.NoContent > 0 || r.Problems > 0
}

type restorer struct {
	opts    Options
	d       destination.Destination
	root    *os.Root
	locator *layout.Locator
	result  *Result
	log     io.Writer
	isRoot  bool
	euid    uint32
	egid    uint32
	// dirs has the directories that wait for their attributes. A directory
	// gets its time after the entries under it.
	dirs []snapshot.Entry
	// links maps a hard link group to the first restored file of the group.
	links map[int]linked
}

type linked struct {
	path   string
	sha256 string
}

func (r *restorer) logf(format string, args ...any) {
	fmt.Fprintf(r.log, format+"\n", args...)
}

// Run restores the snapshot.
//
// Run returns an error when it cannot start or cannot write to the target.
// A file whose content is wrong at the destination does not stop Run:
// Result.Failed counts it.
func Run(ctx context.Context, opts Options) (*Result, error) {
	r := &restorer{
		opts:   opts,
		d:      opts.Destination,
		result: &Result{},
		log:    opts.Log,
		isRoot: os.Geteuid() == 0,
		euid:   uint32(os.Geteuid()), //nolint:gosec // A user ID is not negative.
		egid:   uint32(os.Getegid()), //nolint:gosec // A group ID is not negative.
		links:  map[int]linked{},
	}
	if r.log == nil {
		r.log = io.Discard
	}
	for _, p := range opts.Paths {
		if p == "" || path.Clean(p) != p || path.IsAbs(p) || p == "." || p == ".." || strings.HasPrefix(p, "../") {
			return nil, fmt.Errorf("%q is not a path of a snapshot: write the name of a source and the path under it, such as dump/db", p)
		}
	}

	t := opts.Time
	if t.IsZero() {
		times, err := layout.Snapshots(ctx, r.d)
		if err != nil {
			return nil, err
		}
		if len(times) == 0 {
			return nil, errors.New("the destination has no snapshot")
		}
		t = times[len(times)-1]
	}
	r.result.Time = t
	snap, err := layout.OpenSnapshot(ctx, r.d, t)
	if errors.Is(err, destination.ErrNotExist) {
		return nil, fmt.Errorf("the destination has no snapshot of the time %s", snapshot.FormatTime(t))
	}
	if err != nil {
		return nil, err
	}
	defer func() { _ = snap.Close() }()
	if r.locator, err = layout.NewLocator(ctx, r.d, t); err != nil {
		return nil, err
	}

	if err := prepareTarget(opts.Target); err != nil {
		return nil, err
	}
	// The root keeps each path of the snapshot inside the target.
	if r.root, err = os.OpenRoot(opts.Target); err != nil {
		return nil, err
	}
	defer func() { _ = r.root.Close() }()

	found := make([]bool, len(opts.Paths))
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		e, err := snap.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, err
		}
		if !r.selected(e, found) {
			continue
		}
		if err := r.entry(ctx, e); err != nil {
			return nil, fmt.Errorf("restore %q: %w", e.StoredPath(), err)
		}
	}
	for i, ok := range found {
		if !ok {
			return nil, fmt.Errorf("the snapshot %s has no path %q", snapshot.FormatTime(t), opts.Paths[i])
		}
	}
	for i := len(r.dirs) - 1; i >= 0; i-- {
		// A directory gets its attributes after the entries under it exist.
		if err := r.pathAttributes(&r.dirs[i]); err != nil {
			return nil, fmt.Errorf("restore %q: %w", r.dirs[i].StoredPath(), err)
		}
	}

	return r.result, nil
}

// prepareTarget creates the target directory, or checks that it is empty.
func prepareTarget(target string) error {
	if target == "" {
		return errors.New("the directory for the restored files is required")
	}
	entries, err := os.ReadDir(target)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		if err := os.MkdirAll(target, 0o700); err != nil {
			return fmt.Errorf("create the directory for the restored files: %w", err)
		}

		return nil
	case err != nil:
		return fmt.Errorf("the directory for the restored files: %w", err)
	case len(entries) > 0:
		return fmt.Errorf("the directory %q is not empty: zuke restores only to an empty directory", target)
	default:
		return nil
	}
}

// selected reports whether the restore includes the entry. found records
// which of the paths of the options the snapshot has.
func (r *restorer) selected(e *snapshot.Entry, found []bool) bool {
	if len(r.opts.Paths) == 0 {
		return true
	}
	include := false
	for i, p := range r.opts.Paths {
		switch {
		case e.Path == p || strings.HasPrefix(e.Path, p+"/"):
			found[i] = found[i] || e.Path == p
			include = true
		case e.Type == snapshot.TypeDir && strings.HasPrefix(p, e.Path+"/"):
			// A directory above a selected path.
			include = true
		}
	}

	return include
}

func (r *restorer) entry(ctx context.Context, e *snapshot.Entry) error {
	if e.Type != snapshot.TypeDir {
		if dir := path.Dir(e.Path); dir != "." {
			if err := r.root.MkdirAll(dir, 0o700); err != nil {
				return err
			}
		}
	}
	switch e.Type {
	case snapshot.TypeDir:
		// The directory is writable for the owner until the entries under it
		// exist. finishDir sets the mode of the snapshot.
		if err := r.root.MkdirAll(e.Path, 0o700); err != nil {
			return err
		}
		r.dirs = append(r.dirs, *e)
		r.result.Dirs++

		return nil
	case snapshot.TypeFile:
		return r.file(ctx, e)
	case snapshot.TypeSymlink:
		if err := r.root.Symlink(e.Target, e.Path); err != nil {
			return err
		}
		r.result.Symlinks++

		return r.linkAttributes(e)
	case snapshot.TypeFIFO:
		err := r.atParent(e.Path, func(dirfd int, base string) error {
			return unix.Mkfifoat(dirfd, base, 0o600)
		})
		if err != nil {
			return err
		}
		r.result.FIFOs++

		return r.pathAttributes(e)
	default:
		r.result.Special++
		r.logf("not restored (%s): %s", e.Type, e.StoredPath())

		return nil
	}
}

func (r *restorer) file(ctx context.Context, e *snapshot.Entry) error {
	stored := e.StoredPath()
	if e.SHA256 == "" {
		r.result.NoContent++
		r.logf("no content in the snapshot (%s): %s", problemText(e.Problem), stored)

		return nil
	}
	if e.Problem != snapshot.ProblemNone {
		r.result.Problems++
		r.logf("restored with the problem %q of the snapshot: %s", e.Problem, stored)
	}
	// Files of one hard link group are one file only when they have the same
	// content.
	if first, ok := r.links[e.Link]; ok && e.Link != 0 && first.sha256 == e.SHA256 {
		if err := r.root.Link(first.path, e.Path); err != nil {
			return err
		}
		r.result.HardLinks++

		return nil
	}

	name := r.locator.Name(stored)
	rc, err := r.d.Get(ctx, name)
	if errors.Is(err, destination.ErrNotExist) {
		r.result.Failed++
		r.logf("missing at the destination: %s", name)

		return nil
	}
	if err != nil {
		return err
	}
	defer func() { _ = rc.Close() }()
	f, err := r.root.OpenFile(e.Path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	digest := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, digest), rc)
	if err != nil {
		return err
	}
	if got := hex.EncodeToString(digest.Sum(nil)); got != e.SHA256 || n != e.Size {
		// The restore keeps no file with wrong content.
		if err := r.root.Remove(e.Path); err != nil {
			return err
		}
		r.result.Failed++
		r.logf("wrong content at the destination (%d bytes with the digest %s, want %d bytes with the digest %s): %s",
			n, got, e.Size, e.SHA256, name)

		return nil
	}
	if err := r.fileAttributes(f, e); err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	// The time comes last, because the other attributes do not change it and
	// the write does.
	err = r.atParent(e.Path, func(dirfd int, base string) error {
		return setMTime(dirfd, base, e.MTime)
	})
	if err != nil {
		return err
	}
	if e.Link != 0 {
		if _, ok := r.links[e.Link]; !ok {
			r.links[e.Link] = linked{path: e.Path, sha256: e.SHA256}
		}
	}
	r.result.Files++
	r.result.Bytes += n

	return nil
}

func problemText(p snapshot.Problem) string {
	if p == snapshot.ProblemNone {
		return "no problem recorded"
	}

	return string(p)
}

// fileAttributes sets the owner, the extended attributes, and the mode of an
// open file or directory.
func (r *restorer) fileAttributes(f *os.File, e *snapshot.Entry) error {
	fd := int(f.Fd()) //nolint:gosec // A file descriptor fits in an int.
	if err := r.chown(e, func(uid, gid int) error { return unix.Fchown(fd, uid, gid) }); err != nil {
		return err
	}
	kept := false
	for name, value := range e.Xattrs {
		if err := unix.Fsetxattr(fd, name, value, 0); err != nil {
			if !xattrsUnsupported(err) {
				return fmt.Errorf("set the extended attribute %q: %w", name, err)
			}
			kept = true
		}
	}
	if kept {
		r.result.XattrsKept++
	}
	// The mode comes after the owner, because a change of the owner clears
	// the setuid and setgid bits.
	return unix.Fchmod(fd, e.Mode)
}

// chown sets the owner of the entry with do. An account without privileges
// can change only the group, and only to a group of the account, so chown
// counts the entries that keep the owner of the restore.
func (r *restorer) chown(e *snapshot.Entry, do func(uid, gid int) error) error {
	uid, gid := -1, -1
	kept := false
	switch {
	case r.isRoot:
		uid, gid = int(e.UID), int(e.GID)
	case e.GID != r.egid:
		gid = int(e.GID)
		kept = e.UID != r.euid
	default:
		kept = e.UID != r.euid
	}
	if uid != -1 || gid != -1 {
		if err := do(uid, gid); err != nil {
			if !errors.Is(err, unix.EPERM) && !errors.Is(err, unix.EINVAL) {
				return err
			}
			kept = true
		}
	}
	if kept {
		r.result.OwnersKept++
	}

	return nil
}

func xattrsUnsupported(err error) bool {
	return errors.Is(err, unix.ENOTSUP) || errors.Is(err, unix.EOPNOTSUPP) || errors.Is(err, unix.ENOSYS) || errors.Is(err, unix.EPERM)
}

// pathAttributes sets the attributes of a directory or a FIFO.
func (r *restorer) pathAttributes(e *snapshot.Entry) error {
	// O_NONBLOCK keeps the open of a FIFO from waiting for a writer.
	f, err := r.root.OpenFile(e.Path, os.O_RDONLY|unix.O_NONBLOCK|unix.O_NOFOLLOW, 0)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	if err := r.fileAttributes(f, e); err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}

	return r.atParent(e.Path, func(dirfd int, base string) error {
		return setMTime(dirfd, base, e.MTime)
	})
}

// linkAttributes sets the owner and the time of a symbolic link. A symbolic
// link has no mode and no extended attributes of the user namespace.
func (r *restorer) linkAttributes(e *snapshot.Entry) error {
	err := r.chown(e, func(uid, gid int) error { return r.root.Lchown(e.Path, uid, gid) })
	if err != nil {
		return err
	}

	return r.atParent(e.Path, func(dirfd int, base string) error {
		return setMTime(dirfd, base, e.MTime)
	})
}

// setMTime sets the modification time of a name in a directory and does not
// follow a symbolic link.
func setMTime(dirfd int, base string, mtime time.Time) error {
	ts := []unix.Timespec{
		{Nsec: unix.UTIME_OMIT},
		{Sec: mtime.Unix(), Nsec: int64(mtime.Nanosecond())},
	}

	return unix.UtimesNanoAt(dirfd, base, ts, unix.AT_SYMLINK_NOFOLLOW)
}

// atParent calls fn with the open directory of the path and the last part of
// the path.
func (r *restorer) atParent(p string, fn func(dirfd int, base string) error) error {
	dir, base := path.Split(p)
	if dir == "" {
		dir = "."
	}
	d, err := r.root.OpenFile(path.Clean(dir), os.O_RDONLY|unix.O_DIRECTORY, 0)
	if err != nil {
		return err
	}
	defer func() { _ = d.Close() }()

	return fn(int(d.Fd()), base) //nolint:gosec // A file descriptor fits in an int.
}
