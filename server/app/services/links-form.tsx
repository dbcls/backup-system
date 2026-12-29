import { useState } from "react"
import { Form } from "react-router"

import { Button, CellInput, EmptyNotice, Icon, Table, Td, Th, Tr } from "~/ui"

import { type Link, type LinkProblem, MAX_LINK_NAME, MAX_LINK_URL, MAX_LINKS } from "./links"

interface Row extends Link {
  /** What tells the row from the others while the form is open. It is not sent. */
  id: number
}

interface LinksFormProps {
  /** The links as they are stored. */
  links: Link[]
  /** What the server said when it refused the rows that were sent last: why, and which boxes, by the place of each row. Null when it refused nothing. */
  refused: { message: string, problems: LinkProblem[] } | null
}

function problemText(problem: LinkProblem): string {
  const row = `${problem.index + 1} 行目の`
  return problem.field === "name"
    ? `${row}名前は、1 文字から ${MAX_LINK_NAME} 文字までで、改行を含めずに入力してください。`
    : `${row} URL は、http:// か https:// で始まる URL を、${MAX_LINK_URL} 文字までで入力してください。`
}

/**
 * The links of a service, one on a row: an owner adds, removes and moves the
 * rows, and saves them all at once. The order of the rows is the order that
 * the overview shows the links in.
 *
 * The form is given a key by the screen, so it starts again from what is
 * stored after every save.
 */
export function LinksForm({ links, refused }: LinksFormProps) {
  const [rows, setRows] = useState<Row[]>(() => links.map((link, id) => ({ ...link, id })))
  const [nextId, setNextId] = useState(links.length)
  // What the server said is about the rows as they were sent: once a row changes, it is no longer shown,
  // and it is shown again only when the server says something new. Sending the rows does not bring the
  // old answer back while the new one is on its way.
  const [changed, setChanged] = useState(false)
  const [answered, setAnswered] = useState(refused)
  if (refused !== answered) {
    setAnswered(refused)
    setChanged(false)
  }

  const change = (next: Row[]) => {
    setRows(next)
    setChanged(true)
  }
  const edit = (id: number, value: Partial<Link>) => {
    change(rows.map((row) => row.id === id ? { ...row, ...value } : row))
  }
  const move = (index: number, by: -1 | 1) => {
    const next = [...rows]
    const [moved] = next.splice(index, 1)
    if (moved !== undefined) next.splice(index + by, 0, moved)
    change(next)
  }
  const add = () => {
    change([...rows, { id: nextId, name: "", url: "" }])
    setNextId(nextId + 1)
  }
  const problems = changed || refused === null ? [] : refused.problems
  const refusal = changed || refused === null ? null : refused.message
  const wrong = (index: number, field: LinkProblem["field"]) => problems.some((one) => one.index === index && one.field === field)

  return (
    <Form method="post" className="flex flex-col gap-3">
      <input type="hidden" name="intent" value="save-links" />
      {rows.length === 0
        ? <EmptyNotice>関連リンクは、まだありません。</EmptyNotice>
        : (
            <Table caption="関連リンク">
              <thead>
                <tr>
                  <Th>名前</Th>
                  <Th>URL</Th>
                  <Th />
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <Tr key={row.id}>
                    <Td>
                      <CellInput
                        label={`名前 (${index + 1} 行目のリンク)`}
                        name="linkName"
                        width="wide"
                        maxLength={MAX_LINK_NAME}
                        placeholder="戻す手順"
                        value={row.name}
                        invalid={wrong(index, "name")}
                        onChange={(event) => { edit(row.id, { name: event.target.value }) }}
                      />
                    </Td>
                    <Td>
                      <CellInput
                        label={`URL (${index + 1} 行目のリンク)`}
                        name="linkUrl"
                        width="full"
                        mono
                        type="url"
                        maxLength={MAX_LINK_URL}
                        spellCheck={false}
                        autoComplete="off"
                        placeholder="https://"
                        value={row.url}
                        invalid={wrong(index, "url")}
                        onChange={(event) => { edit(row.id, { url: event.target.value }) }}
                      />
                    </Td>
                    <Td align="right">
                      <span className="inline-flex gap-1">
                        <Button type="button" size="xs" kind="quiet" disabled={index === 0} aria-label={`上へ (${index + 1} 行目のリンク)`} onClick={() => { move(index, -1) }}>上へ</Button>
                        <Button type="button" size="xs" kind="quiet" disabled={index === rows.length - 1} aria-label={`下へ (${index + 1} 行目のリンク)`} onClick={() => { move(index, 1) }}>下へ</Button>
                        <Button type="button" size="xs" kind="quiet" aria-label={`消す (${index + 1} 行目のリンク)`} onClick={() => { change(rows.filter((one) => one.id !== row.id)) }}>消す</Button>
                      </span>
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}

      {refusal !== null && (
        <ul role="alert" className="flex flex-col gap-1 text-fs-label leading-relaxed text-critical-fg">
          {problems.length === 0 && (
            <li className="flex items-start gap-1.5">
              <Icon name="triangle-alert" className="mt-[0.25em]" />
              {refusal}
            </li>
          )}
          {problems.map((problem) => (
            <li key={`${problem.index}-${problem.field}`} className="flex items-start gap-1.5">
              <Icon name="triangle-alert" className="mt-[0.25em]" />
              {problemText(problem)}
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" icon="plus" disabled={rows.length >= MAX_LINKS} onClick={add}>リンクを足す</Button>
        <Button type="submit" kind="primary">関連リンクを保存する</Button>
        <span className="text-fs-label text-ink-soft">{`リンクは ${MAX_LINKS} 個までです。保存するまで、概要には表示されません。`}</span>
      </div>
    </Form>
  )
}
