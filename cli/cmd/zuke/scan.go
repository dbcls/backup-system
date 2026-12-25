package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	"github.com/dbcls/backup-system/cli/internal/api"
	"github.com/dbcls/backup-system/cli/internal/config"
	"github.com/dbcls/backup-system/cli/internal/scan"
)

// scan measures the directories under a directory and sends the result to
// the Zuke server or writes it to a file.
func (a *app) scan(args []string) int {
	fs := flag.NewFlagSet("scan", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	configPath := fs.String("config", "", "")
	serverURL := fs.String("server", "", "")
	token := fs.String("token", "", "")
	output := fs.String("output", "", "")
	depth := fs.Int("depth", scan.AllDepths, "")
	fail := func(err error) int {
		fmt.Fprintf(a.stderr, "zuke scan: %v\n", err)

		return exitFailure
	}
	if err := fs.Parse(args); err != nil {
		return fail(fmt.Errorf("%w (see zuke help)", err))
	}
	switch fs.NArg() {
	case 0:
		return fail(errors.New("<directory> is required"))
	case 1:
	default:
		return fail(fmt.Errorf("unexpected argument %q: scan takes one directory, after the flags", fs.Arg(1)))
	}
	depthSet := false
	fs.Visit(func(f *flag.Flag) { depthSet = depthSet || f.Name == "depth" })
	if depthSet && *depth < 0 {
		return fail(errors.New("--depth: the number of levels must be 0 or more"))
	}
	client, err := a.scanClient(*configPath, *serverURL, *token, *output)
	if err != nil {
		return fail(err)
	}
	root, err := filepath.Abs(fs.Arg(0))
	if err != nil {
		return fail(err)
	}
	host, _ := os.Hostname()
	opts := scan.Options{Root: root, Depth: *depth, Now: a.now(), Version: version, Host: host, Log: a.stderr}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	var summary *scan.Summary
	if client == nil {
		summary, err = a.scanToFile(ctx, opts, *output)
	} else {
		summary, err = a.scanToServer(ctx, opts, client)
	}
	if err != nil {
		return fail(err)
	}
	if summary.Total.Unreadable > 0 {
		return exitPartial
	}

	return exitOK
}

// scanClient returns the client for the Zuke server, or nil when scan
// writes the result to a file.
func (a *app) scanClient(configPath, serverURL, token, output string) (*api.Client, error) {
	switch {
	case output != "":
		if serverURL != "" || token != "" {
			return nil, errors.New("--output writes a file and sends nothing: do not use it with --server and --token")
		}

		return nil, nil
	case serverURL != "" || token != "":
		if serverURL == "" || token == "" {
			return nil, errors.New("--server <url> and --token <token> are required together")
		}
		if err := config.CheckServerURL(serverURL); err != nil {
			return nil, fmt.Errorf("--server: %w", err)
		}

		return a.client(serverURL, token), nil
	}
	path, err := config.Find(configPath, a.getenv)
	if err != nil {
		return nil, fmt.Errorf("%w, or use --server and --token, or --output", err)
	}
	cfg, err := config.Load(path)
	if err != nil {
		return nil, err
	}
	if cfg.Server.URL == "" {
		return nil, fmt.Errorf("%s has no server.url: use --server and --token, or --output", path)
	}

	return a.client(cfg.Server.URL, cfg.Server.Token), nil
}

// scanToFile writes the scan result to the file at output. The file gets
// its name only when the result is complete.
func (a *app) scanToFile(ctx context.Context, opts scan.Options, output string) (*scan.Summary, error) {
	tmp, err := os.CreateTemp(filepath.Dir(output), ".zuke-scan-*")
	if err != nil {
		return nil, err
	}
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmp.Name())
	}()
	summary, err := writeScan(ctx, opts, tmp)
	if err != nil {
		return nil, err
	}
	if err := tmp.Close(); err != nil {
		return nil, fmt.Errorf("write the scan result: %w", err)
	}
	if err := os.Rename(tmp.Name(), output); err != nil {
		return nil, err
	}
	a.printScan(opts, summary)
	fmt.Fprintf(a.stdout, "wrote the scan result to %s: send it from the page of the service at the Zuke server\n", output)

	return summary, nil
}

// scanToServer writes the scan result to a working file and sends the file.
// The scan result of a large directory does not fit in memory.
func (a *app) scanToServer(ctx context.Context, opts scan.Options, client *api.Client) (*scan.Summary, error) {
	tmp, err := os.CreateTemp("", "zuke-scan-*")
	if err != nil {
		return nil, err
	}
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmp.Name())
	}()
	summary, err := writeScan(ctx, opts, tmp)
	if err != nil {
		return nil, err
	}
	size, err := tmp.Seek(0, io.SeekCurrent)
	if err != nil {
		return nil, err
	}
	a.printScan(opts, summary)
	url, err := client.PostScan(ctx, tmp, size)
	switch {
	case api.TooLarge(err):
		return nil, fmt.Errorf("%w: scan again with --depth <n> to send the directories of n levels only", err)
	case err != nil:
		return nil, fmt.Errorf("%w: to send the result from a browser, scan again with --output <file>", err)
	}
	fmt.Fprintln(a.stdout, "sent the scan result to the Zuke server")
	if url != "" {
		fmt.Fprintf(a.stdout, "adjust the policies at %s\n", url)
	}

	return summary, nil
}

func writeScan(ctx context.Context, opts scan.Options, f *os.File) (*scan.Summary, error) {
	w := bufio.NewWriterSize(f, 1<<20)
	summary, err := scan.Run(ctx, opts, w)
	if err != nil {
		return nil, err
	}
	if err := w.Flush(); err != nil {
		return nil, fmt.Errorf("write the scan result: %w", err)
	}

	return summary, nil
}

func (a *app) printScan(opts scan.Options, summary *scan.Summary) {
	total := summary.Total
	fmt.Fprintf(a.stdout, "scanned %s: %d directories, %d files, %d bytes\n", opts.Root, summary.Directories, total.Files, total.Size)
	fmt.Fprintf(a.stdout, "changed in the last day: %d bytes, in the last 7 days: %d bytes, in the last 30 days: %d bytes\n",
		total.Changed.Day1, total.Changed.Day7, total.Changed.Day30)
	if total.Unreadable > 0 {
		fmt.Fprintf(a.stdout, "zuke could not read %d directories or files: the numbers can be too small\n", total.Unreadable)
	}
}
