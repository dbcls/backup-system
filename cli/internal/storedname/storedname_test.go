package storedname_test

import (
	"regexp"
	"strings"
	"testing"
	"unicode/utf8"

	"pgregory.net/rapid"

	"github.com/dbcls/backup-system/cli/internal/storedname"
)

func TestEncode_Name_ReturnsStoredName(t *testing.T) {
	t.Parallel()
	tests := []struct {
		label string
		name  string
		want  string
	}{
		{"empty", "", ""},
		{"plain", "a.dump", "a.dump"},
		{"space", "my file.txt", "my file.txt"},
		{"japanese", "報告書.pdf", "報告書.pdf"},
		{"emoji", "🍣.txt", "🍣.txt"},
		{"percent", "100%.txt", "100%25.txt"},
		{"looks encoded", "a%0A", "a%250A"},
		{"newline", "a\n", "a%0A"},
		{"carriage return", "a\rb", "a%0Db"},
		{"tab", "a\tb", "a%09b"},
		{"nul", "a\x00b", "a%00b"},
		{"unit separator", "a\x1fb", "a%1Fb"},
		{"delete", "a\x7fb", "a%7Fb"},
		{"backslash", `a\b`, "a%5Cb"},
		{"path", "dump/db/a b.dump", "dump/db/a b.dump"},
		{"path with newline", "dir\n/file", "dir%0A/file"},
		{"latin1 byte", "caf\xe9", "caf%E9"},
		{"shift_jis bytes", "\x93\xfa\x96\x7b", "%93%FA%96{"},
		{"truncated utf8", "a\xe3\x81", "a%E3%81"},
		{"overlong slash", "\xc0\xaf", "%C0%AF"},
		{"surrogate half", "\xed\xa0\x80", "%ED%A0%80"},
		{"above max rune", "\xf4\x90\x80\x80", "%F4%90%80%80"},
		{"replacement character", "a\ufffdb", "a\ufffdb"},
		{"c1 control", "a\u0085b", "a\u0085b"},
		{"non-characters", "\ufffe\uffff", "\ufffe\uffff"},
		{"quote and other symbols", `"'<>|*?:;#&{}[]^~` + "`", `"'<>|*?:;#&{}[]^~` + "`"},
		{"leading dash and dots", "-rf ..hidden", "-rf ..hidden"},
	}
	for _, tt := range tests {
		t.Run(tt.label, func(t *testing.T) {
			t.Parallel()
			got := storedname.Encode(tt.name)
			if got != tt.want {
				t.Fatalf("Encode(%q) = %q, want %q", tt.name, got, tt.want)
			}
			back, err := storedname.Decode(got)
			if err != nil {
				t.Fatalf("Decode(%q) returned an error: %v", got, err)
			}
			if back != tt.name {
				t.Fatalf("Decode(%q) = %q, want %q", got, back, tt.name)
			}
		})
	}
}

func TestDecode_NotStoredName_ReturnsError(t *testing.T) {
	t.Parallel()
	tests := []struct {
		label string
		in    string
	}{
		{"percent at the end", "a%"},
		{"one digit", "a%0"},
		{"lowercase digits", "a%0a"},
		{"mixed case digits", "a%0a%0A"},
		{"not hexadecimal", "a%GG"},
		{"percent then percent", "%%25"},
		{"encoded letter", "%41"},
		{"encoded slash", "a%2Fb"},
		{"encoded space", "a%20b"},
		{"encoded valid utf8", "%E3%81%82"},
		{"raw newline", "a\n"},
		{"raw backslash", `a\b`},
		{"raw invalid byte", "a\xff"},
		{"raw control and encoded percent", "a\t%25"},
	}
	for _, tt := range tests {
		t.Run(tt.label, func(t *testing.T) {
			t.Parallel()
			got, err := storedname.Decode(tt.in)
			if err == nil {
				t.Fatalf("Decode(%q) = %q, want an error", tt.in, got)
			}
		})
	}
}

