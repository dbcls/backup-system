// Package destination defines the operations that zuke needs from a place
// that stores files, and implements them for a directory of the host.
package destination

import (
	"context"
	"errors"
	"fmt"
	"io"
	"iter"
	"strings"
	"time"

	"github.com/dbcls/backup-system/cli/internal/storedname"
)

var (
	// ErrNotExist means that the destination has no file with the name.
	ErrNotExist = errors.New("the file does not exist at the destination")
	// ErrNameTooLong means that the name is longer than the limit of the
	// destination.
	ErrNameTooLong = errors.New("the name is longer than the limit of the destination")
	// ErrInvalidName means that the name is not a clean relative path of
	// stored names.
	ErrInvalidName = errors.New("the name is not valid for a destination")
)

// Object is one file at a destination.
type Object struct {
	Name string
	Size int64
	// MTime is the time that Put received in PutOptions.
	// MTime is zero when the destination cannot report the time in a list.
	MTime time.Time
}

// PutOptions has the attributes that Put stores with the content.
type PutOptions struct {
	// MTime is the modification time of the source file.
	// Put does not set a time when MTime is zero.
	MTime time.Time
}

// Destination is a place that stores files by name.
//
// A name is a relative path that uses the slash as the separator.
// Each part of a name must be a stored name, so that every type of
// destination can store it. A destination has no directories of its own:
// a directory exists only while a file is under it.
type Destination interface {
	// Put stores the content of r with the name and replaces a file that has
	// the same name. A reader of the destination never sees a part of the
	// content: when Put fails, the file that had the name does not change.
	Put(ctx context.Context, name string, r io.Reader, opts PutOptions) error
	// Get opens the file for reading. Get returns ErrNotExist when the
	// destination has no file with the name.
	Get(ctx context.Context, name string) (io.ReadCloser, error)
	// List returns the files under the directory dir, at every depth, in the
	// byte order of the names. An empty dir means all files.
	// List returns no files when the directory does not exist.
	List(ctx context.Context, dir string) iter.Seq2[Object, error]
	// Copy stores the content and the time of the file src with the name dst
	// and replaces a file that has the name dst. Copy works at the
	// destination: the content does not pass through the host. Copy returns
	// ErrNotExist when the destination has no file with the name src.
	// A later Put to the name src does not change the content of dst.
	Copy(ctx context.Context, src, dst string) error
	// Move changes the name of a file from src to dst and replaces a file
	// that has the name dst. Move returns ErrNotExist when the destination
	// has no file with the name src.
	Move(ctx context.Context, src, dst string) error
	// Remove deletes the file. Remove returns no error when the destination
	// has no file with the name.
	Remove(ctx context.Context, name string) error
}

// TempRemover is a destination that keeps the files that it is writing in a
// place of its own.
type TempRemover interface {
	// RemoveTemp deletes the files that a stopped call left. The caller must
	// make sure that no other process writes to the destination.
	RemoveTemp(ctx context.Context) error
}

// CheckName reports an error that wraps ErrInvalidName if name is not a
// clean relative path of stored names.
func CheckName(name string) error {
	if name == "" {
		return fmt.Errorf("%w: the name is empty", ErrInvalidName)
	}
	for part := range strings.SplitSeq(name, "/") {
		if part == "" || part == "." || part == ".." {
			return fmt.Errorf("%w: %q is not a clean relative path", ErrInvalidName, name)
		}
	}
	if _, err := storedname.Decode(name); err != nil {
		return fmt.Errorf("%w: %w", ErrInvalidName, err)
	}

	return nil
}
