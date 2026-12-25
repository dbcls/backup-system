// Package exclude matches the exclude patterns of a source directory.
//
// A pattern always matches from the top of the source directory.
// A pattern that has no slash does not match in a subdirectory.
// A mistake in a pattern therefore copies too many files, and never skips a
// file that the writer of the pattern wanted to copy.
package exclude

import (
	"errors"
	"fmt"
	"path"
	"strings"
)

const anyDirectories = "**"

// Pattern is one compiled exclude pattern.
type Pattern struct {
	// segments are the parts of the pattern between slashes.
	// Each segment is "**" or a pattern for path.Match.
	segments []string
	dirOnly  bool
}

// Compile parses an exclude pattern.
//
// The pattern is a path that is relative to the source directory.
// The wildcards are "*", "?", and "[...]" as in path.Match, and "**".
// "**" must be a whole segment and matches zero or more directories.
// A pattern that ends with a slash matches only a directory.
func Compile(pattern string) (*Pattern, error) {
	if pattern == "" {
		return nil, errors.New("the pattern is empty")
	}
	if pattern[0] == '/' {
		return nil, errors.New("the pattern must be relative to the source directory, so it cannot start with a slash")
	}
	if pattern[0] == '!' {
		return nil, errors.New(`a pattern cannot cancel another pattern, so it cannot start with "!" (write "\!" to match the character)`)
	}
	p := &Pattern{}
	body := pattern
	if strings.HasSuffix(body, "/") {
		p.dirOnly = true
		body = strings.TrimSuffix(body, "/")
	}
	for seg := range strings.SplitSeq(body, "/") {
		switch {
		case seg == "":
			return nil, errors.New("the pattern has an empty part between slashes")
		case seg == "." || seg == "..":
			return nil, fmt.Errorf("the pattern cannot have the part %q", seg)
		case seg == anyDirectories:
			// Two "**" segments in a row match the same paths as one.
			if n := len(p.segments); n > 0 && p.segments[n-1] == anyDirectories {
				continue
			}
		case strings.Contains(seg, anyDirectories):
			return nil, fmt.Errorf(`"**" must be a whole part between slashes, but the pattern has the part %q`, seg)
		default:
			if _, err := path.Match(seg, ""); err != nil {
				return nil, fmt.Errorf("the part %q is not a valid pattern", seg)
			}
		}
		p.segments = append(p.segments, seg)
	}

	return p, nil
}

// Match reports whether the pattern matches the path rel.
//
// rel is relative to the source directory and uses the slash as the separator.
// isDir tells whether rel is a directory.
// Match compares the whole of rel. Match does not report true for a path
// under a directory that the pattern matches.
func (p *Pattern) Match(rel string, isDir bool) bool {
	if rel == "" || (p.dirOnly && !isDir) {
		return false
	}

	return matchSegments(p.segments, strings.Split(rel, "/"))
}

// matchSegments reports whether segs match all of comps.
// When a later segment does not match, the search returns only to the last
// "**" segment. This is enough because "**" matches any components.
func matchSegments(segs, comps []string) bool {
	si, ci := 0, 0
	starSi, starCi := -1, 0
	for ci < len(comps) {
		switch {
		case si < len(segs) && segs[si] == anyDirectories:
			starSi, starCi = si, ci
			si++
		case si < len(segs) && matchComponent(segs[si], comps[ci]):
			si++
			ci++
		case starSi >= 0:
			starCi++
			si, ci = starSi+1, starCi
		default:
			return false
		}
	}
	for si < len(segs) && segs[si] == anyDirectories {
		si++
	}

	return si == len(segs)
}

func matchComponent(seg, comp string) bool {
	// Compile checks the segment, so path.Match returns no error.
	ok, _ := path.Match(seg, comp)

	return ok
}

// Matcher is a list of exclude patterns of one source directory.
// A nil Matcher excludes nothing.
type Matcher struct {
	patterns []*Pattern
}

// NewMatcher compiles patterns.
func NewMatcher(patterns []string) (*Matcher, error) {
	m := &Matcher{patterns: make([]*Pattern, 0, len(patterns))}
	for i, raw := range patterns {
		p, err := Compile(raw)
		if err != nil {
			return nil, fmt.Errorf("[%d] %q: %w", i, raw, err)
		}
		m.patterns = append(m.patterns, p)
	}

	return m, nil
}

// Match reports whether one of the patterns matches the path rel.
// See Pattern.Match for the arguments.
func (m *Matcher) Match(rel string, isDir bool) bool {
	if m == nil {
		return false
	}
	for _, p := range m.patterns {
		if p.Match(rel, isDir) {
			return true
		}
	}

	return false
}
