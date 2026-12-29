# 実行の設定

実行の設定は、`zuke` が何をどこに写すかを書いた、ホストの上の JSON のファイルである。`zuke` はホストのファイルだけを読み、Zuke server はホストのファイルを書き換えない。

## 作り方

担当者は、実行の設定を手で書かなくてよい。Zuke server が出力する。

- サービスを登録すると、Zuke server が、ホストへの導入の画面に、最初の実行の設定を表示する。最初の実行の設定には、`service` と `server` だけが書いてある。`zuke scan` は、最初の実行の設定から Zuke server のアドレスと token を読む。
- 担当者がポリシーの調整の画面で保存すると、Zuke server が、ホストへの導入の画面に、`policies` も書いた実行の設定を表示する。担当者は、ホストの実行の設定を置き換える。
- Zuke server は、この文書の全ての field を出力する。担当者は、実行の設定を変えるときに、ホストのファイルではなく、ポリシーの調整の画面で変える。Zuke server が出力した実行の設定で置き換えると、ホストのファイルに手で書いた内容が消えるためである。

保存先は、管理者が Zuke server に登録した一覧から選ぶ ([server.md](server.md) の「管理者が登録するもの」)。担当者が保存先の接続先を調べて書くことは無い。

## 例

最初の実行の設定である。

```json
{
  "service": { "id": "<id>", "label": "<label>" },
  "server": { "url": "https://<zuke server>", "token": "<token>" }
}
```

調整が終わった後の実行の設定である。毎日写して 30 個の snapshot を残すポリシーと、3 日ごとに写して 30 個の snapshot (90 日分) を残すポリシーがある。

```json
{
  "service": { "id": "<id>", "label": "<label>" },
  "server": { "url": "https://<zuke server>", "token": "<token>" },
  "before": [
    { "command": ["/bin/sh", "-c", "/path/to/dump-db.sh > /path/to/dump/db.sql"], "timeout": "1h" }
  ],
  "policies": [
    {
      "name": "daily",
      "every": "1d",
      "keep_snapshots": 30,
      "sources": [
        { "name": "dump", "path": "/path/to/dump" },
        { "name": "uploads", "path": "/path/to/uploads", "exclude": ["tmp/"] }
      ],
      "destination": {
        "name": "<name of a destination registered on the Zuke server>",
        "type": "s3",
        "endpoint": "https://<s3 endpoint>",
        "bucket": "<bucket>",
        "prefix": "<id>"
      }
    },
    {
      "name": "every-3-days",
      "every": "3d",
      "keep_snapshots": 30,
      "sources": [
        { "name": "runs", "path": "/path/to/runs" }
      ],
      "destination": {
        "name": "<name of another destination>",
        "type": "remote",
        "host": "<host name in the ssh configuration>",
        "path": "/path/to/place/<id>"
      }
    }
  ]
}
```

## ファイルの探し方

次の順に探し、最初に見つかった 1 つだけを読む。`zuke scan` も `zuke run` も、同じ探し方をする。

1. `--config <path>`
2. 環境変数 `ZUKE_CONFIG`
3. カレントディレクトリの `zuke.json`

知らない field があるとエラーにする。書き間違いに、起動したときに気づけるようにするためである。

## field

| field | 省略したとき | 説明 |
|---|---|---|
| `service.id` | 省略できない | Zuke server が、サービスを登録したときに発行する UUID。変わらない |
| `service.label` | 省略できない | Zuke server での、サービスの表示の名前の写し。`zuke` は、ログと `README.txt` に書くだけで、動きには使わない。Zuke server で名前を変えても、実行の設定を直さなくてよい |
| `server.url` | 結果を Zuke server に送らない | Zuke server のアドレス |
| `server.token` | `server.url` があるときは省略できない | Zuke server に送るための token。実行の設定に直接書く |
| `before[]` | 何も実行しない | どのポリシーの実行でも、コピーの前に実行するコマンドの配列。ポリシーの `before[]` より先に実行する |
| `policies[]` | `zuke scan` だけが動く | ポリシーの配列 |

`policies[]` の要素の field は次のとおりである。

