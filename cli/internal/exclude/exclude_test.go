package exclude_test

import (
	"path"
	"strings"
	"testing"

	"pgregory.net/rapid"

	"github.com/dbcls/backup-system/cli/internal/exclude"
)

func TestPatternMatch_Pattern_MatchesExpectedPaths(t *testing.T) {
	t.Parallel()
	type probe struct {
		rel   string
		isDir bool
		want  bool
	}
	tests := []struct {
		pattern string
		probes  []probe
	}{
		{"tmp/", []probe{
			{"tmp", true, true},
			{"tmp", false, false},
			{"a/tmp", true, false},
			{"tmp/x", false, false},
			{"tmpx", true, false},
			{"xtmp", true, false},
		}},
		{"tmp", []probe{
			{"tmp", true, true},
			{"tmp", false, true},
			{"a/tmp", false, false},
		}},
		{"**/tmp/", []probe{
			{"tmp", true, true},
			{"a/tmp", true, true},
			{"a/b/tmp", true, true},
			{"a/b/tmp", false, false},
			{"a/tmp/b", true, false},
			{"a/xtmp", true, false},
		}},
		{"*.log", []probe{
			{"a.log", false, true},
			{".log", false, true},
			{"a.log", true, true},
			{"a.logx", false, false},
			{"dir/a.log", false, false},
		}},
		{"**/*.log", []probe{
			{"a.log", false, true},
			{"dir/a.log", false, true},
			{"x/y/z/a.log", false, true},
			{"x/y/z/a.txt", false, false},
		}},
		{"logs/**/*.gz", []probe{
			{"logs/a.gz", false, true},
			{"logs/2026/12/a.gz", false, true},
			{"logs/a.txt", false, false},
			{"other/a.gz", false, false},
			{"a.gz", false, false},
			{"logs", true, false},
		}},
		{"logs/**", []probe{
			{"logs", true, true},
			{"logs/a", false, true},
			{"logs/a/b", false, true},
			{"logsx", true, false},
			{"x/logs", true, false},
		}},
		{"**", []probe{
			{"a", false, true},
			{"a/b/c", true, true},
		}},
		{"a/**/b/**/c", []probe{
			{"a/b/c", false, true},
			{"a/x/b/y/z/c", false, true},
			{"a/b/b/c/c", false, true},
			{"a/b/x", false, false},
			{"a/c/b", false, false},
			{"x/a/b/c", false, false},
		}},
		{"**/**/a", []probe{
			{"a", false, true},
			{"x/y/a", false, true},
		}},
		{"data/run-??/out", []probe{
			{"data/run-01/out", true, true},
			{"data/run-1/out", true, false},
			{"data/run-001/out", true, false},
		}},
		{"[a-c]x", []probe{
			{"ax", false, true},
			{"cx", false, true},
			{"dx", false, false},
		}},
		{"[^a]x", []probe{
			{"bx", false, true},
			{"ax", false, false},
		}},
		{`\*.log`, []probe{
			{"*.log", false, true},
			{"a.log", false, false},
		}},
		{`\!keep`, []probe{
			{"!keep", false, true},
		}},
		{"a b/c%d", []probe{
			{"a b/c%d", false, true},
		}},
		{"報告*", []probe{
			{"報告書.pdf", false, true},
			{"報道.pdf", false, false},
		}},
		{"a?c", []probe{
			{"a\xffc", false, true},
			{"aあc", false, true},
			{"a/c", false, false},
			{"ac", false, false},
		}},
		{"*", []probe{
			{"a\nb", false, true},
			{"a/b", false, false},
		}},
	}
	for _, tt := range tests {
		t.Run(tt.pattern, func(t *testing.T) {
			t.Parallel()
			p, err := exclude.Compile(tt.pattern)
			if err != nil {
				t.Fatalf("Compile(%q) returned an error: %v", tt.pattern, err)
			}
			for _, pr := range tt.probes {
				if got := p.Match(pr.rel, pr.isDir); got != pr.want {
					t.Errorf("Compile(%q).Match(%q, %v) = %v, want %v", tt.pattern, pr.rel, pr.isDir, got, pr.want)
				}
			}
		})
	}
}