// anyName generates file names that have many bytes that Encode replaces.
func anyName() *rapid.Generator[string] {
	piece := rapid.OneOf(
		rapid.SampledFrom([]string{
			"%", "%25", "%0A", "%0a", "\\", "\n", "\r", "\t", "\x00", "\x7f", " ", "/",
			"\xff", "\xc0", "\xe3\x81", "\xed\xa0\x80", "あ", "🍣", "\ufffd", ".", "..",
		}),
		rapid.StringMatching(`[a-zA-Z0-9._-]{1,5}`),
		rapid.Map(rapid.SliceOfN(rapid.Byte(), 1, 4), func(b []byte) string { return string(b) }),
		rapid.String(),
	)

	return rapid.Map(rapid.SliceOfN(piece, 0, 8), func(p []string) string { return strings.Join(p, "") })
}

func TestEncode_Property_DecodeReturnsOriginalName(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(t *rapid.T) {
		name := anyName().Draw(t, "name")
		stored := storedname.Encode(name)
		back, err := storedname.Decode(stored)
		if err != nil {
			t.Fatalf("Decode(Encode(%q) = %q) returned an error: %v", name, stored, err)
		}
		if back != name {
			t.Fatalf("Decode(Encode(%q) = %q) = %q", name, stored, back)
		}
	})
}

var storedNamePattern = regexp.MustCompile(`^([^%\\\x00-\x1f\x7f]|%[0-9A-F]{2})*$`)

func TestEncode_Property_ResultHasOnlyBytesThatDestinationsCanStore(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(t *rapid.T) {
		name := anyName().Draw(t, "name")
		stored := storedname.Encode(name)
		if !utf8.ValidString(stored) {
			t.Fatalf("Encode(%q) = %q is not valid UTF-8", name, stored)
		}
		if !storedNamePattern.MatchString(stored) {
			t.Fatalf("Encode(%q) = %q has a byte that must be percent-encoded", name, stored)
		}
		if strings.Count(stored, "/") != strings.Count(name, "/") {
			t.Fatalf("Encode(%q) = %q changed the number of slashes", name, stored)
		}
		if len(stored) > 3*len(name) {
			t.Fatalf("Encode(%q) = %q is longer than three times the name", name, stored)
		}
	})
}

func TestEncode_Property_DifferentNamesHaveDifferentStoredNames(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(t *rapid.T) {
		a := anyName().Draw(t, "a")
		b := anyName().Draw(t, "b")
		if a != b && storedname.Encode(a) == storedname.Encode(b) {
			t.Fatalf("Encode(%q) == Encode(%q) == %q", a, b, storedname.Encode(a))
		}
	})
}

func TestEncode_Property_PathIsEncodedByComponent(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(t *rapid.T) {
		name := anyName().Draw(t, "name")
		parts := strings.Split(name, "/")
		for i, p := range parts {
			parts[i] = storedname.Encode(p)
		}
		want := strings.Join(parts, "/")
		if got := storedname.Encode(name); got != want {
			t.Fatalf("Encode(%q) = %q, want %q", name, got, want)
		}
	})
}

func TestEncode_Property_NameWithoutEscapedBytesIsUnchanged(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(t *rapid.T) {
		name := rapid.StringMatching(`[a-zA-Z0-9 ._/あ-ん🍣:*?"<>|#&-]{0,40}`).Draw(t, "name")
		if got := storedname.Encode(name); got != name {
			t.Fatalf("Encode(%q) = %q, want the same name", name, got)
		}
	})
}

func TestDecode_Property_AcceptedInputIsResultOfEncode(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(t *rapid.T) {
		in := rapid.OneOf(
			anyName(),
			rapid.StringMatching(`([a-z/ ]|%[0-9A-Fa-f]{0,2}){0,12}`),
			rapid.Map(anyName(), storedname.Encode),
		).Draw(t, "in")
		name, err := storedname.Decode(in)
		if err != nil {
			return
		}
		if got := storedname.Encode(name); got != in {
			t.Fatalf("Decode(%q) = %q, but Encode(%q) = %q", in, name, name, got)
		}
	})
}
