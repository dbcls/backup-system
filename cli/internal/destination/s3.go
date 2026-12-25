package destination

import (
	"bytes"
	"context"
	"crypto/md5" //nolint:gosec // S3 checks the content of a request with MD5.
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"iter"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

const (
	// s3MaxKeyLength is the number of bytes that S3 allows for a key.
	s3MaxKeyLength = 1024
	// s3PartSize is the size of the requests that send the content of one
	// file. Put keeps one part in memory.
	s3PartSize = 64 << 20
	// s3FirstBuffer is the size of the memory that Put starts with. The
	// memory grows to the size of a part only for content that needs it.
	s3FirstBuffer = 1 << 20
	// s3MaxParts is the number of parts that S3 allows for one object.
	s3MaxParts = 10000
	// s3CopyMax is the size of the largest object that S3 copies with one
	// request.
	s3CopyMax = 5 << 30
	// s3CopyPartSize is the size of the parts of a copy of a larger object.
	s3CopyPartSize = 1 << 30
	// s3MTimeKey is the name of the metadata that has the time from Put.
	// The name and the format are the ones of rclone, so that rclone can
	// restore the time.
	s3MTimeKey = "Mtime"
	// s3StatWorkers is the number of requests that ListMTime sends at the
	// same time.
	s3StatWorkers = 16
	// s3AbortTimeout limits the request that cancels a multipart upload after
	// a failure.
	s3AbortTimeout = time.Minute
	// s3Profile is the profile that NewS3 reads from the credentials file.
	s3Profile = "default"
)

// S3Config has the connection of an S3 destination.
type S3Config struct {
	// Endpoint is the URL of the S3 server.
	Endpoint string
	// Region can be empty.
	Region string
	Bucket string
	// Place is the prefix of the keys of the service. It can be empty.
	Place string
	// StorageClass can be empty.
	StorageClass string
	// CredentialsFile is a file in the format of the AWS credentials file.
	CredentialsFile string
}

// S3 is a destination in a bucket of an S3 server.
//
// S3 sends a checksum with the content, and the server refuses content that
// does not match. S3 does not read the size of a file after Put, because the
// read needs one more request for each file.
type S3 struct {
	core         *minio.Core
	bucket       string
	storageClass string
	// root is the prefix of all keys. It ends with a slash.
	root string

	partSize     int64
	copyMax      int64
	copyPartSize int64
	waits        []time.Duration

	mu sync.Mutex
	// spare is the memory of an earlier Put, for the next Put.
	spare []byte
}

var (
	_ Destination = (*S3)(nil)
	_ TempRemover = (*S3)(nil)
	_ MTimeReader = (*S3)(nil)
)

// NewS3 returns the destination under the prefix sub of the place of the
// service. NewS3 reads the credentials file and sends no request.
func NewS3(cfg S3Config, sub string) (*S3, error) {
	if sub == "" || sub == "." || sub == ".." || strings.ContainsAny(sub, "/\x00") {
		return nil, fmt.Errorf("%q is not the name of one directory", sub)
	}
	u, err := url.Parse(cfg.Endpoint)
	if err != nil {
		return nil, fmt.Errorf("the endpoint of the destination: %w", err)
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || strings.Trim(u.Path, "/") != "" || u.RawQuery != "" || u.User != nil {
		return nil, fmt.Errorf("the endpoint %q of the destination must be a URL of the form https://host or https://host:port", cfg.Endpoint)
	}
	if cfg.Bucket == "" {
		return nil, errors.New("the destination has no bucket")
	}
	place := strings.Trim(cfg.Place, "/")
	for part := range strings.SplitSeq(place, "/") {
		if place != "" && (part == "" || part == "." || part == "..") {
			return nil, fmt.Errorf("the prefix %q of the destination is not a clean path", cfg.Place)
		}
	}
	// The profile has a fixed name, so that an environment variable of the
	// host does not select another profile.
	creds := credentials.NewFileAWSCredentials(cfg.CredentialsFile, s3Profile)
	keys, err := creds.GetWithContext(nil)
	if err != nil {
		return nil, fmt.Errorf("the credentials file %q of the destination: %w", cfg.CredentialsFile, err)
	}
	if keys.AccessKeyID == "" || keys.SecretAccessKey == "" {
		return nil, fmt.Errorf("the credentials file %q of the destination has no key in the profile %q", cfg.CredentialsFile, s3Profile)
	}
	core, err := minio.NewCore(u.Host, &minio.Options{
		Creds:  creds,
		Secure: u.Scheme == "https",
		Region: cfg.Region,
	})
	if err != nil {
		return nil, fmt.Errorf("the destination: %w", err)
	}
	root := sub + "/"
	if place != "" {
		root = place + "/" + root
	}

	return &S3{
		core:         core,
		bucket:       cfg.Bucket,
		storageClass: cfg.StorageClass,
		root:         root,
		partSize:     s3PartSize,
		copyMax:      s3CopyMax,
		copyPartSize: s3CopyPartSize,
		waits:        defaultRetryWaits,
	}, nil
}

// key returns the key of a name.
func (s *S3) key(name string) (string, error) {
	if err := CheckName(name); err != nil {
		return "", err
	}
	key := s.root + name
	if len(key) > s3MaxKeyLength {
		return "", fmt.Errorf("%w: the key of %q has %d bytes, and S3 allows %d", ErrNameTooLong, name, len(key), s3MaxKeyLength)
	}

	return key, nil
}

// do sends a request and sends it again after a failure that can pass.
func (s *S3) do(ctx context.Context, fn func() error) error {
	return retry(ctx, s.waits, s3Temporary, fn)
}

// s3Temporary reports whether a later request can succeed after the error.
func s3Temporary(err error) bool {
	var resp minio.ErrorResponse
	if errors.As(err, &resp) && resp.StatusCode != 0 {
		switch resp.StatusCode {
		case http.StatusInternalServerError, http.StatusBadGateway, http.StatusServiceUnavailable,
			http.StatusGatewayTimeout, http.StatusTooManyRequests, http.StatusRequestTimeout:
			return true
		}

		return resp.Code == "RequestTimeout" || resp.Code == "SlowDown"
	}
	// The server gave no answer. A certificate that the host does not trust
	// stays wrong.
	var certErr *tls.CertificateVerificationError
	if errors.As(err, &certErr) {
		return false
	}
	var urlErr *url.Error
	var netErr net.Error

	return errors.As(err, &urlErr) || errors.As(err, &netErr) ||
		errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF)
}

// wrap adds the operation and the name to an error and maps the answers of
// the server to the errors of this package.
func wrap(op, name string, err error) error {
	if err == nil {
		return nil
	}
	switch minio.ToErrorResponse(err).Code {
	case "NoSuchKey":
		return fmt.Errorf("%s %q: %w (%w)", op, name, ErrNotExist, err)
	case "KeyTooLongError":
		return fmt.Errorf("%s %q: %w (%w)", op, name, ErrNameTooLong, err)
	}

	return fmt.Errorf("%s %q: %w", op, name, err)
}

// formatS3MTime writes a time as seconds with a decimal fraction.
func formatS3MTime(t time.Time) string {
	sec, nsec := t.Unix(), int64(t.Nanosecond())
	sign := ""
	if sec < 0 {
		// The time is sec + nsec/1e9, which is negative.
		sign = "-"
		sec = -sec
		if nsec > 0 {
			sec--
			nsec = 1e9 - nsec
		}
	}
	out := sign + strconv.FormatInt(sec, 10)
	if frac := strings.TrimRight(fmt.Sprintf("%09d", nsec), "0"); frac != "" {
		out += "." + frac
	}

	return out
}

// parseS3MTime reads a time that formatS3MTime wrote. It returns the zero
// time when the text is not such a time.
func parseS3MTime(text string) time.Time {
	rest, negative := strings.CutPrefix(text, "-")
	whole, frac, hasFrac := strings.Cut(rest, ".")
	if !onlyDigits(whole) || (hasFrac && !onlyDigits(frac)) {
		return time.Time{}
	}
	sec, err := strconv.ParseInt(whole, 10, 64)
	if err != nil {
		return time.Time{}
	}
	var nsec int64
	if hasFrac {
		if len(frac) > 9 {
			frac = frac[:9]
		}
		digits, err := strconv.ParseInt(frac, 10, 64)
		if err != nil {
			return time.Time{}
		}
		nsec = digits
		for range 9 - len(frac) {
			nsec *= 10
		}
	}
	if negative {
		sec = -sec
		if nsec > 0 {
			sec--
			nsec = 1e9 - nsec
		}
	}

	return time.Unix(sec, nsec)
}

// onlyDigits reports whether text has one or more digits and nothing else.
func onlyDigits(text string) bool {
	for _, c := range []byte(text) {
		if c < '0' || c > '9' {
			return false
		}
	}

	return text != ""
}

func (s *S3) putOptions(mtime time.Time) minio.PutObjectOptions {
	opts := minio.PutObjectOptions{
		ContentType:  "application/octet-stream",
		StorageClass: s.storageClass,
	}
	if !mtime.IsZero() {
		opts.UserMetadata = map[string]string{s3MTimeKey: formatS3MTime(mtime)}
	}

	return opts
}

// partSizeFor returns the size of the parts for content of the expected
// size. The parts grow when the default size needs more parts than S3
// allows.
func (s *S3) partSizeFor(size int64) int64 {
	const unit = 1 << 20
	need := (size/s3MaxParts/unit + 1) * unit

	return max(s.partSize, need)
}

// buffer returns memory for the parts of one Put. readPart makes the memory
// larger when the content needs more.
func (s *S3) buffer() []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	if buf := s.spare; buf != nil {
		s.spare = nil

		return buf
	}

	return make([]byte, min(s3FirstBuffer, s.partSize))
}

