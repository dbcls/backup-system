package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"math/rand/v2"
	"os"
	"os/signal"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/dbcls/backup-system/cli/internal/backup"
	"github.com/dbcls/backup-system/cli/internal/config"
	"github.com/dbcls/backup-system/cli/internal/destination"
	"github.com/dbcls/backup-system/cli/internal/hook"
	"github.com/dbcls/backup-system/cli/internal/layout"
	"github.com/dbcls/backup-system/cli/internal/lockfile"
	"github.com/dbcls/backup-system/cli/internal/restore"
	"github.com/dbcls/backup-system/cli/internal/snapshot"
	"github.com/dbcls/backup-system/cli/internal/verify"
)

// invocation is one call of a subcommand that works on a policy.
type invocation struct {
	flags  *flag.FlagSet
	config *config.Config
	policy *config.Policy
	// dest is the destination after open returned it.
	dest destination.Destination
}

// open opens the destination of the policy. The subcommand closes it at its
// end.
func (inv *invocation) open(ctx context.Context) (destination.Destination, error) {
	dest, err := openDestination(ctx, inv.policy)
	if err != nil {
		return nil, err
	}
	inv.dest = dest

	return dest, nil
}

func (inv *invocation) close() {
	if closer, ok := inv.dest.(io.Closer); ok {
		_ = closer.Close()
	}
}

