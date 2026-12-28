/** An error whose message is safe to display in the UI. */
export class UserFacingError extends Error {}

/** What to tell the user about a failure, if it knows. Anything else is a bug or a technical detail, so say it yourself: `explain(cause) ?? '…'`. */
export const explain = (cause: unknown) => cause instanceof UserFacingError ? cause.message : undefined