// release keeps the memory of a Put for the next Put. S3 keeps one buffer,
// and no buffer that is larger than a part of the default size.
func (s *S3) release(buf []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(buf) > len(s.spare) && int64(len(buf)) <= s.partSize {
		s.spare = buf
	}
}

// readPart reads one part of at most limit bytes from r into buf, and makes
// buf larger when the part needs more memory. It reports whether the part is
// full, which means that r can have more content. first is a byte that an
// earlier call read after its part.
func readPart(r io.Reader, buf *[]byte, limit int, first *byte) (n int, full bool, err error) {
	if first != nil {
		(*buf)[0] = *first
		n = 1
	}
	for {
		got, err := io.ReadFull(r, (*buf)[n:])
		n += got
		switch {
		case errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF):
			return n, false, nil
		case err != nil:
			return n, false, err
		}
		if len(*buf) >= limit {
			return n, true, nil
		}
		grown := make([]byte, min(limit, 4*len(*buf)))
		copy(grown, *buf)
		*buf = grown
	}
}

// readByte reads one byte from r. It reports whether r had a byte.
func readByte(r io.Reader) (b byte, ok bool, err error) {
	var one [1]byte
	n, err := io.ReadFull(r, one[:])
	if err != nil && !errors.Is(err, io.EOF) {
		return 0, false, err
	}

	return one[0], n == 1, nil
}

