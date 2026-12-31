import { data, Form, redirect } from "react-router"

import { getDb } from "~/db/client.server"
import { ownedService } from "~/services/access.server"
import { cleanLinks, type LinkProblem, MAX_LINKS } from "~/services/links"
import { LinksForm } from "~/services/links-form"
import { cleanAccountName, cleanLabel, MAX_ACCOUNT_NAME, MAX_LABEL } from "~/services/names"
import { addOwner, endService, findService, lateRunOf, linksOf, reissueToken, removeOwner, renameService, reopenService, saveLinks } from "~/services/services.server"
import { Button, Callout, Card, ConfirmButton, Instant, Lead, Mono, SectionHeading, Table, Tag, Td, TextField, Tr } from "~/ui"

import type { Route } from "./+types/service-settings"

/** What an owner changes of a service now and then: its name, its links, its owners, its token, and whether it ended. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const { actor, service } = await ownedService(request, params.id)
  const db = getDb()
  const [links, late] = await Promise.all([
    linksOf(db, service.id),
    service.endedAt === null ? null : lateRunOf(db, service.id),
  ])
  return {
    service: { id: service.id, label: service.label, backup: service.backup, endedAt: service.endedAt?.toISOString() ?? null },
    links,
    /** The newest run that arrived after the service ended: the crontab of a host still has the line. */
    late: late === null ? null : { host: late.host, startedAt: late.startedAt.toISOString() },
    owners: service.owners.map((owner) => ({ ...owner, me: owner.accountName === actor.accountName })),
  }
}

/** The rows of the form of the links that a request has more of than this are not looked at. */
const LINK_ROWS_READ = 100

const REFUSALS = {
  "label": { status: 400, message: `名前は、1 文字から ${MAX_LABEL} 文字までで、改行を含めずに入力してください。` },
  "account-name": { status: 400, message: `DDBJ account の名前は、1 文字から ${MAX_ACCOUNT_NAME} 文字までで、空白を含めずに入力してください。` },
  "already": { status: 409, message: "その DDBJ account は、すでに担当者です。" },
  "absent": { status: 410, message: "その担当者は、すでに外されています。" },
  "last": { status: 409, message: "ログインしたことのある担当者が他にいないので、外せません。" },
  "links": { status: 400, message: "関連リンクを保存できませんでした。入力を確かめてください。" },
  "too-many-links": { status: 400, message: `関連リンクは、${MAX_LINKS} 個までです。` },
  "ended": { status: 409, message: "このサービスは、すでに終了にしています。" },
  "not-ended": { status: 409, message: "このサービスは、終了にしていません。" },
  "unknown": { status: 400, message: "操作を受け付けられませんでした。" },
} as const

type Refusal = keyof typeof REFUSALS

/** `problems` is what is wrong with the rows of the links, when that is why. */
function refused(reason: Refusal, problems: LinkProblem[] = []) {
  return data({ ok: false as const, reason, message: REFUSALS[reason].message, problems }, { status: REFUSALS[reason].status })
}

function done(message: string) {
  return data({ ok: true as const, reason: null, message, problems: [] as LinkProblem[] })
}

export async function action({ request, params }: Route.ActionArgs) {
  const { actor, service } = await ownedService(request, params.id)
  const db = getDb()
  const form = await request.formData()
  const typed = (name: string): string => {
    const value = form.get(name)
    return typeof value === "string" ? value : ""
  }
  switch (form.get("intent")) {
    case "rename": {
      const label = cleanLabel(typed("label"))
      if (label === null) return refused("label")
      await renameService(db, service.id, label)
      return done("名前を変えました。")
    }
    case "save-links": {
      const names = form.getAll("linkName")
      const urls = form.getAll("linkUrl")
      if (names.length !== urls.length || names.length > LINK_ROWS_READ) return refused("links")
      const cleaned = cleanLinks(names.map((name, index) => {
        const url = urls[index]
        return { name: typeof name === "string" ? name : "", url: typeof url === "string" ? url : "" }
      }))
      if (!cleaned.ok) return cleaned.reason === "too-many" ? refused("too-many-links") : refused("links", cleaned.problems)
      await saveLinks(db, service.id, cleaned.links)
      return done("関連リンクを保存しました。")
    }
    case "end":
      if (!await endService(db, actor, service)) return refused("ended")
      return done("サービスを終了しました。")
    case "reopen":
      if (!await reopenService(db, actor, service)) return refused("not-ended")
      return done("サービスの終了を取り消しました。")
    case "reissue-token":
      await reissueToken(db, actor, service)
      return done("token を再発行しました。ホストの実行の設定を置き換えてください。")
    case "add-owner": {
      const accountName = cleanAccountName(typed("accountName"))
      if (accountName === null) return refused("account-name")
      if (await addOwner(db, actor, service, accountName) === "already") return refused("already")
      return done(`${accountName} を担当者に追加しました。`)
    }
    case "remove-owner": {
      const outcome = await removeOwner(db, actor, service, typed("ownerId"))
      if (outcome === "absent" || outcome === "last") return refused(outcome)
      // Somebody who removed themselves may not see the service any more.
      if (await findService(db, actor, service.id) === null) return redirect("/")
      return done("担当者を外しました。")
    }
    default:
      return refused("unknown")
  }
}

