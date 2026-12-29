# データの持ち方

Zuke server が、Postgres のどの表に何を保存するかと、`zuke` から届いた scan の結果と実行の開始・結果を保存するときの決まりを書く。request の形は [api.md](api.md) に、ログインと権限の決まりは [server.md](server.md) にある。列と制約の定義は `server/app/db/schema/` にあり、この文書にはコピーしない。

## 表

| 表 | 1 行が表すもの | 行を見分けるもの |
|---|---|---|
| `session` | ログインしたブラウザ 1 つ | cookie の値の hash |
| `admin_user` | 管理者 1 人 | Keycloak の `sub` |
| `admin_invitation` | 管理者の招待リンク 1 つ | 招待リンクの値の hash |
| `service` | サービス 1 つ | `id` (実行の設定の `service.id`) |
| `service_owner` | サービス 1 つの担当者 1 人 | サービスと、DDBJ account の名前 |
| `scan` | scan の結果 1 つ | サービスと、ホストの名前と、scan した directory |
| `scan_directory` | scan の結果の中の directory 1 つ | scan の結果と、結果の中の行の番号 |
| `run` | `zuke run` の 1 回の起動 | サービスと、`zuke run` が作った `<id>` |
| `host_config` | `zuke run` が送ってきた、ホストの実行の設定の写し 1 つ | サービスと、ホストの名前 |
| `event` | 操作の記録 1 つ | `id` |
| `destination` | 管理者が登録した保存先 1 つ | `name` (実行の設定の `destination.name`) |
| `notification_target` | 通知先 1 つ | `id` |
| `aws_price_list` | AWS の 1 つの region の price list から読んだ単価 | region |
| `exchange_rate` | 日本銀行のドル・円の値 1 つ | 値の日付 |
| `price_fetch` | AWS の price list か、日本銀行の値の、取得元 1 つの最後の取得 | 取得元 |
| `plan` | サービス 1 つの、調整した内容 | サービス |
| `plan_policy` | 調整した内容の、ポリシー 1 つ | `id` |
| `plan_choice` | 調整した内容の、directory 1 つの選択 | サービスと、ホストの名前と、directory の絶対 path |

- `service` の `id` は、Postgres が作る UUID である。実行の設定の `service.id` と、保存先の置き場の名前に使うので、登録の後は変えない。
- Zuke server は、サービスの状態 ([screens.md](screens.md) の「サービスの一覧」) を、列に保存しない。画面を表示するたびに、`service` と `run` と `host_config` の行から状態を決める。状態の列を別に保存すると、開始と結果が届く順が入れ替わったときに、`run` の行と食い違うためである。
- Zuke server は、`service` の行を消さない。担当者がサービスを終了にしたときは、終了にした時刻を行に書き、担当者が終了を取り消したときは、時刻を空にする。終了にしたサービスが保存先で使っている大きさを、保存先の詳細に表示し続けるためである。
- Zuke server が DB に接続する role は、schema を持つ role と別である。schema を持つ role は、migration と、権限の設定と、テストだけが使う。`event` を書き換えられないことを、role の権限で保証するためである (下の「操作の記録」)。

## 人

- Zuke server は、cookie の値と招待リンクの値を、hash にして保存する。DB を読めた人が、ログインした人になりすますことも、招待リンクを使うこともできないようにするためである。
- Zuke server は、管理者かどうかと担当者かどうかを、request のたびに `admin_user` と `service_owner` の行を読んで決め、cookie には入れない。管理者か担当者から外した人が、次の request から見られなくなるようにするためである。
- 担当者が、DDBJ account の名前を入力して担当者を足すと、Zuke server は、名前だけを書いた `service_owner` の行を作る。その名前の人がログインして request を送ったときに、Zuke server は、行に Keycloak の `sub` を書き、その後は `sub` だけで照合する。DDBJ account の名前が変わっても、担当者のままにするためである。名前は、小文字に揃えて比べる。

## 操作の記録

