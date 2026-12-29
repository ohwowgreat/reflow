// check.mjs — the "Check for disagreements" screen. The page hands over its own
// helpers, so this file holds only what is particular to the check.

const KIND = {
  conflict: ["Disagreement", "err"],
  blank: ["Can be filled in", "warn"],
  missing: ["Not on your pages", "warn"],
}

export function checkScreen(ui) {
  const { el, api, post, nav, count, refresh, setLabel, errorLine, sendSummary, changeCards } = ui
  // By course, so that looking at another page while it runs loses nothing.
  const checks = new Map()

  const help = (t, style = "margin:0") => el("p", { className: "help", style, textContent: t })
  const eyebrow = (t) => el("p", { className: "eyebrow", style: "margin:20px 0 0", textContent: t })

  function source(q) {
    const name = `${q.title}${q.at ? `, ${q.at}` : ""}`
    const style =
      "font-weight:500;color:var(--accent);text-align:left;word-break:break-word;font-size:12px"
    const link =
      q.kind === "file"
        ? el("a", {
            href: "/api/material?rel=" + encodeURIComponent(q.rel),
            title: "Download this file",
            style,
            textContent: name,
          })
        : el("button", {
            style: `${style};background:none;border:0;padding:0;font-family:inherit;cursor:pointer`,
            title: "Open this page",
            textContent: name,
            onclick: () => ui.openPage(q.rel),
          })
    return el("div", { style: "margin:0 0 8px" }, [
      link,
      el("p", {
        style: "margin:1px 0 0;font-size:12px;color:var(--text-secondary);word-break:break-word",
        textContent: q.plain ?? `“${q.quote}”`,
      }),
    ])
  }

  function findingCard(f, dir) {
    const [label, tone] = KIND[f.kind]
    const no = el("button", { className: "btn ghost press", textContent: "Not a problem" })
    no.onclick = async () => {
      no.disabled = true
      try {
        await post("/api/check/dismiss", { id: f.id })
      } catch (e) {
        alert(e.message)
      }
      await refresh()
    }
    // The fix is an ordinary suggestion; the first item is that list's heading.
    const fix = f.changeId ? changeCards(dir, f.changeId).slice(1) : []
    return el("div", { className: "card", style: "margin-top:8px" }, [
      el("div", { style: "display:flex;gap:8px;align-items:center;flex-wrap:wrap" }, [
        el("span", { style: "font-size:13px;font-weight:600", textContent: f.title }),
        el("span", { className: "chip " + tone, textContent: label }),
      ]),
      el("p", { style: "margin:4px 0 10px;font-size:12px", textContent: f.why }),
      ...f.quotes.map(source),
      ...f.problems.map((t) =>
        el("p", { style: "margin:0 0 8px" }, [
          el("span", { className: "chip warn", textContent: "Check: " + t }),
        ]),
      ),
      ...(fix.length ? [help("Suggested fix:", "margin:4px 0 0"), ...fix] : []),
      el("div", { style: "margin-top:10px" }, [no]),
    ])
  }

  return function renderCheck(m, dir, course) {
    if (!checks.has(dir)) checks.set(dir, {})
    const d = checks.get(dir)
    const again = () => ui.showing("check", dir) && renderCheck(m, dir, course)
    if (d.for !== ui.data()) {
      d.for = ui.data()
      d.loadError = null
      const mine = (d.loading = api("/api/check?dir=" + encodeURIComponent(dir)))
      mine
        .then((now) => d.loading === mine && (d.now = now))
        .catch((e) => d.loading === mine && (d.loadError = e.message))
        .finally(again)
    }
    m.replaceChildren(
      el(
        "button",
        {
          className: "btn ghost press",
          style: "padding:4px 10px;margin-bottom:10px",
          onclick: () => nav({ name: "course", dir }),
        },
        [`← ${course.name}`],
      ),
      el("h1", {
        className: "pg",
        style: "margin:0",
        textContent: "Check for disagreements",
      }),
      el("p", {
        className: "sub",
        style: "margin-top:2px",
        textContent:
          "Your AI compares your files and planning pages with each other: two dates for one test, a TBC that a file could fill, a deadline your pages do not have. Nothing changes until you accept a fix.",
      }),
    )
    const out = el("div", { style: "max-width:720px" })
    m.append(out)
    const c = d.now
    if (d.loadError) return out.append(errorLine(d.loadError))
    if (!c) return out.append(help("Opening your files…"))

    if (d.busy === "checking") {
      const wait = el("p", { className: "empty" })
      setLabel(wait, "Comparing everything… this can take a few minutes")
      out.append(wait)
    } else if (d.check) {
      out.append(
        sendSummary(d.check, {
          busy: d.busy,
          label: "Send and check",
          send: async () => {
            d.busy = "checking"
            d.error = null
            again()
            try {
              await post("/api/check", { checked: d.check.checked })
            } catch (e) {
              d.error = e.message
            }
            d.busy = d.check = null
            await refresh()
          },
        }),
      )
      if (d.check.prior)
        out.append(
          help(
            `${count(d.check.prior, "file")} from earlier years left out: they are meant to differ.`,
            "margin:8px 0 0",
          ),
        )
    } else {
      const go = el("button", { className: "btn press", disabled: Boolean(d.busy) || !c.ready })
      setLabel(go, d.busy ? "Opening your files…" : "Check what will be sent")
      go.onclick = async () => {
        d.busy = "opening"
        d.error = null
        again()
        try {
          d.check = await post("/api/check/prepare", { dir })
        } catch (e) {
          d.error = e.message
        }
        d.busy = null
        again()
      }
      out.append(go)
      if (!c.ready)
        out.append(
          help(
            "Have your AI read a file first, so there is something to compare.",
            "margin:8px 0 0",
          ),
        )
    }
    if (d.error) out.append(errorLine(d.error))
    if (c.unread.length)
      out.append(
        help(
          `Not compared: ${c.unread.join(", ")}. Your AI has not read ${c.unread.length === 1 ? "it" : "them"} yet, or ${c.unread.length === 1 ? "it" : "they"} changed since. Read new files first.`,
          "margin:10px 0 0;word-break:break-word",
        ),
      )

    if (c.at) {
      out.append(
        eyebrow(c.findings.length ? `Found (${c.findings.length})` : "Last check"),
        help(
          [
            `Checked ${new Date(c.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}.`,
            c.findings.length
              ? ""
              : c.sorted
                ? "Everything it found has been dealt with."
                : "It found no disagreements. That is not a promise that there are none.",
            c.findings.length && c.sorted
              ? `${count(c.sorted, "other")} dealt with or no longer on your pages.`
              : "",
            c.dropped
              ? `${c.dropped} more left out, because the words ${c.dropped === 1 ? "it" : "they"} quoted could not be found.`
              : "",
            c.failed
              ? `${c.failed} of ${c.parts} parts could not be checked, so check again.`
              : c.parts > 1
                ? `There was too much for one go, so it was compared in ${c.parts} parts. Two files in different parts were not compared with each other.`
                : "",
          ]
            .filter(Boolean)
            .join(" "),
          "margin:4px 0 0",
        ),
        ...c.findings.map((f) => findingCard(f, dir)),
      )
    }
    if (c.local.length)
      out.append(
        eyebrow("Found without your AI"),
        el(
          "div",
          { className: "card", style: "margin-top:8px" },
          c.local.map((x) => source({ kind: "page", rel: x.rel, title: x.title, plain: x.text })),
        ),
      )
  }
}
