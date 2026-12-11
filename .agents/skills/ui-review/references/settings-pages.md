# Settings pages

Guidance on where a setting goes and how a settings page or subpage is laid out.

Applies to: views rendered under `/settings`, in `editor-ui/src/features/settings`, `editor-ui/src/features/*/views/Settings*.vue` and `packages/modules/*/frontend`.

## Rules

- Decide where a new setting lives before building it: a row, a section, a subpage, a page or outside settings. Follow the [instance settings navigation guideline](https://n8n-settings-nav-guide.vercel.app/guideline.md). Most new settings are a row on the page that already owns the topic; a new sidebar link needs an object or form of its own and exactly one sidebar section test it passes.
- Build every settings page with `N8nSettingsLayout`, `N8nSettingsPageHeader` and `N8nSettingsSection` from `@n8n/design-system`. Do not build a page header, a page column or a back button by hand.
- A subpage shows a back link with `show-back` and a `back-label` that names the parent page ("Back to Context", "Back to Authentication"). `@back` routes to the parent page, not to the browser history.
- The back link sits at the top-leading corner of the settings area (top-left in left-to-right languages), as in the `NestedBackLabel` story of `N8nSettingsLayout`. It is page navigation, so it is never inset with the page header or the centered content column.
- `N8nSettingsLayout` places the back row at its own padded corner, but the settings shell (`editor-ui/src/app/layouts/SettingsLayout.vue`) caps and centers the whole layout at `max-width: 1600px`. On wider screens `show-back` alone moves the back link in with the centered column. Pin the back row to the settings area with the `layout` mixin in `packages/modules/promotions/frontend/src/_settings-subpage.scss`, which uses `inset-inline-start`. Do not copy a pin that uses physical `left`.
- Use the `full-width` prop for a page whose table should span the settings area. Do not remove the layout's padding to widen the content; that also moves the back link.
- The parent page's sidebar link stays highlighted while its subpage is open. `N8nMenuItem` highlights through `router-link-active`, so declare the subpage as a child route of the parent: a parent route with `component: RouterView`, the parent page as its `''` child and each subpage as a sibling child, as `authentication` does in `editor-ui/src/app/router.ts`. A flat route such as `context/preferences` next to `context` loses the highlight.

## Common fixes

| Pattern | Fix |
| --- | --- |
| `.layout { padding: 0; }` on `N8nSettingsLayout` with `show-back` | Keep the inline padding, set `full-width` for wide content, and pin the back row with the Promotions `layout` mixin |
| Back link starts at the same x as the page title on a wide screen | Pin the back row to the settings area with `inset-inline-start` |
| `left:` in a back row pin | `inset-inline-start:` |
| `N8nButton` with an `arrow-left` icon placed above `N8nSettingsPageHeader` | `show-back` and `back-label` on `N8nSettingsLayout` |
| `back-label="Back"` on a subpage | Name the parent page: "Back to <parent page>" |
| `router.back()` in the `@back` handler | Route to the parent page by name |
| Subpage route declared flat next to its parent (`context/preferences`) | Nest it under the parent route, with the parent page as the `''` child |
| A new sidebar link for one switch or a few related values | A row or a section on the page that owns the topic |
