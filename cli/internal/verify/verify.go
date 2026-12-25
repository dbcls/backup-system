// Package verify compares the files at a destination with the newest
// snapshot.
package verify

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"iter"
	"strings"
	"time"

	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/layout"
	"github.com/dbcls/backup-system/cli/internal/snapshot"
)

// ErrInProgress means that a run is working or stopped before the end, so
// the newest snapshot does not describe the destination.
var ErrInProgress = errors.New("a run is working or stopped before the end: the newest snapshot does not describe the destination until a run ends with success")

// Options has the input of a verification.
type Options struct {
	Destination destination.Destination
	// Sample reports whether Run reads a file to compare its digest.
	// Run reads no file when Sample is nil.
	Sample func() bool
	// Log receives one line for each difference. Log can be nil.
	Log io.Writer
}

// Result has the numbers of a verification.
type Result struct {
	// Time is the time of the snapshot.
	Time time.Time
	// Files counts the files of the snapshot that have content.
	Files int64
	// Missing counts the files that the destination does not have.
	Missing int64
	// Extra counts the files that the snapshot does not have.
	Extra int64
	// WrongSize counts the files that have another size at the destination.
	WrongSize int64
	// Read counts the files that Run read, and WrongDigest counts the read
	// files that have another digest.
	Read        int64
	WrongDigest int64
}

// OK reports whether the destination has exactly the files of the snapshot.
func (r *Result) OK() bool {
	return r.Missing == 0 && r.Extra == 0 && r.WrongSize == 0 && r.WrongDigest == 0
}

// Run compares the latest content at the destination with the newest
// snapshot.
func Run(ctx context.Context, opts Options) (*Result, error) {
	d := opts.Destination
	log := opts.Log
	if log == nil {
		log = io.Discard
	}
	inProgress, err := layout.InProgress(ctx, d)
	if err != nil {
		return nil, err
	}
	if inProgress {
		return nil, ErrInProgress
	}
	times, err := layout.Snapshots(ctx, d)
	if err != nil {
		return nil, err
	}
	if len(times) == 0 {
		return nil, errors.New("the destination has no snapshot")
	}
	result := &Result{Time: times[len(times)-1]}
	snap, err := layout.OpenSnapshot(ctx, d, result.Time)
	if err != nil {
		return nil, err
	}
	defer func() { _ = snap.Close() }()

	// The list and the snapshot have the same order, so one pass compares
	// them.
	next, stop := iter.Pull2(d.List(ctx, layout.CurrentDir))
	defer stop()
	var listed *destination.Object
	advance := func() error {
		obj, err, ok := next()
		switch {
		case !ok:
			listed = nil
		case err != nil:
			return fmt.Errorf("list the destination: %w", err)
		default:
			listed = &obj
		}

		return nil
	}
	if err := advance(); err != nil {
		return nil, err
	}
	extraUntil := func(name string) error {
		for listed != nil && (name == "" || listed.Name < name) {
			result.Extra++
			fmt.Fprintf(log, "not in the snapshot: %s\n", listed.Name)
			if err := advance(); err != nil {
				return err
			}
		}

		return nil
	}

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
		if e.Type != snapshot.TypeFile || e.SHA256 == "" {
			continue
		}
		result.Files++
		name := layout.CurrentName(e.StoredPath())
		if err := extraUntil(name); err != nil {
			return nil, err
		}
		if listed == nil || listed.Name != name {
			result.Missing++
			fmt.Fprintf(log, "missing at the destination: %s\n", name)

			continue
		}
		size := listed.Size
		if err := advance(); err != nil {
			return nil, err
		}
		if size != e.Size {
			result.WrongSize++
			fmt.Fprintf(log, "wrong size (%d bytes, want %d bytes): %s\n", size, e.Size, name)

			continue
		}
		if opts.Sample == nil || !opts.Sample() {
			continue
		}
		result.Read++
		got, err := digest(ctx, d, name)
		if err != nil {
			return nil, err
		}
		if got != e.SHA256 {
			result.WrongDigest++
			fmt.Fprintf(log, "wrong content (the digest %s, want %s): %s\n", got, e.SHA256, name)
		}
	}
	if err := extraUntil(""); err != nil {
		return nil, err
	}

	return result, nil
}

func digest(ctx context.Context, d destination.Destination, name string) (string, error) {
	rc, err := d.Get(ctx, name)
	if err != nil {
		return "", err
	}
	defer func() { _ = rc.Close() }()
	h := sha256.New()
	if _, err := io.Copy(h, rc); err != nil {
		return "", fmt.Errorf("read %q: %w", name, err)
	}

	return hex.EncodeToString(h.Sum(nil)), nil
}

// ParsePercent parses the share of files to read, such as "10%" or "10".
func ParsePercent(s string) (int, error) {
	text := strings.TrimSuffix(s, "%")
	n := 0
	if text == "" || len(text) > 3 {
		return 0, fmt.Errorf(`%q must be a whole number from 0 to 100, such as "10%%"`, s)
	}
	for _, c := range text {
		if c < '0' || c > '9' {
			return 0, fmt.Errorf(`%q must be a whole number from 0 to 100, such as "10%%"`, s)
		}
		n = n*10 + int(c-'0')
	}
	if n > 100 {
		return 0, fmt.Errorf(`%q must be a whole number from 0 to 100, such as "10%%"`, s)
	}

	return n, nil
}
