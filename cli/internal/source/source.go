// Package source walks the source directories of a policy and builds the
// entries of a snapshot.
package source

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/user"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"unicode/utf8"

	"golang.org/x/sys/unix"

	"github.com/dbcls/backup-system/cli/internal/exclude"
	"github.com/dbcls/backup-system/cli/internal/snapshot"
	"github.com/dbcls/backup-system/cli/internal/storedname"
)

// userXattrPrefix is the namespace of the extended attributes that Walk
// records. The attributes of other namespaces belong to the host or to the
// file system, and an account without privileges cannot restore them.
const userXattrPrefix = "user."

// procFD is the directory that has one name for each open file of the
// process. The walker uses the names to read the extended attributes and the
// list of a file that it opened without following a symbolic link.
const procFD = "/proc/self/fd"

// Source is one directory to walk.
type Source struct {
	// Name is the first part of the path of each entry.
	Name string
	// Path is the directory. When Path is a symbolic link, Walk walks the
	// directory that the link points to.
	Path string
	// Exclude matches the paths that Walk skips. Exclude can be nil.
	Exclude *exclude.Matcher
}

// Resolve returns the sources with the path of each directory after the
// symbolic links. A caller resolves one time and uses the result for the walk
// and for reading the files, so that a link that changes during a run cannot
// mix two directories.
func Resolve(sources []Source) ([]Source, error) {
	resolved := make([]Source, 0, len(sources))
	for _, src := range sources {
		dir, err := filepath.EvalSymlinks(src.Path)
		if err != nil {
			return nil, fmt.Errorf("source %q: %w", src.Name, err)
		}
		src.Path = dir
		resolved = append(resolved, src)
	}

	return resolved, nil
}

// Func receives one entry.
//
// readErr is not nil when Walk could not read a part of the entry.
// The entry then has the problem snapshot.ProblemUnreadable and can lack
// some values. When the entry is a directory, Walk does not report the
// entries under it.
type Func func(e *snapshot.Entry, readErr error) error

// Walk calls fn for each entry of the sources in the order of a snapshot
// file. The entries have no digest, because Walk does not read the content
// of a file.
//
// Walk returns an error when a source is not a directory, when fn returns an
// error, or when ctx is done. A file or a directory that Walk cannot read is
// not an error of Walk: fn receives it with readErr.
//
// Walk never follows a symbolic link under a source. It opens each entry
// relative to the open directory above the entry, so that a directory that
// another process replaces with a symbolic link during the walk cannot lead
// Walk out of the source.
func Walk(ctx context.Context, sources []Source, fn Func) error {
	if _, err := os.Stat(procFD); err != nil {
		return fmt.Errorf("zuke needs %s to read the files of a source: %w", procFD, err)
	}
	w := &walker{
		ctx:    ctx,
		fn:     fn,
		links:  map[inode]int{},
		users:  map[uint32]string{},
		groups: map[uint32]string{},
	}
	nodes := make([]node, 0, len(sources))
	for _, src := range sources {
		// The walker resolves the symbolic links one time. A link that
		// changes during the walk then cannot mix two directories.
		resolved, err := filepath.EvalSymlinks(src.Path)
		if err != nil {
			return fmt.Errorf("source %q: %w", src.Name, err)
		}
		info, err := os.Lstat(resolved)
		if err != nil {
			return fmt.Errorf("source %q: %w", src.Name, err)
		}
		if !info.IsDir() {
			return fmt.Errorf("source %q: %q is not a directory", src.Name, src.Path)
		}
		nodes = append(nodes, node{
			name:    src.Name,
			path:    src.Name,
			root:    resolved,
			isDir:   true,
			typ:     fs.ModeDir,
			exclude: src.Exclude,
		})
	}

	return w.walkNodes(nil, nodes)
}

type inode struct {
	dev uint64
	ino uint64
}

type walker struct {
	ctx context.Context
	fn  Func
	// links maps a file that has more than one hard link to the number of
	// its hard link group.
	links  map[inode]int
	users  map[uint32]string
	groups map[uint32]string
}