// Put implements Destination.
// Put sends content that fits in one part with one request. Put sends larger
// content as a multipart upload, which the server stores under the name only
// when Put completes it.
func (s *S3) Put(ctx context.Context, name string, r io.Reader, opts PutOptions) error {
	key, err := s.key(name)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	buf := s.buffer()
	defer func() { s.release(buf) }()
	src := &contextReader{ctx: ctx, r: r}

	n, full, err := readPart(src, &buf, int(s.partSizeFor(opts.Size)), nil)
	if err != nil {
		return fmt.Errorf("put %q: %w", name, err)
	}
	var next byte
	more := false
	if full {
		// The part is full. The content is larger when r has one more byte.
		if next, more, err = readByte(src); err != nil {
			return fmt.Errorf("put %q: %w", name, err)
		}
	}
	if !more {
		return wrap("put", name, s.putObject(ctx, key, buf[:n], s.putOptions(opts.MTime)))
	}

	return wrap("put", name, s.putParts(ctx, key, src, buf, next, s.putOptions(opts.MTime)))
}

func (s *S3) putObject(ctx context.Context, key string, data []byte, opts minio.PutObjectOptions) error {
	sum := md5.Sum(data) //nolint:gosec // S3 checks the content of a request with MD5.
	digest := base64.StdEncoding.EncodeToString(sum[:])

	return s.do(ctx, func() error {
		_, err := s.core.PutObject(ctx, s.bucket, key, bytes.NewReader(data), int64(len(data)), digest, "", opts)

		return err
	})
}

