package backup

import (
	"bufio"
	"context"
	"encoding/gob"
	"errors"
	"fmt"
	"io"
	"iter"
	"os"
	"strings"
	"time"

	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/layout"
	"github.com/dbcls/backup-system/cli/internal/snapshot"
	"github.com/dbcls/backup-system/cli/internal/source"
)

// action is what the run does for one path.
type action uint8

const (
	// actRecord writes the entry to the snapshot and sends nothing.
	actRecord action = iota
	// actPut sends a file that the destination does not have.
	actPut
	// actReplace copies the content of the destination to the history and
	// then sends the file.
	actReplace
	// actDigest reads a file to get its digest. The destination has a file
	// with the same size and time, but no snapshot has the digest.
	actDigest
	// actRemove moves the content of the destination to the history.
	actRemove
)

// planItem is one step of a run. The plan has the items in the order of a
// snapshot file.
type planItem struct {
	Action action
	// Entry is the entry to write, or the entry of the file to send.
	Entry snapshot.Entry
	// Carried tells that Entry comes from the previous snapshot.
	Carried bool
	// Old describes the content that the destination has when a snapshot has
	// its digest. Old is nil when the destination has no content or when no
	// snapshot has the digest of the content.
	Old *snapshot.Entry
	// Stored is the stored path of an actRemove item.
	Stored string
	// OldSize is the size of the content that the destination has before
	// the run. The run counts it when it keeps the content in the history.
	OldSize int64
}

// planWriter writes the plan to a working file.
type planWriter struct {
	f   *os.File
	bw  *bufio.Writer
	enc *gob.Encoder
}

func newPlanWriter(path string) (*planWriter, error) {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return nil, err
	}
	bw := bufio.NewWriterSize(f, 1<<20)

	return &planWriter{f: f, bw: bw, enc: gob.NewEncoder(bw)}, nil
}

func (w *planWriter) write(item *planItem) error {
	return w.enc.Encode(item)
}

func (w *planWriter) close() error {
	if err := w.bw.Flush(); err != nil {
		_ = w.f.Close()

		return err
	}

	return w.f.Close()
}

// readPlan calls fn for each item of the plan.
func readPlan(path string, fn func(*planItem) error) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	dec := gob.NewDecoder(bufio.NewReaderSize(f, 1<<20))
	for {
		var item planItem
		err := dec.Decode(&item)
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("read the plan of the run: %w", err)
		}
		if err := fn(&item); err != nil {
			return err
		}
	}
}

// oldItem is the state of one stored path before the run.
type oldItem struct {
	stored string
	// prev is the entry of the previous snapshot. prev is nil when the
	// previous snapshot does not have the path.
	prev *snapshot.Entry
	// inDest tells that the destination has a file with the path.
	inDest bool
	// known tells that the previous snapshot has the digest of the file at
	// the destination.
	known bool
	// listed, size, and mtime describe the file in a list of the destination.
	// mtime is zero when the list does not have the time of the file.
	listed bool
	size   int64
	mtime  time.Time
	// precision is the unit of mtime.
	precision time.Duration
}

// sameMTime reports whether the list of the destination has the time t for
// the file. The destination can store a time in a larger unit than the
// source.
func (o *oldItem) sameMTime(t time.Time) bool {
	return !o.mtime.IsZero() && t.Truncate(o.precision).Equal(o.mtime)
}

// destSize returns the size of the content at the destination. The list of
// the destination has the size after a run that stopped. Without a list, the
// previous snapshot describes the destination.
func (o *oldItem) destSize() int64 {
	switch {
	case o == nil || !o.inDest:
		return 0
	case o.listed:
		return o.size
	case o.prev != nil:
		return o.prev.Size
	default:
		return 0
	}
}

// oldEntry returns the entry of the content at the destination, or nil when
// no snapshot has the digest of the content.
func (o *oldItem) oldEntry() *snapshot.Entry {
	if o == nil || !o.known {
		return nil
	}

	return o.prev
}

