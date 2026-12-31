import fc from "fast-check"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { CellInput, CellSelect, type ChartLine, DiffBlock, LineChart, PartsMeter, seriesFill, sizeScale, Swatch } from "./index"

/** The shapes of the parts of a bar, in the order that they are drawn in: where each starts and how long it is, in percent. */
function shapes(markup: string): { start: number, width: number }[] {
  return [...markup.matchAll(/<rect x="([\d.e-]+)%" y="0" height="8" width="([\d.e-]+)%"/g)].map((found) => ({ start: Number(found[1]), width: Number(found[2]) }))
}

describe("PartsMeter", () => {
  it("is an image with a name, and names every part for a reader who points at it", () => {
    const markup = renderToStaticMarkup(
      <PartsMeter label="容量 100 TiB のうち、30 TiB を使う見積もり" max={100} parts={[{ series: "other", value: 20, title: "他のサービス 20 TiB" }, { series: 1, value: 10, title: "daily 10 TiB" }]} />,
    )

    expect(markup).toContain("role=\"img\"")
    expect(markup).toContain("aria-label=\"容量 100 TiB のうち、30 TiB を使う見積もり\"")
    expect(markup).toContain("<title>他のサービス 20 TiB</title>")
    expect(markup).toContain("<title>daily 10 TiB</title>")
  })

  it("draws each part as long as its share of the maximum, one after another", () => {
    const markup = renderToStaticMarkup(
      <PartsMeter label="x" max={200} parts={[{ series: "other", value: 50, title: "a" }, { series: 1, value: 20, title: "b" }, { series: 2, value: 30, title: "c" }]} />,
    )

    expect(shapes(markup)).toStrictEqual([{ start: 0, width: 25 }, { start: 25, width: 10 }, { start: 35, width: 15 }])
  })

  it("draws nothing for a part of nothing, and no gap for it", () => {
    const markup = renderToStaticMarkup(
      <PartsMeter label="x" max={100} parts={[{ series: "other", value: 0, title: "a" }, { series: 1, value: 40, title: "b" }, { series: "left", value: 0, title: "c" }]} />,
    )

    expect(shapes(markup)).toStrictEqual([{ start: 0, width: 40 }])
    expect(markup).not.toContain("fill-surface")
  })

  it("has no style attribute: the policy of the Zuke server refuses inline styles", () => {
    const markup = renderToStaticMarkup(<PartsMeter label="x" max={100} parts={[{ series: 3, value: 40, title: "b" }]} />)

    expect(markup).not.toContain("style=")
  })

  it("never draws past its end, whatever the parts and the maximum are", () => {
    const part = fc.record({ series: fc.constantFrom(1, 2, 8, "other" as const, "left" as const), value: fc.double({ min: -5, max: 1e15, noNaN: true }), title: fc.constant("t") })
    fc.assert(fc.property(fc.array(part, { maxLength: 10 }), fc.double({ min: 0, max: 1e15, noNaN: true }), (parts, max) => {
      const drawn = shapes(renderToStaticMarkup(<PartsMeter label="x" max={max} parts={parts} />))
      const end = drawn.reduce((most, one) => Math.max(most, one.start + one.width), 0)

      expect(end).toBeLessThanOrEqual(100 + 1e-6)
      for (const one of drawn) expect(one.width).toBeGreaterThan(0)
      // The parts follow one another with nothing between them.
      drawn.slice(1).forEach((one, index) => {
        const before = drawn[index]
        expect(one.start).toBeCloseTo((before?.start ?? 0) + (before?.width ?? 0), 2)
      })
    }))
  })
})

describe("the colors of the series", () => {
  it("gives each of the eight policies a class of its own, and the two that are no policy theirs", () => {
    const classes = [1, 2, 3, 4, 5, 6, 7, 8, "other" as const, "left" as const].map(seriesFill)

    expect(new Set(classes).size).toBe(10)
    expect(classes[0]).toBe("fill-series-1")
    expect(classes[9]).toBe("fill-series-left")
  })

  it("does not fail for a number that is no color: the square is the one of what is no policy", () => {
    expect(seriesFill(0)).toBe("fill-series-other")
    expect(seriesFill(9)).toBe("fill-series-other")
  })

  it("draws a square that is hidden from a reader who does not see it: the name beside it says the series", () => {
    expect(renderToStaticMarkup(<Swatch series={2} />)).toContain("aria-hidden=\"true\"")
    expect(renderToStaticMarkup(<Swatch series={2} />)).toContain("bg-series-2")
    expect(renderToStaticMarkup(<Swatch series={null} />)).toContain("border-dashed")
  })
})

describe("the boxes in a row of a table", () => {
  it("names a box by the label that it was given", () => {
    expect(renderToStaticMarkup(<CellInput label="daily の残す snapshot の数" defaultValue="30" />)).toContain("aria-label=\"daily の残す snapshot の数\"")
    expect(renderToStaticMarkup(<CellSelect label="/data/a のポリシー"><option value="">写さない</option></CellSelect>)).toContain("aria-label=\"/data/a のポリシー\"")
  })

  it("says that a value was refused only when it was", () => {
    expect(renderToStaticMarkup(<CellInput label="x" invalid defaultValue="" />)).toContain("aria-invalid=\"true\"")
    expect(renderToStaticMarkup(<CellInput label="x" defaultValue="" />)).not.toContain("aria-invalid")
    expect(renderToStaticMarkup(<CellSelect label="x" invalid><option>a</option></CellSelect>)).toContain("aria-invalid=\"true\"")
  })
})

