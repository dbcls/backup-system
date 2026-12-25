

1. CONTENT OF THIS DIRECTORY

  current/                   The latest state. current/<name>/ is a
                             copy of the source <name>.
  history/<time>/            The old content of the files that the run
                             at <time> replaced or removed.
  snapshots/<time>.jsonl.gz  The list of all files at the run at <time>.
                             You can restore the state at each <time>
                             that has a snapshot.
  manifest-sha256.txt        The SHA-256 digests of the files in
                             current/.
  in-progress                A run creates this file before it changes
                             this directory and removes this file at
                             the end.
  tmp/                       Files that a run is writing. Ignore them.

<time> is the start time of a run in Coordinated Universal Time (UTC).
Example: 20261224T031500Z

zuke does not encrypt the files. zuke does not compress the files in
current/ and history/.

If the file "in-progress" exists, then a run is working now, or a run
stopped before the end. In both cases, current/ can be newer than the
newest snapshot and newer than manifest-sha256.txt. Use the procedure
of section 5 to restore the newest snapshot.

Do not change the files in this directory. Only zuke changes them.


2. FILE NAMES

zuke replaces some bytes of a name with "%" and two hexadecimal digits.
Example: the name "100%.txt" becomes "100%25.txt".

zuke replaces these bytes:

  - "%"
  - control characters (0x00 to 0x1F, and 0x7F)
  - the backslash
  - bytes that are not valid UTF-8

zuke does not replace other bytes. current/, history/, and the
snapshots use the replaced names. To get the original name, replace
each "%XX" with the byte that has the hexadecimal value XX.


3. SNAPSHOTS

A snapshot is a gzip file of JSON Lines. Each line is one JSON object.
You can read a snapshot with zcat and jq:

  zcat snapshots/<time>.jsonl.gz | jq .

The first line describes the run: the time, the service, the policy,
and the sources. Each other line describes one path.

  path     The path under current/. The path starts with the name of
           the source.
  type     file, dir, symlink, fifo, socket, char, or block.
           Only a "file" has content in current/.
  mode     The permissions, in octal.
  uid, gid, user, group
           The owner.
  mtime    The modification time.
  xattrs   The extended attributes. zuke replaces the bytes of each
           name in the same way as file names. Each value is in Base64.
  size     The size of the content, in bytes.
  sha256   The SHA-256 digest of the content. If the line of a file
           has no sha256, then this directory does not have the
           content of the file.
  link     Lines of one snapshot with the same number are hard links
           to one file.
  target   The target of a symbolic link. zuke replaces the bytes of
           the target in the same way as file names.
  problem  zuke did not copy the file correctly in this run.
           unreadable:    zuke did not read the file. If the line has
                          a sha256, then the content is from an older
                          run.
           changing:      the file changed while zuke read the file.
           name-too-long: the name is too long for this storage.


4. RESTORE THE LATEST STATE

If the file "in-progress" exists, then use section 5.

You need bash, jq, zcat, and the GNU versions of sha256sum, find, tac,
and touch. Run the commands of all steps in one bash session, because
a later step uses the variables and the functions of an earlier step.
Use absolute paths for /path/to/copy and /path/to/restore.

Step 1. Copy this directory to a local disk. Use a tool for the storage
that has this directory. Examples: "rclone copy", "aws s3 sync",
"rsync -a", "cp -R". You need current/, manifest-sha256.txt, and the
newest file in snapshots/.

Step 2. Check the content of the files. The command prints nothing
when all files are correct.

  cd /path/to/copy
  sha256sum -c --quiet manifest-sha256.txt

Step 3. Copy the files to a new directory.

  mkdir /path/to/restore
  cp -R /path/to/copy/current/. /path/to/restore/

/path/to/restore/<name>/ now has the content of the files of the
source <name>. The names are the replaced names. If you need only the
content, then stop here.

