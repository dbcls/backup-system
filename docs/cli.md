# CLI (`zuke`)

`zuke` は、サービスが動くホストで、指定された directory を保存先に写し、結果を Zuke server に送る。この文書には、起動のしかた、コマンド、Zuke server に送るとき、保存先の種類を書く。保存先でのデータの形は [layout.md](layout.md) に、実行の設定は [config.md](config.md) にある。

## 起動のしかた

- `zuke` は Go で書いた 1 つの binary である。担当者は、binary をサービスのアカウントの下に置くだけで導入できる。root は要らない。
- `zuke run` は、サービスのアカウントの crontab から起動する。cron の 1 回の起動が、1 回の backup である。いつ写すかは、crontab の行で決める。
- 失敗した実行の時点は、戻せる時点にならない。`zuke` は失敗を Zuke server に送り、Zuke server が通知する。次の起動が成功すれば、その時点が戻せる時点になる。失敗が続くときは、担当者が原因を調べる。
- `zuke` は、コピーのために、他のツールの binary も container も起動しない。container の起動と終了のたびに、同じホストの他の container の名前解決が短い時間失敗する環境があるためである。例外は、ssh で届く保存先を使うときの `ssh` コマンドである。
- 同じポリシーの実行は、同時に 1 つだけにする。`zuke run` は、実行の間、ポリシーごとの lock のためのファイル (実行の設定の `lock_file`) を lock する。前の実行が終わっていなければ、後の実行は何も写さずに終わる。初回の実行が数日かかっても、日次の実行と重ならないようにするためである。
- `zuke run` は、ホストの `/proc` を使う。symlink をたどらずに開いたファイルの、xattr と directory の一覧を読むためである。
- `zuke run` は、写す directory のファイルを lock しない。別のポリシーの実行と、別の実行の設定を使う実行は、同じホストでも同時に動く。

## コマンド

| コマンド | すること |
|---|---|
| `zuke scan` | 指定した directory の下の、directory ごとのファイルの数と大きさを調べて、Zuke server に送る。担当者は、送った結果を見ながら、画面でポリシーを調整する |
| `zuke run` | ポリシーの 1 回の実行を行う。`--dry-run` を付けると、写すファイルと消えるファイルの一覧と量を表示するだけで、lock を取らず、コピーの前のコマンドを実行せず、保存先を変えない |
| `zuke snapshots` | 保存先にある時点の一覧を表示する |
| `zuke restore` | 選んだ時点の directory かファイルを、保存先から取り出して、`--to <directory>` に戻す。戻す先は、空の directory か、まだ無い directory でなければならない。`--snapshot <time>` を省略すると、最新の時点を戻す。path を並べると、その path のファイルと、その path の directory の下だけを戻す |
| `zuke verify` | 保存先のデータを確かめる。`--sample <percent>` を付けると、その割合のファイルを取り出して digest を照合する |

- `zuke scan` 以外のコマンドは、`--policy <name>` でポリシーを選ぶ。実行の設定は、`--config <path>` で選べる ([config.md](config.md) の「ファイルの探し方」)。
- 終了コードは、成功が 0、失敗が 1、一部失敗が 2 である。同じポリシーの前の実行が終わっていなくて、`zuke run` が何も写さずに終わったときも 0 である。
- `zuke restore` の終了コードは、保存先に中身が無いか、中身の digest が snapshot と合わないファイルがあると 1、snapshot に中身が無いファイルか、印 ([layout.md](layout.md) の「写せなかったファイル」) が付いたファイルがあると 2 である。

## `zuke scan`

`zuke scan <directory>` は、指定した directory の下の全てのファイルをたどり、directory ごとに、ファイルの数と、大きさの合計と、直近 1 日・7 日・30 日に更新されたファイルの大きさの合計と、128 KiB より小さいファイルの数と大きさの合計を調べて、Zuke server に送る。送る形は [api.md](api.md) の「scan の結果」にある。

