package main

import (
	"bytes"
	"errors"
	"strings"
	"testing"
)

type failWriter struct{}

func (failWriter) Write([]byte) (int, error) {
	return 0, errors.New("write failed")
}

func TestFormatVersion_ArgumentOrderStable(t *testing.T) {
	got := formatVersion("VER", "COM", "DAT", "GOV")
	want := "zuke version=VER, commit=COM, built=DAT, go=GOV"
	if got != want {
		t.Errorf("formatVersion order: got %q, want %q", got, want)
	}
}

func TestWriteVersion_WritesPackageVarsToStdout(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := writeVersion(&stdout, &stderr, nil, "go1.99.99-test")
	if code != 0 {
		t.Fatalf("code = %d, want 0", code)
	}
	if stderr.Len() != 0 {
		t.Errorf("stderr should be empty, got %q", stderr.String())
	}
	want := "zuke version=" + version + ", commit=" + commit + ", built=" + date + ", go=go1.99.99-test\n"
	if stdout.String() != want {
		t.Errorf("stdout mismatch:\n got=%q\nwant=%q", stdout.String(), want)
	}
}

func TestWriteVersion_StdoutWriteError_Exits1(t *testing.T) {
	var stderr bytes.Buffer
	code := writeVersion(failWriter{}, &stderr, nil, "go1.23.5")
	if code != 1 {
		t.Fatalf("code = %d, want 1 on stdout write error", code)
	}
	if !strings.Contains(stderr.String(), "write failed") {
		t.Errorf("stderr should include the write error, got %q", stderr.String())
	}
}

func TestVersionDefaults_MatchSourceBuild(t *testing.T) {
	if version != "dev" {
		t.Errorf("version = %q, want dev", version)
	}
	if commit != "none" {
		t.Errorf("commit = %q, want none", commit)
	}
	if date != "unknown" {
		t.Errorf("date = %q, want unknown", date)
	}
}
