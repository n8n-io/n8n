# Errors

Read this when you write a `catch` block or a request that can fail.

For each request, decide what the user sees when it fails. One layer shows
each failure. Write that decision in the composable of the entity. When a
component calls a store action directly, the component decides.

| Failure | Do |
|---|---|
| The user started the action: save, delete, publish | Show it. Use `useToast().showError(error, title)` from `@n8n/composables/useToast` |
| The data is needed to show the page | Return the error from the composable. The component shows an error state with a retry |
| The data is optional: options of a filter, a count | Keep the last value. Write a comment that says why no message is shown |

- A `catch` that only logs is a defect, unless the row above for optional data
  is true.
- `showError` reads `error.message`. Give it an `Error`. Convert other values
  first: `cause instanceof Error ? cause : new Error(String(cause))`.
- A new store action does not show a toast. It throws, and its caller
  decides.
- Read an old store action before you call it. If it catches the error,
  shows a toast and returns `false` or `null`, check the return value and do
  not show a second toast. If it shows no toast, the caller shows the failure,
  also when it returns `false`.
- `console.error(error)` goes to Sentry when Sentry is on:
  `app/plugins/sentry.ts` captures the `error` level. Do not add a second
  `captureException` for the same error. Sentry drops the second event as a
  duplicate, so its tags never arrive.
- Do not use `handleError` from `app/composables/useErrorHandler.ts` in new
  code. It calls `console.error` and then `captureException` with tags, and
  the tagged event is the one that Sentry drops. Use
  `useToast().showError` and one `console.error`.
- Reset the loading flag in `finally`.
- Do not show an error from a late response when the input changed.