Zuke server は、誰が見られるかと、誰が結果を送れるかと、管理者が登録するものを変えた操作と、サービスを終了にする操作を、`event` に残す。残す操作は、管理者の追加と削除、サービスの登録、担当者の追加と削除、token の発行し直し、サービスの終了と終了の取り消し、保存先の登録・変更・削除、保存先を新しく選べなくする操作と選べるように戻す操作、通知先の登録と削除である。操作の一覧は `server/app/db/schema/event.ts` にある。ログインと、`zuke` から届いた request は、`event` に残さない。`zuke` から届いた request は、`scan` と `run` の行そのものが記録である。

- Zuke server は、記録を、変更と同じ transaction で書き、何も変えなかった操作は記録しない。記録と、記録が表す状態が、食い違わないようにするためである。
- 記録には、操作した人の `sub` と、そのときの名前を書く。招待リンクで管理者になった記録の操作者は、招待リンクを作った管理者である。追加を決めたのは、招待リンクを作った管理者のためである。CLI の操作の操作者は、人を指さない予約の値である。
- サービスの終了と、終了の取り消しを残すのは、管理者が、終了にしたサービスのデータを、保存先の側で消すためである。管理者が、誰がいつ終了にしたかを、消す前に確かめられる。
- 記録には、対象の行への外部キーを張らず、対象の `id` と、そのときの名前を書く。対象の行が消えても、何が対象だったかが分かるようにするためである。
- token の値と、通知先の宛先は、記録に書かない。
- 保存先を変えた記録には、変えた項目ごとに、前の値と後の値を書く。使い方の説明は、変えたことだけを書く。
- 追記だけであることは、DB の role で保証する。Zuke server が接続する role には、`event` の INSERT と SELECT だけを与える。どの表にも、権限を 1 つずつ与えるので、Zuke server はどの表も TRUNCATE できない (`server/app/db/grants.server.ts`)。DB に直接実行した SQL の変更は、記録に残らない。
- 記録は書き換えないので、詳細の key の名前を変えたときは、読む側が、変える前の key も読む。

## サービスと token

- Zuke server は、token を、サービスに 1 つ、値のまま `service` の行に保存する。実行の設定を出力するたびに、同じ token を書き込むためである ([config.md](config.md) の「作り方」)。token で出来ることは、そのサービスの scan の結果と実行の結果を送ることだけである。
- 担当者が token を発行し直すと、Zuke server は、行の token を新しい値に置き換える。前の token を書いた実行の設定からの request には、401 を返す。
- Zuke server は、関連リンクを、名前と URL の組の配列として、`service` の行の 1 つの列に JSON で保存する。担当者が並べた順に表示するだけで、リンクごとに検索しないためである。担当者が保存するたびに、配列の全体を置き換える。

## 保存先と単価

- `run` の行は、保存先の名前を持ち、`destination` の行への外部キーを張らない。担当者は、ホストの実行の設定を手で書き換えられ、登録されていない名前の結果も届くためである。Zuke server は、登録されていない名前と、その使用量を、保存先の一覧で、管理者に表示する。
- Zuke server は、保存先の使用量を、列に保存しない。サービス・ホスト・ポリシー・保存先の名前の組ごとに、`current/` と `history/` の両方の大きさがある一番新しい実行の値を足す。担当者がポリシーの保存先を変えた後も、前の保存先の使用量に数え続ける。前の保存先のデータは、管理者が保存先の側で消すまで残るためである。
- Zuke server が `destination` の行を消すのは、その名前の `run` の行が 1 つも無く、`plan_policy` の行が 1 つも指していないときだけである。
- 管理者が入力した単価は、`destination` の行に、円で保存する。price list から取得する保存先の行は、単価を持たない。Zuke server は、表示するたびに、`aws_price_list` の単価と、`exchange_rate` の一番新しい日付の値から、円の単価を決める。単価かドル・円の値が変わったときに、保存先の行を書き換えなくて済むようにするためである。
- Zuke server は、1 つの region の price list から読んだ単価を、1 つの JSON にまとめて `aws_price_list` の行に保存し、取得のたびに置き換える。取得する region は、price list から取得する保存先の region だけである。
- Zuke server は、取得の前に、`price_fetch` の行に、取得を始める時刻を書く。前の取得から決まった時間がたっていないときは、行を書けない。行を書けた process だけが取得するので、Zuke server を複数の process で動かしても、同じ取得が重ならない。前の取得ができたときは 24 時間、できなかったときは 1 時間たつと、次の取得ができる。

