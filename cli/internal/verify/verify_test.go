package verify_test

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/dbcls/backup-system/cli/internal/backup"
	"github.com/dbcls/backup-system/cli/internal/config"
	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/layout"
	"github.com/dbcls/backup-system/cli/internal/verify"
)

// stored returns a destination with one snapshot of four files, and the
// directory of the latest content.
func stored(t *testing.T) (*destination.Local, string) {
	t.Helper()
	base := t.TempDir()
	src := filepath.Join(base, "src")
	place := filepath.Join(base, "place")
	for _, dir := range []string{filepath.Join(src, "dir"), place} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for name, content := range map[string]string{"a": "aaaa", "b": "bbbb", "dir/c": "cccc", "nl\n": "dddd"} {
		if err := os.WriteFile(filepath.Join(src, filepath.FromSlash(name)), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	// The destination cannot store this name, so the snapshot lists the
	// file without content.
	if err := os.WriteFile(filepath.Join(src, strings.Repeat("%", 100)), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	d, err := destination.NewLocal(place, "daily")
	if err != nil {
		t.Fatal(err)
	}
	_, err = backup.Run(context.Background(), backup.Options{
		Service: config.Service{ID: "id", Label: "label"},
		Policy: &config.Policy{
			Name: "daily", Every: time.Hour, KeepSnapshots: 5, MaxRemoved: 100,
			Sources: []config.Source{{Name: "data", Path: src}},
		},
		Destination: d,
		Now:         time.Date(2026, 12, 24, 3, 15, 0, 0, time.UTC),
	})
	if err != nil {
		t.Fatalf("the run returned an error: %v", err)
	}

	return d, filepath.Join(place, "daily", "current", "data")
}

func always() bool { return true }

func TestRun_UnchangedDestination_ReportsOK(t *testing.T) {
	t.Parallel()
	d, _ := stored(t)
	var log bytes.Buffer

	res, err := verify.Run(context.Background(), verify.Options{Destination: d, Log: &log})
	if err != nil {
		t.Fatalf("Run returned an error: %v", err)
	}
	if !res.OK() || res.Files != 4 || res.Read != 0 || log.Len() != 0 {
		t.Errorf("the result is %+v, the log is %q", res, log.String())
	}

	res, err = verify.Run(context.Background(), verify.Options{Destination: d, Sample: always, Log: &log})
	if err != nil {
		t.Fatalf("Run with a sample returned an error: %v", err)
	}
	if !res.OK() || res.Read != 4 {
		t.Errorf("the result with a sample is %+v, the log is %q", res, log.String())
	}
}

func TestRun_ChangedDestination_ReportsEachDifference(t *testing.T) {
	t.Parallel()
	d, current := stored(t)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.Remove(filepath.Join(current, "a")))
	must(os.WriteFile(filepath.Join(current, "b"), []byte("bbbb and more"), 0o600))
	must(os.WriteFile(filepath.Join(current, "dir", "c"), []byte("xxxx"), 0o600))
	must(os.WriteFile(filepath.Join(current, "0-extra"), []byte("extra"), 0o600))
	must(os.WriteFile(filepath.Join(current, "z-extra"), []byte("extra"), 0o600))
	var log bytes.Buffer

	res, err := verify.Run(context.Background(), verify.Options{Destination: d, Sample: always, Log: &log})
	if err != nil {
		t.Fatalf("Run returned an error: %v", err)
	}
	if res.OK() || res.Missing != 1 || res.WrongSize != 1 || res.WrongDigest != 1 || res.Extra != 2 || res.Files != 4 || res.Read != 2 {
		t.Errorf("the result is %+v\n%s", res, log.String())
	}
	for _, text := range []string{
		"missing at the destination: current/data/a",
		"wrong size (13 bytes, want 4 bytes): current/data/b",
		"current/data/dir/c",
		"not in the snapshot: current/data/0-extra",
		"not in the snapshot: current/data/z-extra",
	} {
		if !strings.Contains(log.String(), text) {
			t.Errorf("the log does not have %q:\n%s", text, log.String())
		}
	}

	// Without a sample, Run does not read the files, so it does not find
	// other content of the same size.
	res, err = verify.Run(context.Background(), verify.Options{Destination: d})
	if err != nil || res.WrongDigest != 0 || res.Read != 0 || res.OK() {
		t.Errorf("the result without a sample is %+v, %v", res, err)
	}
}

func TestRun_Sample_ReadsOnlyChosenFiles(t *testing.T) {
	t.Parallel()
	d, _ := stored(t)
	calls := 0
	res, err := verify.Run(context.Background(), verify.Options{Destination: d, Sample: func() bool {
		calls++

		return calls%2 == 0
	}})
	if err != nil {
		t.Fatalf("Run returned an error: %v", err)
	}
	if calls != 4 || res.Read != 2 {
		t.Errorf("Run asked %d times and read %d files, want 4 and 2", calls, res.Read)
	}
}

func TestRun_InProgressOrNoSnapshot_ReturnsError(t *testing.T) {
	t.Parallel()
	d, _ := stored(t)
	ctx := context.Background()
	if err := d.Put(ctx, layout.InProgressName, strings.NewReader("x"), destination.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, err := verify.Run(ctx, verify.Options{Destination: d}); !errors.Is(err, verify.ErrInProgress) {
		t.Errorf("Run with the in-progress file returned %v, want ErrInProgress", err)
	}

	empty, err := destination.NewLocal(t.TempDir(), "daily")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := verify.Run(ctx, verify.Options{Destination: empty}); err == nil || !strings.Contains(err.Error(), "no snapshot") {
		t.Errorf("Run with a destination without snapshots returned %v", err)
	}
}

func TestParsePercent_Text_ReturnsNumberOrError(t *testing.T) {
	t.Parallel()
	for text, want := range map[string]int{"0": 0, "0%": 0, "5%": 5, "10": 10, "100%": 100, "100": 100, "007": 7} {
		got, err := verify.ParsePercent(text)
		if err != nil || got != want {
			t.Errorf("ParsePercent(%q) returned %d, %v, want %d", text, got, err, want)
		}
	}
	for _, text := range []string{"", "%", "101", "101%", "1000", "-1", "1.5", "10%%", " 10", "ten", "\uff11\uff10"} {
		if got, err := verify.ParsePercent(text); err == nil {
			t.Errorf("ParsePercent(%q) returned %d and no error", text, got)
		}
	}
}