func TestPatternMatch_EmptyPath_DoesNotMatch(t *testing.T) {
	t.Parallel()
	for _, pattern := range []string{"**", "*", "**/"} {
		p, err := exclude.Compile(pattern)
		if err != nil {
			t.Fatalf("Compile(%q) returned an error: %v", pattern, err)
		}
		if p.Match("", true) {
			t.Errorf("Compile(%q).Match(\"\", true) = true, want false", pattern)
		}
	}
}

func TestCompile_InvalidPattern_ReturnsError(t *testing.T) {
	t.Parallel()
	tests := []string{
		"",
		"/",
		"/tmp/",
		"/data/service/tmp",
		"!keep",
		"!",
		"a//b",
		"a//",
		"./tmp",
		"a/./b",
		"../other",
		"a/..",
		"a**",
		"**a",
		"a/b**/c",
		"***",
		`\**`,
		"[",
		"a/[b",
		"[a/b]",
		`a\`,
		`a\/`,
		"[]",
	}
	for _, pattern := range tests {
		t.Run(pattern, func(t *testing.T) {
			t.Parallel()
			if _, err := exclude.Compile(pattern); err == nil {
				t.Fatalf("Compile(%q) returned no error", pattern)
			}
		})
	}
}

func TestMatcher_Nil_ExcludesNothing(t *testing.T) {
	t.Parallel()
	var m *exclude.Matcher
	if m.Match("a", false) {
		t.Fatal("a nil Matcher matched a path")
	}
}

func TestMatcher_SeveralPatterns_MatchesIfOnePatternMatches(t *testing.T) {
	t.Parallel()
	m, err := exclude.NewMatcher([]string{"tmp/", "**/*.sock", "cache/*"})
	if err != nil {
		t.Fatalf("NewMatcher returned an error: %v", err)
	}
	tests := []struct {
		rel   string
		isDir bool
		want  bool
	}{
		{"tmp", true, true},
		{"run/db.sock", false, true},
		{"cache/a", false, true},
		{"cache", true, false},
		{"data/a", false, false},
	}
	for _, tt := range tests {
		if got := m.Match(tt.rel, tt.isDir); got != tt.want {
			t.Errorf("Match(%q, %v) = %v, want %v", tt.rel, tt.isDir, got, tt.want)
		}
	}
}

func TestNewMatcher_InvalidPattern_ErrorNamesThePattern(t *testing.T) {
	t.Parallel()
	_, err := exclude.NewMatcher([]string{"ok/", "/abs"})
	if err == nil {
		t.Fatal("NewMatcher returned no error")
	}
	if !strings.Contains(err.Error(), "[1]") || !strings.Contains(err.Error(), `"/abs"`) {
		t.Fatalf("error %q does not name the index and the pattern", err)
	}
}

// escape returns a pattern that matches only the name.
func escape(name string) string {
	var b strings.Builder
	for _, c := range []byte(name) {
		if strings.IndexByte(`\*?[`, c) >= 0 {
			b.WriteByte('\\')
		}
		b.WriteByte(c)
	}
	s := b.String()
	if strings.HasPrefix(s, "!") {
		s = `\` + s
	}

	return s
}

// anyComponent generates one name of a file or a directory.
func anyComponent() *rapid.Generator[string] {
	return rapid.OneOf(
		rapid.SampledFrom([]string{"a", "b", "tmp", "a.log", "*", "?", "[", "]", `\`, "!x", "**", "a b", "%0A", "\n", "\xff", "あ"}),
		rapid.StringMatching(`[ab.*?\[\]\\!^-]{1,4}`),
	).Filter(func(s string) bool { return s != "." && s != ".." })
}

func anyRel() *rapid.Generator[string] {
	return rapid.Map(rapid.SliceOfN(anyComponent(), 1, 6), func(c []string) string { return strings.Join(c, "/") })
}

func TestPatternMatch_Property_EscapedPathMatchesOnlyThatPath(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(t *rapid.T) {
		comps := rapid.SliceOfN(anyComponent(), 1, 5).Draw(t, "comps")
		rel := strings.Join(comps, "/")
		escaped := make([]string, len(comps))
		for i, c := range comps {
			escaped[i] = escape(c)
		}
		pattern := strings.Join(escaped, "/")
		p, err := exclude.Compile(pattern)
		if err != nil {
			t.Fatalf("Compile(%q) returned an error: %v", pattern, err)
		}
		if !p.Match(rel, false) || !p.Match(rel, true) {
			t.Fatalf("Compile(%q) does not match %q", pattern, rel)
		}
		other := anyRel().Draw(t, "other")
		if other != rel && p.Match(other, false) {
			t.Fatalf("Compile(%q) matches the different path %q", pattern, other)
		}
		dirOnly, err := exclude.Compile(pattern + "/")
		if err != nil {
			t.Fatalf("Compile(%q) returned an error: %v", pattern+"/", err)
		}
		if dirOnly.Match(rel, false) || !dirOnly.Match(rel, true) {
			t.Fatalf("Compile(%q) must match %q only as a directory", pattern+"/", rel)
		}
	})
}

func TestPatternMatch_Property_AnyDirectoriesPrefixMatchesAtEveryDepth(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(t *rapid.T) {
		name := anyComponent().Draw(t, "name")
		parents := rapid.SliceOfN(anyComponent(), 0, 5).Draw(t, "parents")
		rel := strings.Join(append(parents, name), "/")
		anyDepth, err := exclude.Compile("**/" + escape(name))
		if err != nil {
			t.Fatalf("Compile returned an error: %v", err)
		}
		if !anyDepth.Match(rel, false) {
			t.Fatalf("%q does not match %q", "**/"+escape(name), rel)
		}
		topOnly, err := exclude.Compile(escape(name))
		if err != nil {
			t.Fatalf("Compile returned an error: %v", err)
		}
		if got, want := topOnly.Match(rel, false), len(parents) == 0; got != want {
			t.Fatalf("Compile(%q).Match(%q) = %v, want %v", escape(name), rel, got, want)
		}
	})
}

// referenceMatch is a simple and slow matcher that tries every split.
func referenceMatch(segs, comps []string) bool {
	if len(segs) == 0 {
		return len(comps) == 0
	}
	if segs[0] == "**" {
		for i := 0; i <= len(comps); i++ {
			if referenceMatch(segs[1:], comps[i:]) {
				return true
			}
		}

		return false
	}
	if len(comps) == 0 {
		return false
	}
	ok, err := path.Match(segs[0], comps[0])

	return err == nil && ok && referenceMatch(segs[1:], comps[1:])
}

func TestPatternMatch_Property_AgreesWithReferenceMatcher(t *testing.T) {
	t.Parallel()
	segment := rapid.SampledFrom([]string{"**", "**", "*", "?", "a", "b", "a*", "*b", "[ab]", "tmp", "*.log"})
	component := rapid.SampledFrom([]string{"a", "b", "ab", "ba", "tmp", "a.log", "c"})
	rapid.Check(t, func(t *rapid.T) {
		segs := rapid.SliceOfN(segment, 1, 7).Draw(t, "segs")
		comps := rapid.SliceOfN(component, 1, 8).Draw(t, "comps")
		pattern := strings.Join(segs, "/")
		rel := strings.Join(comps, "/")
		p, err := exclude.Compile(pattern)
		if err != nil {
			t.Fatalf("Compile(%q) returned an error: %v", pattern, err)
		}
		if got, want := p.Match(rel, true), referenceMatch(segs, comps); got != want {
			t.Fatalf("Compile(%q).Match(%q) = %v, the reference matcher says %v", pattern, rel, got, want)
		}
	})
}

func TestCompile_Property_AnyInputDoesNotPanic(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(t *rapid.T) {
		pattern := rapid.OneOf(rapid.String(), rapid.StringMatching(`[ab/*?\[\]\\!.^-]{0,12}`)).Draw(t, "pattern")
		rel := rapid.OneOf(rapid.String(), anyRel()).Draw(t, "rel")
		p, err := exclude.Compile(pattern)
		if err != nil {
			return
		}
		if strings.HasPrefix(pattern, "/") || strings.HasPrefix(pattern, "!") {
			t.Fatalf("Compile(%q) returned no error", pattern)
		}
		p.Match(rel, true)
		p.Match(rel, false)
	})
}
