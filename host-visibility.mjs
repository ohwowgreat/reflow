// host-visibility.mjs — is the place a build is sent readable by strangers?
//
// The site's password protects the site. It does nothing for the repository the
// site is built from: content/ is committed there in full, next to a config
// that names the folders on the teacher's machine. If that repository is
// public, so is everything behind the password. It is also an easy state to be
// in, because a fresh copy of this project still points at the project's own
// public repository.
//
// So both ways of publishing ask here first. The question is put the way a
// stranger would put it: request the repository with no credentials at all, and
// see whether it answers.

const KNOWN_HOSTS = new Set(["github.com", "gitlab.com", "bitbucket.org", "codeberg.org"])

// Any git remote as {host, path}, or null for one that is not on the network.
export function parseRemote(remote) {
  const url = String(remote ?? "").trim()
  const m =
    url.match(/^(?:https?|ssh|git):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i) ??
    url.match(/^(?:[^@/\s]+@)?([^/:\s]{2,}):(?!\/\/)(.+)$/)
  if (!m) return null
  return {
    host: m[1].toLowerCase().replace(/^(?:www|ssh)\./, ""),
    path: m[2].replace(/^\/+|\/+$/g, "").replace(/\.git$/, ""),
  }
}

// "public"     a stranger can read it
// "private"    a stranger is turned away
// "unknown"    a well-known host that should have answered did not
// "unchecked"  not a web host this can ask (a local folder, a private server)
export async function remoteVisibility(remote, ask = fetch) {
  const at = parseRemote(remote)
  if (!at) return "unchecked"
  const giveUp = KNOWN_HOSTS.has(at.host) ? "unknown" : "unchecked"
  try {
    const res = await ask(`https://${at.host}/${at.path}.git/info/refs?service=git-upload-pack`, {
      signal: AbortSignal.timeout(8000),
    })
    // The content type tells a repository from a web page that says 200 to
    // everything, a sign-in page included.
    if (res.ok)
      return /git-upload-pack/.test(res.headers.get("content-type") ?? "") ? "public" : giveUp
    return [401, 403, 404].includes(res.status) ? "private" : giveUp
  } catch {
    return giveUp
  }
}

// null when it is fine to send, otherwise the lines that explain why not.
// A site with its password turned off is public by choice, so there is nothing
// here to protect. PUBLIC_REPO=allow is the deliberate override.
export async function sendProblem({ remote, password = true, ask }) {
  if (password === false || process.env.PUBLIC_REPO === "allow") return null
  const visibility = await remoteVisibility(remote, ask)
  if (visibility === "public")
    return [
      "Your site has a password, but the repository it is built from is public, so anyone",
      "could read every page there without it. Nothing was sent.",
      "If the repository is yours, make it private in its settings on the host, then try again.",
      "If it is the copy of this project you downloaded, connect a private one of your own;",
      'the README walks through it under "Hosting".',
    ]
  if (visibility === "unknown")
    return [
      "Could not check whether your repository is private, so nothing was sent. The usual",
      "cause is no internet connection. Try again in a few minutes.",
    ]
  return null
}
