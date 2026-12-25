package snapshot

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"time"
	"unicode/utf8"

	"github.com/dbcls/backup-system/cli/internal/storedname"
)

type headerJSON struct {
	Version int      `json:"zuke_snapshot"`
	Time    string   `json:"time"`
	Service Service  `json:"service"`
	Policy  string   `json:"policy"`
	Sources []Source `json:"sources"`
}

// entryJSON is one entry line. The names in it are stored names, because
// JSON cannot hold a name that is not valid UTF-8.
type entryJSON struct {
	Path    string            `json:"path"`
	Type    Type              `json:"type"`
	Mode    string            `json:"mode"`
	UID     *uint32           `json:"uid"`
	GID     *uint32           `json:"gid"`
	User    string            `json:"user,omitempty"`
	Group   string            `json:"group,omitempty"`
	MTime   string            `json:"mtime"`
	Xattrs  map[string]string `json:"xattrs,omitempty"`
	Size    *int64            `json:"size,omitempty"`
	SHA256  string            `json:"sha256,omitempty"`
	Link    int               `json:"link,omitempty"`
	Target  string            `json:"target,omitempty"`
	Problem Problem           `json:"problem,omitempty"`
}

// Writer writes a snapshot file.
type Writer struct {
	gz    *gzip.Writer
	enc   *json.Encoder
	last  string
	count int
	err   error
}

// NewWriter writes the header to w and returns a Writer for the entries.
// The caller must call Close to complete the file.
func NewWriter(w io.Writer, h Header) (*Writer, error) {
	if h.Time.IsZero() {
		return nil, errors.New("snapshot: the header has no time")
	}
	if h.Policy == "" || h.Service.ID == "" {
		return nil, errors.New("snapshot: the header has no policy or no service")
	}
	sources := h.Sources
	if sources == nil {
		sources = []Source{}
	}
	gz := gzip.NewWriter(w)
	enc := json.NewEncoder(gz)
	enc.SetEscapeHTML(false)
	err := enc.Encode(headerJSON{
		Version: Version,
		Time:    FormatTime(h.Time),
		Service: h.Service,
		Policy:  h.Policy,
		Sources: sources,
	})
	if err != nil {
		return nil, fmt.Errorf("snapshot: write the header: %w", err)
	}

	return &Writer{gz: gz, enc: enc}, nil
}

// Write writes one entry.
// The stored path of the entry must come after the stored path of the entry
// before it in byte order.
func (w *Writer) Write(e *Entry) error {
	if w.err != nil {
		return w.err
	}
	if err := w.write(e); err != nil {
		w.err = fmt.Errorf("snapshot: write an entry: %w", err)
	}

	return w.err
}

func (w *Writer) write(e *Entry) error {
	if err := e.check(); err != nil {
		return err
	}
	if !utf8.ValidString(e.User) || !utf8.ValidString(e.Group) {
		return fmt.Errorf("%q: the user name or the group name is not valid UTF-8", e.Path)
	}
	stored := e.StoredPath()
	if w.count > 0 && stored <= w.last {
		return fmt.Errorf("the entry %q must come after the entry %q", stored, w.last)
	}
	j := entryJSON{
		Path:    stored,
		Type:    e.Type,
		Mode:    fmt.Sprintf("%04o", e.Mode),
		UID:     &e.UID,
		GID:     &e.GID,
		User:    e.User,
		Group:   e.Group,
		MTime:   e.MTime.UTC().Format(mtimeLayout),
		SHA256:  e.SHA256,
		Link:    e.Link,
		Target:  storedname.Encode(e.Target),
		Problem: e.Problem,
	}
	if e.Type == TypeFile {
		j.Size = &e.Size
	}
	if len(e.Xattrs) > 0 {
		j.Xattrs = make(map[string]string, len(e.Xattrs))
		for name, value := range e.Xattrs {
			j.Xattrs[storedname.Encode(name)] = base64.StdEncoding.EncodeToString(value)
		}
	}
	if err := w.enc.Encode(j); err != nil {
		return err
	}
	w.last = stored
	w.count++

	return nil
}

// Close completes the snapshot file. Close does not close the writer that
// NewWriter received.
func (w *Writer) Close() error {
	if w.err != nil {
		return w.err
	}
	w.err = errors.New("snapshot: the writer is closed")
	if err := w.gz.Close(); err != nil {
		return fmt.Errorf("snapshot: complete the file: %w", err)
	}

	return nil
}

// Reader reads a snapshot file.
type Reader struct {
	br     *bufio.Reader
	header Header
	last   string
	count  int
	line   int
	err    error
}

