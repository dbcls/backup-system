import { useId } from "react"
import { Link } from "react-router"

import { cn } from "./cn"
import { useDismissible } from "./dismissible"
import { Icon, type IconName } from "./icons"

export interface ChooserOption {
  label: string
  /** The address of the screen with this choice. */
  to: string
  chosen: boolean
}

interface ChooserProps {
  /** What is chosen, before the control. */
  label: string
  options: ChooserOption[]
  /** A second control on the same edge, that turns the choice around. */
  beside?: { icon: IconName, label: string, to: string }
}

const SIDE = "flex h-full cursor-pointer items-center gap-1.5 px-3 transition-colors hover:bg-brand-soft"

/**
 * How a list is shown: what is chosen now, and a panel with the other choices.
 *
 * Every choice is a link, so the address says what is chosen. The panel is a
 * `<details>`, so it opens without script.
 */
export function Chooser({ label, options, beside }: ChooserProps) {
  const box = useDismissible()
  const labelId = useId()
  const chosen = options.find((option) => option.chosen)

  return (
    <div className="inline-flex items-center gap-2">
      <span id={labelId}>{label}</span>
      <div className="inline-flex h-7.5 items-stretch rounded-pill border border-brand bg-surface leading-none font-semibold text-brand">
        <details ref={box} className="relative">
          <summary aria-label={`${label}: ${chosen?.label ?? ""}`} className={cn(SIDE, "list-none [&::-webkit-details-marker]:hidden", beside === undefined ? "rounded-pill" : "rounded-l-pill")}>
            <span className="text-trim-cap">{chosen?.label}</span>
            <Icon name="chevron-down" />
          </summary>
          <ul aria-labelledby={labelId} className="absolute top-full right-0 z-20 mt-1.5 w-max min-w-full overflow-hidden rounded-button border border-border-soft bg-surface py-1 leading-normal font-normal text-ink shadow-modal">
            {options.map((option) => (
              <li key={option.to}>
                <Link
                  to={option.to}
                  preventScrollReset
                  aria-current={option.chosen ? "true" : undefined}
                  className={cn("block px-4 py-1.5 transition-colors hover:bg-brand-soft", option.chosen && "font-semibold text-brand")}
                >
                  {option.label}
                </Link>
              </li>
            ))}
          </ul>
        </details>
        {beside !== undefined && (
          <Link to={beside.to} preventScrollReset aria-label={beside.label} title={beside.label} className={cn(SIDE, "rounded-r-pill border-l border-brand")}>
            <Icon name={beside.icon} />
          </Link>
        )}
      </div>
    </div>
  )
}
