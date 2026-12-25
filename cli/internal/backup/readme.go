package backup

import (
	_ "embed"
	"fmt"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// readmeBody is the part of README.txt that is the same for every policy.
//
//go:embed readme_body.txt
var readmeBody string

// renderReadme returns the content of README.txt.
// A person who has only the destination reads the file to learn which
// service the data belongs to and how to restore the data without zuke.
func renderReadme(opts *Options) []byte {
	var b strings.Builder
	b.WriteString(`ZUKE BACKUP

This directory is a backup of one service. A tool with the name "zuke"
wrote this directory. You can restore the files without zuke. This file
explains the procedure.

`)
	fmt.Fprintf(&b, "  Service:     %s\n", printable(opts.Service.Label))
	fmt.Fprintf(&b, "  Service ID:  %s\n", printable(opts.Service.ID))
	fmt.Fprintf(&b, "  Policy:      %s\n", opts.Policy.Name)
	for i, s := range opts.Policy.Sources {
		label := "             "
		if i == 0 {
			label = "  Sources:   "
		}
		fmt.Fprintf(&b, "%s  %s  <-  %s\n", label, s.Name, printable(s.Path))
	}
	fmt.Fprintf(&b, "\nzuke %s wrote this file. zuke writes this file in each run.\n", printable(opts.Version))
	b.WriteString("Source code of zuke: https://github.com/dbcls/backup-system\n")
	b.WriteString(readmeBody)

	return []byte(b.String())
}

// printable returns s when s can be a part of a line of text, and a quoted
// form of s when s has a control character or a byte that is not valid
// UTF-8.
func printable(s string) string {
	if !utf8.ValidString(s) {
		return strconv.QuoteToASCII(s)
	}
	for _, r := range s {
		if !unicode.IsPrint(r) {
			return strconv.Quote(s)
		}
	}

	return s
}
