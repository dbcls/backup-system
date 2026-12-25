package durationx_test

import (
	"fmt"
	"math"
	"testing"
	"time"

	"pgregory.net/rapid"

	"github.com/dbcls/backup-system/cli/internal/durationx"
)

func TestParse_ValidDuration_ReturnsValue(t *testing.T) {
	t.Parallel()
	tests := []struct {
		in   string
		want time.Duration
	}{
		{"30s", 30 * time.Second},
		{"5m", 5 * time.Minute},
		{"1h", time.Hour},
		{"1d", 24 * time.Hour},
		{"3d", 72 * time.Hour},
		{"1h30m", 90 * time.Minute},
		{"1d1h", 25 * time.Hour},
		{"0s", 0},
		{"0d", 0},
		{"007m", 7 * time.Minute},
		{"1h1h", 2 * time.Hour},
		{"30m1d", 24*time.Hour + 30*time.Minute},
		{"9223372036s", 9223372036 * time.Second},
		{"106751d", 106751 * 24 * time.Hour},
	}
	for _, tt := range tests {
		t.Run(tt.in, func(t *testing.T) {
			t.Parallel()
			got, err := durationx.Parse(tt.in)
			if err != nil {
				t.Fatalf("Parse(%q) returned an error: %v", tt.in, err)
			}
			if got != tt.want {
				t.Fatalf("Parse(%q) = %v, want %v", tt.in, got, tt.want)
			}
		})
	}
}

func TestParse_InvalidDuration_ReturnsError(t *testing.T) {
	t.Parallel()
	tests := []string{
		"",
		" ",
		"1",
		"d",
		"1w",
		"1.5h",
		"-1h",
		"+1h",
		"1 h",
		"1h ",
		" 1h",
		"1H",
		"1ms",
		"1ns",
		"h1",
		"1hh",
		"P1D",
		"１h",
		"1h\n",
		"9223372037s",
		"106752d",
		"99999999999999999999s",
		"106751d23h47m16s1s",
	}
	for _, in := range tests {
		t.Run(in, func(t *testing.T) {
			t.Parallel()
			got, err := durationx.Parse(in)
			if err == nil {
				t.Fatalf("Parse(%q) = %v, want an error", in, got)
			}
		})
	}
}

func TestParse_LargestValue_DoesNotOverflow(t *testing.T) {
	t.Parallel()
	got, err := durationx.Parse("106751d23h47m16s")
	if err != nil {
		t.Fatalf("Parse returned an error: %v", err)
	}
	want := time.Duration(math.MaxInt64).Truncate(time.Second)
	if got != want {
		t.Fatalf("Parse = %v, want %v", got, want)
	}
}

func TestParse_Property_SumOfParts(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(t *rapid.T) {
		d := rapid.Int64Range(0, 10000).Draw(t, "d")
		h := rapid.Int64Range(0, 100000).Draw(t, "h")
		m := rapid.Int64Range(0, 100000).Draw(t, "m")
		s := rapid.Int64Range(0, 100000).Draw(t, "s")
		in := fmt.Sprintf("%dd%dh%dm%ds", d, h, m, s)
		got, err := durationx.Parse(in)
		if err != nil {
			t.Fatalf("Parse(%q) returned an error: %v", in, err)
		}
		want := time.Duration(d)*24*time.Hour + time.Duration(h)*time.Hour +
			time.Duration(m)*time.Minute + time.Duration(s)*time.Second
		if got != want {
			t.Fatalf("Parse(%q) = %v, want %v", in, got, want)
		}
	})
}

func TestParse_Property_AgreesWithStandardParser(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(t *rapid.T) {
		in := rapid.StringMatching(`([0-9]{1,12}[smh]){1,4}`).Draw(t, "in")
		want, wantErr := time.ParseDuration(in)
		got, err := durationx.Parse(in)
		if (err != nil) != (wantErr != nil) {
			t.Fatalf("Parse(%q) error = %v, time.ParseDuration error = %v", in, err, wantErr)
		}
		if err == nil && got != want {
			t.Fatalf("Parse(%q) = %v, time.ParseDuration = %v", in, got, want)
		}
	})
}

func TestParse_Property_AnyInputDoesNotPanicAndIsNotNegative(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(t *rapid.T) {
		in := rapid.OneOf(
			rapid.String(),
			rapid.StringMatching(`[0-9smhd.\- ]{0,30}`),
		).Draw(t, "in")
		got, err := durationx.Parse(in)
		if err == nil && got < 0 {
			t.Fatalf("Parse(%q) = %v, want a value that is not negative", in, got)
		}
	})
}