| field | 省略したとき | 説明 |
|---|---|---|
| `name` | 省略できない | ポリシーの名前。`zuke run --policy <name>` で指定する。保存先での directory の名前にもなるので、名前を変えると、全てを送り直す |
| `every` | 省略できない | 写す間隔。Zuke server が、結果が届かないことを判定するのに使う。crontab の行と合わせる |
| `keep_snapshots` | 省略できない | 残す snapshot の数。残す期間は、`every` と `keep_snapshots` の掛け算で決まる。`every` が `3d` で `keep_snapshots` が 10 なら、30 日分を残す |
| `sources[]` | 省略できない | 写す directory の配列。1 つ以上 |
| `sources[].name` | 省略できない | 保存先の `current/` の下に作る directory の名前。`path` を変えても、`name` が同じなら送り直さない |
| `sources[].path` | 省略できない | 写す directory。symlink のときは、実行の始めに指していた directory を写す |
| `sources[].exclude` | 何も除外しない | 写さないファイルと directory のパターンの配列。別のポリシーで写す directory と、写さない directory が入る。書き方は「exclude のパターン」にある |
| `before[]` | 何も実行しない | そのポリシーの実行だけで、コピーの前に実行するコマンドの配列。トップレベルの `before[]` の後に、書いた順に実行する |
| `destination` | 省略できない | 保存先。1 つのポリシーに 1 つ |
| `max_removed` | `50%` | 1 回の実行で消えるファイルの数の、実行の前に保存先の `current/` にあるファイルの数に対する割合の上限。超えたら、保存先を変えずに失敗として終わる |
| `lock_file` | 実行の設定と同じ directory の `<name>.lock` | 同じポリシーの実行を同時に 1 つだけにするために、`zuke run` が実行の間 lock するファイル。実行の設定の directory のファイルを lock できないときに書く |

`policies[].name` と `sources[].name` に使える文字は、英数字と `.`、`_`、`-` である。保存先の directory の名前になるので、どの保存先にも、変えずに置ける文字だけにする。`policies[].name` は実行の設定の中で、`sources[].name` はポリシーの中で、同じ名前を 2 つ書けない。`destination.name` に使える文字も、英数字と `.`、`_`、`-` である。鍵のファイルの名前になるためである。

ホストの path (`sources[].path`、`lock_file`、`cwd`、`credentials_file`、`local` の `destination.path`) は、絶対 path で書く。cron が `zuke` を起動する directory によって、指す場所が変わらないようにするためである。

`before[]` の要素の field は、トップレベルでもポリシーでも同じである。どちらのコマンドでも、1 つでも失敗したら、`zuke run` は残りを実行せず、何も写さずに、失敗として終わる。

| field | 省略したとき | 説明 |
|---|---|---|
| `command` | 省略できない | 実行するコマンドの配列。shell を通さずに実行する。pipe やリダイレクトが要るときは、`["/bin/sh", "-c", "..."]` のように shell を明示する。Zuke server は、担当者が入力した 1 行を、この形で出力する |
| `cwd` | `zuke` のカレントディレクトリ | 実行するディレクトリ |
| `env` | 足さない | 追加する環境変数の object |
| `timeout` | `1h` | 待つ時間の上限 |

`destination` の field は次のとおりである。

| field | 使う `type` | 説明 |
|---|---|---|
| `name` | 全て | 管理者が Zuke server に登録した保存先の名前。Zuke server は、名前で、実行の結果を、登録した保存先に結び付ける |
| `type` | 全て | `s3` (S3 互換のオブジェクトストレージ)、`remote` (ssh で届く別のホストのパス)、`local` (ホストに mount されたパス) のどれか |
| `endpoint`、`bucket`、`prefix` | `s3` | S3 の接続先と、サービスの置き場。`endpoint` は、`https://<host>` か `https://<host>:<port>` の形で書く。`prefix` は省略できる |
| `region`、`storage_class` | `s3` | 省略できる。storage class は、管理者が保存先を登録するときに決める |
| `credentials_file` | `s3` | S3 の鍵を書いたファイルの path。省略すると、実行の設定と同じ directory の `<name>.credentials` を読む。Zuke server は、担当者がポリシーの調整の画面で path を入力したポリシーにだけ、`credentials_file` を出力する。Zuke server は、ホストの path を知らないためである |
| `host`、`path` | `remote` | ssh の接続先 (ssh の設定のファイルに書いた名前) と、サービスの置き場の directory |
| `path` | `local` | サービスの置き場の directory |

- 実行の設定には、保存先の接続先 (`endpoint` など) も書く。`zuke` が、Zuke server に接続できないときでも写せるようにするためである。
- 保存先の名前は、管理者が登録した名前をそのまま使う。人によって書き方が変わらないようにするためである。
- サービスの置き場の名前は、Zuke server が `service.id` にする。サービスの名前を変えても、置き場を変えないためである。

