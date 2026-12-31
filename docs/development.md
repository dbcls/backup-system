# 開発環境

手元で `zuke` と Zuke server を動かし、lint とテストを実行する手順をまとめる。要るのは Docker と Docker Compose だけで、開発コマンドは全て container の中で実行する。Zuke server の `node_modules` は named volume にあるので、ホストで `npm` を実行すると container の中と状態が食い違う。

## 初回

```bash
docker compose run --rm --no-deps server npm install   # Zuke server の依存を volume に入れる
docker compose up -d                                   # 全ての service を起動する
docker compose exec server npm run db:migrate:dev      # schema を適用し、Zuke server が接続する role と、テスト用の database も作る
```

| service | 内容 |
|---|---|
| `server` | Zuke server。source を bind mount した dev サーバーで動く。`http://localhost:5173/healthz` が 200 を返せば起動している |
| `db` | Zuke server の Postgres。port は公開していないので、`psql` は `docker compose exec db psql -U zuke -d zuke` で実行する。`zuke` は schema を持つ role で、Zuke server は別の role (`zuke_app`) で接続する ([data-model.md](data-model.md) の「表」) |
| `keycloak` | 開発用の Keycloak。realm と client と、下の表のユーザを `docker/keycloak/realm.json` から読み込む |
| `cli` | Go の toolchain と lint のツールと `jq` を入れた container。開発コマンドを実行するために、起動したままにする |
| `s3`、`sshd` | `zuke` のテストが保存先として使う SeaweedFS と OpenSSH |

- Zuke server の port は環境変数 `ZUKE_SERVER_PORT`、Keycloak の port は `ZUKE_KEYCLOAK_PORT` で変えられる。repo の直下の `.env` に書く。dev サーバーと Keycloak は、container の中でも公開する port と同じ port で待ち受ける。ブラウザから見たアドレスと、container の中から見たアドレスを同じにするためである。
- Keycloak のアドレスは `http://keycloak.localhost:8180` である。ブラウザは `*.localhost` を自分のマシンに解決し、`server` の container は compose の alias で `keycloak` の container に解決する。Keycloak が token に書く発行元はアドレスから決まるので、2 つのアドレスが違うとログインできない。
- `cli` の container は、環境変数 `ZUKE_TEST_S3_*` と `ZUKE_TEST_REMOTE_*` で `s3` と `sshd` の接続先を受け取る。環境変数が無い場所で `go test` を実行すると、S3 の保存先と、ssh で届く保存先のテストは skip になる。`sshd` は、起動のたびに、client の鍵と ssh の設定のファイルを volume `ssh_client` に書く。
- 最初からやり直すときは、`docker compose down -v` で volume ごと消してから、初回の手順を実行する。

開発用の Keycloak のユーザは 3 人で、password はユーザの名前と同じである。

| ユーザ | 使い方 |
|---|---|
| `zuke-admin` | 管理者にするユーザ |
| `zuke-owner-a`、`zuke-owner-b` | 担当者にするユーザ |

最初の管理者は、ブラウザで `zuke-admin` としてログインした後に、CLI で追加する。CLI は、ログイン中の session から、DDBJ account の名前に対応する Keycloak の `sub` を読む。

```bash
docker compose exec server npm run admin:grant -- zuke-admin
```

## 日常のコマンド

```bash
docker compose exec cli make lint              # golangci-lint
docker compose exec cli make test              # go test。-race と -shuffle=on を付ける
docker compose exec cli make fmt               # gofumpt で整形する
docker compose exec cli make build             # binary (cli/zuke) を作る

docker compose exec server npm run lint        # eslint (@stylistic) で整形も検査する。直すのは npm run lint:fix
docker compose exec server npm run typecheck   # 型を検査する
docker compose exec server npm test            # vitest の unit と db のテスト
docker compose exec server npm run test:live   # 動いている Zuke server と Keycloak に対するテスト
docker compose exec server npm run build       # build する
docker compose exec server npm run samples:add -- <DDBJ account の名前>   # 見本のサービスを、開発用の database に入れる
docker compose exec server npm run samples:remove                        # 見本のサービスを消す
docker compose exec server npm run prices:fetch                          # AWS の price list と、ドル・円の値を、今すぐ取得する
docker compose --profile e2e run --rm e2e      # Playwright でブラウザのテストを実行する
```

