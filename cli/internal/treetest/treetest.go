// Package treetest has helpers for tests that compare directory trees and
// change them in random ways.
package treetest

import (
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"

	"golang.org/x/sys/unix"
	"pgregory.net/rapid"
)

// T is the part of testing.T and rapid.T that the helpers use.
type T interface {
	Helper()
	Fatalf(format string, args ...any)
}

// Node describes one path of a tree.
type Node struct {
	// Type is "file", "dir", "symlink", "fifo", or "other".
	Type string
	// Mode has the permission bits and the setuid, setgid, and sticky bits.
	Mode  uint32
	MTime time.Time
	UID   uint32
	GID   uint32
	// Content is the content of a file.
	Content string
	// Target is the target of a symbolic link.
	Target string
	// Xattrs has the extended attributes of the user namespace.
	Xattrs map[string]string
	// Links has the paths of the tree that are the same file as this path,
	// with this path. Links is nil for a file with one name.
	Links []string
}

// Tree maps each path under a root to its description. The root has the
// path ".".
type Tree map[string]Node

// Read describes the tree at root.
func Read(t T, root string) Tree {
	t.Helper()
	tree := Tree{}
	type inode struct{ dev, ino uint64 }
	groups := map[inode][]string{}
	err := filepath.WalkDir(root, func(p string, _ fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return err
		}
		var st unix.Stat_t
		if err := unix.Lstat(p, &st); err != nil {
			return err
		}
		n := Node{
			Mode:  st.Mode & 0o7777,
			MTime: time.Unix(st.Mtim.Unix()).UTC(),
			UID:   st.Uid,
			GID:   st.Gid,
		}
		switch st.Mode & unix.S_IFMT {
		case unix.S_IFREG:
			n.Type = "file"
			data, err := os.ReadFile(p)
			if err != nil {
				return err
			}
			n.Content = string(data)
			if st.Nlink > 1 {
				//nolint:unconvert // The type of Dev is not uint64 on every platform.
				key := inode{uint64(st.Dev), st.Ino}
				groups[key] = append(groups[key], rel)
			}
		case unix.S_IFDIR:
			n.Type = "dir"
		case unix.S_IFLNK:
			n.Type = "symlink"
			if n.Target, err = os.Readlink(p); err != nil {
				return err
			}
			// The mode of a symbolic link has no meaning.
			n.Mode = 0
		case unix.S_IFIFO:
			n.Type = "fifo"
		default:
			n.Type = "other"
		}
		if n.Xattrs, err = userXattrs(p); err != nil {
			return err
		}
		tree[rel] = n

		return nil
	})
	if err != nil {
		t.Fatalf("read the tree %s: %v", root, err)
	}
	for _, paths := range groups {
		if len(paths) < 2 {
			continue
		}
		slices.Sort(paths)
		for _, p := range paths {
			n := tree[p]
			n.Links = paths
			tree[p] = n
		}
	}

	return tree
}

// DiffOptions tells Diff which values to ignore.
type DiffOptions struct {
	// IgnoreOwner makes Diff ignore the owner. An account without privileges
	// cannot set it.
	IgnoreOwner bool
	// IgnoreLinks makes Diff ignore which files are hard links to one file.
	IgnoreLinks bool
}

// Diff returns one line for each difference between two trees.
func Diff(want, got Tree, opts DiffOptions) []string {
	var out []string
	paths := slices.Collect(maps.Keys(want))
	for p := range got {
		if _, ok := want[p]; !ok {
			paths = append(paths, p)
		}
	}
	slices.Sort(paths)
	for _, p := range paths {
		w, inWant := want[p]
		g, inGot := got[p]
		switch {
		case !inGot:
			out = append(out, fmt.Sprintf("%q: missing (want a %s)", p, w.Type))
		case !inWant:
			out = append(out, fmt.Sprintf("%q: unexpected %s", p, g.Type))
		default:
			if opts.IgnoreOwner {
				w.UID, w.GID, g.UID, g.GID = 0, 0, 0, 0
			}
			if opts.IgnoreLinks {
				w.Links, g.Links = nil, nil
			}
			if d := diffNode(w, g); d != "" {
				out = append(out, fmt.Sprintf("%q: %s", p, d))
			}
		}
	}

	return out
}

