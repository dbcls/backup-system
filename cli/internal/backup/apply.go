package backup

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/layout"
	"github.com/dbcls/backup-system/cli/internal/snapshot"
)

const (
	// readAttempts is the number of times that the run reads a file that
	// changes during the read.
	readAttempts = 3
	// manifestFile is the name of the working file for the manifest.
	manifestFile = "manifest"
)

// apply changes the destination as the plan tells and stores the snapshot.
// apply writes the manifest to a working file.
func (r *runner) apply(ctx context.Context, work, planPath string) error {
	if tr, ok := r.d.(destination.TempRemover); ok {
		if err := tr.RemoveTemp(ctx); err != nil {
			return err
		}
	}
	host, _ := os.Hostname()
	mark := fmt.Sprintf("zuke run of the policy %q started at %s on the host %q\n",
		r.opts.Policy.Name, snapshot.FormatTime(r.time), host)
	if err := r.d.Put(ctx, layout.InProgressName, strings.NewReader(mark), destination.PutOptions{MTime: r.time}); err != nil {
		return err
	}
	if err := r.d.Put(ctx, layout.ReadmeName, bytes.NewReader(renderReadme(&r.opts)), destination.PutOptions{MTime: r.time}); err != nil {
		return err
	}

	// The run moves the removed files first. A file that replaces a directory
	// then finds its name free.
	err := readPlan(planPath, func(item *planItem) error {
		if item.Action != actRemove {
			return nil
		}

		return r.remove(ctx, item)
	})
	if err != nil {
		return err
	}

	snapshotPath := filepath.Join(work, "snapshot")
	if err := r.send(ctx, planPath, snapshotPath, filepath.Join(work, manifestFile)); err != nil {
		return err
	}

	return r.putFile(ctx, layout.SnapshotName(r.time), snapshotPath)
}

// remove moves the content of a file that is not in the sources to the
// history.
func (r *runner) remove(ctx context.Context, item *planItem) error {
	stored := item.Stored
	err := r.d.Move(ctx, layout.CurrentName(stored), layout.HistoryName(r.time, stored))
	switch {
	case err == nil:
		r.keptInHistory(item)

		return nil
	case errors.Is(err, destination.ErrNotExist):
		r.result.MissingAtDestination++
		r.logf("missing at the destination: %s", layout.CurrentName(stored))

		return nil
	case errors.Is(err, destination.ErrNameTooLong):
		// The run cannot keep the old content in the history, so it keeps
		// the file where it is.
		r.result.NameTooLong++
		r.logf("name too long: %s: %v", layout.HistoryName(r.time, stored), err)

		return nil
	default:
		return err
	}
}

