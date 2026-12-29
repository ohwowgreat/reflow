// settings.mjs — what setup asked, or let someone skip, changed from the app.

import { join } from "node:path"
import { readDatesPage, saveDates } from "./calendar-page.mjs"
import { appendLog, nameProblem } from "./course-pages.mjs"
import { writeConfig } from "./course-workspace.mjs"
import { resolveKey, saveKey } from "./credentials.mjs"
import { tryKey } from "./providers.mjs"
import { UserError } from "./user-error.mjs"

const onThisComputer = (url) => /^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(new URL(url).host)

// `cfg` is the app's own copy. It is changed in place, and only once the file is
// written, so what the app does and what the next build reads stay the same.
export function appSettings({ cfg, configPath, vault }) {
  const { provider } = cfg
  const calendar = join(vault, cfg.calendarPage)
  const claude = provider.kind === "anthropic"
  const keyState = () => {
    const { key, where } = resolveKey(provider.apiKeyEnv)
    return {
      has: Boolean(key),
      where,
      needed:
        !key && (claude ? !process.env.ANTHROPIC_AUTH_TOKEN : !onThisComputer(provider.baseUrl)),
    }
  }
  return {
    // For the dashboard: what is still to do before everything works.
    unfinished: async () => {
      const dates = await readDatesPage(calendar)
      return {
        dates: Boolean(dates) && !(dates.termStart && dates.termEnd),
        key: keyState().needed,
      }
    },
    read: async () => ({
      title: cfg.site.title,
      address: /example\./.test(cfg.site.baseUrl ?? "") ? "" : (cfg.site.baseUrl ?? ""),
      spelling: cfg.site.spelling,
      calendarPage: cfg.calendarPage,
      dates: await readDatesPage(calendar),
      ai: { claude, model: provider.model, server: provider.baseUrl ?? null, key: keyState() },
    }),
    saveSite: async (input) => {
      const title = String(input.title ?? "")
        .replace(/\s+/g, " ")
        .trim()
      if (!title) throw new UserError("The site needs a name.")
      if (nameProblem(title)) throw new UserError(`Site name: ${nameProblem(title)}`)
      const address = String(input.address ?? "")
        .trim()
        .replace(/^https?:\/\//i, "")
        .replace(/\/+$/, "")
      if (address && !/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/[\w./-]*)?$/i.test(address))
        throw new UserError("The address should look like my-courses.vercel.app")
      const site = {
        ...cfg.site,
        title,
        baseUrl: address || "example.vercel.app",
        spelling: input.spelling === "UK" ? "UK" : "US",
      }
      await writeConfig(configPath, { ...cfg, site })
      Object.assign(cfg.site, site)
      return { saved: true }
    },
    saveDates: async (input) => {
      const { missed } = await saveDates(calendar, input, input.version)
      await appendLog(vault, "Academic Calendar", "Term dates changed in the app's Settings.")
      return { missed }
    },
    saveKey: async (input) => {
      const key = String(input.key ?? "").trim()
      if (!key) throw new UserError("Paste the key first.")
      // Set by whoever started the app, and it would win again next time.
      if (keyState().where === "the environment")
        throw new UserError(
          `This computer sets ${provider.apiKeyEnv} for every program, and that one is used first. Change it there.`,
          409,
        )
      const tried = await tryKey(provider, key)
      if (tried.wrong) throw new UserError(tried.wrong)
      const where = await saveKey(provider.apiKeyEnv, key)
      return {
        where,
        note: tried.unsure ? `${tried.unsure} It was saved as you entered it.` : null,
      }
    },
  }
}
