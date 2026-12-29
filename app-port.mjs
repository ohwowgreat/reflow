// app-port.mjs — is the app already open? The most likely way to start it twice
// is closing the window without stopping it, so a busy port is a normal Tuesday,
// and the answer is a link rather than an error.
//
// No imports: start.mjs uses this before anything has been installed.

export const isRunning = (port) =>
  fetch(`http://127.0.0.1:${port}/api/state`)
    .then((r) => r.ok)
    .catch(() => false)

// Node's own answer to a busy port is a stack trace, which tells a teacher
// nothing they can act on.
export async function cannotListen(err, port) {
  if (err.code !== "EADDRINUSE") {
    console.error(`\n  Could not start: ${err.message}\n`)
    process.exit(1)
  }
  const mine = await isRunning(port)
  console.log("")
  if (mine) {
    console.log(`  Already running: http://localhost:${port}`)
    console.log(`  Open that link. To restart it instead, quit the other one first.`)
  } else {
    console.log(`  Something else is using port ${port}.`)
    console.log(`  Start on a different one:  PORT=4601 npm run app`)
  }
  console.log("")
  process.exit(mine ? 0 : 1)
}