func diffNode(w, g Node) string {
	var parts []string
	add := func(name string, want, got any) {
		parts = append(parts, fmt.Sprintf("%s = %v, want %v", name, got, want))
	}
	if w.Type != g.Type {
		add("type", w.Type, g.Type)
	}
	if w.Mode != g.Mode {
		add("mode", fmt.Sprintf("%04o", w.Mode), fmt.Sprintf("%04o", g.Mode))
	}
	if !w.MTime.Equal(g.MTime) {
		add("mtime", w.MTime.Format(time.RFC3339Nano), g.MTime.Format(time.RFC3339Nano))
	}
	if w.UID != g.UID || w.GID != g.GID {
		add("owner", fmt.Sprintf("%d:%d", w.UID, w.GID), fmt.Sprintf("%d:%d", g.UID, g.GID))
	}
	if w.Content != g.Content {
		add("content", fmt.Sprintf("%q", w.Content), fmt.Sprintf("%q", g.Content))
	}
	if w.Target != g.Target {
		add("target", fmt.Sprintf("%q", w.Target), fmt.Sprintf("%q", g.Target))
	}
	if !maps.Equal(w.Xattrs, g.Xattrs) {
		add("xattrs", fmt.Sprintf("%q", w.Xattrs), fmt.Sprintf("%q", g.Xattrs))
	}
	if !slices.Equal(w.Links, g.Links) {
		add("hard links", fmt.Sprintf("%q", w.Links), fmt.Sprintf("%q", g.Links))
	}

	return strings.Join(parts, "; ")
}

func userXattrs(p string) (map[string]string, error) {
	size, err := unix.Llistxattr(p, nil)
	if err != nil {
		if errors.Is(err, unix.ENOTSUP) || errors.Is(err, unix.EOPNOTSUPP) {
			return nil, nil
		}

		return nil, err
	}
	if size == 0 {
		return nil, nil
	}
	buf := make([]byte, size)
	if size, err = unix.Llistxattr(p, buf); err != nil {
		return nil, err
	}
	var out map[string]string
	for name := range strings.SplitSeq(string(buf[:size]), "\x00") {
		if !strings.HasPrefix(name, "user.") {
			continue
		}
		value := make([]byte, 1024)
		n, err := unix.Lgetxattr(p, name, value)
		if err != nil {
			return nil, err
		}
		if out == nil {
			out = map[string]string{}
		}
		out[name] = string(value[:n])
	}

	return out, nil
}

// XattrsSupported reports whether the file system of dir stores extended
// attributes of the user namespace.
func XattrsSupported(dir string) bool {
	probe := filepath.Join(dir, ".xattr-probe")
	if err := os.WriteFile(probe, nil, 0o600); err != nil {
		return false
	}
	defer func() { _ = os.Remove(probe) }()

	return unix.Lsetxattr(probe, "user.zuke-test", []byte("x"), 0) == nil
}

// names has unusual names: a space, a percent sign, a newline, a byte that
// is not valid UTF-8, a backslash, a leading dash, and characters that sort
// before the slash.
var names = []string{
	"a", "b", "c.txt", "d e", "100%", "nl\n", "bad\xff", "back\\slash", "\u65e5\u672c", "-dash", "a-1", "a.b", "%41",
}

var targets = []string{"a", "../b", "/no/such/file", "nl\n", "100%", "bad\xff", "d e/c.txt"}

var (
	fileModes = []os.FileMode{0o644, 0o600, 0o640, 0o444, 0o755, 0o400}
	dirModes  = []os.FileMode{0o755, 0o700, 0o750}
)

