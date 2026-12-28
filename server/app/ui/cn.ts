/** Joins the class names that are set, and leaves out the ones that are not. */
export function cn(...names: (string | false | null | undefined)[]): string {
  return names.filter((name) => typeof name === "string" && name !== "").join(" ")
}
