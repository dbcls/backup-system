# 実行の設定

実行の設定は、`zuke` が何をどこに写すかを書いた、ホストの上の JSON のファイルである。`zuke` はホストのファイルだけを読み、Zuke server はホストのファイルを書き換えない。

## 作り方

担当者は、実行の設定を手で書かなくてよい。Zuke server が出力する。

- サービスを登録したときに、Zuke server が最初の実行の設定を出力する。最初の実行の設定には、`service` と `server` だけが書いてある。`zuke scan` は、最初の実行の設定から Zuke server のアドレスと token を読む。
- ポリシーを調整する画面で調整が終わると、Zuke server が、`policies` も書いた実行の設定を出力する。担当者は、ホストの実行の設定を置き換える。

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
    { "command": ["/path/to/dump-db.sh"], "timeout": "1h" }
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
        "prefix": "<id>",
        "credentials_file": "/path/to/zuke/<destination>.credentials"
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
| `sources[].path` | 省略できない | 写す directory。symlink のときは、指す先の directory を写す |
| `sources[].exclude` | 何も除外しない | 写さないファイルのパターンの配列。別のポリシーで写す directory と、写さない directory が入る |
| `before[]` | 何も実行しない | そのポリシーの実行だけで、コピーの前に実行するコマンドの配列。トップレベルの `before[]` の後に、書いた順に実行する |
| `destination` | 省略できない | 保存先。1 つのポリシーに 1 つ |
| `max_removed` | `50%` | 1 回の実行で消えるファイルの割合の上限。超えたら、保存先を変えずに失敗として終わる |
| `lock_file` | 実行の設定と同じ directory の `<name>.lock` | 同じポリシーの実行を同時に 1 つだけにするために、`zuke run` が実行の間 lock するファイル。実行の設定の directory のファイルを lock できないときに書く |

`before[]` の要素の field は、トップレベルでもポリシーでも同じである。どちらのコマンドでも、1 つでも失敗したら、`zuke run` は残りを実行せず、何も写さずに、失敗として終わる。

| field | 省略したとき | 説明 |
|---|---|---|
| `command` | 省略できない | 実行するコマンドの配列。shell を通さずに実行する。pipe やリダイレクトが要るときは、`["/bin/sh", "-c", "..."]` のように shell を明示する |
| `cwd` | `zuke` のカレントディレクトリ | 実行するディレクトリ |
| `env` | 足さない | 追加する環境変数の object |
| `timeout` | `1h` | 待つ時間の上限 |

`destination` の field は次のとおりである。

| field | 使う `type` | 説明 |
|---|---|---|
| `name` | 全て | 管理者が Zuke server に登録した保存先の名前。Zuke server は、結果と一覧に、保存先の名前を表示する |
| `type` | 全て | `s3` (S3 互換のオブジェクトストレージ)、`remote` (ssh で届く別のホストのパス)、`local` (ホストに mount されたパス) のどれか |
| `endpoint`、`bucket`、`prefix` | `s3` | S3 の接続先と、サービスの置き場 |
| `region`、`storage_class` | `s3` | 省略できる。storage class は、管理者が保存先を登録するときに決める |
| `credentials_file` | `s3` | S3 の鍵を書いたファイルの path |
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

## 秘密情報の渡し方

- Zuke server の token は、実行の設定に直接書く。Zuke server が、token を書き込んだ実行の設定を出力するので、担当者は token のためのファイルを別に作らなくてよい。
- 実行の設定は、所有者だけが読める権限にする。token が書いてあるためである。
- `zuke` は、Zuke server に実行の設定の写しを送るときに、token を取り除く。
- 保存先の鍵は、実行の設定には書かず、別のファイルに書く。実行の設定には、ファイルの path だけを書く。担当者は、管理者から受け取った鍵を、実行の設定に書いてある path のファイルに、所有者だけが読める権限で置く。
- Zuke server は、保存先の鍵を保存しない。鍵は、管理者が保存先の側で発行して、担当者に渡す。
- S3 の鍵のファイルは、AWS の credentials のファイルと同じ形式で書く。`zuke` が無くても、同じファイルを他の S3 の client に渡して使える。

token で出来るのは、そのサービスの scan の結果と実行の結果を Zuke server に送ることだけである。保存先のデータには届かない。

## 写す directory と保存先の対応

サービスの置き場が `<id>`、ポリシーの名前が `daily`、`sources[].name` が `dump` で、写す directory に `db/a.dump` があるとき、保存先には `<id>/daily/current/dump/db/a.dump` を置く。

- 写す directory の絶対 path は、保存先の名前に使わない。写す directory を別の場所に移しても、全てを送り直さずに済むようにするためである。
- サービスの backup が日ごとの directory を作るときは、最新の日の directory を指す symlink を `path` に書く。日ごとの directory の全てを写すと、同じ中身を日の数だけ置くことになるためである。
