import { cn } from "./cn"

export interface DiffRow {
  /** `removed` is a line of the first text only, `added` a line of the second only, and `skipped` stands for lines of both that are left out. */
  kind: "same" | "removed" | "added" | "skipped"
  /** The line. For `skipped`, how many lines are left out. */
  text: string
}

const ROW: Record<DiffRow["kind"], string> = {
  same: "",
  removed: "bg-critical-bg text-critical-fg",
  added: "bg-ok-bg text-ok-fg",
  skipped: "text-ink-softer",
}

const SIGN: Record<DiffRow["kind"], string> = { same: " ", removed: "-", added: "+", skipped: " " }

interface DiffBlockProps {
  /** What the block compares, for a reader who does not see it. */
  label: string
  lines: DiffRow[]
}

/**
 * The lines in which two texts differ, as `diff -u` writes them: a line of
 * the first text only starts with `-`, and a line of the second only with
 * `+`. The sign says which is which, and the color repeats it.
 */
export function DiffBlock({ label, lines }: DiffBlockProps) {
  return (
    <pre
      tabIndex={0}
      role="region"
      aria-label={label}
      className="overflow-x-auto rounded-button border border-border-soft bg-surface-subtle py-2 font-mono text-fs-label leading-relaxed text-ink-mid"
    >
      {lines.map((line, index) => (
        // The place of a line is its key: the same line can be there twice, and the lines are never moved.
        <span key={index} className={cn("block w-max min-w-full px-3.5", ROW[line.kind])}>
          {line.kind === "skipped"
            ? (
                <>
                  <span aria-hidden="true">{"  ⋯"}</span>
                  <span className="sr-only">{`(同じ ${line.text} 行を省いています)`}</span>
                </>
              )
            : `${SIGN[line.kind]} ${line.text}`}
        </span>
      ))}
    </pre>
  )
}
