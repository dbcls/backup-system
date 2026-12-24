// Command zuke is the entry point of the backup CLI.
package main

import (
	"fmt"
	"io"
	"os"
	"runtime"
)

const usage = `zuke: backup CLI.

Usage: zuke <subcommand>

Subcommands:
  version                print version, commit, and build date
`

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	if len(args) < 1 {
		fmt.Fprint(stderr, usage)

		return 1
	}
	sub := args[0]
	subArgs := args[1:]
	switch sub {
	case "-h", "--help", "help":
		fmt.Fprint(stdout, usage)

		return 0
	case "version":
		return writeVersion(stdout, stderr, subArgs, runtime.Version())
	default:
		fmt.Fprintf(stderr, "zuke: unknown subcommand %q\n\n", sub)
		fmt.Fprint(stderr, usage)

		return 1
	}
}
