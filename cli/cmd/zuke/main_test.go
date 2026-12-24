package main

import (
	"bytes"
	"runtime"
	"slices"
	"testing"
)

func runCaptured(args []string) (code int, stdout, stderr string) {
	var out, errOut bytes.Buffer
	code = run(args, &out, &errOut)

	return code, out.String(), errOut.String()
}

func unknownMessage(quoted string) string {
	return "zuke: unknown subcommand " + quoted + "\n\n" + usage
}

func TestRun_NoArgs_WritesUsageToStderrAndExits1(t *testing.T) {
	for name, args := range map[string][]string{"nil": nil, "empty": {}} {
		t.Run(name, func(t *testing.T) {
			code, stdout, stderr := runCaptured(args)
			if code != 1 {
				t.Errorf("code = %d, want 1", code)
			}
			if stdout != "" {
				t.Errorf("stdout = %q, want empty", stdout)
			}
			if stderr != usage {
				t.Errorf("stderr = %q, want usage", stderr)
			}
		})
	}
}

func TestRun_Help_WritesUsageToStdoutAndExits0(t *testing.T) {
	for _, args := range [][]string{
		{"-h"},
		{"--help"},
		{"help"},
		{"--help", "--nonexistent"},
		{"help", "version"},
	} {
		code, stdout, stderr := runCaptured(args)
		if code != 0 {
			t.Errorf("run(%q) = %d, want 0", args, code)
		}
		if stdout != usage {
			t.Errorf("run(%q) stdout = %q, want usage", args, stdout)
		}
		if stderr != "" {
			t.Errorf("run(%q) stderr = %q, want empty", args, stderr)
		}
	}
}

func TestRun_Version_WritesVersionToStdoutAndExits0(t *testing.T) {
	code, stdout, stderr := runCaptured([]string{"version"})
	if code != 0 {
		t.Errorf("code = %d, want 0", code)
	}
	want := formatVersion(version, commit, date, runtime.Version()) + "\n"
	if stdout != want {
		t.Errorf("stdout = %q, want %q", stdout, want)
	}
	if stderr != "" {
		t.Errorf("stderr = %q, want empty", stderr)
	}
}

func TestRun_UnknownSubcommandOrFlag_WritesErrorToStderrAndExits1(t *testing.T) {
	for _, tc := range []struct {
		name   string
		args   []string
		quoted string
	}{
		{"unknown subcommand", []string{"nonexistent"}, `"nonexistent"`},
		{"unknown flag", []string{"--nonexistent"}, `"--nonexistent"`},
		{"unknown short flag", []string{"-x"}, `"-x"`},
		{"version spelled as flag", []string{"--version"}, `"--version"`},
		{"help with value", []string{"--help=true"}, `"--help=true"`},
		{"unknown flag before subcommand", []string{"--nonexistent", "version"}, `"--nonexistent"`},
		{"empty string", []string{""}, `""`},
		{"empty string before subcommand", []string{"", "version"}, `""`},
		{"double dash", []string{"--"}, `"--"`},
		{"double dash before subcommand", []string{"--", "version"}, `"--"`},
		{"single dash", []string{"-"}, `"-"`},
		{"different case", []string{"Version"}, `"Version"`},
		{"surrounding space", []string{" version"}, `" version"`},
		{"control character", []string{"a\nb"}, `"a\nb"`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			code, stdout, stderr := runCaptured(tc.args)
			if code != 1 {
				t.Errorf("code = %d, want 1", code)
			}
			if stdout != "" {
				t.Errorf("stdout = %q, want empty", stdout)
			}
			if want := unknownMessage(tc.quoted); stderr != want {
				t.Errorf("stderr = %q, want %q", stderr, want)
			}
		})
	}
}

func TestRun_ArgsAfterVersion_WritesErrorToStderrAndExits1(t *testing.T) {
	for _, args := range [][]string{
		{"version", "--nonexistent"},
		{"version", "--help"},
		{"version", "-h"},
		{"version", "--"},
		{"version", ""},
		{"version", "version"},
	} {
		code, stdout, stderr := runCaptured(args)
		if code != 1 {
			t.Errorf("run(%q) = %d, want 1", args, code)
		}
		if stdout != "" {
			t.Errorf("run(%q) stdout = %q, want empty", args, stdout)
		}
		if want := "zuke version: no arguments expected\n"; stderr != want {
			t.Errorf("run(%q) stderr = %q, want %q", args, stderr, want)
		}
	}
}

func FuzzRun_UnknownFirstArg(f *testing.F) {
	for _, seed := range []string{"", "--", "%s", "\x00", "\xff", "versions"} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, arg string) {
		if slices.Contains([]string{"-h", "--help", "help", "version"}, arg) {
			t.Skip()
		}
		code, stdout, stderr := runCaptured([]string{arg})
		if code != 1 || stdout != "" || stderr == "" {
			t.Errorf("run(%q) = %d, stdout = %q, stderr = %q", arg, code, stdout, stderr)
		}
	})
}