Step 4. Restore the original names, the directories, the symbolic
links, the FIFOs, the hard links, the modification times, and the
permissions. Set S to the newest file in snapshots/. Run these commands
one time only. The commands print nothing when they work. If a command
fails, then run "chmod -R u+w /path/to/restore", delete
/path/to/restore, and start again.

  S=/path/to/copy/snapshots/<time>.jsonl.gz
  cd /path/to/restore
  name() { printf -v "$1" '%b' "${2//%/\\x}"; }
  rows() { zcat "$S" | jq -r "select($1) | $2"; }

  find . -depth -name '*%*' | while IFS= read -r p; do
    name n "${p##*/}"; mv -- "$p" "${p%/*}/$n"
  done

  rows '.type == "dir"' '.path' | while IFS= read -r p; do
    name p "$p"; mkdir -p -- "$p"
  done

  rows '.type == "symlink"' '.path, .target, .mtime' |
  while IFS= read -r p && IFS= read -r t && IFS= read -r m; do
    name p "$p"; name t "$t"; ln -s -- "$t" "$p"
    touch -h -m -d "$m" -- "$p"
  done

  rows '.type == "fifo"' '.path' | while IFS= read -r p; do
    name p "$p"; mkfifo -- "$p"
  done

  declare -A first
  rows '.link and .sha256' '.link, .sha256, .path' |
  while IFS= read -r l && IFS= read -r h && IFS= read -r p; do
    name p "$p"; k=$l:$h
    if [[ -n ${first[$k]} ]]; then ln -f -- "${first[$k]}" "$p"
    else first[$k]=$p; fi
  done

  rows '.type == "dir" or .type == "fifo" or .sha256' \
       '.mtime, .mode, .path' | tac |
  while IFS= read -r p && IFS= read -r m && IFS= read -r t; do
    name p "$p"; touch -c -m -d "$t" -- "$p"; chmod "$m" -- "$p"
  done

Step 5. List the paths that need attention: files without content,
files with a problem, sockets, and device files. The output has the
type, the problem, and the replaced name.

  rows '.path and (.problem or (.type == "file" and (.sha256 | not)) or
        .type == "socket" or .type == "char" or .type == "block")' \
       '[.type, .problem // "-", .path] | @tsv'

This directory does not have the data to create sockets and device
files.

The commands do not restore the owners and the extended attributes.
The snapshot has the values (uid, gid, xattrs). Only the user root can
set an owner. Set the owner before the permissions, because a change of
the owner removes the setuid and setgid permissions.


5. RESTORE AN OLDER STATE

Use this procedure to restore the snapshot of the time T. T is the
<time> in the name of the snapshot.

The snapshot of T lists the paths that existed at T. zuke keeps the
content of the path P at T in one of these files:

  1. history/<time>/P, where <time> is the oldest <time> after T for
     which the file exists.
  2. current/P, if no history/<time>/P exists for a <time> after T.

Step 1. Copy this directory to a local disk. You need current/,
history/, and snapshots/T.jsonl.gz. If history/ does not exist, then
all content is in current/.

Step 2. Copy the content of the files at T to a new directory. Run the
commands of all steps in one bash session. Use absolute paths for
/path/to/copy and /path/to/restore.

  T=<time>
  S=/path/to/copy/snapshots/$T.jsonl.gz
  cd /path/to/copy
  mkdir /path/to/restore
  zcat "$S" | jq -r 'select(.sha256) | .path' |
  while IFS= read -r p; do
    src=current/$p
    for h in history/*/; do
      h=${h%/}
      if [[ ${h#history/} > $T && -f $h/$p ]]; then
        src=$h/$p; break
      fi
    done
    mkdir -p -- "/path/to/restore/${p%/*}"
    cp -- "$src" "/path/to/restore/$p"
  done

Step 3. Check the content of the files. The command prints nothing
when all files are correct.

  zcat "$S" | jq -r 'select(.sha256) | "\(.sha256)  \(.path)"' |
  (cd /path/to/restore && sha256sum -c --quiet)

Step 4. Do Step 4 and Step 5 of section 4. Use the snapshot of T for S.
