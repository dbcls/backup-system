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
func Walk(ctx context.Context, sources []Source, fn Func) error {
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
			osPath:  resolved,
			isDir:   true,
			info:    info,
			exclude: src.Exclude,
		})
	}

	return w.walkNodes(nodes)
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
	name string
	// path is the path of the entry. It starts with the name of the source.
	path   string
	osPath string
	// rel is the path under the source directory. It is empty for the source
	// directory itself.
	rel   string
	isDir bool
	// info is set for a source directory, which Walk reads before the walk.
	info    fs.FileInfo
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

// walkNodes reports the nodes of one directory and the entries under them.
func (w *walker) walkNodes(nodes []node) error {
	steps := make([]step, 0, len(nodes))
	for i := range nodes {
		stored := storedname.Encode(nodes[i].name)
		steps = append(steps, step{key: stored, node: i})
		if nodes[i].isDir {
			steps = append(steps, step{key: stored + "/", node: i, descend: true})
		}
	}
	slices.SortFunc(steps, func(a, b step) int { return strings.Compare(a.key, b.key) })

	// children has the list of a directory from the time the walker reports
	// the directory to the time the walker walks the entries under it.
	// The walker must read the list first, because the entry of the directory
	// tells whether the list is readable.
	children := map[int][]node{}
	for _, st := range steps {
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
			if err := w.walkNodes(list); err != nil {
				return err
			}

			continue
		}
		e, readErr := w.entry(n)
		if e == nil {
			// The file went away after the walker read the list.
			continue
		}
		if n.isDir && readErr == nil {
			list, err := readDir(n)
			if err != nil {
				readErr = err
			} else {
				children[st.node] = list
			}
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

// readDir returns the nodes under a directory, without the excluded ones.
func readDir(parent *node) ([]node, error) {
	entries, err := os.ReadDir(parent.osPath)
	if err != nil {
		return nil, err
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
			osPath:  filepath.Join(parent.osPath, de.Name()),
			rel:     rel,
			isDir:   de.IsDir(),
			typ:     de.Type(),
			exclude: parent.exclude,
		})
	}

	return nodes, nil
}

// entry builds the entry of a node.
// entry returns nil when the file does not exist any more.
func (w *walker) entry(n *node) (*snapshot.Entry, error) {
	info := n.info
	if info == nil {
		var err error
		info, err = os.Lstat(n.osPath)
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil
		}
		if err != nil {
			return &snapshot.Entry{Path: n.path, Type: typeOf(n.typ)}, err
		}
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
		target, err := os.Readlink(n.osPath)
		if err != nil {
			readErr = err
		}
		e.Target = target
	}
	xattrs, err := userXattrs(n.osPath)
	if err != nil && readErr == nil {
		readErr = err
	}
	e.Xattrs = xattrs

	return e, readErr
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
// userXattrs does not follow a symbolic link.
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
		size, err := unix.Llistxattr(path, nil)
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
		n, err := unix.Llistxattr(path, buf)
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
		size, err := unix.Lgetxattr(path, name, nil)
		if err != nil {
			return nil, err
		}
		if size == 0 {
			return []byte{}, nil
		}
		buf := make([]byte, size)
		n, err := unix.Lgetxattr(path, name, buf)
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
