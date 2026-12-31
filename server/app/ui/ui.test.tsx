import type { ReactNode } from "react"
import fc from "fast-check"
import { renderToStaticMarkup } from "react-dom/server"
import { createRoutesStub } from "react-router"
import { describe, expect, it } from "vitest"

import { offeredPages } from "./pager"

import { ArrowLink, Button, Callout, Choice, CodeBlock, ConfirmButton, ExternalLink, IconButton, Instant, Meter, pageOf, Pager, pageRange, StatusTag, Table, Tabs, Td, TextArea, TextField, Th, Tr } from "./index"

/** The markup of the parts: what a reader who does not see the screen is told. */
function render(node: ReactNode, at = "/"): string {
  const Stub = createRoutesStub([{ path: "*", Component: () => node }])
  return renderToStaticMarkup(<Stub initialEntries={[at]} />)
}

describe("pageRange", () => {
  it.each([
    [1, 50, 0, { first: 0, last: 0 }],
    [1, 50, 1, { first: 1, last: 1 }],
    [1, 50, 50, { first: 1, last: 50 }],
    [1, 50, 51, { first: 1, last: 50 }],
    [2, 50, 51, { first: 51, last: 51 }],
    [2, 50, 120, { first: 51, last: 100 }],
    [9, 50, 120, { first: 120, last: 120 }],
  ])("is right for page %d of %d a page with %d rows", (page, perPage, total, range) => {
    expect(pageRange(page, perPage, total)).toStrictEqual(range)
  })
})

describe("pageOf", () => {
  it.each([
    ["", 1],
    ["?page=1", 1],
    ["?page=2", 2],
    ["?page=999999999", 999_999_999],
    ["?page=0", 1],
    ["?page=-2", 1],
    ["?page=1.5", 1],
    ["?page=2x", 1],
    ["?page=%202", 1],
    ["?page=1e3", 1],
    ["?page=9999999999", 1],
    ["?page=2&page=3", 2],
  ])("reads %j as page %d", (search, page) => {
    expect(pageOf(new URL(`https://zuke.example.jp/services/x/runs${search}`))).toBe(page)
  })
})

describe("offeredPages", () => {
  it.each([
    [1, 0, []],
    [1, 1, [1]],
    [1, 5, [1, 2, 3, 5]],
    [3, 5, [1, 2, 3, 4, 5]],
    [1, 100, [1, 2, 3, 6, 12, 24, 48, 96, 100]],
    [50, 100, [1, 3, 27, 39, 45, 48, 49, 50, 51, 52, 55, 61, 73, 97, 100]],
    [0, 3, [1, 2, 3]],
    [99, 2, [1, 2]],
  ])("offers for page %d of %d the pages %j", (page, count, expected) => {
    expect(offeredPages(page, count)).toStrictEqual(expected)
  })

  const open = fc.integer({ min: 1, max: 100_000 }).chain((count) => fc.tuple(fc.integer({ min: 1, max: count }), fc.constant(count)))

  it("has the first, the open one, its neighbors and the last, in order, once, in a short row", () => {
    fc.assert(fc.property(open, ([page, count]) => {
      const offered = offeredPages(page, count)

      expect(offered).toStrictEqual([...new Set(offered)].sort((a, b) => a - b))
      for (const one of offered) expect(Number.isInteger(one) && one >= 1 && one <= count).toBe(true)
      for (const one of [1, count, page - 2, page - 1, page, page + 1, page + 2]) {
        if (one >= 1 && one <= count) expect(offered).toContain(one)
      }
      expect(offered.length).toBeLessThanOrEqual(7 + 2 * Math.ceil(Math.log2(count + 1)))
    }))
  })

  it("leads from every page to every other one in a few steps", () => {
    fc.assert(fc.property(open.chain(([from, count]) => fc.tuple(fc.constant(from), fc.integer({ min: 1, max: count }), fc.constant(count))), ([from, to, count]) => {
      let at = from
      let steps = 0
      while (at !== to && steps <= 100) {
        at = offeredPages(at, count).reduce((best, one) => Math.abs(one - to) < Math.abs(best - to) ? one : best, at)
        steps += 1
      }

      expect(at).toBe(to)
      expect(steps).toBeLessThanOrEqual(2 + Math.ceil(Math.log2(count + 1)))
    }))
  })
})