// oldState reads the state before the run in the order of a snapshot file.
//
// After a normal run, the previous snapshot describes the destination.
// After a run that stopped, the previous snapshot can differ from the
// destination, so oldState also reads the list of the destination.
type oldState struct {
	prev      *snapshot.Reader
	prevEntry *snapshot.Entry
	prevDone  bool

	listNext func() (destination.Object, error, bool)
	listStop func()
	listObj  *destination.Object
	listDone bool
	// precision is the unit of the times in the list.
	precision time.Duration
	// untouched is the time before which the destination stored only files
	// of the previous snapshot. It is zero when the list has the time of
	// every file.
	untouched time.Time

	// destFiles counts the files that the destination has before the run.
	destFiles int64
}

// newOldState returns the state. prev can be nil. list is nil after a normal
// run.
func newOldState(prev *snapshot.Reader, list iter.Seq2[destination.Object, error]) *oldState {
	s := &oldState{prev: prev, prevDone: prev == nil, listDone: list == nil, precision: time.Nanosecond}
	if list != nil {
		s.listNext, s.listStop = iter.Pull2(list)
	}

	return s
}

func (s *oldState) close() {
	if s.listStop != nil {
		s.listStop()
	}
}

func (s *oldState) fill() error {
	if s.prevEntry == nil && !s.prevDone {
		e, err := s.prev.Next()
		switch {
		case errors.Is(err, io.EOF):
			s.prevDone = true
		case err != nil:
			return fmt.Errorf("read the previous snapshot: %w", err)
		default:
			s.prevEntry = e
		}
	}
	if s.listObj == nil && !s.listDone {
		obj, err, ok := s.listNext()
		switch {
		case !ok:
			s.listDone = true
		case err != nil:
			return fmt.Errorf("list the destination: %w", err)
		default:
			s.listObj = &obj
		}
	}

	return nil
}

// next returns the next path. next returns nil after the last path.
func (s *oldState) next() (*oldItem, error) {
	item, err := s.merge()
	if item != nil && item.inDest {
		s.destFiles++
	}

	return item, err
}

func (s *oldState) merge() (*oldItem, error) {
	if err := s.fill(); err != nil {
		return nil, err
	}
	if s.listNext == nil {
		if s.prevEntry == nil {
			return nil, nil
		}
		e := s.prevEntry
		s.prevEntry = nil

		return &oldItem{stored: e.StoredPath(), prev: e, inDest: hasContent(e), known: hasContent(e)}, nil
	}

	var prevStored, listStored string
	if s.prevEntry != nil {
		prevStored = s.prevEntry.StoredPath()
	}
	if s.listObj != nil {
		listStored = strings.TrimPrefix(s.listObj.Name, layout.CurrentDir+"/")
	}
	item := &oldItem{}
	switch {
	case s.prevEntry == nil && s.listObj == nil:
		return nil, nil
	case s.listObj == nil || (s.prevEntry != nil && prevStored < listStored):
		item.stored, item.prev = prevStored, s.prevEntry
		s.prevEntry = nil
	case s.prevEntry == nil || listStored < prevStored:
		item.stored = listStored
		s.setListed(item, s.listObj)
		s.listObj = nil
	default:
		item.stored, item.prev = prevStored, s.prevEntry
		s.setListed(item, s.listObj)
		// The previous snapshot describes the file only when the file at the
		// destination still has the size and the time of the snapshot. A
		// destination without the time in its list tells when it stored the
		// file: a run that stopped did not send a file that the destination
		// stored before the previous snapshot.
		untouched := item.mtime.IsZero() && !s.listObj.Stored.IsZero() && s.listObj.Stored.Before(s.untouched)
		item.known = hasContent(item.prev) && item.prev.Size == item.size &&
			(item.sameMTime(item.prev.MTime) || untouched)
		s.prevEntry, s.listObj = nil, nil
	}

	return item, nil
}

