# 保存先でのデータの形

`zuke` が保存先に何を置き、どの決まりで書き換えるかを書く。Zuke が無くなっても、保存先だけを見て戻せることを優先する。最新の状態を、元の名前と構造のまま、暗号化も圧縮もせずに置く。保存先の読み取りの権限は、保存先の側で管理する。

## 置くもの

サービスの置き場の下に、ポリシーごとの directory を作る。ポリシーごとに、残す snapshot の数と保存先が違うためである。

```
<place of the service>/<name of the policy>/
  README.txt                         what this place is and how to restore without zuke
  current/<original path>            latest state (a copy of the source directory)
  history/<time>/<original path>     content that the run at <time> replaced or removed
  snapshots/<time>.jsonl.gz          list of all files at the run at <time>
  manifest-sha256.txt                digests of the files in current/
  in-progress                        present while a run is working
  tmp/                               files that a run is writing (not on S3)
```

| 置くもの | 役割 |
|---|---|
| `current/` | 最新の状態の写しである。そのままコピーすれば、最新の状態を戻せる |
| `history/<time>/` | その実行が上書きしたファイルと消したファイルの、前の中身である |
| `snapshots/<time>.jsonl.gz` | その実行の時点の、全ファイルの一覧である。snapshot 1 つが、戻せる時点 1 つになる。書く内容は「snapshot の形式」にある |
| `manifest-sha256.txt` | `current/` のファイルの digest の一覧である。`sha256sum` コマンドの形式で、path を `current/` から書く。ポリシーの directory で `sha256sum -c manifest-sha256.txt` を実行すると、照合できる |
| `README.txt` | 配置の意味と、`zuke` を使わずに戻す手順と、サービスの `label` と、`sources[]` の `name` と `path` を、英語で書く。後で復旧する人が、保存先だけを見て理解できるようにするためである。置き場の名前は UUID なので、どのサービスのデータかは `README.txt` で分かる。`zuke run` は、実行のたびに `README.txt` を書き直す |
| `in-progress` | 保存先を変える前に置き、成功して終わるときに消す。次の実行は、`in-progress` が残っていれば、前の実行が途中で止まったと分かる |
| `tmp/` | 書いている途中のファイルである。ssh で届く保存先と mount されたパスにだけある。`zuke` は、書き終えたファイルを `tmp/` から `current/` などに移す。`zuke run` は、保存先を変える前に、止まった実行が `tmp/` に残したファイルを消す。S3 では、止まった実行が残した、送っている途中の multipart upload を取り消す |

`<time>` は、実行を始めた時刻で、UTC の `20261224T031500Z` の形で書く。名前の順が、時刻の順になる。

写す directory の絶対 path は、保存先の名前に使わない。`current/` の下の名前は、実行の設定の `sources[].name` で決まる ([config.md](config.md) の「写す directory と保存先の対応」)。

## 保存先での名前

`zuke` は、ファイルと directory の名前のうち、保存先で使えない byte を percent-encoding (`%` と、16 進の大文字 2 桁) に変えて、保存先に置く。他の byte は変えない。

| 変える byte | 理由 |
|---|---|
| UTF-8 として読めない byte | S3 の key は UTF-8 でなければならない |
| 制御文字 (0x00 から 0x1F と 0x7F) と backslash | 改行か backslash を含む名前は `sha256sum -c` で照合できず、制御文字を含む key は S3 の一覧で読めないことがある |
| `%` | 保存先での名前から、元の名前を必ず戻せるようにする。`%` を変えないと、`a%0A` という名前と、`a` に改行が続く名前が、保存先で同じ名前になる |

- `a` に改行が続く名前は `a%0A` に、`100%.txt` は `100%25.txt` になる。
- 3 種類の保存先のどれにも、同じ名前で置く。
- snapshot に書く名前 (`path`、symlink の先、xattr の名前) も、同じ決まりで変える。JSON には、UTF-8 として読めない名前を書けないためである。`zuke restore` は、percent-encoding を元に戻した名前で戻す。
- 名前の変え方は、データを置いた後は変えない。変えると、`current/` に置いたファイルの名前と、snapshot の `path` が合わなくなる。
- 名前の変え方は `README.txt` にも書く。

## snapshot の形式

snapshot は、JSON Lines (1 行が 1 つの JSON の object) を gzip で圧縮したファイルである。`zuke` が無くても、`zcat` と `jq` で読める。

1 行目には、snapshot の全体のことを書く。`zuke_snapshot` は形式の版で、`sources` は実行の設定の `sources[]` の `name` と `path` である。

```json
{"zuke_snapshot":1,"time":"20261224T031500Z","service":{"id":"<id>","label":"<label>"},"policy":"daily","sources":[{"name":"dump","path":"/path/to/dump"}]}
```

2 行目からは、1 行に 1 つの path を、`path` の byte の順 (`LC_ALL=C sort` の順) に書く。directory も 1 行に書くので、空の directory も戻せる。

```json
{"path":"dump/db/a.dump","type":"file","mode":"0640","uid":1000,"gid":1000,"user":"<user>","group":"<group>","mtime":"2026-12-24T03:10:21.123456789Z","size":15728640,"sha256":"<digest>"}
```