// Mutator changes a tree in random ways.
//
// Each change of the content of a file gives the file a new modification
// time, because zuke finds a changed file by its size and its time.
type Mutator struct {
	root   string
	xattrs bool
	clock  int64
}

// NewMutator returns a Mutator for the directory root, which must exist.
func NewMutator(root string) *Mutator {
	return &Mutator{root: root, xattrs: XattrsSupported(root), clock: 1_700_000_000}
}

func (m *Mutator) nextTime(rt *rapid.T) time.Time {
	m.clock += rapid.Int64Range(1, 100_000).Draw(rt, "seconds")

	return time.Unix(m.clock, rapid.Int64Range(0, 999_999_999).Draw(rt, "nanoseconds"))
}

// list returns the directories and the other paths of the tree.
func (m *Mutator) list(rt *rapid.T) (dirs, others []string) {
	err := filepath.WalkDir(m.root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			dirs = append(dirs, p)
		} else {
			others = append(others, p)
		}

		return nil
	})
	if err != nil {
		rt.Fatalf("list the tree: %v", err)
	}

	return dirs, others
}

// Steps makes n random changes.
func (m *Mutator) Steps(rt *rapid.T, n int) {
	for range n {
		m.Step(rt)
	}
}

// Step makes one random change.
func (m *Mutator) Step(rt *rapid.T) {
	dirs, others := m.list(rt)
	all := slices.Concat(dirs[1:], others)
	var files []string
	for _, p := range others {
		if info, err := os.Lstat(p); err == nil && info.Mode().IsRegular() {
			files = append(files, p)
		}
	}
	ops := []string{"write", "write", "mkdir", "symlink", "fifo"}
	if len(all) > 0 {
		ops = append(ops, "remove", "rename", "touch", "chmod")
		if m.xattrs {
			ops = append(ops, "xattr")
		}
	}
	if len(files) > 0 {
		ops = append(ops, "link", "rewrite", "rewrite")
	}
	op := rapid.SampledFrom(ops).Draw(rt, "op")
	check := func(err error) {
		if err != nil {
			rt.Fatalf("%s: %v", op, err)
		}
	}
	// place returns a path for a new entry and removes what the path has.
	place := func() string {
		p := filepath.Join(rapid.SampledFrom(dirs).Draw(rt, "dir"), rapid.SampledFrom(names).Draw(rt, "name"))
		check(removeAll(p))

		return p
	}
	content := func() []byte {
		return rapid.SliceOfN(rapid.Byte(), 0, 40).Draw(rt, "content")
	}
	switch op {
	case "write":
		p := place()
		check(os.WriteFile(p, content(), 0o600))
		check(os.Chmod(p, rapid.SampledFrom(fileModes).Draw(rt, "mode")))
		t := m.nextTime(rt)
		check(os.Chtimes(p, t, t))
	case "rewrite":
		// The file keeps its inode, so its hard links get the new content.
		p := rapid.SampledFrom(files).Draw(rt, "file")
		info, err := os.Lstat(p)
		check(err)
		check(os.Chmod(p, 0o600))
		check(os.WriteFile(p, content(), 0o600))
		check(os.Chmod(p, info.Mode().Perm()))
		t := m.nextTime(rt)
		check(os.Chtimes(p, t, t))
	case "mkdir":
		p := place()
		check(os.Mkdir(p, 0o700))
		check(os.Chmod(p, rapid.SampledFrom(dirModes).Draw(rt, "mode")))
	case "symlink":
		p := place()
		check(os.Symlink(rapid.SampledFrom(targets).Draw(rt, "target"), p))
	case "fifo":
		p := place()
		check(unix.Mkfifo(p, 0o600))
	case "remove":
		check(removeAll(rapid.SampledFrom(all).Draw(rt, "path")))
	case "rename":
		from := rapid.SampledFrom(all).Draw(rt, "from")
		to := filepath.Join(rapid.SampledFrom(dirs).Draw(rt, "dir"), rapid.SampledFrom(names).Draw(rt, "name"))
		if to == from || strings.HasPrefix(to, from+string(filepath.Separator)) {
			return
		}
		check(removeAll(to))
		if _, err := os.Lstat(from); err != nil {
			// The removal of the target removed the source, which was under it.
			return
		}
		check(os.Rename(from, to))
	case "touch":
		p := rapid.SampledFrom(all).Draw(rt, "path")
		t := m.nextTime(rt)
		ts := []unix.Timespec{unix.NsecToTimespec(t.UnixNano()), unix.NsecToTimespec(t.UnixNano())}
		check(unix.UtimesNanoAt(unix.AT_FDCWD, p, ts, unix.AT_SYMLINK_NOFOLLOW))
	case "chmod":
		p := rapid.SampledFrom(all).Draw(rt, "path")
		info, err := os.Lstat(p)
		check(err)
		switch {
		case info.IsDir():
			check(os.Chmod(p, rapid.SampledFrom(dirModes).Draw(rt, "mode")))
		case info.Mode().IsRegular():
			check(os.Chmod(p, rapid.SampledFrom(fileModes).Draw(rt, "mode")))
		}
	case "xattr":
		p := rapid.SampledFrom(all).Draw(rt, "path")
		info, err := os.Lstat(p)
		check(err)
		if !info.IsDir() && !info.Mode().IsRegular() {
			return
		}
		name := rapid.SampledFrom([]string{"user.a", "user.b c", "user.\u65e5\u672c"}).Draw(rt, "xattr")
		value := rapid.SliceOfN(rapid.Byte(), 0, 16).Draw(rt, "value")
		if info.Mode().IsRegular() {
			check(os.Chmod(p, 0o600))
		}
		check(unix.Lsetxattr(p, name, value, 0))
		check(os.Chmod(p, info.Mode().Perm()))
	case "link":
		from := rapid.SampledFrom(files).Draw(rt, "file")
		to := filepath.Join(rapid.SampledFrom(dirs).Draw(rt, "dir"), rapid.SampledFrom(names).Draw(rt, "name"))
		if to == from {
			return
		}
		check(removeAll(to))
		if _, err := os.Lstat(from); err != nil {
			return
		}
		check(os.Link(from, to))
	}
}

