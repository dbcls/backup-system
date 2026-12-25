package backup_test

import (
	"context"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"

	"github.com/dbcls/backup-system/cli/internal/backup"
	"github.com/dbcls/backup-system/cli/internal/layout"
	"github.com/dbcls/backup-system/cli/internal/snapshot"
	"github.com/dbcls/backup-system/cli/internal/treetest"
)

// readmeCommands returns the command lines of one step of one section of
// README.txt. The command lines of a step are the indented lines after the
// text of the step.
func readmeCommands(t *testing.T, readme, section, step string) string {
	t.Helper()
	lines := strings.Split(readme, "\n")
	i := 0
	for ; i < len(lines) && lines[i] != section; i++ {
	}
	for ; i < len(lines) && !strings.HasPrefix(lines[i], step+" "); i++ {
	}
	for ; i < len(lines) && !strings.HasPrefix(lines[i], "  "); i++ {
	}
	var out []string
	for ; i < len(lines) && (lines[i] == "" || strings.HasPrefix(lines[i], "  ")); i++ {
		out = append(out, lines[i])
	}
	if len(out) == 0 {
		t.Fatalf("README.txt has no commands for %q of %q", step, section)
	}

	return strings.Join(out, "\n") + "\n"
}

// runReadme runs command lines of README.txt in bash and returns the output.
// The commands stop at the first command that fails.
func runReadme(t *testing.T, commands string, replace ...string) string {
	t.Helper()
	script := strings.NewReplacer(replace...).Replace(commands)
	cmd := exec.Command("bash", "-e", "-o", "pipefail", "-c", script)
	cmd.Env = append(os.Environ(), "LC_ALL=C")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("the commands of README.txt failed: %v\ncommands:\n%s\noutput:\n%s", err, script, out)
	}

	return string(out)
}

func needReadmeTools(t *testing.T) {
	t.Helper()
	for _, tool := range []string{"bash", "jq", "zcat", "sha256sum", "find", "tac", "touch"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skipf("the test needs %s to run the commands of README.txt", tool)
		}
	}
}

// writeUnusualTree fills the source with names and types that are hard for
// shell commands.
func writeUnusualTree(t *testing.T, e *env) {
	t.Helper()
	for i, name := range []string{
		"plain.txt", "sp ace 'q' \"d\".txt", "100%.txt", "%41", "nl\n", "bad\xff", "back\\slash", "tab\there",
		"-dash", "\u65e5\u672c\u8a9e.txt", "dir%/inner", "dir%/nl\n/deep", "ro/file", "a/b/c/d",
	} {
		e.write(t, name, "content of file "+string(rune('A'+i)), t0.Add(time.Duration(i)*time.Second))
	}
	e.write(t, "empty-file", "", t0)
	src := func(rel string) string { return filepath.Join(e.src, filepath.FromSlash(rel)) }
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.Mkdir(src("empty dir%"), 0o711))
	must(os.Symlink("plain.txt", src("link")))
	must(os.Symlink("100%.txt", src("link%")))
	must(os.Symlink("/no/such\ttarget\n", src("dangling")))
	must(os.Chmod(src("plain.txt"), 0o640))
	must(os.Chmod(src("ro/file"), 0o444))
	must(os.Chmod(src("ro"), 0o555))
	t.Cleanup(func() { _ = os.Chmod(src("ro"), 0o755) })
	for i, rel := range []string{"link", "dangling", "a/b", "empty dir%", "ro", "."} {
		ts := unix.NsecToTimespec(t0.Add(-time.Duration(i+1) * time.Hour).UnixNano())
		must(unix.UtimesNanoAt(unix.AT_FDCWD, src(rel), []unix.Timespec{ts, ts}, unix.AT_SYMLINK_NOFOLLOW))
	}
}

func TestReadme_Text_HasShortLinesOfPrintableASCII(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "a", "a", t0)
	// The path of the source is the only line that zuke does not write.
	e.policy.Sources[0].Name = "s"
	e.run(t)
	for i, line := range strings.Split(e.content(t, layout.ReadmeName), "\n") {
		if strings.Contains(line, e.src) {
			continue
		}
		if len(line) > 72 {
			t.Errorf("line %d has %d characters, want 72 or fewer: %q", i+1, len(line), line)
		}
		for _, r := range line {
			if r < 0x20 || r > 0x7E {
				t.Errorf("line %d has the character %q: %q", i+1, r, line)
			}
		}
	}
}

func TestReadme_UnusualLabelAndPath_WritesQuotedText(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.write(t, "a", "a", t0)
	opts := e.options(e.dest)
	opts.Service.Label = "line 1\nline 2 \x1b[31m"
	if _, err := backup.Run(context.Background(), opts); err != nil {
		t.Fatalf("Run returned an error: %v", err)
	}
	readme := e.content(t, layout.ReadmeName)
	if !strings.Contains(readme, `Service:     "line 1\nline 2 \x1b[31m"`) {
		t.Errorf("README.txt does not quote the label with control characters:\n%s", readme[:400])
	}
	if strings.ContainsAny(readme, "\x1b\r") {
		t.Error("README.txt has a control character of the label")
	}
}