| field | 書く行 | 内容 |
|---|---|---|
| `path` | 全て | `current/` の下の、保存先での名前 |
| `type` | 全て | `file`、`dir`、`symlink`、`fifo`、`socket`、`char`、`block` のどれか。`zuke` が保存先に中身を置くのは `file` だけである |
| `mode` | 全て | 権限。8 進の文字列で書く |
| `uid`、`gid`、`user`、`group` | 全て | 所有者の番号と名前。名前が分からないときは、`user` と `group` を書かない |
| `mtime` | 全て | RFC 3339 の形の、UTC の時刻。ナノ秒まで書く |
| `xattrs` | xattr があるとき | xattr の名前から、base64 にした値への object。名前が `user.` で始まる xattr だけを書く。他の xattr は、ホストかファイルシステムのもので、サービスのアカウントでは戻せないためである |
| `size`、`sha256` | `file` | 大きさ (byte) と、中身の digest (16 進)。保存先に中身が無いファイルには、`sha256` を書かない |
| `link` | 他の path と hard link になっている `file` | hard link の組の番号。同じ番号の行は、同じファイルである |
| `target` | `symlink` | symlink の先 |
| `problem` | 写せなかったとき | `unreadable` (読めなかった)、`changing` (読んでいる間に変わり続けた)、`name-too-long` (名前が長すぎた) のどれか |

## 写すときの決まり

- 権限、所有者、xattr、symlink、hard link は snapshot に書く。`zuke restore` は、snapshot に書いた値で戻し、保存先のファイルの属性は使わない。S3 の object には権限も所有者も無く、ssh で届く保存先でも所有者を設定できないことがあるためである。
- `zuke run` は、写す元の directory の外のファイルを読まない。symlink は、指す先をたどらずに、symlink として snapshot に書く。写す元をたどるときも、ファイルを読むときも、symlink をたどらずに開く。他のプロセスが、実行の途中で directory を symlink に変えても、symlink の先を保存先に置かないようにするためである。
- `zuke run` は、変わったファイルを見つけるときに、写す元を前回の snapshot と比べる。保存先のファイルとは比べない。保存先の directory をたどるより、snapshot を 1 つ読むほうが速いためである。
- 保存先は、`zuke` だけが書き換える。人が `current/` のファイルを直接変えると、snapshot と食い違い、`zuke verify` を実行するまで気づけない。
- snapshot は、実行ごとに全量を書く。snapshot を 1 つ読むだけで、その時点の全体が分かるようにするためである。
- `zuke run` は、前回の snapshot と path・大きさ・mtime が同じファイルを読まず、前回の digest を使う。前回の snapshot で印 (「写せなかったファイル」) が付いたファイルは、大きさと mtime が同じでも読み直す。
- 変わったファイルは、`current/` の古い中身を `history/<time>/` に copy してから、新しい中身を同じ名前に上書きする。`current/` にファイルが無い状態を作らない。
- 消えたファイルは、`current/` の中身を `history/<time>/` に移す。
- `zuke run` は、写す元の全体を調べ終えてから、保存先を変える。消えたファイルを全て移し終えてから、新しい中身を置く。directory がファイルに変わったときに、置く名前が空いているようにするためである。
- `zuke run` は、全てのファイルの処理を終えてから、snapshot を置き、`manifest-sha256.txt` を書き直し、`in-progress` を消す。snapshot がある時点だけが、戻せる時点である。
- snapshot を置いた後の処理 (`manifest-sha256.txt` の書き直し、`in-progress` の削除、古い時点の削除) に失敗したときは、結果を一部失敗にする。snapshot を置いてあるので、その時点は戻せる。次の実行が、残った処理を行う。
- 元の mtime を、保存先のファイルにも付ける。S3 では object の metadata に、rclone と同じ名前と形式 (`mtime`、秒の小数) で付ける。`zuke` が無くても、rclone で時刻ごと戻せるようにするためである。ssh で届く保存先と mount されたパスでは、ファイルの mtime として付ける。ssh で届く保存先に付けられるのは、秒の単位までである。
- `sources[]` のどれかの directory に、写すものが 1 つも無いときと、消えるファイルの数が、実行の前に `current/` にあるファイルの数に対して、実行の設定の `max_removed` の割合を超えるときは、保存先を何も変えずに、失敗として終わる。写す元の mount が外れたときに、`current/` の全体を `history/` に移さないようにするためである。
- 実行を始めた時刻が、保存先にある一番新しい snapshot の時刻より後でないときは、保存先を何も変えずに、失敗として終わる。過去の時点の内容を、`history/<time>/` の時刻の順に探すためである。

## 写せなかったファイル

写せなかったファイルがあっても、`zuke run` は残りのファイルを写し続け、snapshot を置く。結果は一部失敗になり、一部失敗の時点も戻せる時点である。

