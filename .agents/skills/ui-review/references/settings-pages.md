# Settings pages

Guidance on where an instance setting goes and how a settings page or subpage is laid out.

Applies to: views rendered under `/settings`, in `editor-ui/src/features/settings`, `editor-ui/src/features/*/views/Settings*.vue` and `packages/modules/*/frontend`, and to settings sidebar entries in `editor-ui/src/app/composables/useSettingsItems.ts` and the `settingsPages` of a frontend module.

## Where a setting goes

Ask in order and stop at the first answer:

1. Do people read it rather than set it? Put it outside settings, where people look for records and numbers: Insights, Executions or the resource lists.
2. Does a settings page already own the thing it governs? If not, go to question 5.
3. Is it one value, or a few related values? One value is a row on that page. A few related values are a section on that page, under its own heading.
4. Is it a full form, a list with its own lifecycle, or another method for the decision that page owns? Then it is a subpage of that page. Otherwise it is a section on that page.
5. Does it have an object or form of its own, and does it pass exactly one section test below? Then it is a page in that section. Otherwise it is a row or a section on the closest page in the section whose test it passes.

When in doubt, it is a row. Every sidebar link makes the others harder to find. Never add a section.

| Section (`SettingsSectionId`) | Test |
| --- | --- |
| Personal (`personal`) | Would the value be different if a different person signed in? |
| People & access (`people`) | Does it govern who a person is, how they sign in or which role they hold? |
| AI (`ai`) | Does it switch on, scope or govern an AI capability? If it changes what the customer pays, it is Billing. |
| Integrations (`integrations`) | Does it add capability to workflows, or expose n8n to an external program? |
| Security (`security`) | Does it govern what workflows may use, or how secrets are stored, resolved or encrypted? |
| Operations (`operations`) | Would a platform engineer configure it, and does it change the running instance rather than what people may do in it? |
| Billing (`billing`) | Does it show or change the plan, the quota, a balance or a payment? |

For a new page:

- **Order:** busiest page first, a feature before the control that governs it, a page on its way out last. Set an `order` between its neighbors, in steps of ten.
- **Name:** what the page holds, not its category. Keep a standard's name (LDAP, OpenTelemetry, SCIM). Sentence case, no "Settings" suffix.
- **Visibility:** a missing permission or an unsupported deployment hides the link. A missing license does not: the page stays and shows its upsell. Never show a disabled link.
- **Icon:** a glyph the object already has elsewhere in the product, used by no other link in the section.

If a request departs from these rules, name the rule and ask before you change the sidebar. Name the rules you applied in the PR description.

## Layout

- Build every settings page with `N8nSettingsLayout`, `N8nSettingsPageHeader` and `N8nSettingsSection` from `@n8n/design-system`. Do not build a page header, a page column or a back button by hand.
- A subpage shows a back link with `show-back` and a `back-label` that names the parent page ("Back to Context", "Back to Authentication"). `@back` routes to the parent page, not to the browser history.
- The back link sits at the top-leading corner of the settings area (top-left in left-to-right languages), as in the `NestedBackLabel` story of `N8nSettingsLayout`. It is page navigation, so it is never inset with the page header or the centered content column.
- `N8nSettingsLayout` pins the back row to the top-leading corner of the settings shell's scroll container (`editor-ui/src/app/layouts/SettingsLayout.vue`), outside the column that the shell caps at `max-width: 1600px`. With `show-back` it also removes its own top padding, so the subpage heading lines up with the parent page. Do not add a per-page pin, and do not put a positioned element between the shell and the layout: the back link would anchor to it.
- Use the `full-width` prop for a page whose table should span the settings area. Do not remove the layout's padding to widen the content; that also moves the back link.
- The parent page's sidebar link stays highlighted while its subpage is open. `N8nMenuItem` highlights through `router-link-active`, so declare the subpage as a child route of the parent: a parent route with `component: RouterView`, the parent page as its `''` child and each subpage as a sibling child, as `authentication` does in `editor-ui/src/app/router.ts`. A flat route such as `context/preferences` next to `context` loses the highlight.

## Common fixes

| Pattern | Fix |
| --- | --- |
| A new sidebar link for one switch or a few related values | A row or a section on the page that owns the topic |
| A new sidebar section | The existing section whose test the page passes |
| A sidebar link shown disabled when the license is missing | Keep the link and show the upsell on the page |
| `.layout { padding: 0; }` on `N8nSettingsLayout` with `show-back` | Keep the inline padding and set `full-width` for wide content. `N8nSettingsLayout` pins the back row itself |
| Back link starts at the same x as the page title on a wide screen | Use `show-back` on `N8nSettingsLayout`, and remove any positioned element between the shell and the layout |
| `left:` in a back row pin | `inset-inline-start:` |
| `N8nButton` with an `arrow-left` icon placed above `N8nSettingsPageHeader` | `show-back` and `back-label` on `N8nSettingsLayout` |
| `back-label="Back"` on a subpage | Name the parent page: "Back to <parent page>" |
| `router.back()` in the `@back` handler | Route to the parent page by name |
| Subpage route declared flat next to its parent (`context/preferences`) | Nest it under the parent route, with the parent page as the `''` child |
