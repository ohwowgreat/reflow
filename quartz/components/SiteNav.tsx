import { FullSlug, resolveRelative } from "../util/path"
import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"
import { classNames } from "../util/lang"
// The one config file: courses come from there, so the drawer and the sync
// engine always agree about what a course is.
import siteCfg from "../../wiki-site.config.json"

// @ts-ignore
import script from "./scripts/sitenav.inline"

type CourseCfg = { dir: string; name: string; overview?: string; cohort?: string }

const COURSES: { title: string; dir: string; overview: string }[] = (
  (siteCfg.courses ?? []) as CourseCfg[]
).map((c) => ({
  title: c.name,
  dir: c.dir,
  overview: c.overview ?? `${c.dir}/${c.dir.split("/").pop()}`,
}))

// "My Course · Semester 1 Plan" → "Semester 1 Plan": the drawer is already
// inside the course, so a course-name prefix is noise there.
const shorten = (title: string) => title.split("·").pop()!.trim()

// Classify a course subpage by the vault's naming conventions, for the drawer.
// Returns null for pages the drawer doesn't list individually (lessons get one
// "All lessons →" link; everything else is reachable via search and the course
// folder index).
function classify(
  sub: string,
  title: string,
): { group: string; sort: number; label: string } | null {
  let m = sub.match(/^unit-plans\/.*unit-(\d+)/)
  if (m) {
    const t = title.match(/Unit \d+:?\s*(.*)/i)
    return { group: "units", sort: +m[1], label: t?.[1] ? `U${+m[1]} · ${t[1]}` : shorten(title) }
  }
  if (/^unit-plans\//.test(sub)) return { group: "plans", sort: 0, label: shorten(title) }
  if (/^lesson-plans\/.*(lesson-\d+|-w\d+)/.test(sub))
    return { group: "lessons", sort: 0, label: shorten(title) }
  if (/^assessments\/.*-assessments/.test(sub))
    return { group: "plans", sort: 1, label: "Assessments" }
  return null
}

const SiteNav: QuartzComponent = ({ fileData, allFiles, displayClass }: QuartzComponentProps) => {
  const here = fileData.slug!
  const rel = (slug: string) => resolveRelative(here, slug as FullSlug)
  const exists = (slug: string) => allFiles.some((f) => f.slug! === slug)
  const calendarSlug = exists("calendar")
    ? "calendar"
    : exists("shared/academic-calendar")
      ? "shared/academic-calendar"
      : null

  return (
    <nav class={classNames(displayClass, "site-nav")}>
      <button
        class="site-nav-toggle"
        type="button"
        aria-expanded="false"
        aria-controls="site-nav-body"
      >
        Menu
      </button>
      <div class="site-nav-body" id="site-nav-body">
        <div class="site-nav-group">
          <ul>
            <li>
              <a href={resolveRelative(here, "/" as FullSlug)}>Home</a>
            </li>
            {calendarSlug && (
              <li>
                <a href={rel(calendarSlug)} class={here === calendarSlug ? "active" : ""}>
                  Calendar
                </a>
              </li>
            )}
          </ul>
        </div>

        {COURSES.length > 0 && (
          <div class="site-nav-group">
            <h3 class="site-nav-heading">Courses</h3>
            {COURSES.map((c) => {
              const prefix = c.dir + "/"
              const overviewSlug = c.overview
              // A configured course with no published overview yet gets no
              // drawer — a drawer whose first link 404s helps nobody.
              if (!exists(overviewSlug)) return null
              const inCourse = here.startsWith(prefix)

              const subs = allFiles
                .filter((f) => f.slug!.startsWith(prefix) && f.slug! !== overviewSlug)
                .filter((f) => !f.slug!.endsWith("/index"))
                .map((f) => ({
                  slug: f.slug!,
                  info: classify(
                    f.slug!.slice(prefix.length),
                    (f.frontmatter?.title as string) ?? f.slug!.split("/").pop()!,
                  ),
                }))
                .filter((s) => s.info)

              const group = (g: string) =>
                subs.filter((s) => s.info!.group === g).sort((a, b) => a.info!.sort - b.info!.sort)

              const units = group("units")
              const lessons = group("lessons")
              const planRow = group("plans")

              return (
                <details class="site-nav-course" open={inCourse}>
                  <summary>
                    <span class={here === overviewSlug ? "active" : ""}>{c.title}</span>
                  </summary>
                  <ul>
                    <li>
                      <a href={rel(overviewSlug)} class={here === overviewSlug ? "active" : ""}>
                        Overview
                      </a>
                    </li>
                    {units.map((s) => (
                      <li class="site-nav-unit">
                        <a href={rel(s.slug)} class={here === s.slug ? "active" : ""}>
                          {s.info!.label}
                        </a>
                      </li>
                    ))}
                    {/* One clear link instead of a grid of bare L01–L16 pills: codes
                        without titles read as noise. The target lists every lesson
                        by title. */}
                    {lessons.length > 0 && (
                      <li class="site-nav-all-lessons">
                        <a
                          href={rel(`${c.dir}/lesson-plans/index`)}
                          class={here.startsWith(prefix + "lesson-plans/") ? "active" : ""}
                        >
                          All lessons →
                        </a>
                      </li>
                    )}
                  </ul>
                  {planRow.length > 0 && (
                    <ul class="site-nav-plans">
                      {planRow.map((s) => (
                        <li>
                          <a href={rel(s.slug)} class={here === s.slug ? "active" : ""}>
                            {s.info!.label}
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                </details>
              )
            })}
          </div>
        )}
      </div>
    </nav>
  )
}

SiteNav.afterDOMLoaded = script

SiteNav.css = `
.site-nav {
  margin: 0.4rem 0 0.5rem;
  font-size: 0.9rem;
}
.site-nav-toggle { display: none; }
.site-nav-group { margin-bottom: 1.1rem; }
.site-nav-heading {
  font-size: 0.68rem;
  text-transform: uppercase;
  letter-spacing: 0.09em;
  font-weight: 650;
  color: var(--gray);
  margin: 0 0 0.4rem;
}
.site-nav ul { list-style: none; margin: 0; padding: 0; }
.site-nav li { margin: 0; }
.site-nav a {
  display: block;
  padding: 0.2rem 0;
  color: var(--darkgray);
  text-decoration: none;
  line-height: 1.35;
  transition: color 0.12s ease;
}
.site-nav a:hover { color: var(--secondary); }
.site-nav a.active, .site-nav span.active {
  color: var(--secondary);
  font-weight: 600;
}

/* Course drawers */
.site-nav-course { margin: 0; }
.site-nav-course summary {
  cursor: pointer;
  padding: 0.2rem 0;
  color: var(--darkgray);
  line-height: 1.35;
  list-style: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.4rem;
}
.site-nav-course summary::-webkit-details-marker { display: none; }
.site-nav-course summary::after {
  content: "›";
  color: var(--gray);
  font-size: 0.85rem;
  transition: transform 0.15s ease;
  flex-shrink: 0;
}
.site-nav-course[open] > summary::after { transform: rotate(90deg); }
.site-nav-course summary:hover { color: var(--secondary); }
.site-nav-course > ul,
.site-nav-course > .site-nav-plans {
  margin: 0.1rem 0 0.4rem;
  padding-left: 0.75rem;
  border-left: 1px solid var(--lightgray);
}
.site-nav-course > ul a,
.site-nav-course > .site-nav-plans a { font-size: 0.84rem; padding: 0.14rem 0; }
.site-nav-plans a { color: var(--gray); }
.site-nav-all-lessons a { font-weight: 550; }

/* Mobile: the nav collapses behind a Menu button; the page's TOC (the .toc
   sibling that follows this nav in the left rail) opens with it. */
@media all and (max-width: 800px) {
  .site-nav { margin: 0; }
  .site-nav-toggle {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    padding: 0.45rem 0.75rem;
    font-family: inherit;
    font-size: 0.86rem;
    font-weight: 600;
    color: var(--darkgray);
    background: none;
    border: 1px solid var(--lightgray);
    border-radius: 5px;
    cursor: pointer;
  }
  .site-nav-toggle::after {
    content: "›";
    color: var(--gray);
    transform: rotate(90deg);
    transition: transform 0.15s ease;
  }
  .site-nav.open .site-nav-toggle::after { transform: rotate(-90deg); }
  .site-nav-body { display: none; padding-top: 0.8rem; }
  .site-nav.open .site-nav-body { display: block; }
}
`

export default (() => SiteNav) satisfies QuartzComponentConstructor
