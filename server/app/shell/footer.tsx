import { cn, Icon } from "~/ui"

const REPOSITORY = "dbcls/backup-system"

/**
 * The organizations that run the Zuke server, in the order of their logos.
 * Each logo has its own height, so that the logos look equally large: a tall
 * logo with small lettering is drawn taller.
 */
const ORGANIZATIONS = [
  { name: "BioData Science Initiative (BSI)", url: "https://bsi.rois.ac.jp/", logo: "/logos/bsi.svg", height: "h-6" },
  { name: "DNA Data Bank of Japan (DDBJ)", url: "https://www.ddbj.nig.ac.jp/", logo: "/logos/ddbj.svg", height: "h-6.25" },
  { name: "Database Center for Life Science (DBCLS)", url: "https://dbcls.rois.ac.jp/", logo: "/logos/dbcls.svg", height: "h-7.5" },
]

/** The footer of every screen: where the source is, and the organizations. */
export function Footer() {
  return (
    <footer className="flex shrink-0 items-center justify-between gap-6 border-t border-border-soft bg-surface px-header-gutter py-2.5 text-fs-label text-ink-soft">
      <a href={`https://github.com/${REPOSITORY}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 hover:text-ink">
        <Icon name="github" />
        {REPOSITORY}
        <span className="sr-only">(新しいタブで開きます)</span>
      </a>
      <div className="flex shrink-0 items-center gap-5">
        {ORGANIZATIONS.map((one) => (
          <a key={one.name} href={one.url} target="_blank" rel="noreferrer" className="shrink-0">
            <img src={one.logo} alt={one.name} className={cn("w-auto", one.height)} />
            <span className="sr-only">(新しいタブで開きます)</span>
          </a>
        ))}
      </div>
    </footer>
  )
}
