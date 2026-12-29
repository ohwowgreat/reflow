// config.mjs — loads and validates wiki-site.config.json, the one file a
// deployment edits. Everything vault- or school-specific lives there; the
// engine modules read it through loadConfig() and carry no hardcoded names.
//
// WIKI_SITE_CONFIG=<path> overrides the location (used by the smoke tests to
// point the engine at a fixture vault without touching the shipped config).

import { readFile } from "node:fs/promises"
import { isAbsolute, join, basename } from "node:path"

export const CONFIG_PATH =
  process.env.WIKI_SITE_CONFIG ?? join(import.meta.dirname, "wiki-site.config.json")

const PROVIDER_KINDS = ["anthropic", "openai-compatible"]

// True until someone has said where their vault is: the config this project ships
// with names no real folder. A config that is wrong in any other way is not a
// first run, and loadConfig says what is the matter with it.
export async function needsSetup(path = CONFIG_PATH) {
  try {
    return String(JSON.parse(await readFile(path, "utf8")).vault).includes("/ABSOLUTE/PATH/")
  } catch (err) {
    return err.code === "ENOENT"
  }
}

export async function loadConfig(path = CONFIG_PATH) {
  let raw
  try {
    raw = await readFile(path, "utf8")
  } catch (err) {
    throw new Error(
      `config: cannot read ${path} (${err.message}). Every deployment needs a ` +
        `wiki-site.config.json — start from the one shipped with this repo.`,
    )
  }
  let cfg
  try {
    cfg = JSON.parse(raw)
  } catch (err) {
    throw new Error(`config: ${path} is not valid JSON (${err.message})`)
  }

  const problems = []
  const need = (cond, msg) => cond || problems.push(msg)

  need(cfg.site && typeof cfg.site === "object", `"site" must be an object`)
  if (cfg.site) {
    need(typeof cfg.site.title === "string" && cfg.site.title.trim(), `"site.title" is required`)
    need(
      cfg.site.spelling === undefined || ["US", "UK"].includes(cfg.site.spelling),
      `"site.spelling" must be "US" or "UK"`,
    )
  }
  need(
    typeof cfg.vault === "string" && isAbsolute(cfg.vault),
    `"vault" must be an absolute path to the vault's wiki/ directory`,
  )
  need(
    !String(cfg.vault ?? "").includes("/ABSOLUTE/PATH/"),
    `"vault" still carries the placeholder path — point it at your vault's wiki/ directory`,
  )
  need(cfg.provider && typeof cfg.provider === "object", `"provider" must be an object`)
  if (cfg.provider) {
    need(
      PROVIDER_KINDS.includes(cfg.provider.kind),
      `"provider.kind" must be one of: ${PROVIDER_KINDS.join(", ")}`,
    )
    need(
      typeof cfg.provider.model === "string" && cfg.provider.model.trim(),
      `"provider.model" is required`,
    )
    if (cfg.provider.kind === "openai-compatible")
      need(
        typeof cfg.provider.baseUrl === "string" && /^https?:\/\//.test(cfg.provider.baseUrl),
        `"provider.baseUrl" (http(s) URL of the OpenAI-compatible server, up to /v1) is required for openai-compatible`,
      )
  }
  need(cfg.courses === undefined || Array.isArray(cfg.courses), `"courses" must be an array`)
  for (const [i, c] of (Array.isArray(cfg.courses) ? cfg.courses : []).entries()) {
    need(
      typeof c.dir === "string" && c.dir && !c.dir.startsWith("/"),
      `courses[${i}].dir must be a vault-relative path like "classes/<code>"`,
    )
    need(typeof c.name === "string" && c.name.trim(), `courses[${i}].name is required`)
  }

  for (const key of ["leakMarkers", "allowPhrases"])
    need(
      cfg[key] === undefined ||
        (Array.isArray(cfg[key]) && cfg[key].every((s) => typeof s === "string")),
      `"${key}" must be a list of phrases, like ["one phrase", "another"]`,
    )

  if (problems.length)
    throw new Error(`config: ${path} has problems:\n` + problems.map((p) => `  - ${p}`).join("\n"))

  // Defaults, applied after validation so error messages describe the file as written.
  cfg.site.password ??= true
  cfg.site.spelling ??= "US"
  cfg.calendarPage ??= "shared/academic-calendar.md"
  cfg.courses ??= []
  cfg.leakMarkers ??= []
  cfg.allowPhrases ??= []
  cfg.linkRedirects ??= {}
  cfg.skipReframe ??= []
  cfg.schedule ??= {}
  cfg.schedule.hour ??= 18
  cfg.provider.apiKeyEnv ??=
    cfg.provider.kind === "anthropic" ? "ANTHROPIC_API_KEY" : "REFRAME_API_KEY"
  for (const c of cfg.courses) c.overview ??= `${c.dir}/${basename(c.dir)}`

  return cfg
}
