import { type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes, useId } from "react"

import { cn } from "./cn"
import { Icon } from "./icons"

const LABEL = "text-fs-body-sm font-semibold text-ink"
const HINT = "text-fs-label leading-relaxed text-ink-soft"

type TextFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, "className" | "id" | "aria-invalid" | "aria-describedby"> & {
  label: string
  /** What to type, under the box. */
  hint?: ReactNode
  /** Why the value was refused. The box is marked as invalid while it is set. */
  error?: string | null
  /** The value is read letter by letter: an account name, a path. */
  mono?: boolean
  /** The width of the box, by what is typed into it. */
  width?: "short" | "long"
}

/** A box that one line is typed into, with its label over it and its hint and its error under it. */
export function TextField({ label, hint, error = null, mono = false, width = "long", ...rest }: TextFieldProps) {
  const id = useId()
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  const described = [hint !== undefined && hintId, error !== null && errorId].filter((one) => one !== false).join(" ")

  return (
    <div className={cn("flex flex-col gap-1.5", width === "short" ? "w-72" : "w-full max-w-xl")}>
      <label htmlFor={id} className={LABEL}>{label}</label>
      <input
        {...rest}
        id={id}
        aria-invalid={error !== null ? true : undefined}
        aria-describedby={described === "" ? undefined : described}
        className={cn(
          "h-box rounded-button border bg-surface px-3 text-fs-body text-ink",
          error !== null ? "border-critical-fg" : "border-border-soft",
          mono && "font-mono tracking-mono",
        )}
      />
      {hint !== undefined && <p id={hintId} className={HINT}>{hint}</p>}
      {error !== null && (
        <p id={errorId} role="alert" className="flex items-start gap-1.5 text-fs-label leading-relaxed text-critical-fg">
          <Icon name="triangle-alert" className="mt-[0.25em]" />
          {error}
        </p>
      )}
    </div>
  )
}

type TextAreaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "className" | "id" | "aria-invalid" | "aria-describedby"> & {
  label: string
  /** What to type, under the box. */
  hint?: ReactNode
  /** Why the value was refused. The box is marked as invalid while it is set. */
  error?: string | null
}

/** A box that several lines are typed into, with its label over it and its hint and its error under it. */
export function TextArea({ label, hint, error = null, rows = 5, ...rest }: TextAreaProps) {
  const id = useId()
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  const described = [hint !== undefined && hintId, error !== null && errorId].filter((one) => one !== false).join(" ")

  return (
    <div className="flex w-full max-w-xl flex-col gap-1.5">
      <label htmlFor={id} className={LABEL}>{label}</label>
      <textarea
        {...rest}
        id={id}
        rows={rows}
        aria-invalid={error !== null ? true : undefined}
        aria-describedby={described === "" ? undefined : described}
        className={cn(
          "rounded-button border bg-surface px-3 py-2 text-fs-body leading-relaxed text-ink",
          error !== null ? "border-critical-fg" : "border-border-soft",
        )}
      />
      {hint !== undefined && <p id={hintId} className={HINT}>{hint}</p>}
      {error !== null && (
        <p id={errorId} role="alert" className="flex items-start gap-1.5 text-fs-label leading-relaxed text-critical-fg">
          <Icon name="triangle-alert" className="mt-[0.25em]" />
          {error}
        </p>
      )}
    </div>
  )
}

interface ChoiceGroupProps {
  /** The question that the choices answer. */
  legend: string
  /** Why the answer was refused. */
  error?: string | null
  children: ReactNode
}

/** A question with a few answers, of which one is chosen. */
export function ChoiceGroup({ legend, error = null, children }: ChoiceGroupProps) {
  return (
    <fieldset className="flex w-full max-w-xl flex-col gap-1.5">
      <legend className={cn(LABEL, "mb-1.5")}>{legend}</legend>
      {children}
      {error !== null && (
        <p role="alert" className="flex items-start gap-1.5 text-fs-label leading-relaxed text-critical-fg">
          <Icon name="triangle-alert" className="mt-[0.25em]" />
          {error}
        </p>
      )}
    </fieldset>
  )
}

interface ChoiceProps {
  name: string
  value: string
  label: string
  /** What choosing it means, under the label. */
  sub?: string
  defaultChecked?: boolean
  /**
   * Whether it is the chosen one, for a form that keeps the answer itself and
   * shows other fields for each answer. Given together with `onChoose`.
   */
  checked?: boolean
  /** Called when the reader chooses it. */
  onChoose?: () => void
}

/** One answer of a `ChoiceGroup`. The whole row is the target, and the chosen row is tinted. */
export function Choice({ name, value, label, sub, defaultChecked, checked, onChoose }: ChoiceProps) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 rounded-button border border-border-soft bg-surface px-3 py-2 text-fs-body-sm leading-snug text-ink has-[:checked]:border-brand-light has-[:checked]:bg-brand-soft">
      <input type="radio" name={name} value={value} defaultChecked={defaultChecked} checked={checked} onChange={onChoose} className="mt-[0.2em] shrink-0 accent-brand" />
      <span className="min-w-0">
        <span className="font-semibold">{label}</span>
        {sub !== undefined && <span className="mt-0.5 block text-fs-label text-ink-mid">{sub}</span>}
      </span>
    </label>
  )
}
