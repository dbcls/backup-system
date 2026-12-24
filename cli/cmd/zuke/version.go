package main

import (
	"fmt"
	"io"
)

// Variables, not constants, so that a build can overwrite them with -ldflags -X.
var (
	version = "dev"
	commit  = "none"
	date    = "unknown"
)

func writeVersion(stdout, stderr io.Writer, args []string, goVersion string) int {
	if len(args) > 0 {
		fmt.Fprintln(stderr, "zuke version: no arguments expected")

		return 1
	}
	if _, err := fmt.Fprintln(stdout, formatVersion(version, commit, date, goVersion)); err != nil {
		fmt.Fprintf(stderr, "zuke version: %v\n", err)

		return 1
	}

	return 0
}

func formatVersion(version, commit, date, goVersion string) string {
	return fmt.Sprintf(
		"zuke version=%s, commit=%s, built=%s, go=%s",
		version, commit, date, goVersion,
	)
}
