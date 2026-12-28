// build-state.mjs — is the finished build still the vault as it stands?
//
// The app greys out "Put it online" when it is not, but a greyed button is a
// hint, not a check: another tab, or `node put-online.mjs`, would still send
// yesterday's pages, including one the teacher has since taken down. So the
// question is asked here, by the app and by the script that sends.

import { readdir, stat } from "node:fs/promises"
import { join } from "node:path"

async function newestPage(dir) {
  let t = 0
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = join(dir, e.name)
    if (e.isDirectory()) t = Math.max(t, await newestPage(full))
    else if (e.name.endsWith(".md"))
      t = Math.max(t, (await stat(full).catch(() => null))?.mtimeMs ?? 0)
  }
  return t
}

// Creating or removing a course changes the config too, and a removal can make
// the vault's newest page older than it was, so the config's own time counts.
export async function buildState({ vault, content, configPath }) {
  const configT = (await stat(configPath).catch(() => null))?.mtimeMs ?? 0
  const vaultT = Math.max(await newestPage(vault), configT)
  const builtT = await newestPage(content)
  return { builtAt: builtT || null, needsBuild: vaultT > builtT }
}