describe("DiffBlock", () => {
  const markup = renderToStaticMarkup(
    <DiffBlock
      label="host-a の違い"
      lines={[
        { kind: "skipped", text: "12" },
        { kind: "same", text: "{" },
        { kind: "removed", text: "  <old>" },
        { kind: "added", text: "  new" },
        { kind: "added", text: "  new" },
      ]}
    />,
  )
  const rows = [...markup.matchAll(/<span class="block[^"]*">(.*?)<\/span>(?=<span class="block|<\/pre>)/g)].map((found) => found[1])

  it("writes the sign of each line before it, as diff does, with the text escaped", () => {
    expect(rows.slice(1)).toStrictEqual(["  {", "-   &lt;old&gt;", "+   new", "+   new"])
  })

  it("says how many lines a skipped row leaves out, to a reader who does not see the mark", () => {
    expect(rows[0]).toContain("<span class=\"sr-only\">(同じ 12 行を省いています)</span>")
    expect(rows[0]).toContain("aria-hidden=\"true\"")
  })

  it("is a named region that the keyboard can reach and scroll, with no style attribute", () => {
    expect(markup).toContain("role=\"region\"")
    expect(markup).toContain("aria-label=\"host-a の違い\"")
    expect(markup).toContain("tabindex=\"0\"")
    expect(markup).not.toContain("style=")
  })
})

describe("LineChart", () => {
  const days = ["2026-12-27", "2026-12-28", "2026-12-29"]
  const total: ChartLine = { key: "total", name: "合計", of: "total", values: [null, 30, 70] }
  const daily: ChartLine = { key: "daily", name: "daily", of: 1, values: [null, 10, 20] }
  const weekly: ChartLine = { key: "weekly", name: "weekly", of: 2, values: [null, null, 50] }
  const chart = (lines: ChartLine[], positions = days, most = 70) => {
    const scale = sizeScale(most)
    return renderToStaticMarkup(<LineChart label="大きさ" positions={positions} positionName="日" lines={lines} top={scale.top} ticks={scale.ticks} format={(value) => `${value}byte`} />)
  }
  const paths = (markup: string) => [...markup.matchAll(/<path d="([^"]*)" fill="none"/g)].map((found) => found[1] ?? "")

  it("draws one path for each line, from the first day that has a value", () => {
    const drawn = paths(chart([total, daily, weekly]))

    expect(drawn).toHaveLength(3)
    expect(drawn.map((path) => path.match(/[ML]/g)?.join(""))).toStrictEqual(["ML", "ML", "M"])
  })

  it("names every line at its end, the names apart even where the lines end together", () => {
    const together = [total, { ...daily, values: [null, 10, 70] }, { ...weekly, values: [null, null, 69] }]
    const names = [...chart(together).matchAll(/<g><title>([^<]*)<\/title><line [^>]*><\/line><text x="[^"]*" y="([^"]*)"/g)].map((found) => ({ name: found[1], y: Number(found[2]) }))

    expect(names.map((one) => one.name)).toStrictEqual(["合計", "daily", "weekly"])
    const places = names.map((one) => one.y).sort((a, b) => a - b)
    places.slice(1).forEach((place, index) => {
      expect(place - (places[index] ?? 0)).toBeGreaterThanOrEqual(14.9)
    })
  })

  it("names no line that has no value", () => {
    expect(chart([{ ...total, values: [null, null, null] }])).not.toContain("<title>")
  })

  it("leaves out the middle of a long name in the figure, and keeps the whole of it for a reader who points at it", () => {
    const markup = chart([{ ...daily, name: "daily (production-db-01)" }, { ...weekly, name: "daily (production-db-02)" }, { ...total, name: "exactly-18-letters" }])

    expect(markup).toContain("<title>daily (production-db-01)</title>")
    expect(markup).toContain(">daily (pr…n-db-01)</text>")
    expect(markup).toContain(">daily (pr…n-db-02)</text>")
    expect(markup).toContain(">exactly-18-letters</text>")
  })

  it("has every value in the table, the newest day first, and a dash where there is none", () => {
    const table = /<table.*<\/table>/.exec(chart([total, daily, weekly]))?.[0] ?? ""
    const cells = [...table.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map((row) => [...(row[1] ?? "").matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/g)].map((cell) => cell[1]))

    expect(cells).toStrictEqual([
      ["日", "合計", "daily", "weekly"],
      ["2026-12-29", "70byte", "20byte", "50byte"],
      ["2026-12-28", "30byte", "10byte", "–"],
      ["2026-12-27", "–", "–", "–"],
    ])
  })

  it("is an image with a name", () => {
    expect(chart([total])).toMatch(/<svg role="img" aria-label="大きさ"/)
  })

  it.each([
    ["three lines", [total, daily, weekly], days, 70],
    ["one day", [{ ...total, values: [5] }], ["2026-12-29"], 5],
    ["no value", [{ ...total, values: [null, null, null] }], days, 0],
    ["no day", [{ ...total, values: [] }], [], 0],
  ])("has no style attribute and no broken number with %s", (_, lines, positions, most) => {
    const markup = chart(lines, positions, most)

    expect(markup).not.toContain("style=")
    expect(markup).not.toMatch(/NaN|Infinity|undefined/)
  })
})
