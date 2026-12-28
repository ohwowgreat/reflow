import { QuartzConfig } from "./quartz/cfg"
import * as Plugin from "./quartz/plugins"
import siteCfg from "./wiki-site.config.json"

/**
 * Quartz 4 Configuration
 *
 * Site title and baseUrl come from wiki-site.config.json — edit them there,
 * not here. See https://quartz.jzhao.xyz/configuration for the rest.
 */
const config: QuartzConfig = {
  configuration: {
    pageTitle: siteCfg.site.title,
    pageTitleSuffix: "",
    enableSPA: true,
    enablePopovers: true,
    // No third-party analytics: this is a student-facing site.
    analytics: null,
    locale: "en-US",
    baseUrl: siteCfg.site.baseUrl,
    // Cloud-sync conflict copies ("index 2.md") can appear in content/ between a
    // sync and a build, bypassing the filter. sync.mjs prunes them; this catches
    // any that land in the gap.
    ignorePatterns: ["private", "templates", ".obsidian", "**/* [0-9]", "**/*conflicted copy*"],
    defaultDateType: "modified",
    theme: {
      // Served by the site itself, from the @fontsource packages: a student
      // opening a page should not announce it to a font company. To change a
      // font, install its package too (npm install @fontsource/<name>).
      fontOrigin: "local",
      cdnCaching: false,
      typography: {
        // Fraunces is a variable display serif — warmth and real presence at
        // large sizes. Inter carries the body because course content is dense
        // with tables, where a serif gets noisy at small sizes.
        header: "Fraunces",
        body: "Inter",
        code: "IBM Plex Mono",
      },
      colors: {
        lightMode: {
          light: "#fdfcfa",
          lightgray: "#e7e2d9",
          gray: "#a49d92",
          darkgray: "#55504a",
          dark: "#1c1a17",
          secondary: "#8a3324",
          tertiary: "#b4674c",
          highlight: "rgba(138, 51, 36, 0.07)",
          textHighlight: "#e8c9a088",
        },
        darkMode: {
          light: "#171614",
          lightgray: "#312d27",
          gray: "#726c62",
          darkgray: "#c6c0b5",
          dark: "#efebe3",
          secondary: "#d99a7c",
          tertiary: "#b4674c",
          highlight: "rgba(217, 154, 124, 0.09)",
          textHighlight: "#b3aa0288",
        },
      },
    },
  },
  plugins: {
    transformers: [
      Plugin.FrontMatter(),
      Plugin.CreatedModifiedDate({
        priority: ["frontmatter", "git", "filesystem"],
      }),
      Plugin.SyntaxHighlighting({
        theme: {
          light: "github-light",
          dark: "github-dark",
        },
        keepBackground: false,
      }),
      // enableCheckbox keeps task-list checkboxes tickable (ticks persist in
      // localStorage per reader).
      Plugin.ObsidianFlavoredMarkdown({ enableInHtmlEmbed: false, enableCheckbox: true }),
      Plugin.GitHubFlavoredMarkdown(),
      Plugin.TableOfContents(),
      Plugin.CrawlLinks({ markdownLinkResolution: "shortest" }),
      Plugin.Description(),
      Plugin.Latex({ renderEngine: "katex" }),
    ],
    filters: [Plugin.RemoveDrafts()],
    emitters: [
      Plugin.AliasRedirects(),
      Plugin.ComponentResources(),
      Plugin.ContentPage(),
      Plugin.FolderPage(),
      // No TagPage: the vault's tags are teacher taxonomy, and sync.mjs strips
      // them from published frontmatter anyway.
      Plugin.ContentIndex({
        enableSiteMap: true,
        enableRSS: true,
      }),
      Plugin.Assets(),
      Plugin.Static(),
      Plugin.Favicon(),
      Plugin.NotFoundPage(),
      // Comment out CustomOgImages to speed up build time
      Plugin.CustomOgImages(),
    ],
  },
}

export default config
