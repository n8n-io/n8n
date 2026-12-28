# AGENTS.md

Non-lintable frontend gotchas for `packages/frontend` and
`packages/modules/*/frontend`. Element Plus / Reka bans and Vue/script rules are
enforced by Oxlint, Vize, and Stylelint; `@n8n/code-health` enforces `@/` over
`../` imports on newly added `editor-ui/src/` files.

- **UI text & CSS tokens:** all UI text must use `useI18n()`
  (`i18n.baseText('<key>')`, adding keys to
  `packages/frontend/@n8n/i18n/src/locales/en.json` or
  `design-system/src/locale/lang/en.ts`). Use CSS design tokens directly — never
  hardcode spacing as `px` values or raw hex colors.
- **Imports in `editor-ui`:** use the `@/` alias (`editor-ui/src/`) instead of
  adding `../` imports in modified files as well as new files.
- **Node & credential types startup race:** startup does not await node or
  credential types, so their stores can be empty on first render. When waiting
  for initial startup data outside the main editor, use `useNodeTypesLoad()`
  and/or `useCredentialTypesLoad()` (both for `isCredentialTypeTestable` and
  credential-only `getNodeType()`). Do not use `getNodeTypes()` or
  `fetchCredentialTypes(true)` to wait for startup data (reserve them for
  explicit store refreshes after hot reload or community-node install).
- **Analytics vs test attributes:** PostHog autocapture masks clicked text and
  identifies elements by `data-attr`. Set single-value `data-test-id` for tests
  and `data-attr` on elements analytics needs to track.
- **Legacy components:** avoid `@n8n/design-system/legacy` in new code — use
  `N8nSelect2`/`N8nCombobox` (+ `N8nSelect2Item`/`N8nComboboxItem`),
  `N8nLoading2`, and `N8nAlertDialog` (instead of `useMessage`).
- **Icons & timing:** pick icons from `updatedIconSet` only in
  `N8nIcon/icons.ts` (never `deprecatedIconSet`). Use `DEBOUNCE_TIME` from
  `@n8n/frontend-constants/durations` with `getDebounceTime` from
  `@n8n/composables/useDebounce` (other durations in `@/app/constants/durations`).
- **Dialogs & tests:** inside `N8nDialog`, prefer `:teleported="false"` on
  Element Plus popovers/selects. Render components in tests with
  `createComponentRenderer`.
- **Large files:** a `.vue` file is large when its script has more than about 250
  lines or its template has more than about 150 lines. When a task adds
  something that a user can see or do to a large file, put the new UI in a new
  component, and the new logic in that component or in a composable. In the
  large file, add only the wiring: an import, a tag, a call. Make a fix or a
  small change to existing behavior in place, and do not move old code.
