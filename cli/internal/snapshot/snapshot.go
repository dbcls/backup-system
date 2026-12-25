// Package snapshot reads and writes snapshot files.
//
// A snapshot file lists all files of one policy at the time of one run.
// The file is gzip-compressed JSON Lines.
// The first line is the header. Each later line is one entry.
// The entries are in the byte order of the stored path.
package snapshot

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/dbcls/backup-system/cli/internal/storedname"
)

// Version is the format version that this package reads and writes.
const Version = 1

const (
	fileNameSuffix = ".jsonl.gz"
	// timeLayout has no character that needs a change in an S3 key or in a
	// file name. The text order of the layout is the time order.
	timeLayout  = "20060102T150405Z"
	mtimeLayout = "2006-01-02T15:04:05.000000000Z"
	// modeMask keeps the permission bits and the setuid, setgid, and sticky
	// bits.
	modeMask = 0o7777
)

// Type is the type of a file.
type Type string

// The types of a file. zuke stores the content of a TypeFile entry only.
const (
	TypeFile    Type = "file"
	TypeDir     Type = "dir"
	TypeSymlink Type = "symlink"
	TypeFIFO    Type = "fifo"
	TypeSocket  Type = "socket"
	TypeChar    Type = "char"
	TypeBlock   Type = "block"
)

func (t Type) valid() bool {
	switch t {
	case TypeFile, TypeDir, TypeSymlink, TypeFIFO, TypeSocket, TypeChar, TypeBlock:
		return true
	default:
		return false
	}
}

// Problem tells why zuke could not copy an entry correctly.
type Problem string

// The problems of an entry.
const (
	// ProblemNone means that zuke copied the entry.
	ProblemNone Problem = ""
	// ProblemUnreadable means that zuke could not read the file or list the
	// directory.
	ProblemUnreadable Problem = "unreadable"
	// ProblemChanging means that the file changed each time zuke read it.
	ProblemChanging Problem = "changing"
	// ProblemNameTooLong means that the stored name is longer than the limit
	// of the destination.
	ProblemNameTooLong Problem = "name-too-long"
)

func (p Problem) valid() bool {
	switch p {
	case ProblemNone, ProblemUnreadable, ProblemChanging, ProblemNameTooLong:
		return true
	default:
		return false
	}
}

// Header is the first line of a snapshot file.
type Header struct {
	// Time is the start time of the run. The precision is one second.
	Time    time.Time
	Service Service
	Policy  string
	Sources []Source
}

// Service identifies the service that owns the data.
type Service struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

// Source is one source directory of the policy.
type Source struct {
	Name string `json:"name"`
	Path string `json:"path"`
}

// Entry is one file, directory, or other item of a source directory.
type Entry struct {
	// Path is the original path. It starts with the name of the source and
	// uses the slash as the separator. The snapshot file has the stored name
	// of Path.
	Path string
	Type Type
	// Mode has the permission bits and the setuid, setgid, and sticky bits
	// in the traditional Unix layout.
	Mode uint32
	UID  uint32
	GID  uint32
	// User and Group are empty when the host cannot resolve the names.
	User  string
	Group string
	// MTime must be a value that NormalizeMTime returns.
	MTime time.Time
	// Xattrs maps the original name of an extended attribute to its value.
	Xattrs map[string][]byte
	// Size and SHA256 have a value only when Type is TypeFile.
	Size   int64
	SHA256 string
	// Link is the number of the hard link group. Entries that have the same
	// number are the same file. Zero means that the entry is in no group.
	Link int
	// Target is the target of a symbolic link.
	Target  string
	Problem Problem
}

// StoredPath returns the path of the entry as the snapshot file has it.
func (e *Entry) StoredPath() string {
	return storedname.Encode(e.Path)
}

// ComparePaths compares two original paths in the order of a snapshot file.
// The order is the byte order of the stored paths.
func ComparePaths(a, b string) int {
	return strings.Compare(storedname.Encode(a), storedname.Encode(b))
}

// FormatTime returns the text of a run time, such as "20261224T031500Z".
func FormatTime(t time.Time) string {
	return t.UTC().Format(timeLayout)
}

// ParseTime parses the text of a run time.
func ParseTime(s string) (time.Time, error) {
	t, err := time.Parse(timeLayout, s)
	if err != nil || FormatTime(t) != s {
		return time.Time{}, fmt.Errorf("%q is not a run time such as 20261224T031500Z", s)
	}

	return t, nil
}

// FileName returns the name of the snapshot file of the run that started at t.
func FileName(t time.Time) string {
	return FormatTime(t) + fileNameSuffix
}

// ParseFileName returns the run time of a snapshot file name.
func ParseFileName(name string) (time.Time, error) {
	base, ok := strings.CutSuffix(name, fileNameSuffix)
	if !ok {
		return time.Time{}, fmt.Errorf("%q is not the name of a snapshot file", name)
	}

	return ParseTime(base)
}

var (
	minMTime = time.Date(0, 1, 1, 0, 0, 0, 0, time.UTC)
	maxMTime = time.Date(9999, 12, 31, 23, 59, 59, 999999999, time.UTC)
)

// NormalizeMTime returns t in UTC, limited to the years 0 to 9999.
// A snapshot file cannot have a time outside these years.
func NormalizeMTime(t time.Time) time.Time {
	t = t.UTC().Round(0)
	switch {
	case t.Before(minMTime):
		return minMTime
	case t.After(maxMTime):
		return maxMTime
	default:
		return t
	}
}

// checkPath reports an error if p is not a clean relative path.
func checkPath(p string) error {
	if p == "" {
		return errors.New("the path is empty")
	}
	for part := range strings.SplitSeq(p, "/") {
		if part == "" || part == "." || part == ".." {
			return fmt.Errorf("the path %q is not a clean relative path", p)
		}
	}
	if strings.ContainsRune(p, 0) {
		return fmt.Errorf("the path %q has a NUL byte", p)
	}

	return nil
}

func (e *Entry) check() error {
	if err := checkPath(e.Path); err != nil {
		return err
	}
	switch {
	case !e.Type.valid():
		return fmt.Errorf("%q: unknown type %q", e.Path, e.Type)
	case e.Mode&^modeMask != 0:
		return fmt.Errorf("%q: the mode %o has bits other than the permission bits", e.Path, e.Mode)
	case !e.MTime.Equal(NormalizeMTime(e.MTime)):
		return fmt.Errorf("%q: the mtime %v is outside the years 0 to 9999", e.Path, e.MTime)
	case e.Size < 0:
		return fmt.Errorf("%q: the size %d is negative", e.Path, e.Size)
	case e.Link < 0:
		return fmt.Errorf("%q: the hard link group %d is negative", e.Path, e.Link)
	case !e.Problem.valid():
		return fmt.Errorf("%q: unknown problem %q", e.Path, e.Problem)
	case e.Type != TypeFile && (e.Size != 0 || e.SHA256 != "" || e.Link != 0):
		return fmt.Errorf("%q: only a file can have a size, a digest, or a hard link group", e.Path)
	case e.Type != TypeSymlink && e.Target != "":
		return fmt.Errorf("%q: only a symbolic link can have a target", e.Path)
	case e.SHA256 != "" && !isSHA256(e.SHA256):
		return fmt.Errorf("%q: the digest %q is not 64 lowercase hexadecimal digits", e.Path, e.SHA256)
	}

	return nil
}

func isSHA256(s string) bool {
	if len(s) != 64 {
		return false
	}
	for i := range len(s) {
		c := s[i]
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}

	return true
}
