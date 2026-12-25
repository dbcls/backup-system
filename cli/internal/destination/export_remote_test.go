package destination

import (
	"context"
	"time"
)

// NewRemoteSubsystem returns a destination that uses another SFTP subsystem
// of the host.
var NewRemoteSubsystem = newRemoteSubsystem

// NewRemoteCommand returns a destination that speaks SFTP with the command.
func NewRemoteCommand(ctx context.Context, command []string, place, sub string) (*Remote, error) {
	return newRemote(ctx, command, place, sub)
}

// SetRetryWaits sets the waits between the attempts after a lost connection.
func (r *Remote) SetRetryWaits(waits []time.Duration) { r.waits = waits }

// KillSSH kills the current ssh process. KillSSH does not tell the
// destination.
func (r *Remote) KillSSH() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.conn != nil {
		_ = r.conn.cmd.Process.Kill()
	}
}

// PID returns the process ID of ssh, or 0 when there is no session.
func (r *Remote) PID() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.conn == nil {
		return 0
	}

	return r.conn.cmd.Process.Pid
}