- `zuke scan` が送るのは、directory の名前、directory ごとの数と大きさ、ホストの名前である。ファイルの名前と中身は送らない。
- `zuke scan` は、`zuke run` と同じたどり方をする。symlink をたどらず、`zuke run` が保存先に中身を置くファイルを数える。ポリシーを決める前に実行するので、実行の設定の `sources[].exclude` は使わない。
- `zuke scan` は、全ての深さの directory を送る。`--depth <n>` を付けると、指定した directory の n 段下までの directory だけを送る。`--depth` を付けても、たどるのは全てのファイルで、送らない directory の大きさは、上の directory に含まれる。深い directory の名前を Zuke server に送りたくないときと、Zuke server が、結果が大きすぎると返したときに使う。
- Zuke server は、直近に更新されたファイルの大きさから、1 日に変わる量を見積もる ([screens.md](screens.md) の「ポリシーの調整」)。写し始めた後は、Zuke server が、実行の結果の実際の値を表示する。
- `zuke scan` は、送った後に、Zuke server が返した、ポリシーの調整の画面の URL を表示する。
- 終了コードは、読めなかった directory かファイルがあると 2、送れなかったときは 1 である。
- Zuke server のアドレスと token の渡し方は 3 つある。

| 渡し方 | 使い方 |
|---|---|
| 実行の設定 | サービスを登録したときに Zuke server が出力した実行の設定を、ホストに置く。`zuke scan` は、実行の設定の `server` を読む |
| コマンドの引数 | 画面に表示されたコマンドを貼り付ける (`zuke scan --server <url> --token <token> <directory>`)。実行している間、token は、同じホストの他のユーザーから見える |
| ファイルに出力 | `zuke scan --output <file> <directory>` でファイルに出力し、担当者が画面から送る。ホストが Zuke server に接続できないときに使う |

## Zuke server に送る

`zuke run` は、実行の開始と結果を Zuke server に送る。送る形は [api.md](api.md) の「実行の開始と結果」にある。

- `zuke run` は、lock を取った後、コピーの前のコマンドを実行する前に、開始を送る。終わるときに、結果を送る。コピーの前のコマンドの失敗と、保存先に接続できない失敗も、結果として送る。
- 同じポリシーの前の実行が終わっていなくて、何も写さなかった `zuke run` は、見送り (`status` が `skipped` の request) を 1 回だけ送る。
- `zuke run --dry-run` と、実行の設定に `server.url` が無い `zuke run` は、何も送らない。`zuke snapshots`・`zuke restore`・`zuke verify` も、何も送らない。
- `zuke` は、Zuke server に接続できなくても写す。送れなかったことは stderr に書き、終了コードは変えない。Zuke server が止まっている間も、backup を続けるためである。
- `zuke` は、実行の開始と結果の response を 10 秒、scan の結果の response を 5 分待つ。接続できないとき、response が返らないとき、Zuke server が今は受け取れないと返したとき ([api.md](api.md) の「共通の決まり」) は、2 回までやり直す。
- やり直す前に待つ時間は、1 回目が 5 秒まで、2 回目が 15 秒までの、ランダムな長さである。多くのホストの `zuke` が、同じ時刻にやり直さないようにするためである。Zuke server が `Retry-After` で 60 秒以下の時間を返したときは、その時間を待つ。60 秒を超える時間を返したときは、やり直さない。
- signal で止められた `zuke run` は、失敗の結果を送ってから終わる。送るのに使う時間は、10 秒までである。
- `zuke run` は、送れなかった開始と結果を、ホストに残さず、後の実行で送り直さない。結果には、実行の後の保存先の状態 (大きさ、残っている snapshot) が入るので、Zuke server は、次の結果で今の状態を表示できる。結果が届かないことは、Zuke server が判定して通知する ([server.md](server.md) の「状態の判定と通知」)。

## 保存先の種類

| 種類 | 実行の設定の `type` | 例 | 置き方 |
|---|---|---|---|
| S3 互換のオブジェクトストレージ | `s3` | 他機関のオブジェクトストレージ、tape デバイスの前に S3 の server を置いたもの、クラウドの S3 | S3 の API で置く |
| ssh で届く別のホストのパス | `remote` | 別の拠点のホストの directory。`zuke` が動くホストには mount されていない | ホストの `ssh` コマンドを起動し、SFTP で置く |
| ホストに mount されたパス | `local` | `zuke` が動くホストから、普通の path として見える directory (NFS、共有ファイルシステム、別のディスク) | ファイルとして書く |