export default function ServiceSettings({ loaderData, actionData }: Route.ComponentProps) {
  const { service, links, late, owners } = loaderData
  // The refusal of a field is shown at the field, and every other answer at the top.
  const atField: Refusal[] = ["label", "account-name", "already", "links", "too-many-links"]
  const linksRefused = actionData?.reason === "links" || actionData?.reason === "too-many-links"
  const atTop = actionData !== undefined && (actionData.ok || !atField.includes(actionData.reason))

  return (
    <>
      {actionData !== undefined && atTop && (
        <Callout tone={actionData.ok ? "ok" : "critical"} role={actionData.ok ? "status" : "alert"}>{actionData.message}</Callout>
      )}

      <Card>
        <SectionHeading>名前</SectionHeading>
        <div className="mt-2">
          <Lead>名前を変えても、ホストの実行の設定と、保存先の置き場は変わりません。</Lead>
        </div>
        <Form method="post" className="mt-4 flex items-start gap-2">
          <input type="hidden" name="intent" value="rename" />
          <TextField
            key={service.label}
            label="サービスの名前"
            name="label"
            defaultValue={service.label}
            maxLength={MAX_LABEL}
            required
            error={actionData?.reason === "label" ? actionData.message : null}
          />
          <div className="pt-[1.6rem]"><Button size="md" icon="pencil">名前を変更</Button></div>
        </Form>
      </Card>

      <Card>
        <SectionHeading>関連リンク</SectionHeading>
        <div className="mt-2">
          <Lead>サービスの docs や repository へのリンクです。概要に表示します。戻す手順がサービスの docs にあるときは、ここに書きます。</Lead>
        </div>
        <div className="mt-4">
          <LinksForm
            // The form starts again from what is stored after a save.
            key={JSON.stringify(links)}
            links={links}
            refused={linksRefused ? actionData : null}
          />
        </div>
      </Card>

      <Card>
        <SectionHeading>担当者</SectionHeading>
        <div className="mt-2">
          <Lead>担当者は全員、このサービスを見ることも、変えることもできます。追加された人がログインすると、一覧にこのサービスが表示されます。</Lead>
        </div>
        <div className="mt-3">
          <Table caption="担当者">
            <tbody>
              {owners.map((owner) => (
                <Tr key={owner.id}>
                  <Td middle>
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <Mono>{owner.accountName}</Mono>
                      {owner.me && <Tag>自分</Tag>}
                      {!owner.signedIn && <Tag>まだログインしていません</Tag>}
                    </span>
                  </Td>
                  <Td align="right" middle>
                    <ConfirmButton
                      label="外す"
                      icon="user-minus"
                      kind="quiet"
                      size="xs"
                      title={`${owner.accountName} を担当者から外しますか`}
                      confirm="外す"
                      fields={{ intent: "remove-owner", ownerId: owner.id }}
                    >
                      {owner.me
                        ? "自分を外すと、このサービスを見られなくなります。"
                        : "外された人は、このサービスを見られなくなります。"}
                    </ConfirmButton>
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </div>
        <Form method="post" className="mt-5 flex items-start gap-2" key={owners.length}>
          <input type="hidden" name="intent" value="add-owner" />
          <TextField
            label="追加する人の DDBJ account"
            name="accountName"
            maxLength={MAX_ACCOUNT_NAME}
            required
            mono
            width="short"
            error={actionData?.reason === "account-name" || actionData?.reason === "already" ? actionData.message : null}
          />
          <div className="pt-[1.6rem]"><Button size="md" icon="user-plus">担当者を追加</Button></div>
        </Form>
      </Card>

      {service.backup && (
        <Card>
          <SectionHeading>token</SectionHeading>
          <div className="mt-2">
            <Lead>
              <Mono>zuke</Mono>
              {" が、結果を送るときに使う値です。実行の設定に入っています。token が他の人に渡ったときに、再発行します。"}
            </Lead>
          </div>
          <div className="mt-4">
            <ConfirmButton label="token を再発行" icon="rotate" title="token を再発行しますか" confirm="再発行" fields={{ intent: "reissue-token" }}>
              今の token を書いた実行の設定からは、結果を送れなくなります。再発行した後に、全てのホストの実行の設定を置き換えてください。
            </ConfirmButton>
          </div>
        </Card>
      )}

      <Card>
        <SectionHeading>サービスの終了</SectionHeading>
        {service.endedAt === null
          ? (
              <>
                <div className="mt-2">
                  <Lead>サービスをやめたときに、終了にします。一覧の状態が「終了」になります。保存先のデータと、実行の履歴は消えません。保存先のデータをいつ消すかは、管理者が決めます。</Lead>
                </div>
                <div className="mt-4">
                  <ConfirmButton label="サービスを終了" icon="circle-stop" title="サービスを終了しますか" confirm="終了" fields={{ intent: "end" }}>
                    先に、ホストの crontab から、zuke の行を消してください。行が残っていると、zuke は写し続けます。終了は、後から取り消せます。
                  </ConfirmButton>
                </div>
              </>
            )
          : (
              <div className="mt-3 flex flex-col items-start gap-3">
                <p className="text-fs-body-sm leading-relaxed text-ink-mid">
                  このサービスは、
                  <Instant iso={service.endedAt} />
                  {" に終了にしました。保存先のデータと、実行の履歴は残っています。"}
                </p>
                {late !== null && (
                  <Callout tone="warn">
                    {"終了にした後に、実行が届いています (最後は、ホスト "}
                    <Mono>{late.host}</Mono>
                    {" が "}
                    <Instant iso={late.startedAt} />
                    {" に始めた実行)。ホストの crontab に zuke の行が残っているときは、消してください。"}
                  </Callout>
                )}
                <Form method="post">
                  <input type="hidden" name="intent" value="reopen" />
                  <Button size="md" icon="undo">終了を取り消す</Button>
                </Form>
              </div>
            )}
      </Card>
    </>
  )
}