describe("Pager", () => {
  const linkNamed = (html: string, name: string) => new RegExp(`<a aria-label="${name}"[^>]*href="([^"]*)"`).exec(html)?.[1]

  it("links to the page before and the page after, and says which rows are shown", () => {
    const html = render(<Pager page={2} perPage={50} total={120} />)

    expect(html).toContain("51–100 / 120 件")
    expect(linkNamed(html, "前のページ")).toBe("/")
    expect(linkNamed(html, "次のページ")).toBe("/?page=3")
    expect(html).toMatch(/<a aria-current="page"[^>]*>2<\/a>/)
    expect(html.match(/aria-current="page"/g)).toHaveLength(1)
  })

  it("has no arrow past either end", () => {
    const first = render(<Pager page={1} perPage={50} total={120} />)
    const last = render(<Pager page={3} perPage={50} total={120} />)

    expect([linkNamed(first, "前のページ"), linkNamed(first, "次のページ")]).toStrictEqual([undefined, "/?page=2"])
    expect([linkNamed(last, "前のページ"), linkNamed(last, "次のページ")]).toStrictEqual(["/?page=2", undefined])
  })

  it("writes the addresses that it is given", () => {
    const html = render(<Pager page={1} perPage={20} total={40} at={(page) => `/?size=20&page=${page}`} />)

    expect(linkNamed(html, "次のページ")).toBe("/?size=20&amp;page=2")
  })

  it.each([
    ["all the rows of a page", 20, 20, "1–20 / 20 件"],
    ["a list on one page", null, 1500, "1–1,500 / 1,500 件"],
    ["no row", 20, 0, "0 件"],
    ["no row on one page", null, 0, "0 件"],
  ])("has no link for %s", (_, perPage, total, text) => {
    const html = render(<Pager page={1} perPage={perPage} total={total} />)

    expect(html).toContain(text)
    expect(html).not.toContain("<a")
    expect(html).not.toContain("<nav")
  })
})

describe("TextField", () => {
  it("names the box by its label", () => {
    const html = render(<TextField label="名前" name="label" />)
    const id = /<label for="([^"]+)"/.exec(html)?.[1]

    expect(id).toBeDefined()
    expect(html).toMatch(new RegExp(`<input[^>]*id="${id ?? ""}"`))
    expect(html).toMatch(/<input[^>]*name="label"/)
    expect(html).not.toContain("aria-invalid")
    expect(html).not.toContain("aria-describedby")
  })

  it("marks the box as invalid and ties the hint and the error to it", () => {
    const html = render(<TextField label="名前" name="label" hint="100 文字まで" error="入力してください" />)
    const described = /aria-describedby="([^"]+)"/.exec(html)?.[1]?.split(" ") ?? []

    expect(html).toContain("aria-invalid=\"true\"")
    expect(described).toHaveLength(2)
    for (const id of described) expect(html).toContain(`id="${id}"`)
    expect(html).toMatch(/<p[^>]*role="alert"[^>]*>.*入力してください<\/p>/)
  })
})

describe("the parts that say a state", () => {
  it("writes the name of a status beside its mark, whatever its color is", () => {
    const html = render(<StatusTag tone="critical" mark="cross">失敗</StatusTag>)

    expect(html).toContain("失敗")
    expect(html).toContain("aria-hidden=\"true\"")
  })

  it("gives a notice the role that it was given, and none otherwise", () => {
    expect(render(<Callout tone="critical" role="alert">外せません</Callout>)).toContain("role=\"alert\"")
    expect(render(<Callout>説明</Callout>)).not.toContain("role=")
  })

  it("writes a time in Japan time with the instant in the markup, and a dash for no time", () => {
    expect(render(<Instant iso="2026-12-24T03:15:00.000Z" />)).toContain("<time dateTime=\"2026-12-24T03:15:00.000Z\"")
    expect(render(<Instant iso="2026-12-24T03:15:00.000Z" />)).toContain("2026/12/24 12:15")
    expect(render(<Instant iso={null} />)).not.toContain("<time")
  })
})

