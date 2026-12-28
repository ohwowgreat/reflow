// The same rules on both kinds of machine. path.win32 is Node's own Windows
// behaviour, so these hold there without needing a Windows machine to say so.

import { test } from "node:test"
import assert from "node:assert/strict"
import { posix, win32 } from "node:path"
import { fullPathProblem, inside, toRel, vaultRootOf } from "./paths.mjs"

test("a page has the same name on Windows as everywhere else", () => {
  assert.equal(toRel("/v/wiki", "/v/wiki/classes/bio/bio.md", posix), "classes/bio/bio.md")
  assert.equal(
    toRel("C:\\v\\wiki", "C:\\v\\wiki\\classes\\bio\\bio.md", win32),
    "classes/bio/bio.md",
  )
})

test("a path from the browser cannot leave its folder", () => {
  assert.equal(inside("/v/wiki", "classes/a.md", posix), "/v/wiki/classes/a.md")
  assert.equal(inside("/v/wiki/", "a.md", posix), "/v/wiki/a.md")
  assert.equal(inside("/v/wiki", "..notes/a.md", posix), "/v/wiki/..notes/a.md")
  for (const rel of ["../a.md", "a/../../b.md", "..", "", ".", "a\0.md", undefined, 7])
    assert.equal(inside("/v/wiki", rel, posix), null, String(rel))

  assert.equal(inside("C:\\v\\wiki", "classes/a.md", win32), "C:\\v\\wiki\\classes\\a.md")
  for (const rel of ["../a.md", "..\\a.md", "x\\..\\..\\a.md", "D:\\a.md", "a.md:hidden", "D:a.md"])
    assert.equal(inside("C:\\v\\wiki", rel, win32), null, rel)
})

test("the vault root is found however the path is written", () => {
  assert.equal(vaultRootOf("/v/wiki", posix), "/v")
  assert.equal(vaultRootOf("/v/wiki/", posix), "/v")
  assert.equal(vaultRootOf("C:\\v\\wiki", win32), "C:\\v")
  assert.equal(vaultRootOf("C:/v/wiki/", win32), "C:\\v")
})

test("setup accepts a full path from either kind of machine", () => {
  assert.equal(fullPathProblem("/Users/me/Courses", posix), undefined)
  assert.equal(fullPathProblem("C:\\Users\\me\\Courses", win32), undefined)
  assert.match(fullPathProblem("Courses", posix), /starting with \//)
  assert.match(fullPathProblem("Courses", win32), /C:\\/)
  assert.match(fullPathProblem(" ", posix), /Required/)
})