// putParts sends content that is larger than one part. buf has the first
// part and the size of a part, and next is the byte after the first part.
func (s *S3) putParts(ctx context.Context, key string, src io.Reader, buf []byte, next byte, opts minio.PutObjectOptions) (err error) {
	var uploadID string
	err = s.do(ctx, func() error {
		var err error
		uploadID, err = s.core.NewMultipartUpload(ctx, s.bucket, key, opts)

		return err
	})
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			s.abort(ctx, key, uploadID)
		}
	}()

	var parts []minio.CompletePart
	n, more := len(buf), true
	for {
		if len(parts) == s3MaxParts {
			return fmt.Errorf("the content has more than %d parts of %d bytes", s3MaxParts, len(buf))
		}
		part, err := s.putPart(ctx, key, uploadID, len(parts)+1, buf[:n])
		if err != nil {
			return err
		}
		parts = append(parts, part)
		if !more {
			break
		}
		var full bool
		n, full, err = readPart(src, &buf, len(buf), &next)
		if err != nil {
			return err
		}
		more = false
		if full {
			if next, more, err = readByte(src); err != nil {
				return err
			}
		}
	}

	return s.do(ctx, func() error {
		_, err := s.core.CompleteMultipartUpload(ctx, s.bucket, key, uploadID, parts, minio.PutObjectOptions{})

		return err
	})
}

func (s *S3) putPart(ctx context.Context, key, uploadID string, number int, data []byte) (minio.CompletePart, error) {
	sum := md5.Sum(data) //nolint:gosec // S3 checks the content of a request with MD5.
	digest := base64.StdEncoding.EncodeToString(sum[:])
	var part minio.ObjectPart
	err := s.do(ctx, func() error {
		var err error
		part, err = s.core.PutObjectPart(ctx, s.bucket, key, uploadID, number, bytes.NewReader(data), int64(len(data)),
			minio.PutObjectPartOptions{Md5Base64: digest})

		return err
	})

	return minio.CompletePart{PartNumber: number, ETag: part.ETag}, err
}

// abort cancels a multipart upload, so that the server does not keep its
// parts. The context of the caller can be done, so abort uses its own time
// limit.
func (s *S3) abort(ctx context.Context, key, uploadID string) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), s3AbortTimeout)
	defer cancel()
	_ = s.core.AbortMultipartUpload(ctx, s.bucket, key, uploadID)
}

// Get implements Destination.
func (s *S3) Get(ctx context.Context, name string) (io.ReadCloser, error) {
	key, err := s.key(name)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var body io.ReadCloser
	err = s.do(ctx, func() error {
		var err error
		body, _, _, err = s.core.GetObject(ctx, s.bucket, key, minio.GetObjectOptions{})

		return err
	})
	if err != nil {
		return nil, wrap("get", name, err)
	}

	return body, nil
}

// List implements Destination.
// S3 returns the keys in the byte order.
func (s *S3) List(ctx context.Context, dir string) iter.Seq2[Object, error] {
	return func(yield func(Object, error) bool) {
		prefix := s.root
		if dir != "" {
			if err := CheckName(dir); err != nil {
				yield(Object{}, err)

				return
			}
			prefix += dir + "/"
		}
		if err := ctx.Err(); err != nil {
			yield(Object{}, err)

			return
		}
		// A list that fails continues after the last key that it returned.
		last := ""
		stopped := false
		err := s.do(ctx, func() error {
			var err error
			last, stopped, err = s.listAfter(ctx, prefix, last, yield)

			return err
		})
		if err != nil && !stopped {
			yield(Object{}, fmt.Errorf("list %q: %w", dir, err))
		}
	}
}

// listAfter yields the files with the prefix whose keys come after the key
// after. It returns the last key that it yielded and whether the caller
// stopped the list.
func (s *S3) listAfter(ctx context.Context, prefix, after string, yield func(Object, error) bool) (last string, stopped bool, err error) {
	// The context ends the requests of the list when the caller stops early.
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	last = after
	opts := minio.ListObjectsOptions{Prefix: prefix, Recursive: true, StartAfter: after}
	for info := range s.core.ListObjectsIter(ctx, s.bucket, opts) {
		if info.Err != nil {
			return last, false, info.Err
		}
		if info.Key <= last {
			return last, false, fmt.Errorf("the server returned the key %q after the key %q, which is not the byte order", info.Key, last)
		}
		last = info.Key
		name := strings.TrimPrefix(info.Key, s.root)
		if err := CheckName(name); err != nil {
			return last, false, fmt.Errorf("the destination has a file that zuke did not put: %w", err)
		}
		if !yield(Object{Name: name, Size: info.Size, Stored: info.LastModified}, nil) {
			return last, true, nil
		}
	}

	return last, false, nil
}

