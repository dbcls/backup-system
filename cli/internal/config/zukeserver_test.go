package config_test

import (
	"bytes"
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/dbcls/backup-system/cli/internal/config"
)

// zukeServerFile is a configuration file as the Zuke server writes it: the
// expected output of the test of server/app/plan/config.ts, which has the
// same file in server/app/plan/testdata/host-config.json. The plan behind the
// file has every kind of destination, every optional field, and directories
// whose names have the characters that an exclude pattern can read as
// something else.
const zukeServerFile = "testdata/zuke-server.json"

func parseZukeServerFile(t *testing.T) *config.Config {
	t.Helper()
	data, err := os.ReadFile(zukeServerFile)
	if err != nil {
		t.Fatalf("read the file of the Zuke server: %v", err)
	}
	cfg, err := config.Parse(data, "/etc/zuke")
	if err != nil {
		t.Fatalf("Parse refused the file of the Zuke server: %v", err)
	}

	return cfg
}

func policyOf(t *testing.T, cfg *config.Config, name string) *config.Policy {
	t.Helper()
	p, ok := cfg.Policy(name)
	if !ok {
		t.Fatalf("the file has no policy %q", name)
	}

	return p
}

func TestParse_FileOfZukeServer_ReadsEveryValue(t *testing.T) {
	t.Parallel()
	cfg := parseZukeServerFile(t)

	wantBefore := []config.Command{
		{Command: []string{"/bin/sh", "-c", "/usr/local/bin/prepare.sh --all"}, Timeout: time.Hour},
		{
			Command: []string{"/bin/sh", "-c", `echo "a b" 'c' \$HOME > /tmp/x && true | cat`},
			Cwd:     "/tmp/work dir",
			Env:     map[string]string{"A": "1", "B": "x y=z", "EMPTY": ""},
			Timeout: 90 * time.Minute,
		},
	}
	if !reflect.DeepEqual(cfg.Before, wantBefore) {
		t.Errorf("Before = %+v, want %+v", cfg.Before, wantBefore)
	}

	daily := policyOf(t, cfg, "daily")
	if daily.Every != 24*time.Hour || daily.KeepSnapshots != 30 || daily.MaxRemoved != 50 || daily.LockFile != "/etc/zuke/daily.lock" {
		t.Errorf("daily = every %v, keep %d, max removed %d, lock file %q", daily.Every, daily.KeepSnapshots, daily.MaxRemoved, daily.LockFile)
	}
	if got, want := daily.Before, []config.Command{{Command: []string{"/bin/sh", "-c", "pg_dump -Fc db > /data/dump/db.dump"}, Timeout: time.Hour}}; !reflect.DeepEqual(got, want) {
		t.Errorf("daily.Before = %+v, want %+v", got, want)
	}
	wantDestination := config.Destination{
		Name:            "s3-plain",
		Type:            config.TypeS3,
		Endpoint:        "https://s3.example.jp",
		Bucket:          "zuke",
		Prefix:          "0196f1a0-0000-7000-8000-000000000001",
		CredentialsFile: "/etc/zuke/s3-plain.credentials",
	}
	if daily.Destination != wantDestination {
		t.Errorf("daily.Destination = %+v, want %+v", daily.Destination, wantDestination)
	}
	if len(daily.Sources) != 2 || daily.Sources[1].Name != "a_b-keep" || daily.Sources[1].Path != "/data/a*b/keep" {
		t.Errorf("daily.Sources = %+v", daily.Sources)
	}

	weekly := policyOf(t, cfg, "weekly")
	if weekly.Every != 7*24*time.Hour || weekly.MaxRemoved != 0 || weekly.LockFile != "/var/lock/zuke weekly.lock" {
		t.Errorf("weekly = every %v, max removed %d, lock file %q", weekly.Every, weekly.MaxRemoved, weekly.LockFile)
	}
	wantDestination = config.Destination{
		Name:            "s3-full",
		Type:            config.TypeS3,
		Endpoint:        "https://s3.ap-northeast-1.amazonaws.com",
		Bucket:          "b",
		Prefix:          "zuke/prod/0196f1a0-0000-7000-8000-000000000001",
		Region:          "ap-northeast-1",
		StorageClass:    "GLACIER_IR",
		CredentialsFile: "/etc/zuke/aws.credentials",
	}
	if weekly.Destination != wantDestination {
		t.Errorf("weekly.Destination = %+v, want %+v", weekly.Destination, wantDestination)
	}
	if len(weekly.Before) != 1 || weekly.Before[0].Timeout != 30*time.Second {
		t.Errorf("weekly.Before = %+v", weekly.Before)
	}

	every3 := policyOf(t, cfg, "every-3-days")
	wantDestination = config.Destination{Name: "ssh", Type: config.TypeRemote, Host: "zuke-nig", Path: "/home/zuke/backup/0196f1a0-0000-7000-8000-000000000001"}
	if every3.Every != 3*24*time.Hour || every3.MaxRemoved != 100 || every3.Destination != wantDestination {
		t.Errorf("every-3-days = every %v, max removed %d, destination %+v", every3.Every, every3.MaxRemoved, every3.Destination)
	}

	monthly := policyOf(t, cfg, "monthly")
	wantDestination = config.Destination{Name: "mount", Type: config.TypeLocal, Path: "/mnt/nas/zuke/0196f1a0-0000-7000-8000-000000000001"}
	if monthly.Every != 31*24*time.Hour || monthly.Destination != wantDestination {
		t.Errorf("monthly = every %v, destination %+v", monthly.Every, monthly.Destination)
	}
}

