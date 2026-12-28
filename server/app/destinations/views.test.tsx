import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { createRoutesStub } from "react-router"
import { describe, expect, it } from "vitest"

import { DestinationName, DestinationNames, PriceNote, UnitPrice, Usage } from "./views"

const TIB = 1024 ** 4

function render(node: ReactNode, at = "/"): string {
  const Stub = createRoutesStub([{ path: "*", Component: () => node }])
  return renderToStaticMarkup(<Stub initialEntries={[at]} />)
}

/** The text that a reader sees, without the tags. */
const textOf = (html: string) => html.replace(/<[^>]*>/g, "")

describe("DestinationName", () => {
  it("links a registered destination by its label", () => {
    const html = render(<DestinationName name="object-storage" label="オブジェクトストレージ" />)

    expect(html).toMatch(/<a[^>]*href="\/destinations\/object-storage"[^>]*>オブジェクトストレージ<\/a>/)
    expect(html).not.toContain("登録されていない")
  })

  it("shows the name of an unregistered destination, says so, and has no link", () => {
    const html = render(<DestinationName name="old-nas" label={null} />)

    expect(textOf(html)).toContain("old-nas")
    expect(html).toContain("登録されていない")
    expect(html).not.toContain("<a")
  })
})

describe("DestinationNames", () => {
  it("is a dash for no destination", () => {
    expect(textOf(render(<DestinationNames items={[]} />))).toBe("–")
  })

  it("separates the names, with no mark after the last one", () => {
    const items = [{ name: "a", label: "A" }, { name: "b", label: null }, { name: "c", label: "C" }]

    expect(textOf(render(<DestinationNames items={items} />))).toBe("A、b登録されていない、C")
    expect(textOf(render(<DestinationNames items={[{ name: "a", label: "A" }]} />))).toBe("A")
  })
})

describe("Usage", () => {
  it("says that there is no limit, and draws no bar", () => {
    const html = render(<Usage usageBytes={2 * TIB} capacityBytes={null} />)

    expect(textOf(html)).toBe("2.00 TiB / 上限なし")
    expect(html).not.toContain("<svg")
  })

  it("writes the two sizes, a bar, and what is left", () => {
    const html = render(<Usage usageBytes={2 * TIB} capacityBytes={8 * TIB} />)

    expect(textOf(html)).toBe("2.00 TiB / 8.00 TiB空き 6.00 TiB")
    expect(html).toMatch(/<svg[^>]*role="img"[^>]*aria-label="容量の 25% を使用"/)
  })

  it("has 0 B left when the destination is just full", () => {
    expect(textOf(render(<Usage usageBytes={TIB} capacityBytes={TIB} />))).toContain("空き 0 B")
  })

  it("says by how much it is over the limit", () => {
    const html = render(<Usage usageBytes={3 * TIB} capacityBytes={TIB} />)

    expect(textOf(html)).toContain("容量を 2.00 TiB 超えています")
    expect(textOf(html)).not.toContain("空き")
    expect(html).toContain("aria-label=\"容量を超えて使用\"")
  })

  it.each([
    [0, "容量の 0% を使用"],
    [996, "容量の 99% を使用"],
    [1000, "容量の 100% を使用"],
    [1001, "容量を超えて使用"],
  ])("says of %d bytes of 1,000 that the bar shows %s", (usageBytes, label) => {
    expect(render(<Usage usageBytes={usageBytes} capacityBytes={1000} />)).toContain(`aria-label="${label}"`)
  })

  it("does not divide by a capacity of 0", () => {
    expect(render(<Usage usageBytes={0} capacityBytes={0} />)).not.toContain("NaN")
  })
})

describe("UnitPrice", () => {
  it("is a dash for no price, even with a price in US dollars", () => {
    expect(textOf(render(<UnitPrice yen={null} usd={0.025} per="month" />))).toBe("–")
  })

  it("writes each month only for a price of keeping", () => {
    expect(textOf(render(<UnitPrice yen={3840} per="month" />))).toBe("3,840 円/TiB/月")
    expect(textOf(render(<UnitPrice yen={3840} per="once" />))).toBe("3,840 円/TiB")
  })

  it("writes the price in US dollars only when it is given", () => {
    expect(textOf(render(<UnitPrice yen={3840} usd={0.025} per="month" />))).toBe("3,840 円/TiB/月0.025 USD/GB/月")
    expect(textOf(render(<UnitPrice yen={1} usd={0.114} per="once" />))).toBe("1 円/TiB0.114 USD/GB")
    expect(textOf(render(<UnitPrice yen={0} usd={0} per="once" />))).toBe("0 円/TiB0 USD/GB")
    expect(textOf(render(<UnitPrice yen={0} usd={null} per="once" />))).toBe("0 円/TiB")
  })
})

describe("PriceNote", () => {
  const rate = { yenPerUsd: 155.5, date: "2026-12-24" }
  const tokyo = { region: "ap-northeast-1", publishedAt: "2026-12-14T23:07:27Z" }

  it("renders nothing when no price of AWS is on the screen", () => {
    expect(render(<PriceNote rate={rate} lists={[]} />)).toBe("")
  })

  it("writes the rate, its day and the day of the price list", () => {
    expect(textOf(render(<PriceNote rate={rate} lists={[tokyo]} />)))
      .toBe("AWS の単価は、1 USD = 155.5 円 (日本銀行の 2026/12/24 の値) で換算しています。price list は 2026/12/15 の版です。")
  })

  it("says that the default rate is one", () => {
    expect(textOf(render(<PriceNote rate={{ yenPerUsd: 150, date: null }} lists={[tokyo]} />))).toContain("1 USD = 150 円 (既定の値)")
  })

  it("says that a price list that was never fetched is a default", () => {
    const html = textOf(render(<PriceNote rate={rate} lists={[{ region: "ap-northeast-1", publishedAt: null }]} />))

    expect(html).toContain("まだ取得できていないので、既定の値です。")
  })

  it("names the regions of two price lists", () => {
    const html = textOf(render(<PriceNote rate={rate} lists={[tokyo, { region: "us-east-1", publishedAt: null }]} />))

    expect(html).toContain("price list は、ap-northeast-1 が2026/12/15 の版、us-east-1 が既定の値です。")
  })
})