// ListMTime implements MTimeReader.
// ListMTime sends the requests for the times while the caller handles the
// files before them, and returns the files in the order of List.
func (s *S3) ListMTime(ctx context.Context, dir string, since time.Time) iter.Seq2[Object, error] {
	return func(yield func(Object, error) bool) {
		ctx, cancel := context.WithCancel(ctx)
		type result struct {
			obj  Object
			err  error
			done chan struct{}
		}
		ready := make(chan struct{})
		close(ready)
		results := make(chan *result, 4*s3StatWorkers)
		workers := make(chan struct{}, s3StatWorkers)
		var wg sync.WaitGroup
		defer func() {
			cancel()
			wg.Wait()
		}()

		wg.Go(func() {
			defer close(results)
			for obj, err := range s.List(ctx, dir) {
				res := &result{obj: obj, err: err, done: ready}
				if err == nil && !obj.Stored.Before(since) {
					select {
					case workers <- struct{}{}:
					case <-ctx.Done():
						return
					}
					res.done = make(chan struct{})
					wg.Go(func() {
						defer func() {
							<-workers
							close(res.done)
						}()
						res.obj.MTime, res.err = s.statMTime(ctx, res.obj.Name)
					})
				}
				select {
				case results <- res:
				case <-ctx.Done():
					return
				}
			}
		})
		for res := range results {
			<-res.done
			if !yield(res.obj, res.err) || res.err != nil {
				return
			}
		}
		// The list must not look complete when the context ended it.
		if err := ctx.Err(); err != nil {
			yield(Object{}, err)
		}
	}
}

// statMTime reads the time that Put stored with a file.
func (s *S3) statMTime(ctx context.Context, name string) (time.Time, error) {
	var info minio.ObjectInfo
	err := s.do(ctx, func() error {
		var err error
		info, err = s.core.StatObject(ctx, s.bucket, s.root+name, minio.StatObjectOptions{})

		return err
	})
	if err != nil {
		return time.Time{}, wrap("read the time of", name, err)
	}

	return parseS3MTime(info.UserMetadata[s3MTimeKey]), nil
}

// stat reads the attributes of a file.
func (s *S3) stat(ctx context.Context, key string) (minio.ObjectInfo, error) {
	var info minio.ObjectInfo
	err := s.do(ctx, func() error {
		var err error
		info, err = s.core.StatObject(ctx, s.bucket, key, minio.StatObjectOptions{})

		return err
	})

	return info, err
}

// Copy implements Destination.
func (s *S3) Copy(ctx context.Context, src, dst string) error {
	from, to, err := s.keys(ctx, src, dst)
	if err != nil {
		return err
	}
	if from == to {
		// S3 refuses a copy of an object to itself.
		_, err := s.stat(ctx, from)

		return wrap("copy", src, err)
	}

	return wrap("copy", src, s.copy(ctx, from, to))
}

func (s *S3) keys(ctx context.Context, src, dst string) (from, to string, err error) {
	if from, err = s.key(src); err != nil {
		return "", "", err
	}
	if to, err = s.key(dst); err != nil {
		return "", "", err
	}

	return from, to, ctx.Err()
}

func (s *S3) copy(ctx context.Context, from, to string) error {
	var headers map[string]string
	if s.storageClass != "" {
		headers = map[string]string{"x-amz-storage-class": s.storageClass}
	}
	err := s.do(ctx, func() error {
		// Without metadata in the request, the server copies the metadata of
		// the source, which has the time from Put.
		_, err := s.core.CopyObject(ctx, s.bucket, from, s.bucket, to, headers, minio.CopySrcOptions{}, minio.PutObjectOptions{})

		return err
	})
	if err == nil || !s3BadRequest(err) {
		return err
	}
	// S3 refuses to copy a large object with one request. The answer for
	// that differs between servers, so the size of the object decides.
	info, statErr := s.stat(ctx, from)
	if statErr != nil || info.Size <= s.copyMax {
		return err
	}

	return s.copyParts(ctx, from, to, info)
}