func TestReadme_CommandsOfSection4_RestoreTheLatestState(t *testing.T) {
	t.Parallel()
	needReadmeTools(t)
	e := newEnv(t)
	writeUnusualTree(t, e)
	for _, to := range []string{"hard", "dir%/hard\n"} {
		if err := os.Link(filepath.Join(e.src, "plain.txt"), filepath.Join(e.src, to)); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Link(filepath.Join(e.src, "100%.txt"), filepath.Join(e.src, "second group")); err != nil {
		t.Fatal(err)
	}
	if err := unix.Mkfifo(filepath.Join(e.src, "fifo%"), 0o640); err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("unix", filepath.Join(e.src, "socket"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = listener.Close() }()
	// The creation of the entries changed the times of their directories.
	for _, rel := range []string{"dir%", "."} {
		ts := unix.NsecToTimespec(t0.Add(-24 * time.Hour).UnixNano())
		if err := unix.UtimesNanoAt(unix.AT_FDCWD, filepath.Join(e.src, rel), []unix.Timespec{ts, ts}, 0); err != nil {
			t.Fatal(err)
		}
	}
	// The destination cannot store this name, so the snapshot has a problem.
	e.write(t, strings.Repeat("%", 100), "too long", t0)
	res := e.run(t)
	if res.NameTooLong != 1 {
		t.Fatalf("the result is %+v", res)
	}
	readme := e.content(t, layout.ReadmeName)
	const section = "4. RESTORE THE LATEST STATE"
	target := filepath.Join(t.TempDir(), "restore")
	replace := []string{"/path/to/copy", e.root(), "/path/to/restore", target, "<time>", snapshot.FormatTime(res.Time)}

	if out := runReadme(t, readmeCommands(t, readme, section, "Step 2."), replace...); out != "" {
		t.Errorf("the check of the manifest printed %q", out)
	}
	runReadme(t, readmeCommands(t, readme, section, "Step 3."), replace...)
	step4 := readmeCommands(t, readme, section, "Step 4.")
	if out := runReadme(t, step4, replace...); out != "" {
		t.Errorf("the commands of Step 4 printed %q", out)
	}
	// Step 5 uses the functions of Step 4.
	functions := strings.Join(strings.Split(step4, "\n")[:4], "\n") + "\n"
	listed := runReadme(t, functions+readmeCommands(t, readme, section, "Step 5."), replace...)

	want := treetest.Read(t, e.src)
	delete(want, "socket")
	delete(want, strings.Repeat("%", 100))
	got := treetest.Read(t, filepath.Join(target, sourceName))
	if diff := treetest.Diff(want, got, treetest.DiffOptions{}); len(diff) > 0 {
		t.Errorf("the tree that the commands of README.txt restored differs from the source:\n%s", strings.Join(diff, "\n"))
	}
	wantListed := "file\tname-too-long\tdata/" + strings.Repeat("%25", 100) + "\nsocket\t-\tdata/socket\n"
	if listed != wantListed {
		t.Errorf("Step 5 listed %q, want %q", listed, wantListed)
	}
}

func TestReadme_CommandsOfSection5_RestoreAnOlderStateAndAStateWithInProgress(t *testing.T) {
	t.Parallel()
	needReadmeTools(t)
	e := newEnv(t)
	writeUnusualTree(t, e)
	first := e.run(t)
	firstState := treetest.Read(t, e.src)
	e.write(t, "plain.txt", "changed in the second run", t0.Add(time.Hour))
	e.write(t, "dir%/inner", "changed too", t0.Add(time.Hour))
	e.remove(t, "nl\n")
	e.remove(t, "a")
	e.write(t, "added%", "added", t0.Add(time.Hour))
	second := e.run(t)
	secondState := treetest.Read(t, e.src)
	e.write(t, "plain.txt", "changed in the third run", t0.Add(2*time.Hour))
	e.remove(t, "bad\xff")
	third := e.run(t)
	thirdState := treetest.Read(t, e.src)
	e.write(t, "plain.txt", "changed in a run that stops", t0.Add(3*time.Hour))
	e.write(t, "100%.txt", "changed in a run that stops", t0.Add(3*time.Hour))
	e.remove(t, "added%")
	// The run stops after it replaced a part of the files. The in-progress
	// file then tells the reader to use section 5 for the newest snapshot.
	if _, err := e.runWith(&stopping{inner: e.dest, budget: 6}, nil); !errors.Is(err, errStopped) {
		t.Fatalf("the stopped run returned %v", err)
	}
	if !slices.Contains(e.names(t), layout.InProgressName) {
		t.Fatal("the stopped run left no in-progress file")
	}
	readme := e.content(t, layout.ReadmeName)
	const section = "5. RESTORE AN OLDER STATE"
	step4 := readmeCommands(t, readme, "4. RESTORE THE LATEST STATE", "Step 4.")

	states := map[time.Time]treetest.Tree{first.Time: firstState, second.Time: secondState, third.Time: thirdState}
	for at, want := range states {
		target := filepath.Join(t.TempDir(), "restore")
		replace := []string{"/path/to/copy", e.root(), "/path/to/restore", target, "<time>", snapshot.FormatTime(at)}
		// Step 3 uses the variable of Step 2.
		commands := readmeCommands(t, readme, section, "Step 2.") + readmeCommands(t, readme, section, "Step 3.")
		if out := runReadme(t, commands, replace...); out != "" {
			t.Errorf("snapshot %s: the commands of section 5 printed %q", snapshot.FormatTime(at), out)
		}
		if out := runReadme(t, step4, replace...); out != "" {
			t.Errorf("snapshot %s: the commands of Step 4 printed %q", snapshot.FormatTime(at), out)
		}
		got := treetest.Read(t, filepath.Join(target, sourceName))
		if diff := treetest.Diff(want, got, treetest.DiffOptions{}); len(diff) > 0 {
			t.Errorf("snapshot %s: the tree that the commands of README.txt restored differs:\n%s", snapshot.FormatTime(at), strings.Join(diff, "\n"))
		}
	}
}