describe("Button", () => {
  it("submits the form that it is in unless it is told otherwise", () => {
    expect(render(<Button icon="plus">登録</Button>)).not.toContain("type=")
    expect(render(<Button type="button" icon="plus">開く</Button>)).toContain("type=\"button\"")
  })

  it("says that it is disabled in both ways", () => {
    const html = render(<Button icon="plus" disabled>使えない</Button>)

    expect(html).toContain("disabled=\"\"")
    expect(html).toContain("aria-disabled=\"true\"")
  })

  it("names a button that shows a glyph alone", () => {
    const html = render(<IconButton type="button" icon="arrow-up" label="上へ (2 行目のリンク)" />)

    expect(html).toContain("aria-label=\"上へ (2 行目のリンク)\"")
    expect(html).toContain("title=\"上へ (2 行目のリンク)\"")
  })
})

describe("ConfirmButton", () => {
  it("sends its fields with a POST from the dialog only", () => {
    const html = render(<ConfirmButton label="外す" icon="user-minus" title="外しますか" confirm="外す" fields={{ intent: "remove-owner", ownerId: "id-1" }}>外された人は見られなくなります。</ConfirmButton>)
    const [before, dialog = ""] = html.split("<dialog")

    // The button on the screen opens the dialog and sends nothing itself.
    expect(before).toMatch(/<button[^>]*type="button"[^>]*>.*外す<\/span><\/button>/)
    expect(before).not.toContain("<form")
    expect(dialog).toMatch(/<form[^>]*method="post"/)
    expect(dialog).toContain("<input type=\"hidden\" name=\"intent\" value=\"remove-owner\"/>")
    expect(dialog).toContain("<input type=\"hidden\" name=\"ownerId\" value=\"id-1\"/>")
    expect(dialog).toMatch(/<button[^>]*type="submit"[^>]*>.*外す<\/span><\/button>/)
  })

  it("names the dialog by its question, and offers the way out first", () => {
    const html = render(<ConfirmButton label="外す" icon="user-minus" title="外しますか" confirm="外す" fields={{}}>説明</ConfirmButton>)
    const labelledBy = /<dialog[^>]*aria-labelledby="([^"]+)"/.exec(html)?.[1] ?? ""

    expect(html).toContain(`<h2 id="${labelledBy}"`)
    expect(html.indexOf("キャンセル")).toBeLessThan(html.lastIndexOf("外す"))
  })
})

describe("the parts that lead to another screen", () => {
  it("marks the open tab, at its own address and at the addresses under it", () => {
    const items = [{ label: "概要", to: "/services/x", end: true }, { label: "実行履歴", to: "/services/x/runs" }]
    const open = (at: string) => /<a aria-current="page"[^>]*>([^<]+)<\/a>/.exec(render(<Tabs label="サービスの画面" items={items} />, at))?.[1]

    expect(open("/services/x")).toBe("概要")
    expect(open("/services/x/runs")).toBe("実行履歴")
    expect(open("/services/x/runs/some-run")).toBe("実行履歴")
    expect(open("/services/x/settings")).toBeUndefined()
  })

  it("says the mark of a tab as a sentence to a reader who does not see the mark", () => {
    const html = render(<Tabs label="x" items={[{ label: "概要", to: "/a" }, { label: "導入", to: "/b", mark: "違うホストがあります" }]} />)
    const [first = "", second = ""] = html.match(/<a[^>]*>.*?<\/a>/g) ?? []

    expect(second).toContain("<span class=\"sr-only\"> (違うホストがあります)</span>")
    expect(second).toContain("title=\"違うホストがあります\"")
    expect(second).toContain("aria-hidden=\"true\"")
    expect(first).not.toContain("sr-only")
    expect(first).not.toContain("<svg")
    expect(html).not.toContain("style=")
  })

  it("leads back or on with an arrow on the side that it goes to", () => {
    const back = render(<ArrowLink back to="/runs">実行履歴</ArrowLink>)
    const on = render(<ArrowLink to="/runs">実行履歴</ArrowLink>)

    expect(back).toMatch(/<a[^>]*href="\/runs"[^>]*><svg.*<\/svg>実行履歴<\/a>/)
    expect(on).toMatch(/<a[^>]*href="\/runs"[^>]*>実行履歴<svg.*<\/svg><\/a>/)
  })

  it("opens a link to another site in a new tab, without the referrer, and says so", () => {
    const html = render(<ExternalLink href="https://example.jp/docs">docs</ExternalLink>)

    expect(html).toContain("target=\"_blank\"")
    expect(html).toContain("rel=\"noreferrer\"")
    expect(html).toContain("(新しいタブで開きます)")
  })
})

