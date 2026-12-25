// Command zuke is the entry point of the backup CLI.
package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"runtime"
	"time"
)

const usage = `zuke: backup CLI.

Usage: zuke <subcommand> [arguments]

Subcommands:
  scan       measure the directories under a directory for the Zuke server
  run        copy the directories of a policy to the destination
  snapshots  list the snapshots of a policy
  restore    restore the files of a snapshot to a directory
  verify     compare the destination with the newest snapshot
  version    print version, commit, and build date

Arguments of run, snapshots, restore, and verify:
  --config <path>    configuration file
                     (default: $ZUKE_CONFIG, then ./zuke.json)
  --policy <name>    policy of the configuration file

Arguments of scan:
  <directory>        directory to measure
  --depth <n>        send the directories of n levels only (default: all)
  --config <path>    configuration file that has the address and the token
                     of the Zuke server (default: $ZUKE_CONFIG, then
                     ./zuke.json)
  --server <url> --token <token>
                     address and token of the Zuke server, in place of a
                     configuration file
  --output <file>    write the result to a file and send nothing

Arguments of run:
  --dry-run          list the changes and keep the destination

Arguments of restore:
  --to <directory>   empty or new directory that receives the files
  --snapshot <time>  time of the snapshot (default: the newest)
  <path>...          paths of the snapshot to restore (default: all)

Arguments of verify:
  --sample <percent>  share of the files to read and compare

Exit status: 0 for success, 1 for failure, 2 for partial failure.
`

// The exit statuses of zuke.
const (
	exitOK      = 0
	exitFailure = 1
	exitPartial = 2
)

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	a := &app{stdout: stdout, stderr: stderr, getenv: os.Getenv, now: time.Now}

	return a.run(args)
}

// app has the connections of zuke to the process around it.
type app struct {
	stdout io.Writer
	stderr io.Writer
	getenv func(string) string
	now    func() time.Time
	// wait waits between two attempts to reach the Zuke server. A nil wait
	// means the clock of the host.
	wait func(ctx context.Context, d time.Duration) error
}

func (a *app) run(args []string) int {
	if len(args) < 1 {
		fmt.Fprint(a.stderr, usage)

		return exitFailure
	}
	sub := args[0]
	subArgs := args[1:]
	switch sub {
	case "-h", "--help", "help":
		fmt.Fprint(a.stdout, usage)

		return exitOK
	case "version":
		return writeVersion(a.stdout, a.stderr, subArgs, runtime.Version())
	case "scan":
		return a.scan(subArgs)
	case "run":
		return a.command(sub, subArgs, a.runPolicy)
	case "snapshots":
		return a.command(sub, subArgs, a.snapshots)
	case "restore":
		return a.command(sub, subArgs, a.restore)
	case "verify":
		return a.command(sub, subArgs, a.verify)
	default:
		fmt.Fprintf(a.stderr, "zuke: unknown subcommand %q\n\n", sub)
		fmt.Fprint(a.stderr, usage)

		return exitFailure
	}
}
