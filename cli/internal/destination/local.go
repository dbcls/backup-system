package destination

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"iter"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
)

const (
	// tempDirName is the directory for files that Put is writing.
	// A name cannot start with it.
	tempDirName = "tmp"
	dirMode     = 0o700
	// renameAttempts is the number of times that Put, Copy, and Move create
	// the parent directory and rename. Remove can delete an empty parent
	// directory between the two steps.
	renameAttempts = 3
)

// Local is a destination in a directory of the host.
type Local struct {
	root string
}

var (
	_ Destination = (*Local)(nil)
	_ TempRemover = (*Local)(nil)
)

// NewLocal returns the destination in the directory sub of the directory
// place.
//
// place must exist. NewLocal does not create it, so that zuke does not write
// to the disk under a mount point when the file system is not mounted.
// The first Put creates sub.
func NewLocal(place, sub string) (*Local, error) {
	if !filepath.IsAbs(place) {
		return nil, fmt.Errorf("the place %q of the destination must be an absolute path", place)
	}
	if sub == "" || sub == "." || sub == ".." || strings.ContainsAny(sub, "/\x00") {
		return nil, fmt.Errorf("%q is not the name of one directory", sub)
	}
	info, err := os.Stat(place)
	if err != nil {
		return nil, fmt.Errorf("the place of the destination: %w", err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("the place %q of the destination is not a directory", place)
	}

	return &Local{root: filepath.Join(place, sub)}, nil
}

// osPath returns the path of the host for a name.
func (l *Local) osPath(name string) (string, error) {
	if err := CheckName(name); err != nil {
		return "", err
	}
	if name == tempDirName || strings.HasPrefix(name, tempDirName+"/") {
		return "", fmt.Errorf("%w: %q is in the directory for files that zuke is writing", ErrInvalidName, name)
	}

	return filepath.Join(l.root, filepath.FromSlash(name)), nil
}

// Put implements Destination.
// Put writes to a temporary file and then renames it, so that a file with a
// part of the content never has the name.
func (l *Local) Put(ctx context.Context, name string, r io.Reader, opts PutOptions) (err error) {
	final, err := l.osPath(name)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	tempDir := filepath.Join(l.root, tempDirName)
	if err := os.MkdirAll(tempDir, dirMode); err != nil {
		return fmt.Errorf("put %q: %w", name, err)
	}
	f, err := os.CreateTemp(tempDir, "put-*")
	if err != nil {
		return fmt.Errorf("put %q: %w", name, err)
	}
	temp := f.Name()
	defer func() {
		if err != nil {
			_ = f.Close()
			_ = os.Remove(temp)
		}
	}()
	written, err := io.Copy(f, &contextReader{ctx: ctx, r: r})
	if err != nil {
		return fmt.Errorf("put %q: %w", name, err)
	}
	// The content must be on the disk before the file has the name.
	if err := f.Sync(); err != nil {
		return fmt.Errorf("put %q: %w", name, err)
	}
	info, err := f.Stat()
	if err != nil {
		return fmt.Errorf("put %q: %w", name, err)
	}
	if info.Size() != written {
		return fmt.Errorf("put %q: the file has %d bytes after zuke wrote %d bytes", name, info.Size(), written)
	}
	if err := f.Close(); err != nil {
		return fmt.Errorf("put %q: %w", name, err)
	}
	if !opts.MTime.IsZero() {
		if err := os.Chtimes(temp, opts.MTime, opts.MTime); err != nil {
			return fmt.Errorf("put %q: %w", name, err)
		}
	}
	if err := renameInto(temp, final); err != nil {
		return fmt.Errorf("put %q: %w", name, wrapNameTooLong(err))
	}

	return nil
}

// Get implements Destination.
func (l *Local) Get(ctx context.Context, name string) (io.ReadCloser, error) {
	p, err := l.osPath(name)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	// O_NOFOLLOW refuses a symbolic link, which zuke never creates.
	f, err := os.OpenFile(p, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, fmt.Errorf("get %q: %w", name, wrapNameTooLong(wrapNotExist(err)))
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()

		return nil, fmt.Errorf("get %q: %w", name, err)
	}
	if !info.Mode().IsRegular() {
		_ = f.Close()
		if info.IsDir() {
			return nil, fmt.Errorf("get %q: %w", name, ErrNotExist)
		}

		return nil, fmt.Errorf("get %q: the destination has something that is not a regular file", name)
	}

	return f, nil
}

// List implements Destination.
func (l *Local) List(ctx context.Context, dir string) iter.Seq2[Object, error] {
	return func(yield func(Object, error) bool) {
		start := l.root
		if dir != "" {
			p, err := l.osPath(dir)
			if err != nil {
				yield(Object{}, err)

				return
			}
			start = p
		}
		l.list(ctx, start, dir, yield)
	}
}

// list yields the files under osDir. list returns false when the caller must
// stop.
func (l *Local) list(ctx context.Context, osDir, prefix string, yield func(Object, error) bool) bool {
	if err := ctx.Err(); err != nil {
		yield(Object{}, err)

		return false
	}
	entries, err := os.ReadDir(osDir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return true
		}
		// A file where the caller expects a directory has no files under it.
		if errors.Is(err, syscall.ENOTDIR) {
			return true
		}
		yield(Object{}, fmt.Errorf("list %q: %w", prefix, err))

		return false
	}
	type item struct {
		entry fs.DirEntry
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
		items = append(items, item{entry: e, key: key})
	}
	slices.SortFunc(items, func(a, b item) int { return strings.Compare(a.key, b.key) })
	for _, it := range items {
		name := it.entry.Name()
		if prefix != "" {
			name = prefix + "/" + name
		}
		if it.entry.IsDir() {
			if !l.list(ctx, filepath.Join(osDir, it.entry.Name()), name, yield) {
				return false
			}

			continue
		}
		obj, err := objectOf(name, it.entry)
		if !yield(obj, err) || err != nil {
			return false
		}
	}

	return true
}

