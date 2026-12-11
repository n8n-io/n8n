# Settings pages

Guidance on where a setting goes and how a settings page or subpage is laid out.

Applies to: views rendered under `/settings`, in `editor-ui/src/features/settings`, `editor-ui/src/features/*/views/Settings*.vue` and `packages/modules/*/frontend`.

## Rules

- Decide where a new setting lives before building it: a row, a section, a subpage, a page or outside settings. Follow the [instance settings navigation guideline](https://n8n-settings-nav-guide.vercel.app/guideline.md). Most new settings are a row on the page that already owns the topic; a new sidebar link needs an object or form of its own and exactly one sidebar section test it passes.
- Build every settings page with `N8nSettingsLayout`, `N8nSettingsPageHeader` and `N8nSettingsSection` from `@n8n/design-system`. Do not build a page header, a page column or a back button by hand.
- A subpage shows a back link with `show-back` and a `back-label` that names the parent page ("Back to Context", "Back to Authentication"). `@back` routes to the parent page, not to the browser history.
- The back link sits at the far top-left of the settings area, as in the `NestedBackLabel` story of `N8nSettingsLayout`. It is page navigation, so it is never inset with the page header or the centered content column.
- The settings shell centers each page in a column, so `show-back` alone leaves the back link inside that column. Pin the back row to the top-left of the settings area as the MCP and Promotions subpages do: the `layout` mixin in `packages/modules/promotions/frontend/src/_settings-subpage.scss`, or `.layout > div:first-child` in `packages/modules/mcp/frontend/src/SettingsMCPClientsView.vue`.
- Use the `full-width` prop for a page whose table should span the settings area. Do not remove the layout's padding to widen the content; that also moves the back link.
- The page that opens a subpage keeps its sidebar link highlighted while the subpage is open.

## Common fixes

| Pattern | Fix |
| --- | --- |
| `.layout { padding: 0; }` on `N8nSettingsLayout` with `show-back` | Keep the inline padding, set `full-width` for wide content, and pin the back row to the top-left |
| Back link starts at the same x as the page title | Pin the back row to the top-left of the settings area |
| `N8nButton` with an `arrow-left` icon placed above `N8nSettingsPageHeader` | `show-back` and `back-label` on `N8nSettingsLayout` |
| `back-label="Back"` on a subpage | Name the parent page: "Back to <parent page>" |
| `router.back()` in the `@back` handler | Route to the parent page by name |
| A new sidebar link for one switch or a few related values | A row or a section on the page that owns the topic |
