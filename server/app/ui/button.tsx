import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react"
import { Link, type LinkProps } from "react-router"

import { cn } from "./cn"
import { Icon, type IconName } from "./icons"

/**
 * `primary` is the one action that a screen is for. `secondary` is every other
 * action. `danger` is an action that takes something away. `quiet` is an
 * action repeated on every row of a table, lighter than `secondary` so that a
 * column of them does not outweigh the data. `inverse` sits on a dark block.
 */
export type ButtonKind = "primary" | "secondary" | "danger" | "quiet" | "inverse"

/** `xs` fits in a row of a table, `sm` is a button in a card, and `md` is as tall as a box that is typed into. */
export type ButtonSize = "xs" | "sm" | "md"

const KIND: Record<ButtonKind, string> = {
  primary: "font-semibold bg-brand text-white border border-transparent hover:bg-brand-deep",
  secondary: "font-semibold bg-surface text-ink border border-border-soft hover:bg-brand-soft",
  danger: "font-semibold bg-surface text-critical-fg border border-critical-border hover:bg-critical-bg",
  quiet: "font-medium bg-surface text-ink-mid border border-border-soft hover:bg-brand-soft hover:text-ink",
  inverse: "font-semibold bg-ink text-brand-soft border border-ink-mid hover:bg-ink-mid",
}

const SIZE: Record<ButtonSize, string> = {
  xs: "h-6 px-2.5 text-fs-label",
  sm: "h-7 px-3 text-fs-body-sm",
  md: "h-box px-4 text-fs-body",
}

/** The classes of a button, for a link that is drawn as one. */
export function buttonClass(kind: ButtonKind, size: ButtonSize): string {
  return cn(
    "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-button font-sans leading-none whitespace-nowrap no-underline",
    KIND[kind],
    SIZE[size],
  )
}

interface Look {
  kind?: ButtonKind
  size?: ButtonSize
  /** The glyph of the action, before its text. */
  icon?: IconName
  children: ReactNode
}

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className"> & Look

/** A button of a form submits it unless `type` says otherwise, as a plain `<button>` does. */
export function Button({ kind = "secondary", size = "sm", icon, disabled, children, ...rest }: ButtonProps) {
  return (
    <button
      {...rest}
      disabled={disabled}
      aria-disabled={disabled === true ? true : undefined}
      className={cn(buttonClass(kind, size), disabled === true && "cursor-not-allowed opacity-55")}
    >
      {icon !== undefined && <Icon name={icon} />}
      {children}
    </button>
  )
}

type ButtonLinkProps = Omit<LinkProps, "className"> & Look

/** A link to another screen, drawn as a button. */
export function ButtonLink({ kind = "secondary", size = "sm", icon, children, ...rest }: ButtonLinkProps) {
  return (
    <Link {...rest} className={buttonClass(kind, size)}>
      {icon !== undefined && <Icon name={icon} />}
      {children}
    </Link>
  )
}

type DownloadButtonProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "className" | "download"> & Look & {
  /** The name that the browser saves the file under. */
  download: string
}

/** A link that downloads its target, drawn as a button. */
export function DownloadButton({ kind = "secondary", size = "sm", icon = "download", children, ...rest }: DownloadButtonProps) {
  return (
    <a {...rest} className={buttonClass(kind, size)}>
      <Icon name={icon} />
      {children}
    </a>
  )
}