## scan の結果

- Zuke server は、scan の結果の 1 行目を `scan` の 1 行に、2 行目からの 1 行を `scan_directory` の 1 行に保存する。`scan_directory` の値は、届いた行の値のままで、下の directory の値を足さない。
- Zuke server は、`small` ([api.md](api.md) の「scan の結果」) が無い行の、128 KiB より小さいファイルの数と大きさを、空で保存する。小さいファイルが 0 個の行と、数えていない行を、見分けるためである。
- 担当者は、ポリシーの調整の画面で、scan の結果を消せる。Zuke server は、消した scan の結果の下の directory の選択 (「調整した内容」) を消さない。
- Zuke server は、`scan_directory` の行に、上の directory の path も保存する。ポリシーの調整の画面を表示するときに、担当者が開いた directory の直下の行だけを読むためである。
- Zuke server は、届いた body を一時ファイルに書いてから、展開しながら 1 行ずつ読み、決まった数の行ごとにまとめて DB に書く。directory が多い結果を、全て memory に読まないためである。一時ファイルに書くのは、transaction の長さを、body が届く速さに左右させないためである。
- Zuke server は、DB に書く前に、一時ファイルの行を数え、上限 ([server.md](server.md) の「`zuke` から受け取るもの」) を超えた結果に 413 を返す。上限を超えた結果の行を、上限まで DB に書いてから取り消さないためである。
- Zuke server は、1 つの scan の結果を、1 つの transaction で保存する。形が違う行がある結果と、最後の行が `root` の行でない結果では、transaction を取り消して 400 を返し、前に保存した結果を残す。途中までの結果を、画面に表示しないためである。
- Zuke server は、同じサービス・ホスト・directory の結果を、`scanned_at` が一番新しいものだけ残す。新しい結果を保存する transaction の中で、前の結果の行を消す。
- `scanned_at` が古い結果と、保存してある結果と body が同じ結果は、保存せずに、保存したときと同じ response を返す。古い結果も、最後の行まで読んで検査し、形が違えば 400 を返す。`zuke scan` が送り直した同じ結果で、状態を変えないためである。body が同じかどうかは、`scan` の行に保存した body の SHA-256 で比べる。`scanned_at` は秒の単位なので、同じ directory を 1 秒の間に 2 回 scan した結果を、時刻だけでは見分けられないためである。
- 担当者が画面から送った scan の結果のファイルも、同じ処理で保存する。

## 調整した内容