- 変更した人は、commit の前に、変えた側の lint とテストを実行する。Zuke server を変えたときは、typecheck と build も実行する。画面の部品が server だけで動く module (`*.server.ts`) を import すると、ブラウザの script が読み込めなくなる。lint と typecheck と vitest は通り、build とブラウザのテストだけが失敗する。
- Zuke server のテストは、要るものでファイルの名前を分ける。`*.db.test.ts` は database を使い、`*.live.test.ts` は動いている Zuke server と Keycloak を使い、他の `*.test.ts` は source だけで動く。
- database を使うテストは、開発用の database の名前に `_test` を付けた database に接続し、ケースごとに全ての表を空にする。同時に実行できるのは 1 つだけで、2 つ目はすぐにエラーで終わる。
- `*.live.test.ts` とブラウザのテストは、開発用の database に書き込み、作った行を自分で消す。
- ブラウザのテストは、Keycloak でログインせず、session の行を自分で作る。container の中のブラウザは `keycloak.localhost` を container 自身に解決し、Keycloak に届かないためである。ログインは `*.live.test.ts` が確かめる。
- schema (`server/app/db/schema/`) を変えたら、`docker compose exec server npm run db:generate` で migration を `server/drizzle/` に作り、`npm run db:migrate:dev` で 2 つの database に適用する。migration は、適用の後に、Zuke server が接続する role の権限も設定し直す。追記だけにする表を足すときは、`server/app/db/grants.server.ts` に `REVOKE` を足す。
- Zuke server が出力する実行の設定 (`server/app/plan/config.ts`) を変えたら、`npx vitest run -u app/plan/config.test.ts` で `server/app/plan/testdata/host-config.json` を書き直し、同じ内容を `cli/internal/config/testdata/zuke-server.json` に写す。`zuke` のテストが、Zuke server の出力を `zuke` が読めることを、このファイルで確かめるためである。2 つの container は、互いの directory を mount していない。
- 続けて、`docker compose exec -e ZUKE_UPDATE_TESTDATA=1 cli go test ./internal/config -run ServerCopyIsTheStoredCopy` で、`zuke` が送るホストの現在の設定 (`cli/internal/config/testdata/zuke-server-copy.json`) を書き直し、同じ内容を `server/app/plan/testdata/host-config-copy.json` に写す。Zuke server のテストが、Zuke server の出力を置いたホストの現在の設定を、保存した設定と同じと判定することを、このファイルで確かめるためである。`zuke` が送るホストの現在の設定の形 (`cli/internal/config/`) を変えたときも、同じ手順で書き直す。
- `Dockerfile` か `compose.yml` を変えたら、`docker compose build` と `docker compose up -d` で image と container を作り直す。container の中で手で入れた package は、container を作り直すと消える。
- Zuke server の依存を変えたら、`docker compose exec server npm install` で `package-lock.json` を更新し、`docker compose restart server` で dev サーバーに読み込ませる。
- `samples:add` は、サービスの状態ごとの見本のサービスと、実行の結果を入れ、渡した DDBJ account を担当者にする。その account でログインすると、一覧に表示される。見本のサービスは、名前が `zuke-samples` の担当者を持ち、`samples:remove` は、その担当者がいるサービスを消す。
- `samples:add` は、見本のサービスが写している保存先と、通知先の見本も入れる。見本の保存先と通知先の名前は、`server/scripts/samples.ts` に並べてあり、`samples:remove` は、その名前の保存先と通知先を消す。
- `samples:add` は、ポリシーの画面の見本も入れる。directory の木がある scan 結果、同じホストで重なる scan 結果、保存した設定である。保存した設定の見本には、保存先の容量を超えるもの、ホストが 3 つのもの、事前コマンドとポリシーの詳細設定があるものがある。
- `samples:add` は、ホストの現在の設定の見本も入れる。現在の設定が保存した設定と同じホスト、値が 1 つ違うホスト、保存した設定に無いホスト、現在の設定が届いていないホスト、保存した設定が無いサービスのホストである。関連リンクがあるサービス、終了した後も結果が届いているサービス、サイズが減ったサービスもある。
- `samples:add` は、最後に、見本の実行とホストの現在の設定の、Zuke server が受け取った時刻を、ホストが送った時刻に書き換える。全ての見本を今受け取ったことになると、終了した後に届いた結果と、担当者がポリシーを保存した後に届いた設定を、見分けられないためである。
- dev サーバーも、最初の request を受けた 1 分後から、AWS の price list と、ドル・円の値を取得する。外部に接続できない場所では、既定の値で表示する。repo の直下の `.env` に `ZUKE_PRICE_FETCH=off` を書くと、取得しない。保存先を登録するときの取得も行わない。

