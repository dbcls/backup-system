// Package storedname converts a file name into the name that zuke uses at a
// destination.
//
// A destination cannot store every byte of a file name.
// An S3 key must be valid UTF-8.
// The sha256sum command cannot verify a name that has a newline or a backslash.
// The conversion replaces each of these bytes with a percent sign and two
// uppercase hexadecimal digits.
// The conversion also replaces the percent sign, so that each stored name has
// exactly one original name.
package storedname

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

const upperHex = "0123456789ABCDEF"

// Encode returns the stored name of name.
//
// Encode replaces these bytes: the percent sign, the backslash, the control
// characters (0x00 to 0x1F and 0x7F), and each byte that is not a part of
// valid UTF-8.
// Encode keeps the slash, so name can be a path.
func Encode(name string) string {
	first := firstEscaped(name)
	if first < 0 {
		return name
	}
	var b strings.Builder
	b.Grow(len(name) + 8)
	b.WriteString(name[:first])
	for i := first; i < len(name); {
		r, size := utf8.DecodeRuneInString(name[i:])
		if isEscaped(r, size) {
			// An escaped rune is always one byte long.
			b.WriteByte('%')
			b.WriteByte(upperHex[name[i]>>4])
			b.WriteByte(upperHex[name[i]&0x0F])
		} else {
			b.WriteString(name[i : i+size])
		}
		i += size
	}

	return b.String()
}

// Decode returns the original name of the stored name s.
//
// Decode returns an error if s is not a result of Encode.
// This keeps the conversion one-to-one: two different stored names never have
// the same original name.
func Decode(s string) (string, error) {
	if !strings.Contains(s, "%") {
		if firstEscaped(s) >= 0 {
			return "", fmt.Errorf("stored name %q has a byte that must be percent-encoded", s)
		}

		return s, nil
	}
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		if s[i] != '%' {
			b.WriteByte(s[i])

			continue
		}
		if i+2 >= len(s) {
			return "", fmt.Errorf("stored name %q has a percent sign without two hexadecimal digits", s)
		}
		hi, okHi := fromUpperHex(s[i+1])
		lo, okLo := fromUpperHex(s[i+2])
		if !okHi || !okLo {
			return "", fmt.Errorf("stored name %q has a percent sign without two uppercase hexadecimal digits", s)
		}
		b.WriteByte(hi<<4 | lo)
		i += 2
	}
	name := b.String()
	if Encode(name) != s {
		return "", fmt.Errorf("stored name %q is not the stored name of any file name", s)
	}

	return name, nil
}

// firstEscaped returns the index of the first byte of name that Encode
// replaces. firstEscaped returns -1 if Encode keeps every byte.
func firstEscaped(name string) int {
	for i := 0; i < len(name); {
		r, size := utf8.DecodeRuneInString(name[i:])
		if isEscaped(r, size) {
			return i
		}
		i += size
	}

	return -1
}

// isEscaped reports whether Encode replaces the rune r that has size bytes.
func isEscaped(r rune, size int) bool {
	if r == utf8.RuneError && size <= 1 {
		return true
	}

	return r < 0x20 || r == 0x7F || r == '%' || r == '\\'
}

func fromUpperHex(c byte) (byte, bool) {
	switch {
	case c >= '0' && c <= '9':
		return c - '0', true
	case c >= 'A' && c <= 'F':
		return c - 'A' + 10, true
	default:
		return 0, false
	}
}
