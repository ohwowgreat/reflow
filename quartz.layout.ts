import { PageLayout, SharedLayout } from "./quartz/cfg"
import * as Component from "./quartz/components"
import siteCfg from "./wiki-site.config.json"

// This is a course site for students, not a digital garden. The graph view,
// backlinks panel, tag list and folder explorer are all vault-shaped navigation —
// they answer "how is this knowledge base wired together", which is the teacher's
// question, not a student's. What stays is what a reader needs: search, a way back
// up, and a table of contents on long pages.

export const sharedPageComponents: SharedLayout = {
  head: Component.Head(),
  header: [],
  afterBody: [],
  footer: Component.Footer({ links: {} }),
}

// Breadcrumbs read the file path, but the path carries vault plumbing a reader
// shouldn't see: the "classes" wrapper folder, slug-shaped folder names, and the
// current page's own (long) title repeated under the H1. Crumbs skip the
// plumbing, use short labels, and point course crumbs at the course overview
// rather than the raw folder listing. Course names and links come from
// wiki-site.config.json.
const segmentLabels: Record<string, string> = {
  "lesson-plans": "Lessons",
  "unit-plans": "Units & plans",
  assessments: "Assessments",
  concepts: "Concepts",
  entities: "People & works",
  shared: "Reference",
}
// `overview` is optional in the config (sync.mjs defaults it), so the type is
// declared here rather than inferred from whichever config this repo ships with.
type CourseCfg = { dir: string; name: string; overview?: string; cohort?: string }

const segmentLinks: Record<string, string> = {}
for (const c of (siteCfg.courses ?? []) as CourseCfg[]) {
  const seg = c.dir.split("/").pop()!
  segmentLabels[seg] = c.name
  segmentLinks[seg] = c.overview ?? `${c.dir}/${seg}`
}

const breadcrumbOptions = {
  showCurrentPage: false,
  omitSegments: ["classes"],
  // The default ❯ is a UI chevron. This row is styled as an editorial kicker, and
  // the middot matches the breadcrumb lines the vault pages carry themselves.
  spacerSymbol: "·",
  segmentLabels,
  segmentLinks,
}

export const defaultContentPageLayout: PageLayout = {
  beforeBody: [
    Component.ConditionalRender({
      component: Component.Breadcrumbs(breadcrumbOptions),
      condition: (page) => page.fileData.slug !== "index",
    }),
    // No ArticleTitle: every page in this vault opens with an `# H1` that already
    // matches its frontmatter title, so the component only ever double-printed it.
  ],
  left: [
    Component.PageTitle(),
    Component.MobileOnly(Component.Spacer()),
    Component.Flex({
      components: [
        { Component: Component.Search(), grow: true },
        { Component: Component.Darkmode() },
      ],
    }),
    // Everything lives in the left rail: the curated site nav, then the page's
    // own table of contents. The right column is gone, so content gets more width.
    Component.SiteNav(),
    Component.TableOfContents(),
  ],
  right: [],
}

export const defaultListPageLayout: PageLayout = {
  beforeBody: [Component.Breadcrumbs(breadcrumbOptions), Component.ArticleTitle()],
  left: [
    Component.PageTitle(),
    Component.MobileOnly(Component.Spacer()),
    Component.Flex({
      components: [
        { Component: Component.Search(), grow: true },
        { Component: Component.Darkmode() },
      ],
    }),
    Component.SiteNav(),
  ],
  right: [],
}
