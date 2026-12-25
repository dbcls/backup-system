package destination

import (
	"context"
	"time"

	"github.com/minio/minio-go/v7"
)

// The names below let the tests of the package destination_test reach the
// parts that have no exported name.

var (
	FormatS3MTime = formatS3MTime
	ParseS3MTime  = parseS3MTime
	S3Temporary   = s3Temporary
	Retry         = retry
)

// SetPartSize sets the size of the parts of Put.
func (s *S3) SetPartSize(size int64) { s.partSize = size }

// SetCopyPartSize sets the size of the parts of a copy of a large object.
func (s *S3) SetCopyPartSize(size int64) { s.copyPartSize = size }

// SetRetryWaits sets the waits between the requests after a failure.
func (s *S3) SetRetryWaits(waits []time.Duration) { s.waits = waits }

// CopyParts copies a file as a multipart upload.
func (s *S3) CopyParts(ctx context.Context, src, dst string) error {
	info, err := s.stat(ctx, s.root+src)
	if err != nil {
		return err
	}

	return s.copyParts(ctx, s.root+src, s.root+dst, info)
}

// StartUpload starts a multipart upload and leaves it, as a stopped Put
// does.
func (s *S3) StartUpload(ctx context.Context, name string) error {
	_, err := s.core.NewMultipartUpload(ctx, s.bucket, s.root+name, minio.PutObjectOptions{})

	return err
}

// Uploads returns the number of multipart uploads that are not complete.
func (s *S3) Uploads(ctx context.Context) (int, error) {
	res, err := s.core.ListMultipartUploads(ctx, s.bucket, s.root, "", "", "", 1000)

	return len(res.Uploads), err
}

// PutWithoutMTime stores a file that has no time from Put.
func (s *S3) PutWithoutMTime(ctx context.Context, name, content string) error {
	return s.putObject(ctx, s.root+name, []byte(content), minio.PutObjectOptions{})
}

// PartSizeFor returns the size of the parts for content of the expected
// size.
func (s *S3) PartSizeFor(size int64) int64 { return s.partSizeFor(size) }
