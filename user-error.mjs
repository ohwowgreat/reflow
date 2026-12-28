// user-error.mjs — a problem the person can act on, as opposed to a bug.
//
// The app answers these with their own status and the message as written. Any
// other error is ours, and is the only thing that should ever be a 500.

export class UserError extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message)
    this.name = "UserError"
    this.status = status
    this.extra = extra
  }
}
