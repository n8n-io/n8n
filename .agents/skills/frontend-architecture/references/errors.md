# Errors

Read this when you write a `catch` block or a request that can fail.

For each request, decide what the user sees when it fails. One layer shows
each failure. Write that decision in the composable of the entity. When a
component calls a store action directly, the component decides.

| Failure | Do |
|---|---|
| The user started the action: save, delete, publish | Show it and report it. Use `useErrorHandler({ source }).handleError(error, { title })` from `@/app/composables/useErrorHandler` |
| The data is needed to show the page | Return the error from the composable. The component shows an error state with a retry. Report it once, without a toast (see below) |
| The data is optional: options of a filter, a count | Keep the last value. Write a comment that says why no message is shown |

- A `catch` that only logs is a defect, unless the row above for optional data
  is true.
- A new store action does not show a toast. It throws, and its caller
  decides.
- Read an old store action before you call it. If it catches the error,
  shows a toast and returns `false` or `null`, check the return value and do
  not show a second toast. If it shows no toast, the caller shows the failure,
  also when it returns `false`.
- `console.error` does not send an error to Sentry. `app/plugins/sentry.ts`
  does not capture console calls. Only `captureException` reports a caught
  error.
- `handleError` shows the toast, logs the error and calls `captureException`
  with the `source` tag. It does not report errors that
  `shouldReportError` from `app/plugins/sentry.ts` rejects, for example
  4xx responses and network errors. Do not add a second `captureException` or
  `console.error` for the same error.
- To report an error with no toast, call `captureException` from
  `@sentry/vue` one time, when `shouldReportError(error)` is true.
- `useToast().showError` only shows a toast. In editor-ui, use it only for a
  failure that Sentry must not get.
- A frontend module (`packages/modules/*/frontend`) cannot import
  `useErrorHandler` from editor-ui. There, use `useToast().showError`, as the
  existing module code does.
- Reset the loading flag in `finally`.
- Do not show an error from a late response when the input changed.