## duration の書き方

`every` と `timeout` は、`30s`、`5m`、`1h`、`1d` のように、数と単位を並べて書く。`1h30m` のように組み合わせることもできる。

| 単位 | 意味 |
|---|---|
| `s` / `m` / `h` | 秒 / 分 / 時 |
| `d` | 日 (24h) |

## exclude のパターン

`zuke` は、`sources[].exclude` のパターンを、`sources[].path` からの相対 path と、いつも先頭から照合する。パターンに合ったファイルと directory を写さず、合った directory の下をたどらない。

| 記号 | 合うもの |
|---|---|
| `*` | `/` を除く、0 文字以上 |
| `?` | `/` を除く、1 文字 |
| `[...]` | 括弧の中の 1 文字。`[a-z]` は範囲で、`[^a]` は `a` 以外である |
| `**` | 0 個以上の directory。`/` で区切った 1 つ分として書く |
| 末尾の `/` | パターンを directory だけに合わせる |
| `\` | 次の記号を、普通の文字として扱う |

| パターン | 写さないもの |
|---|---|
| `tmp/` | 直下の directory `tmp` |
| `**/tmp/` | どの深さでも、directory `tmp` |
| `*.log` | 直下の、名前が `.log` で終わるファイルと directory |
| `logs/**/*.gz` | `logs` の下の、どの深さでも、名前が `.gz` で終わるファイルと directory |

- どの深さにも合わせるときは、先頭に `**/` を書く。`/` を含まないパターンを、どの深さにも合わせる形にしないのは、書き間違えたときに、写らないファイルができないようにするためである。
- 先頭が `/` か `!` のパターン、`.` か `..` を `/` で区切った 1 つ分として含むパターン、`**` を他の文字と並べたパターン、空のパターンは、エラーにする。絶対 path と、打ち消しのパターンは書けない。
- exclude を足すと、`zuke run` は、足す前に置いたファイルを、消えたファイルとして扱う。

## 秘密情報の渡し方

- Zuke server の token は、実行の設定に直接書く。Zuke server が、token を書き込んだ実行の設定を出力するので、担当者は token のためのファイルを別に作らなくてよい。
- 実行の設定は、所有者だけが読める権限にする。token が書いてあるためである。
- コピーの前のコマンドが使う秘密は、実行の設定に書かず、ホストのファイル (`~/.pgpass` や、コマンドが読む script) に置く。担当者は、`before[]` を Zuke server の画面で入力し、Zuke server は、入力された値を保存する。秘密を入力すると、Zuke server の DB を読めた人に、秘密が渡る。
- `zuke` は、Zuke server に実行の設定の写しを送るときに、token と、`before[].env` の値を取り除く。担当者がホストのファイルに手で書いた値を、Zuke server に送らないためである。`before[].command` は、そのまま送る。
- 保存先の鍵は、実行の設定には書かず、別のファイルに書く。担当者は、管理者から受け取った鍵を、実行の設定と同じ directory の `<保存先の名前>.credentials` に、所有者だけが読める権限で置く。別の場所に置くときは、ポリシーの調整の画面で、鍵のファイルの絶対 path を入力する。
- Zuke server は、保存先の鍵を保存しない。鍵は、管理者が保存先の側で発行して、担当者に渡す。
- S3 の鍵のファイルは、AWS の credentials のファイルと同じ形式で書く。`zuke` が無くても、同じファイルを他の S3 の client に渡して使える。`zuke` は、profile `default` の鍵を使う。ホストの環境変数で、別の profile に変わらないようにするためである。

token で出来るのは、そのサービスの scan の結果と実行の結果を Zuke server に送ることだけである。保存先のデータには届かない。

## 写す directory と保存先の対応

サービスの置き場が `<id>`、ポリシーの名前が `daily`、`sources[].name` が `dump` で、写す directory に `db/a.dump` があるとき、保存先には `<id>/daily/current/dump/db/a.dump` を置く。

- 写す directory の絶対 path は、保存先の名前に使わない。写す directory を別の場所に移しても、全てを送り直さずに済むようにするためである。
- サービスの backup が日ごとの directory を作るときは、最新の日の directory を指す symlink を `path` に書く。日ごとの directory の全てを写すと、同じ中身を日の数だけ置くことになるためである。
