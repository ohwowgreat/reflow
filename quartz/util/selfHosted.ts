import { promises as fs } from "fs"
import path from "path"
import { createRequire } from "module"
import { FontFace, Theme, themeFonts } from "./theme"

/**
 * Fonts and maths styles served by the site itself.
 *
 * Loading them from Google or a CDN tells that company the address of every
 * student who opens a page, and which site they were on. So the files come out
 * of npm packages at build time and ship with the site. All URLs are relative
 * to index.css, which keeps a site served from a subpath working.
 */

export interface SelfHosted {
  css: string
  /** where to copy from, and to: `static/...` below the site root */
  files: { from: string; to: string }[]
}

const LICENCE_NAME = (id: string) => `LICENSE-${id.replace(/^@\w+\//, "").split("/")[0]}.txt`
const require = createRequire(path.resolve("package.json"))

async function packageCss(id: string, to: string, licence: string): Promise<SelfHosted> {
  const cssPath = require.resolve(id)
  // The licences ask that they travel with the files.
  const files: SelfHosted["files"] = [
    { from: path.join(path.dirname(cssPath), licence), to: `${to}/${LICENCE_NAME(id)}` },
  ]
  const css = (await fs.readFile(cssPath, "utf8"))
    // every browser this site supports reads woff2
    .replace(/,\s*url\([^)]*\)\s*format\(["']?(?:woff|truetype)["']?\)/g, "")
    .replace(/url\(["']?(?:\.\/)?([^)"']+)["']?\)/g, (_, file: string) => {
      const target = `${to}/${path.basename(file)}`
      files.push({ from: path.join(path.dirname(cssPath), file), to: target })
      return `url("${target}")`
    })
  return { css, files }
}

const fontSlug = (name: string) => name.toLowerCase().replace(/\s+/g, "-")

async function fontCss({ name, weight, italic }: FontFace): Promise<SelfHosted> {
  const slug = fontSlug(name)
  const id = `@fontsource/${slug}/${weight}${italic ? "-italic" : ""}.css`
  try {
    return await packageCss(id, "static/fonts", "LICENSE")
  } catch (err) {
    throw new Error(
      `The font "${name}" (weight ${weight}${italic ? ", italic" : ""}) is not installed. ` +
        `Run "npm install @fontsource/${slug}", or choose another font in quartz.config.ts.`,
      { cause: err },
    )
  }
}

const join = (parts: SelfHosted[]): SelfHosted => ({
  css: parts.map((p) => p.css).join("\n"),
  files: parts.flatMap((p) => p.files),
})

export const selfHostedFonts = async (theme: Theme) =>
  join(await Promise.all(themeFonts(theme).map(fontCss)))

export const selfHostedKatex = () =>
  packageCss("katex/dist/katex.min.css", "static/katex", "../LICENSE")

/** A font file for drawing social images, for when Google cannot be reached. */
export async function localWoff(name: string, weight: number): Promise<Buffer | undefined> {
  const slug = fontSlug(name)
  try {
    const dir = path.dirname(require.resolve(`@fontsource/${slug}/${weight}.css`))
    return await fs.readFile(path.join(dir, "files", `${slug}-latin-${weight}-normal.woff`))
  } catch {
    return undefined
  }
}
