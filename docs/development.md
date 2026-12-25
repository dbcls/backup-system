# 開発環境

手元で `zuke` と Zuke server の lint とテストを実行する手順をまとめる。要るのは Docker と Docker Compose だけで、開発コマンドは全て container の中で実行する。Zuke server の `node_modules` は named volume にあるので、ホストで `npm` を実行すると container の中と状態が食い違う。

## 初回

```bash
docker compose run --rm --no-deps server npm install   # Zuke server の依存を volume に入れる
docker compose up -d                                   # cli、server、テスト用の s3 と sshd を起動する
```

- `server` は、source を bind mount した dev サーバーで動く。`http://localhost:5173/healthz` が 200 を返せば起動している。port は、環境変数 `ZUKE_SERVER_PORT` で変えられる。
- `cli` は、Go の toolchain と lint のツールと `jq` を入れた container である。開発コマンドを実行するために、起動したままにする。`jq` は、`README.txt` ([layout.md](layout.md) の「置くもの」) に書いたコマンドを、テストが実行するために要る。
- `s3` (SeaweedFS) と `sshd` (OpenSSH) は、`zuke` のテストが保存先として使う server である。`cli` の container は、環境変数 `ZUKE_TEST_S3_*` と `ZUKE_TEST_REMOTE_*` で接続先を受け取る。環境変数が無い場所で `go test` を実行すると、S3 の保存先と、ssh で届く保存先のテストは skip になる。
- `sshd` は、起動のたびに、client の鍵と ssh の設定のファイルを volume `ssh_client` に書く。`cli` の container は、volume `ssh_client` を、ssh の設定の directory として mount する。
- 最初からやり直すときは、`docker compose down -v` で volume ごと消してから、初回の手順を実行する。

## 日常のコマンド

```bash
docker compose exec cli make lint              # golangci-lint
docker compose exec cli make test              # go test。-race と -shuffle=on を付ける
docker compose exec cli make fmt               # gofumpt で整形する
docker compose exec cli make build             # binary (cli/zuke) を作る

docker compose exec server npm run lint        # eslint (@stylistic) で整形も検査する。直すのは npm run lint:fix
docker compose exec server npm run typecheck   # 型を検査する
docker compose exec server npm test            # vitest
docker compose exec server npm run build       # build する。route を変えたら実行する
```

- 変更した人は、commit の前に、変えた側の lint とテストを実行する。Zuke server を変えたときは、typecheck も実行する。
- `Dockerfile` か `compose.yml` を変えたら、`docker compose build` と `docker compose up -d` で image と container を作り直す。container の中で手で入れた package は、container を作り直すと消える。
- Zuke server の依存を変えたら、`docker compose exec server npm install` で `package-lock.json` を更新し、`docker compose restart server` で dev サーバーに読み込ませる。

## コードの場所

| directory | 内容 |
|---|---|
| `cli/` | `zuke`。Go の module で、entry point は `cmd/zuke/` に、package は `internal/` にある。package の役割は、各 package の先頭のコメントに書いてある |
| `server/` | Zuke server。React Router のアプリで、route の一覧は `app/routes.ts` にある |
| `docker/` | テスト用の `s3` と `sshd` の設定 |
| `docs/` | 仕様と手順 |
