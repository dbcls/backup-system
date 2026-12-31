import { type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes, useId } from "react"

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
  /** The field may stay empty, and says so beside its label. */
  optional?: boolean
  /** The width of the box, by what is typed into it. `full` takes the width of what the field is in. */
  width?: FieldWidth
}

type FieldWidth = "narrow" | "short" | "long" | "full"

const WIDTH: Record<FieldWidth, string> = { narrow: "w-36", short: "w-72", long: "w-full max-w-xl", full: "w-full" }

/** A box that one line is typed into, with its label over it and its hint and its error under it. */
export function TextField({ label, hint, error = null, mono = false, optional = false, width = "long", ...rest }: TextFieldProps) {
  const id = useId()
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  const described = [hint !== undefined && hintId, error !== null && errorId].filter((one) => one !== false).join(" ")

  return (
    <div className={cn("flex flex-col gap-1.5", WIDTH[width])}>
      <span className="flex items-baseline gap-2">
        <label htmlFor={id} className={LABEL}>{label}</label>
        {optional && <span className="text-fs-label text-ink-soft">任意</span>}
      </span>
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
  /** The value is read letter by letter: lines of `NAME=value`. */
  mono?: boolean
  width?: "long" | "full"
}

/** A box that several lines are typed into, with its label over it and its hint and its error under it. */
export function TextArea({ label, hint, error = null, rows = 5, mono = false, width = "long", ...rest }: TextAreaProps) {
  const id = useId()
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  const described = [hint !== undefined && hintId, error !== null && errorId].filter((one) => one !== false).join(" ")

  return (
    <div className={cn("flex flex-col gap-1.5", WIDTH[width])}>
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

type SelectFieldProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, "className" | "id" | "aria-describedby"> & {
  label: string
  /** What the choice does, under the list. */
  hint?: ReactNode
  width?: "narrow" | "short" | "full"
  children: ReactNode
}

/** A list that one of a few values is chosen from, with its label over it and its hint under it. */
export function SelectField({ label, hint, width = "short", children, ...rest }: SelectFieldProps) {
  const id = useId()
  const hintId = `${id}-hint`

  return (
    <div className={cn("flex flex-col gap-1.5", WIDTH[width])}>
      <label htmlFor={id} className={LABEL}>{label}</label>
      <select
        {...rest}
        id={id}
        aria-describedby={hint === undefined ? undefined : hintId}
        className="h-box cursor-pointer rounded-button border border-border-soft bg-surface px-2 text-fs-body text-ink"
      >
        {children}
      </select>
      {hint !== undefined && <p id={hintId} className={HINT}>{hint}</p>}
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
    <label className="flex cursor-pointer items-center gap-3 rounded-button border border-border-soft bg-surface px-3 py-2.5 text-fs-body-sm leading-snug text-ink transition-colors hover:bg-brand-soft has-[:checked]:border-brand-light has-[:checked]:bg-brand-soft">
      <input type="radio" name={name} value={value} defaultChecked={defaultChecked} checked={checked} onChange={onChoose} className="size-4 shrink-0 cursor-pointer accent-brand" />
      <span className="min-w-0">
        <span className="font-semibold">{label}</span>
        {sub !== undefined && <span className="mt-0.5 block text-fs-label text-ink-mid">{sub}</span>}
      </span>
    </label>
  )
}

interface CheckProps {
  name: string
  value: string
  label: string
  /** What the check means, under the label. */
  sub?: string
}

/** A box that is checked or left empty, with its label beside it. */
export function Check({ name, value, label, sub }: CheckProps) {
  return (
    <label className="flex cursor-pointer items-center gap-2.5 text-fs-body-sm leading-snug text-ink">
      <input type="checkbox" name={name} value={value} className="size-4 shrink-0 cursor-pointer accent-brand" />
      <span className="min-w-0">
        <span className="font-semibold">{label}</span>
        {sub !== undefined && <span className="block text-fs-label text-ink-soft">{sub}</span>}
      </span>
    </label>
  )
}
