// settings.mjs — the Settings screen, and the reminder on the dashboard about
// whatever setup left for later. The page hands over its own helpers.

import { dateFields, makeField } from "/ui/dates.mjs"

export function settingsScreen(ui) {
  const { el, api, post, nav, setLabel, errorLine } = ui
  const field = makeField(el)
  const place = (where) => (where === ".env" ? "a private file in the Reflow folder (.env)" : where)
  const help = (t, style = "margin:2px 0 12px") =>
    el("p", { className: "help", style, textContent: t })

  // One card with its own Save, which says how it went where it was pressed.
  function section(title, about, kids, save, label = "Save") {
    const said = el("div", { role: "status" })
    const go = el("button", { className: "btn press" })
    setLabel(go, label)
    const form = el("form", { className: "card", style: "margin-top:12px", noValidate: true }, [
      el("p", { style: "margin:0;font-size:14px;font-weight:600", textContent: title }),
      help(about),
      ...kids,
      el("div", { style: "margin-top:12px" }, [go]),
      said,
    ])
    form.onsubmit = async (e) => {
      e.preventDefault()
      go.disabled = true
      setLabel(go, "Saving…")
      said.replaceChildren()
      try {
        said.append(help(await save(), "margin:10px 0 0"))
      } catch (err) {
        said.append(errorLine(err.message))
      }
      go.disabled = false
      setLabel(go, label)
    }
    return form
  }

  async function renderSettings(m) {
    m.replaceChildren(
      el("h1", { className: "pg", style: "margin:0", textContent: "Settings" }),
      el("p", { className: "empty", textContent: "Loading…" }),
    )
    let s
    try {
      s = await api("/api/settings")
    } catch (e) {
      m.lastChild.replaceWith(errorLine(e.message))
      return
    }
    if (!ui.showing("settings")) return
    const input = (props) => el("input", { className: "input", ...props })

    let dates = null
    if (s.dates) {
      const form = dateFields(el, s.dates)
      let version = s.dates.version
      dates = section(
        "Term dates",
        "Reflow checks every date on your pages against these. Pages with dates in them cannot go to students until the first and last day are here.",
        [form.node],
        async () => {
          const { missed } = await post("/api/settings/dates", { ...form.value(), version })
          version = (await api("/api/settings")).dates.version
          await ui.reload()
          return missed.length
            ? `Saved. Further down your calendar page, ${missed.join(" and ")} could not be changed to match, so edit that yourself.`
            : "Saved."
        },
      )
    }

    const key = input({ type: "password", autocomplete: "off", placeholder: "Paste it here" })
    const ai = section(
      "Your AI",
      s.ai.claude
        ? `Reflow uses Claude (${s.ai.model}).`
        : `Reflow uses ${s.ai.model} at ${s.ai.server}.`,
      [
        field(
          s.ai.key.has ? "Replace the key" : "Key",
          key,
          s.ai.key.has
            ? `There is a key in ${place(s.ai.key.where)}.`
            : s.ai.key.needed
              ? "There is no key yet, so your AI cannot read or write anything."
              : "There is no key, and this AI may not need one.",
        ),
        help(
          "The key is checked with the AI provider, then kept on this computer. Checking it costs nothing. To use a different AI, run npm run setup in a terminal.",
          "margin:8px 0 0",
        ),
      ],
      async () => {
        const { where, note } = await post("/api/settings/key", { key: key.value })
        key.value = ""
        await ui.reload()
        return `Saved in ${place(where)}.${note ? " " + note : ""}`
      },
      "Check and save",
    )

    const title = input({ value: s.title })
    const address = input({ value: s.address, placeholder: "my-courses.vercel.app" })
    const spelling = el("select", { className: "input" }, [
      el("option", { value: "US", textContent: "American (color, analyze)" }),
      el("option", { value: "UK", textContent: "British (colour, analyse)" }),
    ])
    spelling.value = s.spelling
    const site = section(
      "Your class site",
      "Students see the name. The address is a link for you, once the site is online.",
      [
        el("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, [
          field("Name", title),
          field("Address (optional)", address),
          field("Spelling", spelling),
        ]),
      ],
      async () => {
        await post("/api/settings/site", {
          title: title.value,
          address: address.value,
          spelling: spelling.value,
        })
        await ui.reload()
        return "Saved. Students see changes after the next build is put online."
      },
    )

    m.lastChild.remove()
    m.append(
      ...[
        dates ??
          help(
            `There is no calendar page (${s.calendarPage}) in your folder, so term dates cannot be set here.`,
            "margin:12px 0 0",
          ),
        ai,
        site,
      ],
    )
  }

  // Nothing, once there is nothing left to do.
  function setupReminder() {
    const { dates, key } = ui.data().unfinished
    if (!dates && !key) return null
    return el(
      "div",
      {
        className: "card",
        style: "margin-bottom:16px;display:flex;gap:14px;align-items:center;flex-wrap:wrap",
      },
      [
        el("div", { style: "flex:1;min-width:220px" }, [
          el("p", {
            style: "margin:0;font-size:14px;font-weight:600",
            textContent: "Finish setting up",
          }),
          help(
            [
              key ? "Add your AI key, so it can read your files." : "",
              dates ? "Add your term dates, so pages with dates in them can be published." : "",
            ]
              .filter(Boolean)
              .join(" "),
            "margin:1px 0 0",
          ),
        ]),
        el("button", {
          className: "btn ghost press",
          textContent: "Open Settings",
          onclick: () => nav({ name: "settings" }),
        }),
      ],
    )
  }

  return { renderSettings, setupReminder }
}
