import { useEffect, useRef, useState } from "react"

import { buttonClass } from "./button"
import { cn } from "./cn"
import { Icon } from "./icons"

/** How long a copy button says that it copied before it shows its own label again. */
const COPIED_MS = 2500

const LAYER = "col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5 transition duration-200 ease-out"

/**
 * A button that copies a text, then says so for a while. Both labels share one
 * cell of a grid, so the button keeps the width of the wider one. Where the
 * browser does not let a page write to the clipboard, the button keeps its
 * label, and the text can still be selected.
 */
export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current)
  }, [])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      return
    }
    setCopied(true)
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      setCopied(false)
    }, COPIED_MS)
  }

  return (
    <>
      <button type="button" onClick={() => void copy()} className={buttonClass("inverse", "sm")}>
        <span className="grid">
          <span aria-hidden={copied ? true : undefined} className={cn(LAYER, copied ? "-translate-y-1 opacity-0" : "opacity-100")}>
            <Icon name="copy" />
            コピー
          </span>
          <span aria-hidden={copied ? undefined : true} className={cn(LAYER, copied ? "opacity-100" : "translate-y-1 opacity-0")}>
            <Icon name="check" />
            コピー済み
          </span>
        </span>
      </button>
      <span role="status" className="sr-only">{copied ? "コピーしました" : ""}</span>
    </>
  )
}

interface CodeBlockProps {
  /** What the block holds, for a reader who does not see it. */
  label: string
  children: string
  testId?: string
}

/** A text that is copied to a host as it is: a configuration file, a command, a link. A long one scrolls in its own box. */
export function CodeBlock({ label, children, testId }: CodeBlockProps) {
  return (
    <div className="relative">
      <pre
        tabIndex={0}
        role="region"
        aria-label={label}
        data-testid={testId}
        className="max-h-80 overflow-auto rounded-button bg-ink py-3 pr-36 pl-3.5 font-mono text-fs-label leading-relaxed text-brand-soft"
      >
        {children}
      </pre>
      <span className="absolute top-2 right-2"><CopyButton text={children} /></span>
    </div>
  )
}
