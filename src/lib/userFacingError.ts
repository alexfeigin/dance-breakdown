/** An error whose message is safe to display in the UI. */
export class UserFacingError extends Error {}

/** What to tell the user about a failure, if it knows. Anything else is a bug or a technical detail, so say it yourself: `explain(cause) ?? '…'`. */
export const explain = (cause: unknown) => cause instanceof UserFacingError ? cause.message : undefined

/** Whether an error of this kind is the reason, also behind another one that says more. */
export const causedBy = (cause: unknown, kind: abstract new (...args: never[]) => Error): boolean =>
  cause instanceof kind || (cause instanceof Error && !!cause.cause && causedBy(cause.cause, kind))
