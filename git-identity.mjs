// Git will not record anything until it knows whose name to put on it, and a
// new installation doesn't. Its own message about that is written for
// programmers, so whatever commits here asks first.

import { execFileSync } from "node:child_process"

export function hasGitIdentity(cwd) {
  try {
    for (const who of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"])
      execFileSync("git", ["var", who], { cwd, stdio: "ignore" })
    return true
  } catch {
    return false
  }
}

// For a commit that stays in the vault, which can carry a stand-in name rather
// than not be made. Never for one that is sent anywhere.
export const vaultIdentity = (cwd) =>
  hasGitIdentity(cwd)
    ? []
    : ["-c", "user.name=Reflow setup", "-c", "user.email=setup@reflow.invalid"]

export const IDENTITY_COMMANDS = [
  'git config --global user.name "Your Name"',
  'git config --global user.email "you@example.com"',
]