func objectOf(name string, entry fs.DirEntry) (Object, error) {
	if err := CheckName(name); err != nil {
		return Object{}, fmt.Errorf("list: the destination has a file that zuke did not put: %w", err)
	}
	info, err := entry.Info()
	if err != nil {
		return Object{}, fmt.Errorf("list %q: %w", name, err)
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
// content when the file system cannot make a hard link.
func (l *Local) Copy(ctx context.Context, src, dst string) error {
	from, err := l.osPath(src)
	if err != nil {
		return err
	}
	to, err := l.osPath(dst)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := checkRegular(from); err != nil {
		return fmt.Errorf("copy %q: %w", src, wrapNameTooLong(err))
	}
	tempDir := filepath.Join(l.root, tempDirName)
	if err := os.MkdirAll(tempDir, dirMode); err != nil {
		return fmt.Errorf("copy %q: %w", src, err)
	}
	// The link has a temporary name first, because a link cannot replace a
	// file.
	temp, err := linkToTemp(from, tempDir)
	if err != nil && linkUnsupported(err) {
		temp, err = l.copyToTemp(ctx, from, tempDir)
	}
	if err != nil {
		return fmt.Errorf("copy %q: %w", src, wrapNotExist(err))
	}
	if err := renameInto(temp, to); err != nil {
		_ = os.Remove(temp)

		return fmt.Errorf("copy %q to %q: %w", src, dst, wrapNameTooLong(err))
	}
	// A rename does nothing when the two names are already the same file.
	if err := os.Remove(temp); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("copy %q to %q: %w", src, dst, err)
	}

	return nil
}

// linkToTemp makes a hard link to from with a new name in dir.
func linkToTemp(from, dir string) (string, error) {
	var err error
	for range renameAttempts {
		temp := filepath.Join(dir, "copy-"+rand.Text())
		err = os.Link(from, temp)
		if err == nil {
			return temp, nil
		}
		if !errors.Is(err, fs.ErrExist) {
			return "", err
		}
	}

	return "", err
}

// linkUnsupported reports whether the error means that the file system
// cannot make this hard link.
func linkUnsupported(err error) bool {
	for _, target := range []error{syscall.EPERM, syscall.ENOTSUP, syscall.EOPNOTSUPP, syscall.ENOSYS, syscall.EMLINK, syscall.EXDEV} {
		if errors.Is(err, target) {
			return true
		}
	}

	return false
}

// copyToTemp writes the content and the time of from to a new file in dir.
func (l *Local) copyToTemp(ctx context.Context, from, dir string) (_ string, err error) {
	in, err := os.OpenFile(from, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return "", err
	}
	defer func() { _ = in.Close() }()
	info, err := in.Stat()
	if err != nil {
		return "", err
	}
	out, err := os.CreateTemp(dir, "copy-*")
	if err != nil {
		return "", err
	}
	temp := out.Name()
	defer func() {
		if err != nil {
			_ = out.Close()
			_ = os.Remove(temp)
		}
	}()
	if _, err := io.Copy(out, &contextReader{ctx: ctx, r: in}); err != nil {
		return "", err
	}
	// The content must be on the disk before the file has the name.
	if err := out.Sync(); err != nil {
		return "", err
	}
	if err := out.Close(); err != nil {
		return "", err
	}
	if err := os.Chtimes(temp, info.ModTime(), info.ModTime()); err != nil {
		return "", err
	}

	return temp, nil
}

// RemoveTemp implements TempRemover.
func (l *Local) RemoveTemp(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := os.RemoveAll(filepath.Join(l.root, tempDirName)); err != nil {
		return fmt.Errorf("remove the files that a stopped run left: %w", err)
	}

	return nil
}

// Move implements Destination.
func (l *Local) Move(ctx context.Context, src, dst string) error {
	from, err := l.osPath(src)
	if err != nil {
		return err
	}
	to, err := l.osPath(dst)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := checkRegular(from); err != nil {
		return fmt.Errorf("move %q: %w", src, err)
	}
	if err := renameInto(from, to); err != nil {
		return fmt.Errorf("move %q to %q: %w", src, dst, wrapNameTooLong(wrapNotExist(err)))
	}
	// A rename does nothing when the two names are hard links to one file,
	// which Copy makes.
	if from != to {
		if err := removeSameFile(from, to); err != nil {
			return fmt.Errorf("move %q to %q: %w", src, dst, err)
		}
	}
	l.removeEmptyParents(from)

	return nil
}

// removeSameFile deletes the name from when from and to are the same file.
func removeSameFile(from, to string) error {
	fromInfo, err := os.Lstat(from)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}

		return err
	}
	toInfo, err := os.Lstat(to)
	if err != nil {
		return err
	}
	if !os.SameFile(fromInfo, toInfo) {
		return nil
	}

	return os.Remove(from)
}

