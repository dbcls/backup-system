# Zuke server の API

`zuke` が Zuke server に送る request と、Zuke server が返す response の形を書く。`zuke` が送るのは、scan の結果と、実行の開始と結果である。`zuke` がいつ送るかは [cli.md](cli.md) の「Zuke server に送る」に、Zuke server が受け取った後にすることは [server.md](server.md) の「`zuke` から受け取るもの」にある。

## 共通の決まり

| request | 送るコマンド | 送るもの |
|---|---|---|
| `POST <server.url>/api/v1/scans` | `zuke scan` | scan の結果 |
| `PUT <server.url>/api/v1/runs/<id>` | `zuke run` | 実行の開始と結果 |

- `zuke` は、`Authorization: Bearer <token>` で token を送る。Zuke server は、token からサービスを決める。
- 時刻は、RFC 3339 の形の UTC で書く。Zuke server は、1970 年より前の時刻と、9999 年以降の時刻に、400 を返す。snapshot の名前は、`<time>` の形 ([layout.md](layout.md) の「置くもの」) で書く。`zuke restore --snapshot <time>` に、そのまま渡せるようにするためである。
- 大きさの単位は byte である。
- `zuke` は、redirect をたどらない。redirect は `POST` を `GET` に変えるので、`server.url` には、Zuke server が request を受け取るアドレスを書く。
- Zuke server は、request の知らない field を無視し、`zuke` は、response の知らない field を無視する。ホストの `zuke` と Zuke server を、別々に更新できるようにするためである。古い `zuke` が送れない形に変えるときは、URL の `v1` を変える。

Zuke server は、次の status を返す。2xx 以外では、body に `{"error": "<message>"}` を返し、`zuke` は `error` を stderr に書く。文字列の値に、NUL 文字か、対になっていない surrogate がある request には、400 を返す。Postgres が保存できないためである。

| status | 意味 | `zuke` がすること |
|---|---|---|
| 2xx | 受け取った | |
| 400 | body の形が違う | やり直さない |
| 401 | token が違う | やり直さない |
| 403 | token のサービスと、body の `config.service.id` が違う | やり直さない |
| 413 | scan の結果の directory の数か、body の大きさが、Zuke server が受け取る上限を超えた | やり直さない。`--depth` を付けて実行し直すように表示する |
| 408、429、5xx | Zuke server が、今は受け取れない | やり直す。Zuke server が `Retry-After` を返したときは、その時間を待つ |

403 を返すのは、担当者が、別のサービスの実行の設定に token を貼り間違えたときに、気づけるようにするためである。

## scan の結果

scan の結果は、JSON Lines を gzip で圧縮したものである。`zuke scan --output <file>` が書くファイルと、`POST` の body は、同じ内容である。`zuke` は、`Content-Type: application/x-ndjson` と `Content-Encoding: gzip` を付けて送る。1 つの JSON にしないのは、directory が多いサービスでも、`zuke` と Zuke server が、全体を memory に持たずに 1 行ずつ扱えるようにするためである。

1 行目には、scan の全体のことを書く。

```json
{"zuke_scan":1,"zuke_version":"<version>","host":"<host name>","root":"/path/to/data","scanned_at":"2026-12-24T03:15:00Z"}
```

| field | 内容 |
|---|---|
| `zuke_scan` | 形式の版 |
| `zuke_version` | `zuke` の version |
| `host` | `zuke scan` を実行したホストの名前 |
| `root` | scan した directory の絶対 path。symlink をたどる前の path である。Zuke server が、`root` から実行の設定の `sources[].path` を作るためである |
| `scanned_at` | scan を始めた時刻 |
| `depth` | `--depth` の値。`--depth` を付けなかったときは書かない |

2 行目からは、1 行に 1 つの directory を書く。

```json
{"path":"uploads/public","files":10926,"size":2560000000000,"changed":{"1d":1000000000,"7d":7000000000,"30d":30000000000},"small":{"files":8120,"size":311000000}}
```

