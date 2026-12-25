package hook_test

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/dbcls/backup-system/cli/internal/config"
	"github.com/dbcls/backup-system/cli/internal/hook"
)

func sh(script string) config.Command {
	return config.Command{Command: []string{"/bin/sh", "-c", script}, Timeout: time.Minute}
}

func TestRun_Commands_RunInOrderWithOutput(t *testing.T) {
	t.Parallel()
	var stdout, stderr bytes.Buffer
	err := hook.Run(context.Background(), []config.Command{sh("echo first"), sh("echo second; echo warning >&2")}, &stdout, &stderr)
	if err != nil {
		t.Fatalf("Run returned an error: %v", err)
	}
	if stdout.String() != "first\nsecond\n" || stderr.String() != "warning\n" {
		t.Errorf("stdout = %q, stderr = %q", stdout.String(), stderr.String())
	}
}

func TestRun_FailingCommand_StopsAndNamesTheCommand(t *testing.T) {
	t.Parallel()
	marker := filepath.Join(t.TempDir(), "ran")
	var out bytes.Buffer
	err := hook.Run(context.Background(), []config.Command{sh("exit 3"), sh("touch " + marker)}, &out, &out)
	if err == nil || !strings.Contains(err.Error(), "exit 3") || !strings.Contains(err.Error(), "exit status 3") {
		t.Fatalf("Run returned %v, want an error with the command and its status", err)
	}
	if _, statErr := os.Lstat(marker); statErr == nil {
		t.Error("Run ran the command after the failed command")
	}
	err = hook.Run(context.Background(), []config.Command{{Command: []string{"/no/such/program"}, Timeout: time.Minute}}, &out, &out)
	if err == nil {
		t.Fatal("Run returned no error for a program that does not exist")
	}
}

func TestRun_CwdAndEnv_ApplyToTheCommand(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	var stdout, stderr bytes.Buffer
	c := sh(`pwd; echo "$ZUKE_TEST_A $ZUKE_TEST_B"; test -n "$PATH"`)
	c.Cwd = dir
	c.Env = map[string]string{"ZUKE_TEST_A": "a b", "ZUKE_TEST_B": "="}
	if err := hook.Run(context.Background(), []config.Command{c}, &stdout, &stderr); err != nil {
		t.Fatalf("Run returned an error: %v (stderr %q)", err, stderr.String())
	}
	resolved, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatal(err)
	}
	if want := resolved + "\na b =\n"; stdout.String() != want {
		t.Errorf("stdout = %q, want %q", stdout.String(), want)
	}
}

func TestRun_Timeout_EndsTheCommandAndItsChildren(t *testing.T) {
	t.Parallel()
	var out bytes.Buffer
	c := sh("sleep 60 & sleep 60")
	c.Timeout = 200 * time.Millisecond
	start := time.Now()
	err := hook.Run(context.Background(), []config.Command{c}, &out, &out)
	if err == nil || !strings.Contains(err.Error(), "did not end in") {
		t.Fatalf("Run returned %v, want an error about the timeout", err)
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Errorf("Run returned after %v, want a return soon after the timeout", elapsed)
	}
}

func TestRun_NoCommands_ReturnsNoError(t *testing.T) {
	t.Parallel()
	if err := hook.Run(context.Background(), nil, nil, nil); err != nil {
		t.Fatalf("Run returned an error: %v", err)
	}
}