// Remove implements Destination.
func (l *Local) Remove(ctx context.Context, name string) error {
	p, err := l.osPath(name)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := checkRegular(p); err != nil {
		if errors.Is(err, ErrNotExist) {
			return nil
		}

		return fmt.Errorf("remove %q: %w", name, wrapNameTooLong(err))
	}
	if err := os.Remove(p); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("remove %q: %w", name, err)
	}
	l.removeEmptyParents(p)

	return nil
}

// checkRegular reports an error if p is not a regular file.
// A directory counts as no file, because a destination has no directories of
// its own.
func checkRegular(p string) error {
	info, err := os.Lstat(p)
	if err != nil {
		return wrapNotExist(err)
	}
	if info.IsDir() {
		return ErrNotExist
	}
	if !info.Mode().IsRegular() {
		return errors.New("the destination has something that is not a regular file")
	}

	return nil
}

// renameInto renames from to to and creates the parent directory of to.
func renameInto(from, to string) error {
	var err error
	for range renameAttempts {
		if err = os.MkdirAll(filepath.Dir(to), dirMode); err != nil {
			return err
		}
		err = os.Rename(from, to)
		if err == nil || !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		if _, statErr := os.Lstat(from); statErr != nil {
			return err
		}
	}

	return err
}

// removeEmptyParents deletes the directories above p that have no files.
// A directory at a destination exists only while a file is under it.
func (l *Local) removeEmptyParents(p string) {
	for dir := filepath.Dir(p); dir != l.root && strings.HasPrefix(dir, l.root+string(filepath.Separator)); dir = filepath.Dir(dir) {
		if err := os.Remove(dir); err != nil {
			return
		}
	}
}

func wrapNotExist(err error) error {
	if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
		return fmt.Errorf("%w (%w)", ErrNotExist, err)
	}

	return err
}

func wrapNameTooLong(err error) error {
	if errors.Is(err, syscall.ENAMETOOLONG) {
		return fmt.Errorf("%w (%w)", ErrNameTooLong, err)
	}

	return err
}

// contextReader stops a copy when the context is done.
type contextReader struct {
	ctx context.Context
	r   io.Reader
}

func (c *contextReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}

	return c.r.Read(p)
}
