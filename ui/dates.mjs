// dates.mjs — the term and its holidays, as a form. Setup and Settings both use
// it, so a date is asked for the same way in both.

export const makeField = (el) => {
  let n = 0
  return (label, control, help) => {
    control.id ||= `f${++n}-${Math.random().toString(36).slice(2, 7)}`
    return el("div", { className: "field", style: "flex:1;min-width:140px" }, [
      el("label", { textContent: label, htmlFor: control.id }),
      control,
      help ? el("span", { className: "help", textContent: help }) : null,
    ])
  }
}

// {node, value()}. `start` is what is already known.
export function dateFields(el, start = {}) {
  const field = makeField(el)
  const date = (value) => el("input", { className: "input", type: "date", value: value ?? "" })
  const name = el("input", {
    className: "input",
    placeholder: "e.g. Fall 2026",
    value: start.termName ?? "",
  })
  const first = date(start.termStart)
  const last = date(start.termEnd)
  const rows = el("div", { style: "display:flex;flex-direction:column;gap:8px" })
  const holidays = new Set()

  const add = (h = {}) => {
    const label = el("input", {
      className: "input",
      placeholder: "e.g. Fall break",
      value: h.label ?? "",
    })
    const from = date(h.from)
    // One day off is the common case, and does not need its date twice.
    const to = date(h.to === h.from ? "" : h.to)
    const row = { label, from, to }
    const node = el("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, [
      field("Holiday", label),
      field("From", from),
      field("To (if longer than a day)", to),
      el("button", {
        type: "button",
        className: "btn ghost press",
        style: "align-self:end",
        textContent: "Remove",
        onclick: () => {
          holidays.delete(row)
          node.remove()
        },
      }),
    ])
    holidays.add(row)
    rows.append(node)
    return row
  }
  for (const h of start.holidays ?? []) add(h)

  return {
    node: el("div", { style: "display:flex;flex-direction:column;gap:10px" }, [
      el("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, [
        field("Term name", name),
        field("First day", first),
        field("Last day", last),
      ]),
      rows,
      el("div", {}, [
        el("button", {
          type: "button",
          className: "btn ghost press",
          textContent: "Add a holiday or day off",
          onclick: () => add().label.focus(),
        }),
      ]),
    ]),
    value: () => ({
      termName: name.value,
      termStart: first.value,
      termEnd: last.value,
      holidays: [...holidays].map((h) => ({
        label: h.label.value,
        from: h.from.value,
        to: h.to.value,
      })),
    }),
  }
}