// node is one file or directory that the walker found.
type node struct {
	// name is the name in the directory above the node. For a source
	// directory, name is the name of the source.
	name string
	// path is the path of the entry. It starts with the name of the source.
	path string
	// root is the path of the host for a source directory. It is empty for
	// the nodes under a source directory.
	root string
	// rel is the path under the source directory. It is empty for the source
	// directory itself.
	rel   string
	isDir bool
	// typ is the type that the list of the directory above the node has.
	typ     fs.FileMode
	exclude *exclude.Matcher
}

// step is one action in the order of the snapshot file: report an entry, or
// walk the entries under a directory.
type step struct {
	// key is the stored name, with a slash after it for the entries under a
	// directory. The order of the keys is the byte order of the stored paths.
	key     string
	node    int
	descend bool
}

// steps returns the actions for the nodes of one directory in the order of
// the snapshot file.
func steps(nodes []node) []step {
	out := make([]step, 0, len(nodes))
	for i := range nodes {
		stored := storedname.Encode(nodes[i].name)
		out = append(out, step{key: stored, node: i})
		if nodes[i].isDir {
			out = append(out, step{key: stored + "/", node: i, descend: true})
		}
	}
	slices.SortFunc(out, func(a, b step) int { return strings.Compare(a.key, b.key) })

	return out
}

// walkNodes reports the nodes of one directory and the entries under them.
// parent is the open directory that has the nodes. parent is nil for the
// source directories.
func (w *walker) walkNodes(parent *os.File, nodes []node) error {
	// children has the list of a directory from the time the walker reports
	// the directory to the time the walker walks the entries under it.
	// The walker must read the list first, because the entry of the directory
	// tells whether the list is readable.
	children := map[int][]node{}
	for _, st := range steps(nodes) {
		if err := w.ctx.Err(); err != nil {
			return err
		}
		n := &nodes[st.node]
		if st.descend {
			list, ok := children[st.node]
			delete(children, st.node)
			if !ok {
				continue
			}
			if err := w.descend(parent, n, list); err != nil {
				return err
			}

			continue
		}
		e, f, readErr := w.entry(parent, n)
		if e == nil {
			// The file went away after the walker read the list.
			continue
		}
		if f != nil {
			if n.isDir && readErr == nil {
				list, err := readDir(f, n)
				if err != nil {
					readErr = err
				} else {
					children[st.node] = list
				}
			}
			_ = f.Close()
		}
		if readErr != nil {
			e.Problem = snapshot.ProblemUnreadable
		}
		if err := w.fn(e, readErr); err != nil {
			return err
		}
	}

	return nil
}

// descend walks the entries under the directory of a node.
//
// The walker does not keep a directory open between the report and the walk
// of the entries under it, so descend opens the directory again. When the
// name is not a directory any more, the entries under it are gone.
func (w *walker) descend(parent *os.File, n *node, list []node) error {
	dir, err := w.open(parent, n, unix.O_PATH|unix.O_DIRECTORY)
	switch {
	case err == nil:
	case errors.Is(err, fs.ErrNotExist), errors.Is(err, unix.ENOTDIR), errors.Is(err, unix.ELOOP):
		return nil
	default:
		// The walker cannot reach the entries, so it cannot tell whether
		// they still exist.
		for _, st := range steps(list) {
			if st.descend {
				continue
			}
			child := &list[st.node]
			e := &snapshot.Entry{Path: child.path, Type: typeOf(child.typ), Problem: snapshot.ProblemUnreadable}
			if fnErr := w.fn(e, err); fnErr != nil {
				return fnErr
			}
		}

		return nil
	}
	defer func() { _ = dir.Close() }()

	return w.walkNodes(dir, list)
}

// open opens the file of a node without following a symbolic link.
// The file is relative to the open directory above the node.
func (w *walker) open(parent *os.File, n *node, flags int) (*os.File, error) {
	flags |= unix.O_NOFOLLOW | unix.O_CLOEXEC
	var fd int
	var err error
	for {
		if parent == nil {
			fd, err = unix.Open(n.root, flags, 0)
		} else {
			fd, err = unix.Openat(int(parent.Fd()), n.name, flags, 0) //nolint:gosec // A file descriptor fits in an int.
		}
		if !errors.Is(err, unix.EINTR) {
			break
		}
	}
	if err != nil {
		return nil, &fs.PathError{Op: "open", Path: n.path, Err: err}
	}

	return os.NewFile(uintptr(fd), n.path), nil //nolint:gosec // A file descriptor is not negative.
}