describe("the parts that hold values", () => {
  it("gives a table its caption and its column headings their scope", () => {
    const html = render(
      <Table caption="担当者">
        <thead><tr><Th>名前</Th></tr></thead>
        <tbody><Tr><Td>alice</Td></Tr></tbody>
      </Table>,
    )

    expect(html).toContain("<caption class=\"sr-only\">担当者</caption>")
    expect(html).toContain("<th scope=\"col\"")
  })

  it("holds exactly the text that is copied to a host", () => {
    const html = render(<CodeBlock label="実行の設定" testId="first-config">{"{\n  \"a\": 1\n}\n"}</CodeBlock>)

    expect(html).toMatch(/<pre[^>]*data-testid="first-config"[^>]*>\{\n {2}&quot;a&quot;: 1\n\}\n<\/pre>/)
    expect(html).toContain("aria-label=\"実行の設定\"")
  })
})

describe("Meter", () => {
  const rect = (value: number, max: number) => /<rect[^>]*>/.exec(render(<Meter value={value} max={max} label="bar" />))?.[0] ?? ""
  const widthOf = (value: number, max: number) => Number(/ width="([^"]*)"/.exec(rect(value, max))?.[1])

  it.each([
    [0, 100, 0],
    [25, 100, 25],
    [100, 100, 100],
    [101, 100, 100],
    [-5, 100, 0],
    [0, 0, 0],
    [5, 0, 0],
    [1, 4, 25],
  ])("draws %d of %d as %d percent", (value, max, width) => {
    expect(widthOf(value, max)).toBe(width)
  })

  it("has the color of a problem only when it is over the maximum", () => {
    expect(rect(101, 100)).toContain("fill-critical-fg")
    expect(rect(100, 100)).not.toContain("fill-critical-fg")
    expect(rect(100, 100)).toContain("fill-brand")
  })

  it("is an image with a name", () => {
    const html = render(<Meter value={1} max={2} label="容量の 50% を使用" />)

    expect(html).toMatch(/<svg[^>]*role="img"[^>]*aria-label="容量の 50% を使用"/)
  })
})

describe("TextArea", () => {
  it("names the box by its label", () => {
    const html = render(<TextArea label="説明" name="description" />)
    const id = /<label for="([^"]+)"/.exec(html)?.[1]

    expect(id).toBeDefined()
    expect(html).toMatch(new RegExp(`<textarea[^>]*id="${id ?? ""}"`))
    expect(html).toMatch(/<textarea[^>]*name="description"/)
    expect(html).not.toContain("aria-invalid")
    expect(html).not.toContain("aria-describedby")
  })

  it("ties the hint to the box", () => {
    const html = render(<TextArea label="説明" hint="4,000 文字まで" />)
    const id = /aria-describedby="([^"]+)"/.exec(html)?.[1] ?? ""

    expect(html).toMatch(new RegExp(`<p id="${id}"[^>]*>4,000 文字まで</p>`))
    expect(html).not.toContain("aria-invalid")
  })

  it("marks the box as invalid and announces the error", () => {
    const html = render(<TextArea label="説明" hint="4,000 文字まで" error="長すぎます" />)
    const described = /aria-describedby="([^"]+)"/.exec(html)?.[1]?.split(" ") ?? []

    expect(html).toContain("aria-invalid=\"true\"")
    expect(described).toHaveLength(2)
    for (const id of described) expect(html).toContain(`id="${id}"`)
    expect(html).toMatch(/<p[^>]*role="alert"[^>]*>.*長すぎます<\/p>/)
  })
})

describe("Choice", () => {
  const ignore = () => undefined

  it("is a checked radio only when it is the chosen one", () => {
    const chosen = render(<Choice name="type" value="s3" label="s3" checked onChoose={ignore} />)
    const other = render(<Choice name="type" value="local" label="local" checked={false} onChoose={ignore} />)

    expect(chosen).toMatch(/<input[^>]*type="radio"[^>]*checked=""/)
    expect(other).not.toContain("checked=\"\"")
  })
})