| field | 内容 |
|---|---|
| `path` | `root` からの相対 path。`root` そのものは `.` と書く |
| `files` | directory の下にある、全ての深さのファイルの数 |
| `size` | `files` に数えたファイルの、大きさの合計 |
| `changed` | `files` に数えたファイルのうち、更新時刻が `scanned_at` の前の 1 日・7 日・30 日以内のファイルの、大きさの合計。`7d` は `1d` のファイルを含み、`30d` は `7d` のファイルを含む |
| `small` | `files` に数えたファイルのうち、大きさが 128 KiB (131,072 byte) より小さいファイルの数 (`files`) と、大きさの合計 (`size`)。Zuke server が、128 KiB より小さい object を 128 KiB として課金する保存先の費用を見積もるのに使う ([estimate.md](estimate.md))。`zuke scan` は、0 個のときも書く。Zuke server は、`small` が無い行を、小さいファイルを数えていない行として受け取る |
| `unreadable` | directory の下で、`zuke scan` が読めなかった directory とファイルの数。0 のときは書かない。1 以上の行の `files` と `size` は、実際より小さいことがある |

- 行の値は、下の directory の行の値を含む。Zuke server は、下の行の値を足さない。
- `zuke scan` が数えるのは、`zuke run` が保存先に中身を置くファイルである。symlink はたどらず、hard link になっているファイルは、path ごとに数える。
- directory の行は、下の directory の行の後に書く。最後の行は `root` の行である。`zuke scan` が、下を全てたどり終えた directory から順に書けるようにするためである。Zuke server は、最後の行が `root` の行でない結果を、途中で切れたものとして受け取らない。
- `zuke scan` は、全ての深さの directory を行にする。`--depth <n>` を付けると、`root` の n 段下までの directory だけを行にする。行にしない directory のファイルは、上の directory の行に含まれる。
- 名前が UTF-8 として読めない directory は、行にしない。実行の設定の `sources[].path` と `sources[].exclude` に書けないためである。
- ファイルの名前と中身は書かない。

Zuke server は、body が gzip として最後まで読めない結果と、1 行が 32 KiB を超える結果と、UTF-8 として読めない結果に、400 を返す。

Zuke server は、受け取ると、ポリシーの調整の画面の URL を返す。`zuke scan` は、URL を表示する。`zuke scan` が送り直した同じ結果を受け取っても、Zuke server の状態は変わらない。

```json
{"url":"https://<zuke server>/<path of the page>"}
```

## 実行の開始と結果

`zuke run` は、1 回の実行で、同じ URL に 2 回送る。1 回目は開始で、`status` が `running` である。2 回目は結果で、`status` が `success`・`partial`・`failure` のどれかである。`<id>` は、`zuke run` が起動のたびに作る UUID である。

- 開始にも結果にも、その時点で分かっている全ての field を書く。開始が届かなくても、結果だけで 1 回の実行が分かるようにするためである。Zuke server は、下の表で、その `status` に書くとした field が無い request に、400 を返す。`reason` は、無くても受け取る。
- `<id>` が UUID でない request と、body が 1 MiB を超える request にも、400 を返す。
- Zuke server は、同じ `<id>` の同じ request を、何回受け取っても同じ状態にする。`zuke` が、response を受け取れなかった request を送り直すためである。結果を受け取った後に届いた開始は、無視する。
- 同じポリシーの前の実行が終わっていなくて、何も写さなかった `zuke run` は、`status` が `skipped` の request を 1 回だけ送る。

一部失敗の結果の例である。