- `zuke` が保存先に求める操作は、置く、取り出す、一覧を取る、copy する、移す、消す、の 6 つである。3 つの種類のどれにも、同じデータの形で置く。
- copy は保存先の中で行い、中身をホストに取り出さない。S3 では server の側の copy を使い、5 GiB を超える object は multipart の copy で copy する。ssh で届く保存先と mount されたパスでは hard link を作り、hard link を作れないときは、読んで書く。
- S3 には移す操作が無いので、copy してから消す。
- `zuke` は、保存先に置いたファイルの中身を書き換えない。中身を変えるときは、別のファイルに書いてから、同じ名前に置き換える。hard link で copy したファイルの中身が、後の実行で変わらないようにするためである。
- ssh で届く保存先では、踏み台と鍵の設定は、担当者が ssh の設定のファイルに書いたものが使われる。`zuke` は、鍵の passphrase も password も尋ねない。相手のホストに `zuke` を入れる必要は無い。
- ssh で届く保存先では、相手のホストが 1 分応答しないと、`ssh` コマンドが終わり、`zuke` は接続が切れたものとして扱う。通知なしに切れた接続を、待ち続けないためである。
- ssh で届く保存先の SFTP の server は、既にあるファイルを 1 回の操作で置き換える拡張 (`posix-rename@openssh.com`) に対応していなければならない。OpenSSH は対応している。`zuke` が、`current/` にファイルが無い状態を作らずに、中身を置き換えるためである。
- ssh で届く保存先と mount されたパスでは、ポリシーの directory の `tmp/` に書いてから、置く名前に変える。書きかけのファイルが、置き終えたファイルに見えないようにするためである。S3 では、大きいファイルを multipart upload で送り、S3 の server が、全ての part を受け取った後で object を置く。
- ssh で届く保存先と mount されたパスでは、`zuke` は、サービスの置き場の directory を作らない。ファイルシステムが mount されていないときに、mount point の下のディスクに書かないようにするためである。サービスの置き場の directory は、管理者が作る。
- ssh で届く保存先と mount されたパスに置くファイルと directory は、所有者だけが読める権限にする。元の権限は snapshot に書いてあり、保存先のファイルの権限には使わない。
- サービスごとに、保存先の資格情報と置き場を分ける。1 つの資格情報が漏れても、他のサービスのデータに届かないようにするためである。

## 確かめる、戻す

- `zuke run` は、置いた中身が、読んだ中身と同じであることを確かめる。S3 では、中身と一緒に checksum を送り、S3 の server が、受け取った中身と checksum が合わないときにエラーを返す。置いた object の大きさは取り直さない。置いた object の数だけ request が増えるためである。ssh で届く保存先と mount されたパスでは、書いたファイルの大きさを、読んだ大きさと照合する。
- `zuke` は、network の切断のような一時の失敗を、間隔を空けて数回やり直す。やり直しても失敗したら、失敗として終わる。
- `zuke verify` は、保存先の一覧を取り、一番新しい snapshot と `current/` の path と大きさが合うことを確かめる。割合を指定すると、その割合のファイルを取り出して digest を照合する。`in-progress` が残っているときは、確かめずに、失敗として終わる。一番新しい snapshot が、`current/` の状態と合わないためである。
- `zuke restore` は、snapshot を読み、path ごとに中身を取り出して、権限・mtime・xattr・symlink・hard link を戻す。ホストを作り直した後でも、`zuke` の binary と実行の設定と資格情報があれば戻せる。
- `zuke restore` は、取り出した中身の digest を snapshot と照合し、合わないファイルを、戻す先に残さない。
- `zuke restore` は、root で実行したときだけ、所有者を戻す。root でないときは、アカウントが属するグループに限って、グループだけを戻す。socket と device は戻さない。
- `zuke restore` は、戻す先の directory の外に、ファイルを作らない。保存先の snapshot を書き換えられても、ホストの他のファイルを上書きされないようにするためである。
- `zuke` が無いときは、`current/` をコピーすれば、最新の状態のファイルの中身が、保存先での名前 ([layout.md](layout.md) の「保存先での名前」) で戻る。権限、symlink、空の directory は、snapshot を読んで戻す。手順とコマンドは、保存先の `README.txt` に書いてある。