## 画面の作り方

- 色、文字の大きさ、余白、角丸は、`server/app/app.css` の token で決め、画面は token から出来る class だけを使う。値は、BSI の他のサイト (db-portal、bsllmner-viewer) と同じにしてある。
- 画面は、`server/app/ui/` の部品を並べて作る。ボタン、入力欄、表、状態の Tag のような要素を、画面ごとに書かない。header と footer は `server/app/shell/` にある。
- 画面に `style` の属性を書かない。Content-Security-Policy が inline の style を断るので、ブラウザが無視する ([server.md](server.md) の「ログインと権限」)。
- ボタンには icon を付け、文に「する」を付けない。表の行のように場所が狭いところでは、`IconButton` で icon だけにする。
- 状態は、色だけで伝えない。形と名前を付ける。
- ポリシーを見分ける色は、`app.css` の `series` の 8 色で、順番を変えない。隣り合う色が、色の見え方が違う人にも見分けられる順である。色の横には、必ず名前を書く。
- 行が多い一覧は、`RefinedList` で、左に絞り込み、表の上に並び替えと表示件数、表の上と下にページの移動を置く。
- 行の問題は、`NoteRow` で、行の下に表と同じ幅で表示する。列を増やさないためである。
- 図の長さは、SVG の属性で書く (`Meter`、`PartsMeter`)。inline の style を使えないためである。
- 消す操作と、token の再発行は、`ConfirmButton` で、何が起きるかを表示してから送る。
- `http://localhost:5173/_design` は、token と、全ての部品を並べた画面である。開発のときだけ開ける。部品を変えたら、この画面で確かめる。

## `zuke` から Zuke server に送る

`cli` の container の `zuke` から、`server` の container に結果を送って確かめる手順である。

1. ブラウザでログインしてサービスを登録し、導入の画面で、最初の実行の設定を `zuke.json` としてダウンロードする。
2. `zuke.json` を `cli` の container に置き、`server.url` を `http://server:<ZUKE_SERVER_PORT>` に書き換える。Zuke server が書く `server.url` はブラウザから見たアドレスで、`cli` の container からは `server` という名前で届くためである。
3. `docker compose exec cli ./zuke scan --config <zuke.json> <directory>` を実行する。`zuke run` を試すときは、`zuke.json` に `policies` を書き足す ([config.md](config.md))。

## コードの場所

| directory | 内容 |
|---|---|
| `cli/` | `zuke`。Go の module で、entry point は `cmd/zuke/` に、package は `internal/` にある。package の役割は、各 package の先頭のコメントに書いてある |
| `server/` | Zuke server。React Router のアプリで、route の一覧は `app/routes.ts` にある |
| `server/app/api/` | `zuke` から受け取る request の検査と保存 ([api.md](api.md)) |
| `server/app/auth/` | ログイン、session、管理者、招待リンク |
| `server/app/services/` | サービスの登録、担当者、token、最初の実行の設定。届いた実行から、サービスの状態を決める処理 |
| `server/app/destinations/` | 保存先の登録と変更、保存先ごとの使用量 |
| `server/app/plan/` | 保存した設定の読み書きと検査、開始時刻の提案、ポリシーの画面の部品 |
| `server/app/estimate/` | 使用量と費用の見積もり ([estimate.md](estimate.md)) |
| `server/app/prices/` | AWS の price list と、ドル・円の値の取得。単価の計算 |
| `server/app/notifications/` | 通知先の登録と削除 |
| `server/app/ui/`、`server/app/shell/` | 画面の部品と、header と footer |
| `server/app/db/schema/` | 表の定義 ([data-model.md](data-model.md))。migration は `server/drizzle/` にある |
| `server/scripts/` | migration の適用、管理者の追加と削除、見本の出し入れ、単価の取得 |
| `server/tests/e2e/` | ブラウザのテスト |
| `docker/` | テスト用の `s3` と `sshd` の設定と、開発用の Keycloak の realm |
| `docs/` | 仕様と手順 |

Zuke server の設定は環境変数で渡す。名前と意味は `server/app/config.server.ts` に、開発用の値は `compose.yml` にある。
