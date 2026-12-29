import fc from "fast-check"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { CellInput, CellSelect, PartsMeter, seriesFill, Swatch } from "./index"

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