// send performs the items of the plan that send content, and writes the
// snapshot file and the manifest to working files.
func (r *runner) send(ctx context.Context, planPath, snapshotPath, manifestPath string) (err error) {
	snapshotFile, err := os.OpenFile(snapshotPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	defer func() { _ = snapshotFile.Close() }()
	manifestFile, err := os.OpenFile(manifestPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	defer func() { _ = manifestFile.Close() }()

	header := snapshot.Header{
		Time:    r.time,
		Service: snapshot.Service{ID: r.opts.Service.ID, Label: r.opts.Service.Label},
		Policy:  r.opts.Policy.Name,
	}
	for _, s := range r.opts.Policy.Sources {
		header.Sources = append(header.Sources, snapshot.Source{Name: s.Name, Path: s.Path})
	}
	snapshotBuf := bufio.NewWriterSize(snapshotFile, 1<<20)
	sw, err := snapshot.NewWriter(snapshotBuf, header)
	if err != nil {
		return err
	}
	manifest := bufio.NewWriterSize(manifestFile, 1<<20)
	links := newLinkNumbers()

	err = readPlan(planPath, func(item *planItem) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		var e snapshot.Entry
		carried := item.Carried
		switch item.Action {
		case actRemove:
			return nil
		case actRecord:
			e = item.Entry
		default:
			var err error
			e, carried, err = r.transfer(ctx, item)
			if err != nil {
				return err
			}
		}
		e.Link = links.number(e.Link, carried)
		if err := sw.Write(&e); err != nil {
			return err
		}
		if hasContent(&e) {
			r.result.Files++
			r.result.Bytes += e.Size
			if _, err := fmt.Fprintf(manifest, "%s  %s\n", e.SHA256, layout.CurrentName(e.StoredPath())); err != nil {
				return fmt.Errorf("write the manifest: %w", err)
			}
		}

		return nil
	})
	if err != nil {
		return err
	}
	if err := sw.Close(); err != nil {
		return err
	}
	if err := snapshotBuf.Flush(); err != nil {
		return fmt.Errorf("write the snapshot: %w", err)
	}
	if err := manifest.Flush(); err != nil {
		return fmt.Errorf("write the manifest: %w", err)
	}
	if err := snapshotFile.Close(); err != nil {
		return fmt.Errorf("write the snapshot: %w", err)
	}
	if err := manifestFile.Close(); err != nil {
		return fmt.Errorf("write the manifest: %w", err)
	}

	return nil
}

// putFile stores a working file with a name at the destination.
func (r *runner) putFile(ctx context.Context, name, path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()

	return r.d.Put(ctx, name, f, destination.PutOptions{MTime: r.time})
}

// linkNumbers gives the hard link groups of a snapshot new numbers.
// The entries of a run and the entries of the previous snapshot count their
// groups separately, so the same number can mean two groups.
type linkNumbers struct {
	numbers map[linkKey]int
}

type linkKey struct {
	carried bool
	number  int
}

func newLinkNumbers() *linkNumbers {
	return &linkNumbers{numbers: map[linkKey]int{}}
}

func (l *linkNumbers) number(old int, carried bool) int {
	if old == 0 {
		return 0
	}
	key := linkKey{carried: carried, number: old}
	if n, ok := l.numbers[key]; ok {
		return n
	}
	n := len(l.numbers) + 1
	l.numbers[key] = n

	return n
}

// sourceReader reads a source file from its first byte. It counts the bytes,
// computes the digest, and keeps the error of the read, so that the run can
// tell an error of the source from an error of the destination.
type sourceReader struct {
	f      *os.File
	digest hash.Hash
	n      int64
	err    error
}

func newSourceReader(f *os.File) *sourceReader {
	return &sourceReader{f: f, digest: sha256.New()}
}

func (s *sourceReader) Read(p []byte) (int, error) {
	n, err := s.f.Read(p)
	s.digest.Write(p[:n])
	s.n += int64(n)
	if err != nil && !errors.Is(err, io.EOF) {
		s.err = err
	}

	return n, err
}

// Seek lets a destination read the file again from its first byte after a
// failure that can pass. The count and the digest start again. Seek also
// tells the position, which a destination asks for before it reads.
func (s *sourceReader) Seek(offset int64, whence int) (int64, error) {
	if offset == 0 && whence == io.SeekCurrent {
		return s.n, nil
	}
	if offset != 0 || whence != io.SeekStart {
		return 0, errors.New("a source file can only start again from its first byte")
	}
	if _, err := s.f.Seek(0, io.SeekStart); err != nil {
		s.err = err

		return 0, err
	}
	s.digest.Reset()
	s.n, s.err = 0, nil

	return 0, nil
}

func (s *sourceReader) sum() string {
	return hex.EncodeToString(s.digest.Sum(nil))
}

var errNotRegular = errors.New("the path is not a regular file any more")

// transfer sends the content of one file, or reads it for the digest.
// transfer returns the entry for the snapshot and whether the entry comes
// from the previous snapshot. An error means that the run must stop.
func (r *runner) transfer(ctx context.Context, item *planItem) (snapshot.Entry, bool, error) {
	e := item.Entry
	stored := e.StoredPath()
	name := layout.CurrentName(stored)
	f, err := r.open(e.Path)
	if err != nil {
		return r.keepOld(item, snapshot.ProblemUnreadable, err)
	}
	defer func() { _ = f.Close() }()

	send := item.Action != actDigest
	copyOld := item.Action == actReplace
	sent := false
	for attempt := 1; ; attempt++ {
		before, err := f.Stat()
		if err == nil && !before.Mode().IsRegular() {
			err = errNotRegular
		}
		if err == nil {
			_, err = f.Seek(0, io.SeekStart)
		}
		if err != nil {
			if sent {
				break
			}

			return r.keepOld(item, snapshot.ProblemUnreadable, err)
		}
		mtime := snapshot.NormalizeMTime(before.ModTime())
		if !send && (before.Size() != item.Entry.Size || !mtime.Equal(item.Entry.MTime)) {
			// The file changed after the walk, so the destination does not
			// have this content.
			send, copyOld = true, true
		}
		if send && copyOld {
			keep, err := r.copyToHistory(ctx, item, stored)
			if err != nil || keep != nil {
				return *keep, item.Old != nil, err
			}
			copyOld = false
		}
		src := newSourceReader(f)
		if send {
			err = r.d.Put(ctx, name, src, destination.PutOptions{MTime: mtime, Size: before.Size()})
		} else {
			_, err = io.Copy(io.Discard, src)
		}
		switch {
		case err == nil:
		case src.err != nil:
			if sent {
				// The destination has the content of an earlier read.
				e.Problem = snapshot.ProblemChanging
				r.result.Changing++
				r.logf("changing: %s: %v", stored, src.err)

				return e, false, nil
			}

			return r.keepOld(item, snapshot.ProblemUnreadable, src.err)
		case errors.Is(err, destination.ErrNameTooLong):
			r.result.NameTooLong++
			r.logf("name too long: %s: %v", name, err)
			e.SHA256 = ""
			e.Problem = snapshot.ProblemNameTooLong

			return e, false, nil
		default:
			return e, false, err
		}
		if send {
			if !sent {
				r.result.SentFiles++
			}
			sent = true
			r.result.SentBytes += src.n
		}
		e.Size = src.n
		e.MTime = mtime
		e.SHA256 = src.sum()
		e.Problem = snapshot.ProblemNone

		after, err := f.Stat()
		if err == nil && after.Size() == before.Size() && after.ModTime().Equal(before.ModTime()) && src.n == before.Size() {
			return e, false, nil
		}
		if attempt == readAttempts {
			break
		}
		if !send {
			send, copyOld = true, true
		}
	}
	// The file changed during each read. The destination has the content of
	// the last read.
	e.Problem = snapshot.ProblemChanging
	r.result.Changing++
	r.logf("changing: %s", stored)

	return e, false, nil
}

// copyToHistory keeps the content that the run replaces.
// copyToHistory returns an entry when the run must keep the content of the
// destination and write that entry.
func (r *runner) copyToHistory(ctx context.Context, item *planItem, stored string) (*snapshot.Entry, error) {
	err := r.d.Copy(ctx, layout.CurrentName(stored), layout.HistoryName(r.time, stored))
	switch {
	case err == nil:
		r.keptInHistory(item)

		return nil, nil
	case errors.Is(err, destination.ErrNotExist):
		r.result.MissingAtDestination++
		r.logf("missing at the destination: %s", layout.CurrentName(stored))

		return nil, nil
	case errors.Is(err, destination.ErrNameTooLong):
		e, _, _ := r.keepOld(item, snapshot.ProblemNameTooLong, err)

		return &e, nil
	default:
		return &item.Entry, err
	}
}

// keptInHistory counts the content that the run put in the history.
func (r *runner) keptInHistory(item *planItem) {
	r.result.HistoryAddedFiles++
	r.result.HistoryAddedBytes += item.OldSize
}

// keepOld returns the entry for a file that the run could not send.
// The destination keeps the content that it has.
func (r *runner) keepOld(item *planItem, problem snapshot.Problem, cause error) (snapshot.Entry, bool, error) {
	stored := item.Entry.StoredPath()
	switch problem {
	case snapshot.ProblemNameTooLong:
		r.result.NameTooLong++
		r.logf("name too long: %s: %v", layout.HistoryName(r.time, stored), cause)
	default:
		r.result.Unreadable++
		r.logf("unreadable: %s: %v", stored, cause)
	}
	if item.Old != nil {
		e := *item.Old
		e.Problem = problem

		return e, true, nil
	}
	if item.Action != actPut {
		r.logf("the destination keeps a file that no snapshot describes: %s", layout.CurrentName(stored))
	}
	e := item.Entry
	e.SHA256 = ""
	e.Problem = problem

	return e, false, nil
}
