package destination_test

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/destination/destinationtest"
)

func newLocal(t *testing.T) (*destination.Local, string) {
	t.Helper()
	place := t.TempDir()
	d, err := destination.NewLocal(place, "daily")
	if err != nil {
		t.Fatalf("NewLocal returned an error: %v", err)
	}

	return d, filepath.Join(place, "daily")
}

func TestLocal_Conformance(t *testing.T) {
	t.Parallel()
	destinationtest.Run(t, destinationtest.Options{
		New: func(t *testing.T) destination.Destination {
			d, _ := newLocal(t)

			return d
		},
		ReportsMTime: true,
		TooLongName:  "current/" + strings.Repeat("n", 256),
	})
}

func TestCheckName_Name_AcceptsOnlyCleanPathsOfStoredNames(t *testing.T) {
	t.Parallel()
	valid := []string{"a", "current/dump/a b", "current/100%25", "current/%0A", "snapshots/20261224T031500Z.jsonl.gz", "..."}
	for _, name := range valid {
		if err := destination.CheckName(name); err != nil {
			t.Errorf("CheckName(%q) returned an error: %v", name, err)
		}
	}
	invalid := []string{"", "/a", "a/", "a//b", ".", "..", "a/./b", "a/../b", "a\nb", "a%0a", "%41", "a\\b", "\xff"}
	for _, name := range invalid {
		if err := destination.CheckName(name); !errors.Is(err, destination.ErrInvalidName) {
			t.Errorf("CheckName(%q) returned %v, want ErrInvalidName", name, err)
		}
	}
}

func TestNewLocal_MissingPlace_ReturnsErrorAndCreatesNothing(t *testing.T) {
	t.Parallel()
	parent := t.TempDir()
	place := filepath.Join(parent, "not-mounted", "service")
	if _, err := destination.NewLocal(place, "daily"); err == nil {
		t.Fatal("NewLocal returned no error for a place that does not exist")
	}
	entries, err := os.ReadDir(parent)
	if err != nil || len(entries) != 0 {
		t.Fatalf("NewLocal created %v", entries)
	}
}

func TestNewLocal_InvalidArgument_ReturnsError(t *testing.T) {
	t.Parallel()
	place := t.TempDir()
	file := filepath.Join(place, "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	tests := map[string][2]string{
		"relative place":       {"relative/place", "daily"},
		"place is a file":      {file, "daily"},
		"empty sub":            {place, ""},
		"sub with slash":       {place, "a/b"},
		"sub dot":              {place, "."},
		"sub dot dot":          {place, ".."},
		"sub with a nul byte":  {place, "a\x00b"},
		"empty place":          {"", "daily"},
		"place under the file": {filepath.Join(file, "x"), "daily"},
	}
	for label, args := range tests {
		if _, err := destination.NewLocal(args[0], args[1]); err == nil {
			t.Errorf("%s: NewLocal(%q, %q) returned no error", label, args[0], args[1])
		}
	}
}

func TestNewLocal_ValidPlace_DoesNotCreateSubDirectory(t *testing.T) {
	t.Parallel()
	_, root := newLocal(t)
	if _, err := os.Lstat(root); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("NewLocal created the directory of the policy before the first Put: %v", err)
	}
}

