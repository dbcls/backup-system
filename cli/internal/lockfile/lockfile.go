// Package lockfile makes sure that only one process works on a policy at a
// time.
package lockfile

import (
	"errors"
	"fmt"
	"os"

	"golang.org/x/sys/unix"
)

// ErrLocked means that another process holds the lock.
var ErrLocked = errors.New("another process holds the lock")

// Lock is a held lock.
type Lock struct {
	f *os.File
}

// Acquire locks the file at path and creates the file when it does not
// exist. Acquire does not wait: it returns ErrLocked when another process
// holds the lock. The lock ends when the process ends, so a process that
// stopped never blocks the next one.
func Acquire(path string) (*Lock, error) {
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, fmt.Errorf("open the lock file: %w", err)
	}
	for {
		err = unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB) //nolint:gosec // A file descriptor fits in an int.
		if !errors.Is(err, unix.EINTR) {
			break
		}
	}
	if err != nil {
		_ = f.Close()
		if errors.Is(err, unix.EWOULDBLOCK) {
			return nil, fmt.Errorf("%w: %s", ErrLocked, path)
		}

		return nil, fmt.Errorf("lock %s: %w", path, err)
	}

	return &Lock{f: f}, nil
}

// Release ends the lock. Release keeps the file, because a process that
// waits on a removed file would hold a lock that no other process sees.
func (l *Lock) Release() error {
	return l.f.Close()
}