// removeAll removes a path and the entries under it, also when a directory
// has no write permission.
func removeAll(p string) error {
	info, err := os.Lstat(p)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if info.IsDir() {
		err := filepath.WalkDir(p, func(sub string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() {
				return os.Chmod(sub, 0o700)
			}

			return nil
		})
		if err != nil {
			return err
		}
	}

	return os.RemoveAll(p)
}

// linuxCapabilityVersion3 is the version of the capability calls that has
// 64 bits.
const linuxCapabilityVersion3 = 0x20080522

// DropReadOverride makes the permission bits apply to the test even when the
// test runs as root. Without it, root reads a file that has no read
// permission, and the test cannot make an unreadable file.
//
// A capability belongs to a thread, so the test stays on one thread.
// Code that runs on another goroutine keeps the capability.
func DropReadOverride(t interface {
	Helper()
	Skipf(format string, args ...any)
	Cleanup(func())
},
) {
	t.Helper()
	if os.Geteuid() != 0 {
		return
	}
	runtime.LockOSThread()
	hdr := unix.CapUserHeader{Version: linuxCapabilityVersion3}
	var data [2]unix.CapUserData
	if err := unix.Capget(&hdr, &data[0]); err != nil {
		runtime.UnlockOSThread()
		t.Skipf("the test cannot read its capabilities: %v", err)
	}
	original := data
	data[0].Effective &^= 1<<unix.CAP_DAC_OVERRIDE | 1<<unix.CAP_DAC_READ_SEARCH
	if err := unix.Capset(&hdr, &data[0]); err != nil {
		runtime.UnlockOSThread()
		t.Skipf("the test cannot drop its capabilities: %v", err)
	}
	t.Cleanup(func() {
		_ = unix.Capset(&hdr, &original[0])
		runtime.UnlockOSThread()
	})
}