- Zuke server は、担当者がポリシーの調整の画面で保存した内容を、`plan` と `plan_policy` と `plan_choice` に保存する。調整した内容は、サービスに 1 つである。ホストが 1 つのサービスの担当者が、ホストを意識せずに済み、保存先ごとの見積もりが、サービスの合計になるためである。
- `plan_choice` の 1 行は、担当者が選んだ directory 1 つで、ホストの名前と、directory の絶対 path で見分ける。`scan_directory` の行を指さないのは、担当者が scan し直すと行が入れ替わるためと、scan する directory を変えても、選択を残すためである。
- Zuke server は、担当者が選んだ directory だけを行にする。行が無い directory は、一番近い上の directory の行に従い、上にも行が無い directory は、写さない。上の directory と同じ選択は、保存のときに行にしない。実行の設定の `sources[]` が、同じ directory を 2 回写さないようにするためである。
- `plan_policy` の行は、名前ではなく `id` で見分ける。担当者がポリシーの名前を変えても、directory の選択が外れないようにするためである。
- `plan_policy` の行は、保存先の名前で、`destination` の行を指す。担当者が選べるのは、管理者が登録した保存先だけのためである。
- ポリシーを選んだ directory の `plan_choice` の行は、実行の設定の `sources[].name` を持つ。Zuke server は、ポリシーを選んだ directory を最初に保存するときに名前を決め、directory がポリシーで写されている間は、後の保存で変えない ([server.md](server.md) の「実行の設定の出力」)。
- `plan` の行は、どのポリシーの実行でも実行する、コピーの前のコマンドを持つ。`plan_policy` の行は、そのポリシーのコマンドと、消えるファイルの上限、lock のファイル、鍵のファイルを持つ。コマンドは、担当者が入力した行のまま持つ。画面が、入力された行を、そのまま表示し直すためである。実行の設定の `command` の形にするのは、出力のときである ([server.md](server.md) の「実行の設定の出力」)。
- Zuke server は、1 回の保存を 1 つの transaction で行い、保存のたびに、`plan` の行の番号を 1 増やす。画面が読んだ後に、別の担当者が保存していたときは、後の保存を断る。2 人の担当者が、互いの変更を、気づかずに上書きしないようにするためである。
- Zuke server は、調整した内容の保存を、操作の記録に残さない。誰が見られるかと、誰が結果を送れるかと、管理者が登録するものを変えないためである。`plan` の行に、最後に保存した時刻と、保存した人の名前を書く。
- Zuke server は、見積もりと、実行の設定と、crontab の行を保存しない。表示するたびに、調整した内容と、scan の結果と、保存先の今の値から作る ([estimate.md](estimate.md)、[server.md](server.md) の「実行の設定の出力」)。

## 実行の開始と結果

- `run` の 1 行が、`zuke run` の 1 回の起動である。Zuke server は、開始と結果を同じ行に書き、行の `status` は、届いた `status` の値のままにする。見送りも、`status` が `skipped` の 1 行である。
- Zuke server は、`<id>` の行が無ければ、届いた request で行を作る。行があるときは、行の `status` が `running` で、届いた request が結果のときだけ、行を結果で書き換える。他の組み合わせでは、行を変えない。`zuke run` が送り直した request と、結果の後に届いた開始で、行が変わらないようにするためである。
- 行を見分けるものにサービスを含めるのは、別のサービスの token で同じ `<id>` を送っても、他のサービスの行を書き換えられないようにするためである。
- Zuke server は、途中で止まった実行を、列に保存しない。`status` が `running` の行のうち、同じサービス・ホスト・ポリシーに、`started_at` が後で `status` が `skipped` でない行があるものを、途中で止まった実行として表示する。途中で止まったと表示した後に結果が届いたときに、行を結果で書き換えられるようにするためである。
- `started_at` と `finished_at` は、ホストの時計の値である。Zuke server は、開始と結果を受け取った時刻も、Zuke server の時計で行に書く。結果が届かないこと ([server.md](server.md) の「状態の判定と通知」) を、ホストの時計がずれていても判定できるようにするためである。
- `zuke run` は、開始・結果・見送りのどの request にも、ホストの実行の設定の写し ([api.md](api.md) の `config`) を入れて送る。Zuke server は、写しを、`run` の行ではなく `host_config` に保存し、サービスとホストの組ごとに、`started_at` が一番新しい request の写しだけを残す。画面に表示するのも、ホストを失った担当者が実行の設定を作り直すのに使うのも、一番新しい写しだけのためである。
- Zuke server は、`run` の行に、写しのうち、そのポリシーの保存先の名前だけを保存する。担当者が後でポリシーの保存先を変えても、保存先ごとの使用量を、その実行が写した保存先に数えるためである。
- Zuke server は、NUL 文字か、対になっていない surrogate を含む写しと、32 段より深い写しに、400 を返す。Postgres の JSON の列が保存できないためである。500 を返すと、`zuke` が、保存できない request を送り直す。
- Zuke server は、`run` の行を消さない。実行の履歴と、合計の大きさの移り変わりの図に使うためである。