func (s *oldState) setListed(o *oldItem, obj *destination.Object) {
	o.inDest, o.listed = true, true
	o.size = obj.Size
	o.precision = s.precision
	if !obj.MTime.IsZero() {
		o.mtime = snapshot.NormalizeMTime(obj.MTime)
	}
}

// hasContent reports whether the destination has the content of the entry.
func hasContent(e *snapshot.Entry) bool {
	return e != nil && e.Type == snapshot.TypeFile && e.SHA256 != ""
}

// planner compares the source directories with the state before the run and
// writes the plan.
type planner struct {
	r   *runner
	out *planWriter
	old *oldState
	// cur is the next path of the state before the run.
	cur *oldItem
	// unreadable has the stored paths of the directories that the walk could
	// not list.
	unreadable map[string]struct{}
	// seen tells which sources have an entry under the directory.
	seen map[string]bool
}

// plan walks the sources and writes the plan to the file at path.
func (r *runner) plan(ctx context.Context, path string, sources []source.Source, old *oldState) error {
	out, err := newPlanWriter(path)
	if err != nil {
		return err
	}
	p := &planner{r: r, out: out, old: old, unreadable: map[string]struct{}{}, seen: map[string]bool{}}
	if err := p.run(ctx, sources); err != nil {
		_ = out.close()

		return err
	}
	if err := out.close(); err != nil {
		return fmt.Errorf("write the plan of the run: %w", err)
	}
	for _, src := range sources {
		if !p.seen[src.Name] {
			return fmt.Errorf("the source %q (%s) has nothing to copy: zuke does not change the destination", src.Name, src.Path)
		}
	}
	r.destFiles = old.destFiles

	return nil
}

func (p *planner) run(ctx context.Context, sources []source.Source) error {
	var err error
	if p.cur, err = p.old.next(); err != nil {
		return err
	}
	err = source.Walk(ctx, sources, func(e *snapshot.Entry, readErr error) error {
		stored := e.StoredPath()
		if err := p.before(stored); err != nil {
			return err
		}
		var old *oldItem
		if p.cur != nil && p.cur.stored == stored {
			old = p.cur
			if p.cur, err = p.old.next(); err != nil {
				return err
			}
		}

		return p.walked(e, stored, readErr, old)
	})
	if err != nil {
		return err
	}

	return p.before("")
}

// before handles the paths of the state before the run that come before
// stored and that the walk did not report. An empty stored means the end.
func (p *planner) before(stored string) error {
	for p.cur != nil && (stored == "" || p.cur.stored < stored) {
		if err := p.gone(p.cur); err != nil {
			return err
		}
		var err error
		if p.cur, err = p.old.next(); err != nil {
			return err
		}
	}

	return nil
}

// walked handles a path that the walk reported.
func (p *planner) walked(e *snapshot.Entry, stored string, readErr error, old *oldItem) error {
	name, _, under := strings.Cut(e.Path, "/")
	if under || readErr != nil {
		// A source directory that the walk cannot list is not an empty source.
		p.seen[name] = true
	}
	inDest := old != nil && old.inDest
	if readErr != nil {
		return p.walkedUnreadable(e, stored, readErr, old)
	}
	if e.Type != snapshot.TypeFile {
		if inDest {
			// A file became a directory or another type.
			if err := p.remove(old); err != nil {
				return err
			}
		}

		return p.out.write(&planItem{Action: actRecord, Entry: *e})
	}

	oldEntry := old.oldEntry()
	switch {
	case oldEntry != nil && oldEntry.Problem == snapshot.ProblemNone &&
		oldEntry.Size == e.Size && oldEntry.MTime.Equal(e.MTime):
		p.r.result.Unchanged++
		e.SHA256 = oldEntry.SHA256

		return p.out.write(&planItem{Action: actRecord, Entry: *e})
	case oldEntry != nil:
		p.r.result.Changed++
		p.r.listf("changed  %12d  %s", e.Size, stored)

		return p.out.write(&planItem{Action: actReplace, Entry: *e, Old: oldEntry, OldSize: old.destSize()})
	case inDest && old.size == e.Size && old.sameMTime(e.MTime):
		// A run that stopped sent the file.
		p.r.result.Unchanged++

		return p.out.write(&planItem{Action: actDigest, Entry: *e, OldSize: old.destSize()})
	case inDest:
		p.r.result.Changed++
		p.r.listf("changed  %12d  %s", e.Size, stored)

		return p.out.write(&planItem{Action: actReplace, Entry: *e, OldSize: old.destSize()})
	default:
		p.r.result.New++
		p.r.listf("new      %12d  %s", e.Size, stored)

		return p.out.write(&planItem{Action: actPut, Entry: *e})
	}
}

