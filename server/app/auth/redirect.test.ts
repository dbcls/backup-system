import { describe, expect, it } from "vitest"

import { safeRedirectPath } from "./redirect"

describe("ログイン後の戻り先", () => {
  it("サイト内のパスはそのまま通る", () => {
    expect(safeRedirectPath("/admins")).toBe("/admins")
    expect(safeRedirectPath("/services/abc/v2")).toBe("/services/abc/v2")
  })

  it("クエリとフラグメントを保つ。一覧では検索がそこに入っている", () => {
    expect(safeRedirectPath("/services?q=%E7%B3%96%E5%B0%BF%E7%97%85&page=2"))
      .toBe("/services?q=%E7%B3%96%E5%B0%BF%E7%97%85&page=2")
    expect(safeRedirectPath("/help#help-21")).toBe("/help#help-21")
  })

  it("何も渡されなければトップに戻す", () => {
    expect(safeRedirectPath(null)).toBe("/")
    expect(safeRedirectPath(undefined)).toBe("/")
    expect(safeRedirectPath("")).toBe("/")
  })

  it("スキームを持つアドレスは外に出るのでトップに戻す", () => {
    expect(safeRedirectPath("https://evil.example/")).toBe("/")
    expect(safeRedirectPath("javascript:alert(1)")).toBe("/")
    expect(safeRedirectPath("data:text/html,x")).toBe("/")
  })

  it("スラッシュ 2 つで始まるものは別のホストを指すのでトップに戻す", () => {
    expect(safeRedirectPath("//evil.example/")).toBe("/")
    expect(safeRedirectPath("//evil.example")).toBe("/")
  })

  it("バックスラッシュはブラウザが区切りに読むのでトップに戻す", () => {
    expect(safeRedirectPath("/\\evil.example")).toBe("/")
    expect(safeRedirectPath("/\\/evil.example")).toBe("/")
  })

  it("スラッシュで始まらないものは受けない", () => {
    expect(safeRedirectPath("admin")).toBe("/")
    expect(safeRedirectPath("../admins")).toBe("/")
  })

  it("前後の空白を除いてから判断する", () => {
    expect(safeRedirectPath("  /admins  ")).toBe("/admins")
    expect(safeRedirectPath("\n/admins")).toBe("/admins")
  })

  it("パスの途中の .. は URL 解決でまとめられる", () => {
    expect(safeRedirectPath("/services/../admins")).toBe("/admins")
  })

  it(".. でまとめた結果がホスト指定になるものもトップに戻す", () => {
    expect(safeRedirectPath("/..//evil.example")).toBe("/")
    expect(safeRedirectPath("/services/../..//evil.example")).toBe("/")
    expect(safeRedirectPath("/..//")).toBe("/")
  })
})
