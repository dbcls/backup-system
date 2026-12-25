package lockfile_test

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/dbcls/backup-system/cli/internal/lockfile"
)

func TestAcquire_HeldLock_ReturnsErrLockedUntilRelease(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "daily.lock")
	first, err := lockfile.Acquire(path)
	if err != nil {
		t.Fatalf("Acquire returned an error: %v", err)
	}
	info, err := os.Lstat(path)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("the lock file has the mode %v (error %v), want 0600", info.Mode().Perm(), err)
	}
	if _, err := lockfile.Acquire(path); !errors.Is(err, lockfile.ErrLocked) {
		t.Fatalf("the second Acquire returned %v, want ErrLocked", err)
	}
	if err := first.Release(); err != nil {
		t.Fatalf("Release returned an error: %v", err)
	}
	// The file stays, and the next process can lock it.
	if _, err := os.Lstat(path); err != nil {
		t.Errorf("Release removed the lock file: %v", err)
	}
	second, err := lockfile.Acquire(path)
	if err != nil {
		t.Fatalf("Acquire after Release returned an error: %v", err)
	}
	if err := second.Release(); err != nil {
		t.Fatal(err)
	}
}

func TestAcquire_TwoFiles_LockSeparately(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	a, err := lockfile.Acquire(filepath.Join(dir, "daily.lock"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Release() }()
	b, err := lockfile.Acquire(filepath.Join(dir, "weekly.lock"))
	if err != nil {
		t.Fatalf("Acquire of another file returned an error: %v", err)
	}
	_ = b.Release()
}

func TestAcquire_MissingDirectory_ReturnsError(t *testing.T) {
	t.Parallel()
	_, err := lockfile.Acquire(filepath.Join(t.TempDir(), "missing", "daily.lock"))
	if err == nil || errors.Is(err, lockfile.ErrLocked) {
		t.Fatalf("Acquire returned %v, want an error that is not ErrLocked", err)
	}
}
