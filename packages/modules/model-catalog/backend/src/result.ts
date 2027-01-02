/** A value, or a short reason for the log. */
export type Result<T> = { ok: true; value: T } | { ok: false; reason: string };