func TestLocalPut_File_IsPrivateAndHasNoTemporaryFile(t *testing.T) {
	t.Parallel()
	d, root := newLocal(t)
	mtime := time.Date(2026, 12, 24, 3, 10, 21, 123456789, time.UTC)
	err := d.Put(context.Background(), "current/dump/a b", strings.NewReader("content"), destination.PutOptions{MTime: mtime})
	if err != nil {
		t.Fatalf("Put returned an error: %v", err)
	}
	p := filepath.Join(root, "current", "dump", "a b")
	info, err := os.Lstat(p)
	if err != nil {
		t.Fatalf("the file is not at the expected path: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Errorf("the file has the mode %o, want 0600", info.Mode().Perm())
	}
	if !info.ModTime().Equal(mtime) {
		t.Errorf("the file has the mtime %v, want %v", info.ModTime(), mtime)
	}
	for _, dir := range []string{root, filepath.Join(root, "current"), filepath.Join(root, "current", "dump")} {
		di, err := os.Lstat(dir)
		if err != nil {
			t.Fatal(err)
		}
		if di.Mode().Perm() != 0o700 {
			t.Errorf("the directory %s has the mode %o, want 0700", dir, di.Mode().Perm())
		}
	}
	temps, err := os.ReadDir(filepath.Join(root, "tmp"))
	if err != nil || len(temps) != 0 {
		t.Fatalf("the directory for temporary files has %v (error %v), want no files", temps, err)
	}
}

type errorReader struct{ err error }

func (e errorReader) Read([]byte) (int, error) { return 0, e.err }

func TestLocalPut_Failure_RemovesTemporaryFile(t *testing.T) {
	t.Parallel()
	d, root := newLocal(t)
	ctx := context.Background()
	readErr := errors.New("read error")
	if err := d.Put(ctx, "current/a", errorReader{readErr}, destination.PutOptions{}); !errors.Is(err, readErr) {
		t.Fatalf("Put returned %v, want the error of the reader", err)
	}
	// A directory has the name, so the rename fails after the copy.
	if err := d.Put(ctx, "current/dir/a", strings.NewReader("a"), destination.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := d.Put(ctx, "current/dir", strings.NewReader("x"), destination.PutOptions{}); err == nil {
		t.Fatal("Put to the name of a directory returned no error")
	}
	// A file has the name of a parent directory.
	if err := d.Put(ctx, "current/dir/a/b", strings.NewReader("x"), destination.PutOptions{}); err == nil {
		t.Fatal("Put under the name of a file returned no error")
	}
	temps, err := os.ReadDir(filepath.Join(root, "tmp"))
	if err != nil || len(temps) != 0 {
		t.Fatalf("the directory for temporary files has %v (error %v), want no files", temps, err)
	}
	rc, err := d.Get(ctx, "current/dir/a")
	if err != nil {
		t.Fatalf("Get returned an error: %v", err)
	}
	defer func() { _ = rc.Close() }()
	if data, _ := io.ReadAll(rc); string(data) != "a" {
		t.Fatalf("the failed Puts changed the file to %q", data)
	}
}

func TestLocalCopy_File_IsHardLinkAndHasNoTemporaryFile(t *testing.T) {
	t.Parallel()
	d, root := newLocal(t)
	ctx := context.Background()
	if err := d.Put(ctx, "current/a", strings.NewReader("old"), destination.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := d.Copy(ctx, "current/a", "history/t/a"); err != nil {
		t.Fatalf("Copy returned an error: %v", err)
	}
	// A second copy finds the same file at the name, where a rename does nothing.
	if err := d.Copy(ctx, "current/a", "history/t/a"); err != nil {
		t.Fatalf("the second Copy returned an error: %v", err)
	}
	src, err := os.Lstat(filepath.Join(root, "current", "a"))
	if err != nil {
		t.Fatal(err)
	}
	dst, err := os.Lstat(filepath.Join(root, "history", "t", "a"))
	if err != nil {
		t.Fatalf("the copy is not at the expected path: %v", err)
	}
	if !os.SameFile(src, dst) {
		t.Error("the copy is not a hard link to the source")
	}
	temps, err := os.ReadDir(filepath.Join(root, "tmp"))
	if err != nil || len(temps) != 0 {
		t.Fatalf("the directory for temporary files has %v (error %v), want no files", temps, err)
	}
	// A failed copy leaves no temporary file: a directory has the name.
	if err := d.Put(ctx, "history/u/dir/x", strings.NewReader("x"), destination.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := d.Copy(ctx, "current/a", "history/u/dir"); err == nil {
		t.Fatal("Copy to the name of a directory returned no error")
	}
	temps, err = os.ReadDir(filepath.Join(root, "tmp"))
	if err != nil || len(temps) != 0 {
		t.Fatalf("the directory for temporary files has %v (error %v) after a failed Copy, want no files", temps, err)
	}
}

func TestLocalRemoveTemp_LeftFiles_RemovesOnlyTemporaryFiles(t *testing.T) {
	t.Parallel()
	d, root := newLocal(t)
	ctx := context.Background()
	// RemoveTemp works before the first Put creates the directory.
	if err := d.RemoveTemp(ctx); err != nil {
		t.Fatalf("RemoveTemp on an empty destination returned an error: %v", err)
	}
	if err := d.Put(ctx, "current/a", strings.NewReader("a"), destination.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "tmp", "put-123"), []byte("partial"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := d.RemoveTemp(ctx); err != nil {
		t.Fatalf("RemoveTemp returned an error: %v", err)
	}
	if _, err := os.Lstat(filepath.Join(root, "tmp", "put-123")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("RemoveTemp kept the temporary file: %v", err)
	}
	if err := d.Put(ctx, "current/b", strings.NewReader("b"), destination.PutOptions{}); err != nil {
		t.Fatalf("Put after RemoveTemp returned an error: %v", err)
	}
	var got []string
	for obj, err := range d.List(ctx, "") {
		if err != nil {
			t.Fatal(err)
		}
		got = append(got, obj.Name)
	}
	if !slices.Equal(got, []string{"current/a", "current/b"}) {
		t.Fatalf("List returned %q after RemoveTemp", got)
	}
}

func TestLocal_TemporaryDirectory_IsNotAName(t *testing.T) {
	t.Parallel()
	d, root := newLocal(t)
	ctx := context.Background()
	if err := d.Put(ctx, "current/a", strings.NewReader("a"), destination.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	// A run that stopped can leave a file in the directory for temporary files.
	if err := os.WriteFile(filepath.Join(root, "tmp", "put-123"), []byte("partial"), 0o600); err != nil {
		t.Fatal(err)
	}
	var got []string
	for obj, err := range d.List(ctx, "") {
		if err != nil {
			t.Fatalf("List returned an error: %v", err)
		}
		got = append(got, obj.Name)
	}
	if !slices.Equal(got, []string{"current/a"}) {
		t.Fatalf("List returned %q, want only the file that Put stored", got)
	}
	for _, name := range []string{"tmp", "tmp/put-123", "tmp/x/y"} {
		if err := d.Put(ctx, name, strings.NewReader("x"), destination.PutOptions{}); !errors.Is(err, destination.ErrInvalidName) {
			t.Errorf("Put(%q) returned %v, want ErrInvalidName", name, err)
		}
		if _, err := d.Get(ctx, name); !errors.Is(err, destination.ErrInvalidName) {
			t.Errorf("Get(%q) returned %v, want ErrInvalidName", name, err)
		}
		if err := d.Remove(ctx, name); !errors.Is(err, destination.ErrInvalidName) {
			t.Errorf("Remove(%q) returned %v, want ErrInvalidName", name, err)
		}
		if err := d.Move(ctx, "current/a", name); !errors.Is(err, destination.ErrInvalidName) {
			t.Errorf("Move to %q returned %v, want ErrInvalidName", name, err)
		}
	}
	// Only the directory at the top is reserved.
	for _, name := range []string{"tmpfile", "current/tmp", "history/tmp/a", "tmp.d/a"} {
		if err := d.Put(ctx, name, strings.NewReader("x"), destination.PutOptions{}); err != nil {
			t.Errorf("Put(%q) returned an error: %v", name, err)
		}
	}
}

func TestLocal_RemoveAndMove_DeleteEmptyDirectories(t *testing.T) {
	t.Parallel()
	d, root := newLocal(t)
	ctx := context.Background()
	for _, name := range []string{"current/a/b/c/file", "current/a/keep", "current/x/y/file"} {
		if err := d.Put(ctx, name, strings.NewReader("x"), destination.PutOptions{}); err != nil {
			t.Fatal(err)
		}
	}
	if err := d.Remove(ctx, "current/a/b/c/file"); err != nil {
		t.Fatalf("Remove returned an error: %v", err)
	}
	if _, err := os.Lstat(filepath.Join(root, "current", "a", "b")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("Remove left the empty directory current/a/b: %v", err)
	}
	if _, err := os.Lstat(filepath.Join(root, "current", "a", "keep")); err != nil {
		t.Errorf("Remove deleted a directory that has a file: %v", err)
	}
	if err := d.Move(ctx, "current/x/y/file", "history/t/x/y/file"); err != nil {
		t.Fatalf("Move returned an error: %v", err)
	}
	if _, err := os.Lstat(filepath.Join(root, "current", "x")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("Move left the empty directory current/x: %v", err)
	}
	if err := d.Remove(ctx, "current/a/keep"); err != nil {
		t.Fatal(err)
	}
	if err := d.Remove(ctx, "history/t/x/y/file"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(root); err != nil {
		t.Errorf("Remove deleted the directory of the policy: %v", err)
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if e.Name() != "tmp" {
			t.Errorf("the directory of the policy still has %q", e.Name())
		}
	}
}

func TestLocal_SymbolicLinkAtDestination_IsRefused(t *testing.T) {
	t.Parallel()
	d, root := newLocal(t)
	ctx := context.Background()
	if err := d.Put(ctx, "current/a", strings.NewReader("a"), destination.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	secret := filepath.Join(t.TempDir(), "secret")
	if err := os.WriteFile(secret, []byte("secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(secret, filepath.Join(root, "current", "link")); err != nil {
		t.Fatal(err)
	}
	if rc, err := d.Get(ctx, "current/link"); err == nil {
		_ = rc.Close()
		t.Error("Get followed a symbolic link")
	}
	if err := d.Move(ctx, "current/link", "current/b"); err == nil {
		t.Error("Move moved a symbolic link")
	}
	if err := d.Remove(ctx, "current/link"); err == nil {
		t.Error("Remove deleted a symbolic link")
	}
	var listErr error
	for _, err := range d.List(ctx, "current") {
		if err != nil {
			listErr = err
		}
	}
	if listErr == nil {
		t.Error("List returned no error for a symbolic link")
	}
	if data, err := os.ReadFile(secret); err != nil || string(data) != "secret" {
		t.Errorf("the target of the symbolic link changed: %q, %v", data, err)
	}
}

func TestLocalList_FileThatZukeDidNotPut_ReturnsError(t *testing.T) {
	t.Parallel()
	d, root := newLocal(t)
	ctx := context.Background()
	if err := d.Put(ctx, "current/a", strings.NewReader("a"), destination.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "current", "raw\nname"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	var listErr error
	for _, err := range d.List(ctx, "") {
		if err != nil {
			listErr = err
		}
	}
	if !errors.Is(listErr, destination.ErrInvalidName) {
		t.Fatalf("List returned %v, want an error for the name that is not a stored name", listErr)
	}
}

func TestLocalPut_ZeroMTime_KeepsTimeOfWrite(t *testing.T) {
	t.Parallel()
	d, root := newLocal(t)
	before := time.Now().Add(-time.Minute)
	if err := d.Put(context.Background(), "a", strings.NewReader("a"), destination.PutOptions{}); err != nil {
		t.Fatal(err)
	}
	info, err := os.Lstat(filepath.Join(root, "a"))
	if err != nil {
		t.Fatal(err)
	}
	if info.ModTime().Before(before) {
		t.Fatalf("the file has the mtime %v, want the time of the write", info.ModTime())
	}
}