// s3BadRequest reports whether the server refused the request itself.
func s3BadRequest(err error) bool {
	resp := minio.ToErrorResponse(err)

	return resp.StatusCode == http.StatusBadRequest && resp.Code != "KeyTooLongError"
}

// copyParts copies a large object at the server as a multipart upload.
func (s *S3) copyParts(ctx context.Context, from, to string, info minio.ObjectInfo) (err error) {
	opts := minio.PutObjectOptions{
		ContentType:  info.ContentType,
		StorageClass: s.storageClass,
		UserMetadata: map[string]string{},
	}
	for k, v := range info.UserMetadata {
		opts.UserMetadata[k] = v
	}
	var uploadID string
	err = s.do(ctx, func() error {
		var err error
		uploadID, err = s.core.NewMultipartUpload(ctx, s.bucket, to, opts)

		return err
	})
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			s.abort(ctx, to, uploadID)
		}
	}()

	// The copy fails when another content replaces the source between two
	// parts.
	match := map[string]string{"x-amz-copy-source-if-match": `"` + info.ETag + `"`}
	var parts []minio.CompletePart
	for offset := int64(0); offset < info.Size; offset += s.copyPartSize {
		length := min(s.copyPartSize, info.Size-offset)
		number := len(parts) + 1
		var part minio.CompletePart
		err := s.do(ctx, func() error {
			var err error
			part, err = s.core.CopyObjectPart(ctx, s.bucket, from, s.bucket, to, uploadID, number, offset, length, match)

			return err
		})
		if err != nil {
			return err
		}
		parts = append(parts, part)
	}

	return s.do(ctx, func() error {
		_, err := s.core.CompleteMultipartUpload(ctx, s.bucket, to, uploadID, parts, minio.PutObjectOptions{})

		return err
	})
}

// Move implements Destination.
// S3 cannot change the key of an object, so Move copies the object and then
// deletes the source.
func (s *S3) Move(ctx context.Context, src, dst string) error {
	from, to, err := s.keys(ctx, src, dst)
	if err != nil {
		return err
	}
	if from == to {
		_, err := s.stat(ctx, from)

		return wrap("move", src, err)
	}
	if err := s.copy(ctx, from, to); err != nil {
		return wrap("move", src, err)
	}

	return wrap("move", src, s.remove(ctx, from))
}

// Remove implements Destination.
func (s *S3) Remove(ctx context.Context, name string) error {
	key, err := s.key(name)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}

	return wrap("remove", name, s.remove(ctx, key))
}

func (s *S3) remove(ctx context.Context, key string) error {
	return s.do(ctx, func() error {
		// S3 answers a request to delete a key that does not exist with
		// success.
		return s.core.RemoveObject(ctx, s.bucket, key, minio.RemoveObjectOptions{})
	})
}

// RemoveTemp implements TempRemover.
// RemoveTemp cancels the multipart uploads that a stopped call left, because
// the server keeps their parts. RemoveTemp does nothing when the server does
// not let the caller list the uploads.
func (s *S3) RemoveTemp(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	keyMarker, idMarker := "", ""
	for {
		var res minio.ListMultipartUploadsResult
		err := s.do(ctx, func() error {
			var err error
			res, err = s.core.ListMultipartUploads(ctx, s.bucket, s.root, keyMarker, idMarker, "", 1000)

			return err
		})
		if err != nil {
			switch minio.ToErrorResponse(err).StatusCode {
			case http.StatusForbidden, http.StatusNotImplemented, http.StatusMethodNotAllowed:
				return nil
			}

			return fmt.Errorf("list the uploads that a stopped run left: %w", err)
		}
		for _, upload := range res.Uploads {
			err := s.do(ctx, func() error {
				return s.core.AbortMultipartUpload(ctx, s.bucket, upload.Key, upload.UploadID)
			})
			if err != nil && minio.ToErrorResponse(err).Code != "NoSuchUpload" {
				return fmt.Errorf("cancel an upload that a stopped run left: %w", err)
			}
		}
		if !res.IsTruncated {
			return nil
		}
		keyMarker, idMarker = res.NextKeyMarker, res.NextUploadIDMarker
	}
}