// procPath returns a path of the host for an open file. A call that takes
// this path works on the file itself, also when another process moved the
// file or replaced its name.
func procPath(f *os.File) string {
	return procFD + "/" + strconv.Itoa(int(f.Fd())) //nolint:gosec // A file descriptor fits in an int.
}

// readDir returns the nodes under an open directory, without the excluded
// ones.
func readDir(f *os.File, parent *node) ([]node, error) {
	// f gives no permission to read, so the walker opens the same directory
	// again for the list.
	dir, err := os.OpenFile(procPath(f), os.O_RDONLY|unix.O_DIRECTORY, 0)
	if err != nil {
		return nil, &fs.PathError{Op: "open", Path: parent.path, Err: errors.Unwrap(err)}
	}
	defer func() { _ = dir.Close() }()
	entries, err := dir.ReadDir(-1)
	if err != nil {
		return nil, &fs.PathError{Op: "readdir", Path: parent.path, Err: errors.Unwrap(err)}
	}
	nodes := make([]node, 0, len(entries))
	for _, de := range entries {
		rel := de.Name()
		if parent.rel != "" {
			rel = parent.rel + "/" + de.Name()
		}
		if parent.exclude.Match(rel, de.IsDir()) {
			continue
		}
		nodes = append(nodes, node{
			name:    de.Name(),
			path:    parent.path + "/" + de.Name(),
			rel:     rel,
			isDir:   de.IsDir(),
			typ:     de.Type(),
			exclude: parent.exclude,
		})
	}

	return nodes, nil
}

// entry builds the entry of a node and returns the open file of the node.
// The open file gives no permission to read or to write.
// entry returns a nil entry when the file does not exist any more, and a nil
// file when it could not open the file. The caller closes the file.
func (w *walker) entry(parent *os.File, n *node) (*snapshot.Entry, *os.File, error) {
	f, err := w.open(parent, n, unix.O_PATH)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil, nil
	}
	if err != nil {
		return &snapshot.Entry{Path: n.path, Type: typeOf(n.typ)}, nil, err
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()

		return &snapshot.Entry{Path: n.path, Type: typeOf(n.typ)}, nil, err
	}
	e := &snapshot.Entry{
		Path:  n.path,
		Type:  typeOf(info.Mode()),
		Mode:  unixMode(info.Mode()),
		MTime: snapshot.NormalizeMTime(info.ModTime()),
	}
	// A directory that became a file after the list is not a directory to walk.
	n.isDir = n.isDir && info.IsDir()
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		e.UID, e.GID = st.Uid, st.Gid
		e.User, e.Group = w.userName(st.Uid), w.groupName(st.Gid)
		if e.Type == snapshot.TypeFile && st.Nlink > 1 {
			//nolint:unconvert // The type of Dev is not uint64 on every platform.
			key := inode{dev: uint64(st.Dev), ino: st.Ino}
			if _, seen := w.links[key]; !seen {
				w.links[key] = len(w.links) + 1
			}
			e.Link = w.links[key]
		}
	}
	if e.Type == snapshot.TypeFile {
		e.Size = info.Size()
	}
	var readErr error
	if e.Type == snapshot.TypeSymlink {
		target, err := readlink(f)
		if err != nil {
			readErr = &fs.PathError{Op: "readlink", Path: n.path, Err: err}
		}
		e.Target = target
	}
	// Only a regular file and a directory can have extended attributes of
	// the user namespace.
	if e.Type == snapshot.TypeFile || e.Type == snapshot.TypeDir {
		xattrs, err := userXattrs(procPath(f))
		if err != nil && readErr == nil {
			readErr = err
		}
		e.Xattrs = xattrs
	}

	return e, f, readErr
}

// readlink returns the target of an open symbolic link.
func readlink(f *os.File) (string, error) {
	for size := 256; ; size *= 2 {
		buf := make([]byte, size)
		// An empty path means the open file itself.
		n, err := unix.Readlinkat(int(f.Fd()), "", buf) //nolint:gosec // A file descriptor fits in an int.
		if err != nil {
			return "", err
		}
		if n < size {
			return string(buf[:n]), nil
		}
	}
}

