package destinationtest

import (
	"context"
	"crypto/rand"
	"net/url"
	"os"
	"os/exec"
	"path"
	"sync"
	"testing"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
	"github.com/pkg/sftp"

	"github.com/dbcls/backup-system/cli/internal/destination"
)

// The environment variables that name the servers of the development
// environment.
const (
	envS3Endpoint    = "ZUKE_TEST_S3_ENDPOINT"
	envS3Bucket      = "ZUKE_TEST_S3_BUCKET"
	envS3Credentials = "ZUKE_TEST_S3_CREDENTIALS_FILE"
	envRemoteHost    = "ZUKE_TEST_REMOTE_HOST"
	envRemotePath    = "ZUKE_TEST_REMOTE_PATH"
)

var (
	bucketOnce sync.Once
	errBucket  error

	helperOnce sync.Once
	helper     *sftp.Client
	errHelper  error
)

// S3Config returns the configuration of the S3 server for tests, with a
// place that no other test uses. It skips the test when the environment does
// not name a server.
func S3Config(t *testing.T) destination.S3Config {
	t.Helper()
	cfg := destination.S3Config{
		Endpoint:        os.Getenv(envS3Endpoint),
		Bucket:          os.Getenv(envS3Bucket),
		CredentialsFile: os.Getenv(envS3Credentials),
		Place:           "test/" + rand.Text(),
	}
	if cfg.Endpoint == "" || cfg.Bucket == "" || cfg.CredentialsFile == "" {
		t.Skipf("the test needs an S3 server: set %s, %s, and %s", envS3Endpoint, envS3Bucket, envS3Credentials)
	}
	bucketOnce.Do(func() { errBucket = makeBucket(cfg) })
	if errBucket != nil {
		t.Fatalf("creating the bucket for tests returned an error: %v", errBucket)
	}

	return cfg
}

// makeBucket creates the bucket for tests. zuke itself never creates a
// bucket.
func makeBucket(cfg destination.S3Config) error {
	u, err := url.Parse(cfg.Endpoint)
	if err != nil {
		return err
	}
	client, err := minio.New(u.Host, &minio.Options{
		Creds:  credentials.NewFileAWSCredentials(cfg.CredentialsFile, "default"),
		Secure: u.Scheme == "https",
	})
	if err != nil {
		return err
	}
	ctx := context.Background()
	exists, err := client.BucketExists(ctx, cfg.Bucket)
	if err != nil || exists {
		return err
	}
	err = client.MakeBucket(ctx, cfg.Bucket, minio.MakeBucketOptions{})
	if minio.ToErrorResponse(err).Code == "BucketAlreadyOwnedByYou" || minio.ToErrorResponse(err).Code == "BucketAlreadyExists" {
		// Another test process created the bucket at the same time.
		return nil
	}

	return err
}

// NewS3 returns an S3 destination that has no files. The test deletes the
// files of the destination at its end.
func NewS3(t *testing.T) *destination.S3 {
	t.Helper()
	d, err := destination.NewS3(S3Config(t), PolicyName)
	if err != nil {
		t.Fatalf("NewS3 returned an error: %v", err)
	}
	t.Cleanup(func() { empty(t, d) })

	return d
}

// RemotePlace creates a new directory on the SSH server for tests, and
// returns the host and the directory. The test deletes the directory at its
// end. RemotePlace skips the test when the environment does not name a server.
func RemotePlace(t *testing.T) (host, place string) {
	t.Helper()
	host, base := os.Getenv(envRemoteHost), os.Getenv(envRemotePath)
	if host == "" || base == "" {
		t.Skipf("the test needs an SSH server: set %s and %s", envRemoteHost, envRemotePath)
	}
	// All tests share one connection, because a connection needs much time.
	helperOnce.Do(func() { helper, errHelper = startSFTP(host) })
	if errHelper != nil {
		t.Fatalf("connecting to the SSH server returned an error: %v", errHelper)
	}
	place = path.Join(base, "test-"+rand.Text())
	if err := helper.Mkdir(place); err != nil {
		t.Fatalf("creating the directory %q returned an error: %v", place, err)
	}
	t.Cleanup(func() {
		if err := helper.RemoveAll(place); err != nil {
			t.Errorf("removing the directory %q returned an error: %v", place, err)
		}
	})

	return host, place
}

// startSFTP starts an SFTP session that ends when the test process ends.
func startSFTP(host string) (*sftp.Client, error) {
	cmd := exec.CommandContext(context.Background(), "ssh", "-oBatchMode=yes", "-s", "--", host, "sftp")
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}

	return sftp.NewClientPipe(stdout, stdin)
}

// NewRemote returns a destination on the SSH server for tests that has no
// files. It skips the test when the environment does not name a server.
func NewRemote(t *testing.T) *destination.Remote {
	t.Helper()
	host, place := RemotePlace(t)
	d, err := destination.NewRemote(context.Background(), host, place, PolicyName)
	if err != nil {
		t.Fatalf("NewRemote returned an error: %v", err)
	}
	// The cleanup functions run in the reverse order: Close runs before the
	// removal of the directory.
	t.Cleanup(func() {
		if err := d.Close(); err != nil {
			t.Errorf("Close returned an error: %v", err)
		}
	})

	return d
}

// empty deletes the files of a destination.
func empty(t *testing.T, d destination.Destination) {
	t.Helper()
	ctx := context.Background()
	if tr, ok := d.(destination.TempRemover); ok {
		if err := tr.RemoveTemp(ctx); err != nil {
			t.Errorf("removing the content that the test left returned an error: %v", err)
		}
	}
	var names []string
	for obj, err := range d.List(ctx, "") {
		if err != nil {
			t.Errorf("listing the files that the test left returned an error: %v", err)

			return
		}
		names = append(names, obj.Name)
	}
	for _, name := range names {
		if err := d.Remove(ctx, name); err != nil {
			t.Errorf("removing %q returned an error: %v", name, err)
		}
	}
}
