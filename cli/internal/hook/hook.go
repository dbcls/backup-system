// Package hook runs the commands that a policy has before the copy.
package hook

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/dbcls/backup-system/cli/internal/config"
)

// killDelay is the time between the signal that asks a command to end and
// the signal that ends it.
const killDelay = 10 * time.Second

// Run runs the commands in order and stops at the first command that fails.
// The commands write to stdout and stderr.
func Run(ctx context.Context, commands []config.Command, stdout, stderr io.Writer) error {
	for i := range commands {
		if err := runOne(ctx, &commands[i], stdout, stderr); err != nil {
			return fmt.Errorf("the command %q: %w", strings.Join(commands[i].Command, " "), err)
		}
	}

	return nil
}

func runOne(ctx context.Context, c *config.Command, stdout, stderr io.Writer) error {
	ctx, cancel := context.WithTimeout(ctx, c.Timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, c.Command[0], c.Command[1:]...) //nolint:gosec // The configuration file names the command.
	cmd.Dir = c.Cwd
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	if len(c.Env) > 0 {
		cmd.Env = os.Environ()
		names := make([]string, 0, len(c.Env))
		for name := range c.Env {
			names = append(names, name)
		}
		sort.Strings(names)
		for _, name := range names {
			cmd.Env = append(cmd.Env, name+"="+c.Env[name])
		}
	}
	// The command gets a process group of its own, so that the signal also
	// reaches the processes that the command started.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
	}
	cmd.WaitDelay = killDelay
	err := cmd.Run()
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return fmt.Errorf("did not end in %s", c.Timeout)
	}

	return err
}