// command parses the arguments of a subcommand, runs it, and returns the
// exit status. define adds the flags of the subcommand and returns the
// function that runs it.
func (a *app) command(name string, args []string, define func(fs *flag.FlagSet) func(context.Context, *invocation) (int, error)) int {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	configPath := fs.String("config", "", "")
	policyName := fs.String("policy", "", "")
	body := define(fs)
	fail := func(err error) int {
		fmt.Fprintf(a.stderr, "zuke %s: %v\n", name, err)

		return exitFailure
	}
	if err := fs.Parse(args); err != nil {
		return fail(fmt.Errorf("%w (see zuke help)", err))
	}
	if *policyName == "" {
		return fail(errors.New("--policy <name> is required"))
	}
	path, err := config.Find(*configPath, a.getenv)
	if err != nil {
		return fail(err)
	}
	cfg, err := config.Load(path)
	if err != nil {
		return fail(err)
	}
	policy, ok := cfg.Policy(*policyName)
	if !ok {
		names := make([]string, 0, len(cfg.Policies))
		for i := range cfg.Policies {
			names = append(names, cfg.Policies[i].Name)
		}

		return fail(fmt.Errorf("the configuration file has no policy %q (it has: %s)", *policyName, strings.Join(names, ", ")))
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	inv := &invocation{flags: fs, config: cfg, policy: policy}
	defer inv.close()
	code, err := body(ctx, inv)
	if err != nil {
		return fail(err)
	}

	return code
}

func openDestination(ctx context.Context, p *config.Policy) (destination.Destination, error) {
	d := p.Destination
	switch d.Type {
	case config.TypeS3:
		return destination.NewS3(destination.S3Config{
			Endpoint:        d.Endpoint,
			Region:          d.Region,
			Bucket:          d.Bucket,
			Place:           d.Prefix,
			StorageClass:    d.StorageClass,
			CredentialsFile: d.CredentialsFile,
		}, p.Name)
	case config.TypeRemote:
		return destination.NewRemote(ctx, d.Host, d.Path, p.Name)
	case config.TypeLocal:
		return destination.NewLocal(d.Path, p.Name)
	default:
		return nil, fmt.Errorf("this zuke cannot use a destination of the type %q", d.Type)
	}
}

func noArguments(fs *flag.FlagSet) error {
	if fs.NArg() > 0 {
		return fmt.Errorf("unexpected argument %q", fs.Arg(0))
	}

	return nil
}

func (a *app) runPolicy(fs *flag.FlagSet) func(context.Context, *invocation) (int, error) {
	dryRun := fs.Bool("dry-run", false, "")

	return func(ctx context.Context, inv *invocation) (int, error) {
		if err := noArguments(fs); err != nil {
			return 0, err
		}
		now := a.now()
		var res *backup.Result
		if *dryRun {
			var err error
			if res, err = a.copy(ctx, inv, now, true); err != nil {
				return 0, err
			}
			a.reportRun(res, true)
		} else {
			rep := a.newReporter(inv, now)
			lock, err := lockfile.Acquire(inv.policy.LockFile)
			if errors.Is(err, lockfile.ErrLocked) {
				fmt.Fprintf(a.stderr, "zuke run: another run of the policy %q is working: this run copies nothing\n", inv.policy.Name)
				rep.skipped(ctx)

				return exitOK, nil
			}
			if err != nil {
				return 0, rep.failed(ctx, err)
			}
			defer func() { _ = lock.Release() }()
			rep.started(ctx)
			if res, err = a.copy(ctx, inv, now, false); err != nil {
				return 0, rep.failed(ctx, err)
			}
			// The run prints its numbers before it waits for the Zuke server.
			a.reportRun(res, false)
			rep.finished(ctx, res)
		}
		if res.Partial() {
			return exitPartial, nil
		}

		return exitOK, nil
	}
}

// copy opens the destination, runs the commands before the copy, and
// performs the run. A dry run runs no command.
func (a *app) copy(ctx context.Context, inv *invocation, now time.Time, dryRun bool) (*backup.Result, error) {
	dest, err := inv.open(ctx)
	if err != nil {
		return nil, err
	}
	opts := backup.Options{
		Service:     inv.config.Service,
		Policy:      inv.policy,
		Destination: dest,
		Now:         now,
		DryRun:      dryRun,
		Version:     version,
		Log:         a.stderr,
	}
	if dryRun {
		opts.List = a.stdout
	} else {
		commands := slices.Concat(inv.config.Before, inv.policy.Before)
		if err := hook.Run(ctx, commands, a.stdout, a.stderr); err != nil {
			return nil, fmt.Errorf("%w: zuke copies nothing", err)
		}
	}

	return backup.Run(ctx, opts)
}

func (a *app) reportRun(res *backup.Result, dryRun bool) {
	if res.AfterStoppedRun {
		fmt.Fprintln(a.stdout, "the run before this run stopped before the end: zuke listed the destination")
	}
	if dryRun {
		fmt.Fprintf(a.stdout, "dry run: %d new, %d changed, %d removed, %d unchanged files; the destination is not changed\n",
			res.New, res.Changed, res.Removed, res.Unchanged)
	} else {
		fmt.Fprintf(a.stdout, "snapshot %s: %d files, %d bytes\n", snapshot.FormatTime(res.Time), res.Files, res.Bytes)
		fmt.Fprintf(a.stdout, "sent %d files, %d bytes (%d new, %d changed, %d removed, %d unchanged)\n",
			res.SentFiles, res.SentBytes, res.New, res.Changed, res.Removed, res.Unchanged)
	}
	if res.Unreadable+res.Changing+res.NameTooLong+res.MissingAtDestination > 0 {
		fmt.Fprintf(a.stdout, "problems: %d unreadable, %d changing, %d name too long, %d missing at the destination\n",
			res.Unreadable, res.Changing, res.NameTooLong, res.MissingAtDestination)
	}
	for _, t := range res.RemovedSnapshots {
		fmt.Fprintf(a.stdout, "removed the old snapshot %s\n", snapshot.FormatTime(t))
	}
	if res.FinishErr != nil {
		fmt.Fprintf(a.stdout, "the snapshot is stored, but the work after it failed: %v\n", res.FinishErr)
	}
}

func (a *app) snapshots(fs *flag.FlagSet) func(context.Context, *invocation) (int, error) {
	return func(ctx context.Context, inv *invocation) (int, error) {
		if err := noArguments(fs); err != nil {
			return 0, err
		}
		dest, err := inv.open(ctx)
		if err != nil {
			return 0, err
		}
		times, err := layout.Snapshots(ctx, dest)
		if err != nil {
			return 0, err
		}
		for _, t := range times {
			fmt.Fprintln(a.stdout, snapshot.FormatTime(t))
		}
		inProgress, err := layout.InProgress(ctx, dest)
		if err != nil {
			return 0, err
		}
		if inProgress {
			fmt.Fprintln(a.stderr, "zuke snapshots: a run is working or stopped before the end")
		}

		return exitOK, nil
	}
}

func (a *app) restore(fs *flag.FlagSet) func(context.Context, *invocation) (int, error) {
	to := fs.String("to", "", "")
	snapshotTime := fs.String("snapshot", "", "")

	return func(ctx context.Context, inv *invocation) (int, error) {
		if *to == "" {
			return 0, errors.New("--to <directory> is required")
		}
		opts := restore.Options{Target: *to, Paths: fs.Args(), Log: a.stderr}
		if *snapshotTime != "" {
			t, err := snapshot.ParseTime(*snapshotTime)
			if err != nil {
				return 0, fmt.Errorf("--snapshot: %w", err)
			}
			opts.Time = t
		}
		var err error
		if opts.Destination, err = inv.open(ctx); err != nil {
			return 0, err
		}
		res, err := restore.Run(ctx, opts)
		if err != nil {
			return 0, err
		}
		fmt.Fprintf(a.stdout, "restored the snapshot %s to %s\n", snapshot.FormatTime(res.Time), *to)
		fmt.Fprintf(a.stdout, "%d files (%d bytes), %d hard links, %d directories, %d symbolic links, %d FIFOs\n",
			res.Files, res.Bytes, res.HardLinks, res.Dirs, res.Symlinks, res.FIFOs)
		if res.NoContent+res.Problems+res.Special+res.Failed > 0 {
			fmt.Fprintf(a.stdout, "not restored: %d files without content in the snapshot, %d sockets and devices, %d files with wrong or missing content at the destination\n",
				res.NoContent, res.Special, res.Failed)
			fmt.Fprintf(a.stdout, "restored with a problem that the snapshot records: %d files\n", res.Problems)
		}
		if res.OwnersKept+res.XattrsKept > 0 {
			fmt.Fprintf(a.stdout, "attributes that this account or this file system cannot set: the owner of %d paths, the extended attributes of %d paths\n",
				res.OwnersKept, res.XattrsKept)
		}
		switch {
		case res.Failed > 0:
			return exitFailure, nil
		case res.Partial():
			return exitPartial, nil
		default:
			return exitOK, nil
		}
	}
}

func (a *app) verify(fs *flag.FlagSet) func(context.Context, *invocation) (int, error) {
	sample := fs.String("sample", "", "")

	return func(ctx context.Context, inv *invocation) (int, error) {
		if err := noArguments(fs); err != nil {
			return 0, err
		}
		opts := verify.Options{Log: a.stderr}
		if *sample != "" {
			percent, err := verify.ParsePercent(*sample)
			if err != nil {
				return 0, fmt.Errorf("--sample: %w", err)
			}
			opts.Sample = func() bool { return rand.IntN(100) < percent } //nolint:gosec // The choice of files needs no secret.
		}
		var err error
		if opts.Destination, err = inv.open(ctx); err != nil {
			return 0, err
		}
		res, err := verify.Run(ctx, opts)
		if err != nil {
			return 0, err
		}
		fmt.Fprintf(a.stdout, "snapshot %s: %d files, %d read\n", snapshot.FormatTime(res.Time), res.Files, res.Read)
		if !res.OK() {
			fmt.Fprintf(a.stdout, "differences: %d missing, %d not in the snapshot, %d with another size, %d with another content\n",
				res.Missing, res.Extra, res.WrongSize, res.WrongDigest)

			return exitFailure, nil
		}
		fmt.Fprintln(a.stdout, "the destination has the files of the snapshot")

		return exitOK, nil
	}
}