// NewReader reads the header from r and returns a Reader for the entries.
func NewReader(r io.Reader) (*Reader, error) {
	gz, err := gzip.NewReader(r)
	if err != nil {
		return nil, fmt.Errorf("snapshot: read the file: %w", noEOF(err))
	}
	rd := &Reader{br: bufio.NewReaderSize(gz, 64<<10)}
	line, err := rd.readLine()
	if err != nil {
		return nil, fmt.Errorf("snapshot: read the header: %w", noEOF(err))
	}
	var probe struct {
		Version *int `json:"zuke_snapshot"`
	}
	if err := json.Unmarshal(line, &probe); err != nil || probe.Version == nil {
		return nil, errors.New("snapshot: the first line is not the header of a snapshot file")
	}
	if *probe.Version != Version {
		return nil, fmt.Errorf("snapshot: the file has format version %d, but this zuke reads only version %d", *probe.Version, Version)
	}
	var h headerJSON
	if err := decodeStrict(line, &h); err != nil {
		return nil, fmt.Errorf("snapshot: read the header: %w", err)
	}
	t, err := ParseTime(h.Time)
	if err != nil {
		return nil, fmt.Errorf("snapshot: read the header: %w", err)
	}
	rd.header = Header{Time: t, Service: h.Service, Policy: h.Policy, Sources: h.Sources}

	return rd, nil
}

// Header returns the header of the file.
func (r *Reader) Header() Header {
	return r.header
}

// Next returns the next entry. Next returns io.EOF after the last entry.
// Next returns io.EOF only when the whole file is complete and correct.
func (r *Reader) Next() (*Entry, error) {
	if r.err != nil {
		return nil, r.err
	}
	e, err := r.next()
	if err != nil {
		if !errors.Is(err, io.EOF) {
			err = fmt.Errorf("snapshot: line %d: %w", r.line, err)
		}
		r.err = err

		return nil, err
	}

	return e, nil
}

func (r *Reader) next() (*Entry, error) {
	line, err := r.readLine()
	if err != nil {
		return nil, err
	}
	var j entryJSON
	if err := decodeStrict(line, &j); err != nil {
		return nil, err
	}
	e, err := j.toEntry()
	if err != nil {
		return nil, err
	}
	if r.count > 0 && j.Path <= r.last {
		return nil, fmt.Errorf("the entry %q must come after the entry %q", j.Path, r.last)
	}
	r.last = j.Path
	r.count++

	return e, nil
}

// readLine returns the next line without the newline.
// readLine returns io.EOF only at the correct end of the gzip stream.
func (r *Reader) readLine() ([]byte, error) {
	line, err := r.br.ReadBytes('\n')
	r.line++
	switch {
	case err == nil:
		return line[:len(line)-1], nil
	case errors.Is(err, io.EOF) && len(line) > 0:
		return nil, errors.New("the last line has no newline")
	default:
		return nil, err
	}
}

// noEOF converts io.EOF, which means a correct end, into an error that means
// a file that is too short.
func noEOF(err error) error {
	if errors.Is(err, io.EOF) {
		return io.ErrUnexpectedEOF
	}

	return err
}

// decodeStrict decodes exactly one JSON value that has only known fields.
func decodeStrict(line []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(line))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return fmt.Errorf("parse JSON: %w", noEOF(err))
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return errors.New("parse JSON: the line has data after the first JSON value")
	}

	return nil
}

var modePattern = regexp.MustCompile(`^[0-7]{4}$`)

func (j *entryJSON) toEntry() (*Entry, error) {
	path, err := storedname.Decode(j.Path)
	if err != nil {
		return nil, fmt.Errorf("path: %w", err)
	}
	if !modePattern.MatchString(j.Mode) {
		return nil, fmt.Errorf("%q: the mode %q is not four octal digits", j.Path, j.Mode)
	}
	mode, err := strconv.ParseUint(j.Mode, 8, 32)
	if err != nil {
		return nil, fmt.Errorf("%q: the mode %q is not four octal digits", j.Path, j.Mode)
	}
	if j.UID == nil || j.GID == nil {
		return nil, fmt.Errorf("%q: the entry has no uid or no gid", j.Path)
	}
	mtime, err := time.Parse(mtimeLayout, j.MTime)
	if err != nil {
		return nil, fmt.Errorf("%q: the mtime %q is not a UTC time with nanoseconds", j.Path, j.MTime)
	}
	target, err := storedname.Decode(j.Target)
	if err != nil {
		return nil, fmt.Errorf("%q: target: %w", j.Path, err)
	}
	e := &Entry{
		Path:    path,
		Type:    j.Type,
		Mode:    uint32(mode),
		UID:     *j.UID,
		GID:     *j.GID,
		User:    j.User,
		Group:   j.Group,
		MTime:   mtime,
		SHA256:  j.SHA256,
		Link:    j.Link,
		Target:  target,
		Problem: j.Problem,
	}
	switch {
	case j.Type == TypeFile && j.Size == nil:
		return nil, fmt.Errorf("%q: the file has no size", j.Path)
	case j.Type != TypeFile && j.Size != nil:
		return nil, fmt.Errorf("%q: only a file can have a size", j.Path)
	case j.Size != nil:
		e.Size = *j.Size
	}
	if len(j.Xattrs) > 0 {
		e.Xattrs = make(map[string][]byte, len(j.Xattrs))
		for storedName, encoded := range j.Xattrs {
			name, err := storedname.Decode(storedName)
			if err != nil {
				return nil, fmt.Errorf("%q: xattrs: %w", j.Path, err)
			}
			value, err := base64.StdEncoding.Strict().DecodeString(encoded)
			if err != nil {
				return nil, fmt.Errorf("%q: xattrs: the value of %q is not base64", j.Path, storedName)
			}
			e.Xattrs[name] = value
		}
	}
	if err := e.check(); err != nil {
		return nil, err
	}

	return e, nil
}
