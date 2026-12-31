import { cn, ExternalLink, Icon } from "~/ui"

const REPOSITORY_URL = "https://github.com/dbcls/backup-system"
const DOCUMENTS_URL = `${REPOSITORY_URL}/tree/main/docs`
const DDBJ_ACCOUNT_URL = "https://www.ddbj.nig.ac.jp/ddbj-account.html"

/**
 * The organizations that run the Zuke server, in the order of their logos.
 * Each logo has its own height, so that the logos look equally large: a tall
 * logo with small lettering is drawn taller.
 */
const ORGANIZATIONS = [
  { name: "BioData Science Initiative (BSI)", url: "https://bsi.rois.ac.jp/", logo: "/logos/bsi.svg", height: "h-7.5" },
  { name: "DNA Data Bank of Japan (DDBJ)", url: "https://www.ddbj.nig.ac.jp/", logo: "/logos/ddbj.svg", height: "h-7.75" },
  { name: "Database Center for Life Science (DBCLS)", url: "https://dbcls.rois.ac.jp/", logo: "/logos/dbcls.svg", height: "h-9.25" },
]

/** The footer of every screen: the links that are not of one screen, the copyright, and the organizations. */
export function Footer() {
  return (
    <footer className="flex shrink-0 flex-wrap items-center justify-between gap-x-8 gap-y-4 border-t border-border-soft bg-surface px-header-gutter py-5 text-fs-label text-ink-soft">
      <div className="flex flex-col gap-2">
        <nav aria-label="フッター" className="flex flex-wrap gap-x-5 gap-y-1">
          <ExternalLink href={REPOSITORY_URL}>
            <Icon name="github" className="mr-1" />
            GitHub
          </ExternalLink>
          <ExternalLink href={DOCUMENTS_URL}>ドキュメント</ExternalLink>
          <ExternalLink href={DDBJ_ACCOUNT_URL}>DDBJ account</ExternalLink>
        </nav>
        <p>© Database Center for Life Science (DBCLS)</p>
      </div>
      <div className="flex shrink-0 items-center gap-6">
        {ORGANIZATIONS.map((one) => (
          <a key={one.name} href={one.url} target="_blank" rel="noreferrer" className="shrink-0 transition-opacity hover:opacity-75">
            <img src={one.logo} alt={one.name} className={cn("w-auto", one.height)} />
            <span className="sr-only">(新しいタブで開きます)</span>
          </a>
        ))}
      </div>
    </footer>
  )
}
