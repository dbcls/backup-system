// Package scan measures the directories under a directory and writes the
// scan result that zuke sends to the Zuke server.
//
// A scan result is gzip-compressed JSON Lines. The first line is the header.
// Each later line is one directory. The line of a directory comes after the
// lines of the directories under it, so the last line is the scanned
// directory itself.
package scan

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/dbcls/backup-system/cli/internal/snapshot"
	"github.com/dbcls/backup-system/cli/internal/source"
	"github.com/dbcls/backup-system/cli/internal/storedname"
)

// Version is the format version that this package writes.
const Version = 1

// RootPath is the path of the scanned directory itself in a scan result.
const RootPath = "."

// AllDepths is the value of Options.Depth that gives a line to the
// directories of every depth.
const AllDepths = -1

const day = 24 * time.Hour

// smallFileLimit is the size in bytes under which a file is small. Some
// storage classes of AWS S3 charge an object smaller than 128 KiB as 128 KiB,
// and the Zuke server estimates the cost from the number and the size of the
// small files.
const smallFileLimit = 128 * 1024

// walkName is the name of the source that the walk uses. The paths of the
// walk start with it.
const walkName = "scan"

// Header is the first line of a scan result.
type Header struct {
	ZukeScan    int    `json:"zuke_scan"`
	ZukeVersion string `json:"zuke_version"`
	Host        string `json:"host"`
	// Root is the absolute path of the scanned directory, before the
	// symbolic links.
	Root string `json:"root"`
	// ScannedAt is the start time of the scan in RFC 3339.
	ScannedAt string `json:"scanned_at"`
	// Depth is nil when the result has the directories of every depth.
	Depth *int `json:"depth,omitempty"`
}

// Directory is the line of one directory. The numbers count the files under
// the directory at every depth.
type Directory struct {
	// Path is relative to the scanned directory and uses the slash.
	Path  string `json:"path"`
	Files int64  `json:"files"`
	Size  int64  `json:"size"`
	// Changed has the sizes of the files that changed a short time before
	// the scan.
	Changed Changed `json:"changed"`
	// Small has the numbers of the small files. It is written also when both
	// numbers are zero: the Zuke server takes a line without it as a line
	// that did not count the small files.
	Small Small `json:"small"`
	// Unreadable counts the directories and files that the scan could not
	// read. Files and Size can be too small when it is not zero.
	Unreadable int64 `json:"unreadable,omitempty"`
}

// Changed has the sum of the sizes of the files that have a modification
// time in the last day, the last 7 days, and the last 30 days before the
// scan. A longer time includes the files of a shorter time.
type Changed struct {
	Day1  int64 `json:"1d"`
	Day7  int64 `json:"7d"`
	Day30 int64 `json:"30d"`
}

// Small has the number and the sum of the sizes of the files that are
// smaller than smallFileLimit.
type Small struct {
	Files int64 `json:"files"`
	Size  int64 `json:"size"`
}

// Options has the input of a scan.
type Options struct {
	// Root is the absolute path of the directory to scan.
	Root string
	// Depth is the number of levels under Root that get a line. AllDepths
	// means every level. The files of a directory without a line count for
	// the directories above it.
	Depth int
	// Now is the start time of the scan.
	Now time.Time
	// Version is the version of zuke.
	Version string
	// Host is the name of the host.
	Host string
	// Log receives one line for each directory and file that the scan cannot
	// read. Log can be nil.
	Log io.Writer
}

// Summary has the numbers of a scan.
type Summary struct {
	// Directories is the number of directory lines in the result.
	Directories int64
	// Total has the numbers of the scanned directory itself.
	Total Directory
}

// Run scans the directory and writes the scan result to out.
//
// Run walks the directory the same way as a run of a policy: it does not
// follow a symbolic link under the directory, and it counts the files that a
// run stores. A directory or a file that Run cannot read is not an error of
// Run: the lines of the directories above it count it as unreadable.
func Run(ctx context.Context, opts Options, out io.Writer) (*Summary, error) {
	zw := gzip.NewWriter(out)
	enc := json.NewEncoder(zw)
	// A name can have a character that the HTML escape changes.
	enc.SetEscapeHTML(false)
	header := Header{
		ZukeScan:    Version,
		ZukeVersion: opts.Version,
		Host:        opts.Host,
		Root:        opts.Root,
		ScannedAt:   opts.Now.UTC().Format(time.RFC3339),
	}
	if opts.Depth >= 0 {
		header.Depth = &opts.Depth
	}
	if err := enc.Encode(&header); err != nil {
		return nil, fmt.Errorf("write the scan result: %w", err)
	}

	s := &scanner{opts: opts, enc: enc, summary: &Summary{}}
	if s.opts.Log == nil {
		s.opts.Log = io.Discard
	}
	sources := []source.Source{{Name: walkName, Path: opts.Root}}
	if err := source.Walk(ctx, sources, s.entry); err != nil {
		return nil, err
	}
	// The walk is over, so every open directory is complete.
	if err := s.closeUntil(func(*openDir) bool { return false }); err != nil {
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, fmt.Errorf("write the scan result: %w", err)
	}

	return s.summary, nil
}