```json
{
  "zuke_version": "<version>",
  "host": "<host name>",
  "policy": "daily",
  "status": "partial",
  "started_at": "2026-12-24T03:15:00Z",
  "finished_at": "2026-12-24T03:21:40Z",
  "snapshot": "20261224T031500Z",
  "after_stopped_run": false,
  "changes": { "new": 12, "changed": 3, "removed": 1, "unchanged": 11439 },
  "sent": { "files": 15, "bytes": 15728640 },
  "problems": { "unreadable": 2, "changing": 0, "name_too_long": 1, "missing_at_destination": 0 },
  "history_added": { "files": 4, "bytes": 15204352 },
  "current": { "files": 11454, "bytes": 2870000000000 },
  "history": { "files": 37, "bytes": 329000000 },
  "snapshots": { "count": 30, "oldest": "20261124T031500Z", "newest": "20261224T031500Z" },
  "config": { "service": { "id": "<id>", "label": "<label>" }, "server": { "url": "https://<zuke server>" }, "policies": [] }
}
```

| field | 書く `status` | 内容 |
|---|---|---|
| `zuke_version`、`host` | 全て | `zuke` の version と、ホストの名前 |
| `policy` | 全て | ポリシーの名前 |
| `status` | 全て | `running` (実行中)、`success` (成功)、`partial` (一部失敗)、`failure` (失敗)、`skipped` (見送り) のどれか |
| `started_at` | 全て | `zuke run` を起動した時刻 |
| `config` | 全て | 実行の設定の写し。実行の設定のファイルと同じ形 ([config.md](config.md)) で、`server.token` を除き、`before[].env` の値を `null` にする |
| `finished_at` | `success`、`partial`、`failure` | 終わった時刻 |
| `reason` | `failure` と、snapshot を置いた後の処理に失敗した `partial` | 失敗の理由。`zuke run` が stderr に書くエラーの文である。path を含むことがある |
| `snapshot` | `success`、`partial` | 置いた snapshot の名前 |
| `after_stopped_run` | `success`、`partial` | 前の実行が途中で止まっていたとき (`in-progress` が残っていたとき) に `true` |
| `changes` | `success`、`partial` | 増えたファイル、変わったファイル、消えたファイル、変わらなかったファイルの数 |
| `sent` | `success`、`partial` | 保存先に送ったファイルの数と、大きさの合計 |
| `problems` | `success`、`partial` | 写せなかったファイルの数。理由ごとに書く |
| `history_added` | `success`、`partial` | この実行が `history/<time>/` に置いた、変わる前の中身と消えたファイルの中身の、ファイルの数と、大きさの合計。Zuke server が、1 日に変わる量の実際の値を表示するのに使う |
| `current` | `success`、`partial` | 実行の後の、`current/` のファイルの数と、大きさの合計 |
| `history` | `success`、`partial` | 実行の後の、`history/` のファイルの数と、大きさの合計。`zuke run` が、古い時点を消した後に、`history/` の一覧を取って数える |
| `snapshots` | `success`、`partial` | 実行の後に残っている snapshot の数と、一番古い snapshot と一番新しい snapshot の名前 |

`problems` の数は、[layout.md](layout.md) の「写せなかったファイル」の理由ごとに分ける。担当者の直し方が、理由によって違うためである。

| field | 数えるファイル | snapshot の `problem` |
|---|---|---|
| `unreadable` | 読めなかったファイル | `unreadable` |
| `changing` | 読んでいる間に変わり続けたファイル | `changing` |
| `name_too_long` | 名前が長すぎて、保存先に置けなかったファイル | `name-too-long` |
| `missing_at_destination` | 前回の snapshot にあるのに、`current/` に無かったファイル | 印は付かない |

- `unreadable`・`name_too_long`・`missing_at_destination` のどれかが 1 以上の実行と、snapshot を置いた後の処理に失敗した実行は、`partial` である。`changing` だけが 1 以上の実行は、`success` である。
- 失敗した実行は snapshot を置かないので、`failure` には、`snapshot` から `snapshots` までの field を書かない。
- snapshot を置いた後の処理に失敗した `partial` には、`history` と `snapshots` を書かない。古い時点を消し終えていないためである。
