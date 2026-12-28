// request-guard.mjs — who is allowed to talk to the local app.
//
// Binding to 127.0.0.1 keeps other machines out. It does nothing about the
// teacher's own browser, which will send a request to localhost on behalf of
// any page it has open. Without this check, a page in another tab could publish
// a private page or push the site, and never need to see the reply.
//
// Three rules, all from headers a web page cannot forge:
//   1. The Host must be this machine. A hostile domain can point its DNS at
//      127.0.0.1 and pass every same-origin test; its Host gives it away.
//   2. If the browser names an Origin, it must be this app.
//   3. The API answers only the app itself, never another site or local port.
//
// A request with none of these headers is not from a web page. It is a command
// the person at the keyboard ran, and that person can already edit the vault.

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"])

// Returns null to allow, or the reason to refuse.
export function refusal({ method, path, headers }) {
  const host = String(headers.host ?? "").toLowerCase()
  if (!LOCAL.has(host.replace(/:\d+$/, ""))) return "this app only answers on localhost"

  const origin = headers.origin
  if (origin !== undefined && String(origin).toLowerCase() !== `http://${host}`)
    return "request came from another site"

  // Some routes do their work on GET, and browsers send no Origin there.
  // Following a link to the app itself stays allowed; only /api is off limits.
  const site = headers["sec-fetch-site"]
  if (
    (path.startsWith("/api/") || method !== "GET") &&
    site !== undefined &&
    site !== "same-origin" &&
    site !== "none"
  )
    return "request came from another site"

  return null
}
