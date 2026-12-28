import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { saveToDotEnv } from "./credentials.mjs"

test("saving a key keeps everything else in .env, and keeps it private", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "credentials-")), ".env")
  await saveToDotEnv(file, "ANTHROPIC_API_KEY", "first")
  assert.equal(await readFile(file, "utf8"), "ANTHROPIC_API_KEY=first\n")

  await writeFile(file, "# mine\nSITE_PASSWORD=open\nANTHROPIC_API_KEY=first\nOTHER=1\n\n")
  await saveToDotEnv(file, "ANTHROPIC_API_KEY", "second")
  assert.equal(
    await readFile(file, "utf8"),
    "# mine\nSITE_PASSWORD=open\nOTHER=1\nANTHROPIC_API_KEY=second\n",
  )
  // Windows has no such permission bits.
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600)
})

test("a .env that cannot be read is not replaced", async () => {
  // A folder of that name stands in for any reason other than "not there yet".
  await assert.rejects(saveToDotEnv(tmpdir(), "ANTHROPIC_API_KEY", "x"))
})
