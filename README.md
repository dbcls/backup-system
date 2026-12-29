# Zuke

Zuke は、BSI (DDBJ と DBCLS) のサービスのデータを、外部の保存先に、過去の時点の内容を残して写す system である。担当者は、どの directory を、どの間隔で、時点をいくつ残して、どこに写すかを、保存先の容量と費用を見ながら調整する。管理者は、全サービスの状況を一覧で見る。

## 構成

```
 owner / admin (browser)
        |
        v
 +----------------------------------+        +----------------+
 | Zuke server (web app + Postgres) | -----> | notification   |
 +----------------------------------+        +----------------+
        ^
        |  result of each run (HTTPS, token)
        |
 +-----------------------+    copy    +------------------------------------+
 | host: zuke CLI (cron) | ---------> | destination: S3 / remote / local   |
 +-----------------------+            +------------------------------------+
```

| 構成要素 | 担当すること | 場所 |
|---|---|---|
| `zuke` (CLI) | サービスが動くホストで、サービスのアカウントの cron から起動する。指定された directory を保存先に写し、結果を Zuke server に送る | `cli/` (Go) |
| Zuke server | サービスの登録と、`zuke` から届いた結果を保存し、全サービスの一覧を表示する。失敗と、結果が届かないことを判定して通知する | `server/` (React Router、TypeScript) |
| 保存先 | 写したデータを置く場所。S3 互換のオブジェクトストレージ、ssh で届く別のホストのパス、ホストに mount されたパスの 3 種類がある | |
| 通知先 | Zuke server が通知を送る先 (Slack の Webhook など) | |

通信は、ホストから Zuke server と保存先に送る向きだけである。Zuke server はホストに接続せず、`zuke` は Zuke server から実行の設定を取得しない。Zuke server が出力した実行の設定は、担当者が読んで、ホストに置く。Zuke server を乗っ取られても、担当者がホストのファイルを置き換えるまで、ホストの実行が変わらないようにするためである。

## docs

上から読む順に並べてある。

| ファイル | 開くとき |
|---|---|
| [docs/concepts.md](docs/concepts.md) | 担当者・管理者・サービス・保存先・ポリシー・備える事故などの語の意味を知りたいとき |
| [docs/flows.md](docs/flows.md) | 担当者と管理者が、どの順に何をするかを知りたいとき |
| [docs/cli.md](docs/cli.md) | `zuke` の起動のしかた、コマンド、保存先の種類を知りたいとき |
| [docs/layout.md](docs/layout.md) | `zuke` が保存先に何を置き、どの決まりで書き換えるかを知りたいとき。`zuke` を使わずに戻すときにも読む |
| [docs/config.md](docs/config.md) | 実行の設定に何を書くかを知りたいとき |
| [docs/server.md](docs/server.md) | Zuke server のスタック、ログインと権限、管理者が登録するもの、`zuke` から受け取るもの、状態の判定と通知を知りたいとき |
| [docs/api.md](docs/api.md) | `zuke` が Zuke server に送る、scan の結果と、実行の開始と結果の形を知りたいとき |
| [docs/data-model.md](docs/data-model.md) | Zuke server が、DB のどの表に何を保存し、届いた scan の結果と実行の開始・結果をどう保存するかを知りたいとき |
| [docs/screens.md](docs/screens.md) | Zuke server にどの画面があり、何を表示するかを知りたいとき |
| [docs/estimate.md](docs/estimate.md) | 保存先の使用量と費用の見積もりを、Zuke server がどう出すかを知りたいとき |
| [docs/development.md](docs/development.md) | 手元で `zuke` と Zuke server を動かし、lint とテストを実行したいとき |

## License

[Apache-2.0](LICENSE)
