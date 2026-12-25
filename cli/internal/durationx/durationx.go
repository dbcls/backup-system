// Package durationx parses durations that can use the day unit.
package durationx

import (
	"fmt"
	"math"
	"time"
)

// Parse parses a duration such as "30s", "5m", "1h", "1d", or "1h30m".
//
// A duration is one or more pairs of a decimal integer and a unit.
// The units are s (second), m (minute), h (hour), and d (day).
// One day is 24 hours.
func Parse(s string) (time.Duration, error) {
	if s == "" {
		return 0, fmt.Errorf("invalid duration %q: empty string", s)
	}
	var total time.Duration
	rest := s
	for rest != "" {
		digits := 0
		for digits < len(rest) && rest[digits] >= '0' && rest[digits] <= '9' {
			digits++
		}
		if digits == 0 {
			return 0, fmt.Errorf("invalid duration %q: a number must come before each unit", s)
		}
		if digits == len(rest) {
			return 0, fmt.Errorf("invalid duration %q: a unit (s, m, h, or d) must come after each number", s)
		}
		unit, ok := unitOf(rest[digits])
		if !ok {
			return 0, fmt.Errorf("invalid duration %q: unknown unit %q (use s, m, h, or d)", s, rest[digits])
		}
		part, ok := multiply(rest[:digits], unit)
		if !ok || total > math.MaxInt64-part {
			return 0, fmt.Errorf("invalid duration %q: the value is too large", s)
		}
		total += part
		rest = rest[digits+1:]
	}

	return total, nil
}

func unitOf(c byte) (time.Duration, bool) {
	switch c {
	case 's':
		return time.Second, true
	case 'm':
		return time.Minute, true
	case 'h':
		return time.Hour, true
	case 'd':
		return 24 * time.Hour, true
	default:
		return 0, false
	}
}

// multiply returns the number in digits times unit.
// multiply reports false if the result does not fit in a time.Duration.
func multiply(digits string, unit time.Duration) (time.Duration, bool) {
	limit := math.MaxInt64 / int64(unit)
	var n int64
	for i := range len(digits) {
		d := int64(digits[i] - '0')
		if n > (limit-d)/10 {
			return 0, false
		}
		n = n*10 + d
	}

	return time.Duration(n) * unit, true
}