func TestParse_FileOfZukeServer_ExcludesOnlyTheNamedDirectories(t *testing.T) {
	t.Parallel()
	cfg := parseZukeServerFile(t)
	data := policyOf(t, cfg, "daily").Sources[0]
	if data.Path != "/data" {
		t.Fatalf("the first source of daily is %q, want /data", data.Path)
	}

	// The directories under /data that the plan gives another choice.
	excluded := []string{"!bang", "**", "[x]", "a*b", `back\slash`, "line\nbreak", "mid!dle", "q?", "sp ace/日本語"}
	for _, rel := range excluded {
		if !data.Matcher.Match(rel, true) {
			t.Errorf("the directory %q is not excluded", rel)
		}
		// A pattern of the Zuke server names a directory, so a file of the same name is copied.
		if data.Matcher.Match(rel, false) {
			t.Errorf("the file %q is excluded", rel)
		}
	}

	// The names that the patterns match when a character of a name is read as a part of a pattern.
	kept := []string{
		"bang", "anything", "any/thing", "x", "ab", "aXb", "a*b2", "backslash", `back\\slash`, "linebreak", "middle",
		"qq", "q", "sp ace", "sp ace/other", "sp ace/日本語2", "other",
	}
	for _, rel := range kept {
		if data.Matcher.Match(rel, true) {
			t.Errorf("the directory %q is excluded", rel)
		}
	}

	deep := policyOf(t, cfg, "weekly").Sources[0]
	if !deep.Matcher.Match("!deep", true) || deep.Matcher.Match("deep", true) {
		t.Errorf("the source %q does not exclude only the directory !deep", deep.Path)
	}
}

// zukeServerCopyFile is the copy that zuke sends of zukeServerFile. The Zuke
// server compares the copy of a host with the file that it writes for the
// host, and a test of the Zuke server reads the same file in
// server/app/plan/testdata/host-config-copy.json: a host that has the file of
// the Zuke server must be shown as a host that runs the plan.
const zukeServerCopyFile = "testdata/zuke-server-copy.json"

// TestParse_FileOfZukeServer_ServerCopyIsTheStoredCopy fails when zuke sends
// another copy of the file of the Zuke server than the stored one. With
// ZUKE_UPDATE_TESTDATA set, the test writes the stored copy instead.
func TestParse_FileOfZukeServer_ServerCopyIsTheStoredCopy(t *testing.T) {
	t.Parallel()
	cfg := parseZukeServerFile(t)
	got := append(bytes.Clone(cfg.ServerCopy), '\n')

	if os.Getenv("ZUKE_UPDATE_TESTDATA") != "" {
		if err := os.WriteFile(zukeServerCopyFile, got, 0o644); err != nil {
			t.Fatalf("write the stored copy: %v", err)
		}

		return
	}

	want, err := os.ReadFile(zukeServerCopyFile)
	if err != nil {
		t.Fatalf("read the stored copy: %v", err)
	}
	if !bytes.Equal(got, want) {
		t.Errorf("ServerCopy is\n%s\nwant the stored copy\n%s", got, want)
	}
}