// walkedUnreadable handles a path that the walk could not read.
// The run keeps the content of the destination and writes the previous entry
// with a mark.
func (p *planner) walkedUnreadable(e *snapshot.Entry, stored string, readErr error, old *oldItem) error {
	p.r.result.Unreadable++
	p.r.logf("unreadable: %s: %v", stored, readErr)
	if e.Type == snapshot.TypeDir {
		p.unreadable[stored] = struct{}{}
	}
	if old != nil && old.prev != nil && old.prev.Type == e.Type &&
		(e.Type != snapshot.TypeFile || old.known || (!old.inDest && !hasContent(old.prev))) {
		prev := *old.prev
		prev.Problem = snapshot.ProblemUnreadable

		return p.out.write(&planItem{Action: actRecord, Entry: prev, Carried: true})
	}
	if old != nil && old.inDest {
		if e.Type != snapshot.TypeFile {
			if err := p.remove(old); err != nil {
				return err
			}
		} else {
			p.r.logf("the destination keeps a file that no snapshot describes: %s", layout.CurrentName(stored))
		}
	}
	e.SHA256 = ""
	e.Problem = snapshot.ProblemUnreadable

	return p.out.write(&planItem{Action: actRecord, Entry: *e})
}

// gone handles a path of the state before the run that the walk did not
// report.
func (p *planner) gone(old *oldItem) error {
	if !p.underUnreadable(old.stored) {
		if old.inDest {
			return p.remove(old)
		}

		return nil
	}
	// The walk could not list a directory above the path, so the path can
	// still exist. The run keeps the content of the destination.
	switch {
	case old.prev == nil:
		p.r.logf("the destination keeps a file that no snapshot describes: %s", layout.CurrentName(old.stored))

		return nil
	case old.prev.Type == snapshot.TypeFile && old.inDest && !old.known:
		p.r.logf("the destination keeps a file that no snapshot describes: %s", layout.CurrentName(old.stored))

		return nil
	case hasContent(old.prev) && !old.inDest:
		// A run that stopped moved the content to the history.
		return nil
	}
	prev := *old.prev
	prev.Problem = snapshot.ProblemUnreadable

	return p.out.write(&planItem{Action: actRecord, Entry: prev, Carried: true})
}

// remove plans the move of the content at the destination to the history.
func (p *planner) remove(old *oldItem) error {
	p.r.result.Removed++
	p.r.listf("removed                %s", old.stored)

	return p.out.write(&planItem{Action: actRemove, Stored: old.stored, OldSize: old.destSize()})
}

// underUnreadable reports whether a directory above the stored path is a
// directory that the walk could not list.
func (p *planner) underUnreadable(stored string) bool {
	if len(p.unreadable) == 0 {
		return false
	}
	for i := 0; i < len(stored); i++ {
		if stored[i] != '/' {
			continue
		}
		if _, ok := p.unreadable[stored[:i]]; ok {
			return true
		}
	}

	return false
}
