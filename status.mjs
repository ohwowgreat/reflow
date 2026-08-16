// status.mjs — the one sentence the app owes the teacher at all times:
// "here is where things stand, and here is the next thing to do."
//
// The pipeline has three consistency states (vault → built pages → online),
// and the guidance walks them in order. Deliberately NOT in that list:
// unpublished pages. A page sitting unpublished is a choice, not a debt, and
// an app that nags "review your pages" forever about pages the teacher never
// intends to publish teaches them to ignore the guidance entirely.

export function nextStep(s) {
  if (s.needsBuild)
    return {
      id: "build",
      title: "Build the site",
      detail:
        "Your pages have changed since the last build. Building writes the student versions on this machine; nothing goes online yet.",
      button: "Go to Publish",
    }

  if (s.hasGit && s.hasRemote && (s.dirty || s.ahead > 0))
    return {
      id: "putOnline",
      title: "Put it online",
      detail:
        "Your latest build is finished but only on this machine. One click sends it to your site host.",
      button: "Go to Publish",
    }

  if (s.hasGit && !s.hasRemote && (s.dirty || s.ahead > 0))
    return {
      id: "connect",
      title: "Connect a host",
      detail:
        "Your build is saved on this machine, but no online destination is set up yet. This is a one-time setup; the README walks through it.",
      button: "Go to Publish",
    }

  return {
    id: "current",
    title: "All caught up",
    detail: s.waiting
      ? `Your site matches your vault. ${s.waiting} page${s.waiting === 1 ? " is" : "s are"} unpublished, which is fine: publish them if and when you want students to see them.`
      : "Your site matches your vault.",
    button: null,
  }
}