func typeOf(mode fs.FileMode) snapshot.Type {
	switch {
	case mode.IsDir():
		return snapshot.TypeDir
	case mode&fs.ModeSymlink != 0:
		return snapshot.TypeSymlink
	case mode&fs.ModeNamedPipe != 0:
		return snapshot.TypeFIFO
	case mode&fs.ModeSocket != 0:
		return snapshot.TypeSocket
	case mode&fs.ModeCharDevice != 0:
		return snapshot.TypeChar
	case mode&fs.ModeDevice != 0:
		return snapshot.TypeBlock
	default:
		return snapshot.TypeFile
	}
}

// unixMode returns the permission bits and the setuid, setgid, and sticky
// bits in the traditional Unix layout.
func unixMode(mode fs.FileMode) uint32 {
	m := uint32(mode.Perm())
	if mode&fs.ModeSetuid != 0 {
		m |= 0o4000
	}
	if mode&fs.ModeSetgid != 0 {
		m |= 0o2000
	}
	if mode&fs.ModeSticky != 0 {
		m |= 0o1000
	}

	return m
}

func (w *walker) userName(uid uint32) string {
	if name, ok := w.users[uid]; ok {
		return name
	}
	name := ""
	if u, err := user.LookupId(strconv.FormatUint(uint64(uid), 10)); err == nil && utf8.ValidString(u.Username) {
		name = u.Username
	}
	w.users[uid] = name

	return name
}

func (w *walker) groupName(gid uint32) string {
	if name, ok := w.groups[gid]; ok {
		return name
	}
	name := ""
	if g, err := user.LookupGroupId(strconv.FormatUint(uint64(gid), 10)); err == nil && utf8.ValidString(g.Name) {
		name = g.Name
	}
	w.groups[gid] = name

	return name
}

// userXattrs returns the extended attributes of the user namespace.
// path is the name of an open file in procFD.
func userXattrs(path string) (map[string][]byte, error) {
	names, err := listXattrs(path)
	if err != nil {
		return nil, fmt.Errorf("list the extended attributes: %w", err)
	}
	var out map[string][]byte
	for _, name := range names {
		if !strings.HasPrefix(name, userXattrPrefix) {
			continue
		}
		value, err := getXattr(path, name)
		if errors.Is(err, unix.ENODATA) {
			// Another process removed the attribute after the list.
			continue
		}
		if err != nil {
			return out, fmt.Errorf("read the extended attribute %q: %w", name, err)
		}
		if out == nil {
			out = map[string][]byte{}
		}
		out[name] = value
	}

	return out, nil
}

// xattrAttempts is the number of times that the walker asks for a size and
// then reads. Another process can change the size between the two steps.
const xattrAttempts = 4

func listXattrs(path string) ([]string, error) {
	for range xattrAttempts {
		size, err := unix.Listxattr(path, nil)
		if err != nil {
			if xattrsUnsupported(err) {
				return nil, nil
			}

			return nil, err
		}
		if size == 0 {
			return nil, nil
		}
		buf := make([]byte, size)
		n, err := unix.Listxattr(path, buf)
		if errors.Is(err, unix.ERANGE) {
			continue
		}
		if err != nil {
			if xattrsUnsupported(err) {
				return nil, nil
			}

			return nil, err
		}
		var names []string
		for name := range strings.SplitSeq(string(buf[:n]), "\x00") {
			if name != "" {
				names = append(names, name)
			}
		}

		return names, nil
	}

	return nil, unix.ERANGE
}

func getXattr(path, name string) ([]byte, error) {
	for range xattrAttempts {
		size, err := unix.Getxattr(path, name, nil)
		if err != nil {
			return nil, err
		}
		if size == 0 {
			return []byte{}, nil
		}
		buf := make([]byte, size)
		n, err := unix.Getxattr(path, name, buf)
		if errors.Is(err, unix.ERANGE) {
			continue
		}
		if err != nil {
			return nil, err
		}

		return buf[:n], nil
	}

	return nil, unix.ERANGE
}

// xattrsUnsupported reports whether the error means that the file system or
// the type of the file has no extended attributes.
func xattrsUnsupported(err error) bool {
	return errors.Is(err, unix.ENOTSUP) || errors.Is(err, unix.EOPNOTSUPP) || errors.Is(err, unix.ENOSYS)
}
