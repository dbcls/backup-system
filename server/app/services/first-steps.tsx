import { Fragment, type ReactNode } from "react"

import { Card, Icon, type IconName } from "~/ui"

const STEPS: { icon: IconName, name: string, lines: string[] }[] = [
  { icon: "clipboard-pen", name: "1. 登録", lines: ["サービス名を付ける"] },
  { icon: "terminal", name: "2. データを調べる", lines: ["表示されたコマンドを", "1 回実行する"] },
  { icon: "sliders", name: "3. backup を決める", lines: ["対象、頻度、保存先を", "画面で選ぶ"] },
  { icon: "calendar-check", name: "4. 自動で backup", lines: ["出力された設定を置くと、", "あとは毎日自動で動く"] },
]

/**
 * What somebody sees who has no service: the way from here to a backup that
 * runs every day, without the words that only a reader of the documents knows.
 */
export function FirstSteps({ children }: { children: ReactNode }) {
  return (
    <Card>
      <div className="flex flex-col items-center px-4 pt-3 pb-2 text-center">
        <h1 className="text-xl leading-tight font-bold text-ink">最初のサービスを登録しましょう</h1>
        <p className="mt-2 text-ink-mid">4 つの手順で、毎日の自動 backup が始まります。</p>
        <ol className="my-8 flex w-full items-start justify-center">
          {STEPS.map((step, index) => (
            <Fragment key={step.name}>
              {index > 0 && <li aria-hidden="true" className="flex h-16 shrink-0 items-center text-2xl leading-none text-brand-light"><Icon name="arrow-right" /></li>}
              <li className="flex min-w-0 flex-1 flex-col items-center px-1">
                <span className="mb-3.5 inline-flex size-16 items-center justify-center rounded-pill bg-brand-soft text-2xl leading-none text-brand"><Icon name={step.icon} /></span>
                <span className="font-bold text-ink">{step.name}</span>
                <span className="mt-1 text-fs-body-sm text-ink-mid">{step.lines.map((line) => <span key={line} className="block">{line}</span>)}</span>
              </li>
            </Fragment>
          ))}
        </ol>
        {children}
        <p className="mt-5 text-fs-label text-ink-soft">担当のサービスが表示されないときは、そのサービスの担当者に追加を依頼してください。</p>
      </div>
    </Card>
  )
}