// openDir is a directory that gets a line and that the walk has not left.
type openDir struct {
	line Directory
	// prefix is the start of the paths under the directory. It is empty for
	// the scanned directory itself.
	prefix string
	// storedPrefix is the stored name of prefix. The walk reports the paths
	// in the byte order of the stored names.
	storedPrefix string
}

type scanner struct {
	opts Options
	enc  *json.Encoder
	// open has the directories that get a line and that can still receive a
	// file. A directory comes after the directories above it.
	open    []*openDir
	summary *Summary
}

// entry handles one entry of the walk.
func (s *scanner) entry(e *snapshot.Entry, readErr error) error {
	isRoot := e.Path == walkName
	rel := RootPath
	if !isRoot {
		rel = strings.TrimPrefix(e.Path, walkName+"/")
	}
	stored := storedname.Encode(rel)
	// The walk reports the paths in the byte order of the stored names, so a
	// directory is complete when the walk reports a path that sorts after
	// every path under the directory.
	err := s.closeUntil(func(d *openDir) bool {
		return d.storedPrefix == "" || stored < d.storedPrefix || strings.HasPrefix(stored, d.storedPrefix)
	})
	if err != nil {
		return err
	}

	if e.Type == snapshot.TypeDir && s.hasLine(rel, isRoot) {
		d := &openDir{line: Directory{Path: rel}}
		if !isRoot {
			d.prefix = rel + "/"
			d.storedPrefix = stored + "/"
		}
		s.open = append(s.open, d)
	}
	if readErr != nil {
		fmt.Fprintf(s.opts.Log, "unreadable: %s: %v\n", stored, readErr)
	}
	isFile := e.Type == snapshot.TypeFile
	if !isFile && readErr == nil {
		return nil
	}
	age := s.opts.Now.Sub(e.MTime)
	for _, d := range s.open {
		// The directory counts its own failure and the entries under it.
		if rel != d.line.Path && !strings.HasPrefix(rel, d.prefix) {
			continue
		}
		if readErr != nil {
			d.line.Unreadable++
		}
		if !isFile {
			continue
		}
		d.line.Files++
		d.line.Size += e.Size
		if e.Size < smallFileLimit {
			d.line.Small.Files++
			d.line.Small.Size += e.Size
		}
		// The walk has no time for a file that it could not read.
		if e.MTime.IsZero() {
			continue
		}
		if age <= day {
			d.line.Changed.Day1 += e.Size
		}
		if age <= 7*day {
			d.line.Changed.Day7 += e.Size
		}
		if age <= 30*day {
			d.line.Changed.Day30 += e.Size
		}
	}

	return nil
}

// hasLine reports whether the directory at the relative path gets a line.
func (s *scanner) hasLine(rel string, isRoot bool) bool {
	if isRoot {
		return true
	}
	// The configuration file cannot have a path that is not valid UTF-8, so
	// the Zuke server cannot use the directory.
	if !utf8.ValidString(rel) {
		return false
	}

	return s.opts.Depth < 0 || strings.Count(rel, "/")+1 <= s.opts.Depth
}

// closeUntil writes the lines of the open directories from the newest one
// back, and stops at the first directory that stays open.
//
// The directories that are complete are always the newest ones: a directory
// that is still open has every later directory under it or between its name
// and its first path.
func (s *scanner) closeUntil(staysOpen func(*openDir) bool) error {
	for len(s.open) > 0 {
		d := s.open[len(s.open)-1]
		if staysOpen(d) {
			return nil
		}
		s.open = s.open[:len(s.open)-1]
		if err := s.enc.Encode(&d.line); err != nil {
			return fmt.Errorf("write the scan result: %w", err)
		}
		s.summary.Directories++
		if d.line.Path == RootPath {
			s.summary.Total = d.line
		}
	}

	return nil
}