| 起きたこと | `zuke run` がすること |
|---|---|
| ファイルを読めなかった | 保存先の前の中身を変えずに残し、snapshot に前回の内容を書いて印を付ける。結果を一部失敗にする |
| directory の一覧を取れなかった | その directory の下のファイルを、読めなかったファイルと同じに扱う。消えたファイルとしては扱わない |
| 写す元をたどった後で、ファイルか、途中の directory が、symlink に変わった | 読めなかったファイルと同じに扱う |
| 読んでいる間に、ファイルの大きさか mtime が変わった | 読み直す。読み直しても変わり続けるときは、最後に読めた中身を置き、snapshot に印を付ける。結果に、変わり続けたファイルの数を入れる |
| 変えた後の名前が、保存先の名前の長さの上限を超えた | 保存先に置かず、snapshot に印を付ける。結果を一部失敗にする |
| 古い中身を置く `history/<time>/` の下の名前が、保存先の名前の長さの上限を超えた | `current/` の中身を変えずに残す。変わったファイルは、snapshot に前回の内容を書いて印を付ける。結果を一部失敗にする |
| 前回の snapshot にあるファイルが、`current/` に無かった | 変わったファイルは、新しい中身を置く。結果を一部失敗にする。前回までの時点では、そのファイルを戻せない |

- snapshot の印は、`problem` の field である (「snapshot の形式」)。
- 読めなかったファイルを消えたファイルとして扱わないのは、読めないだけで消えていないファイルを、`current/` から無くさないためである。
- 名前が長すぎるファイルを、別の短い名前で置かないのは、`current/` をコピーするだけでは戻らないファイルを作らないためである。
- 変わり続けるファイルを置くのは、追記が続くファイルが、1 度も保存先に置かれない状態を作らないためである。置いた中身は、途中で書き換わっている可能性がある。

## 途中で止まった実行の後

途中で止まった実行の後の起動も、普通の 1 回の実行である。

- `zuke run` は、毎回、写す元を最初から調べ、保存先に無いファイルと、保存先と違うファイルだけを送る。止まった実行が置き終えたファイルは保存先にあるので、送り直さない。数日かかる初回の実行が止まっても、送り終えた分は無駄にならない。
- 起動した実行は、新しい時刻の実行である。成功すれば、新しい時刻の snapshot を置く。止まった実行の時刻の snapshot は作らない。
- 普通の実行と違うのは 1 つだけである。`in-progress` が残っているときは、`current/` の一覧を取って、保存先に実際にあるファイルを調べる。止まった実行が `current/` を変えていて、前回の snapshot だけでは保存先の状態が分からないためである。`in-progress` が残っていない実行では、`current/` の一覧を取らない。
- 一覧のファイルの大きさと mtime が、写す元のファイルと同じなら、送り直さない。前回の snapshot に digest が無いファイルは、写す元を読んで digest を計算する。一覧にあって、写す元に無いファイルは、消えたファイルとして `history/<time>/` に移す。
- ssh で届く保存先では、一覧の mtime を、秒の単位で比べる。
- S3 の一覧は、`zuke` が付けた mtime を返さず、S3 の server が object を受け取った時刻を返す。`zuke run` は、一番新しい snapshot より前に受け取った object を、前回の snapshot のとおりとして扱う。一番新しい snapshot より後に受け取った object は、止まった実行が置いた object なので、object ごとの request で mtime を読む。`current/` の全ての object の mtime を読まないのは、object の数だけ request が増えるためである。S3 の server の間で時計がずれていても、止まった実行が置いた object を見落とさないように、一番新しい snapshot の前の 30 分に受け取った object の mtime も読む。
- 止まった実行が `history/<time>/` に移したファイルは、そのまま残す。過去の時点の内容は、後の `history/` から順に探すので、snapshot を置かなかった実行の `history/` も使える。
- 送っている途中だったファイルは、保存先に置かれていないので、先頭から送る。
- 次の起動は、crontab の次の時刻である。待たずにやり直すときは、担当者が手で `zuke run` を実行する。

## 過去の時点の内容

時点 T の path P の中身は、次の順に探す。

1. T より後の `history/<time>/` のうち、time が一番古く、P がある directory の P
2. 1 が無ければ、`current/` の P

時点 T にあった path は、snapshot T に書いてある。

## 古い時点を消す

- `zuke` は、新しいほうから `keep_snapshots` 個の snapshot と、`every` × `keep_snapshots` の期間より新しい snapshot を残し、他の snapshot を消す。数だけで消さないのは、担当者が手で余分に実行したときに、古い時点が予定より早く消えないようにするためである。
- `zuke` は、残す snapshot のうち一番古いものの時刻以前の `history/<time>/` を、directory ごと消す。
- `current/` は消さない。
- `zuke run` は、snapshot を置いて `in-progress` を消した後に、古い時点を消す。消した後に、`history/` の一覧を取って、残ったファイルの数と大きさを数え、Zuke server に送る結果に入れる。

## 引き換えにしたもの

- 名前を変えたファイルと、移した directory は、送り直す。
- 中身が同じファイルが複数の path にあるときは、path ごとに置く。hard link で日ごとの directory を作るサービスの backup では、最新の日の directory だけを写す。
- ファイルが変わるか消えるたびに、S3 では copy が要る。
- ファイルの数だけ object ができる。
