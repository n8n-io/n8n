# Picker restricted state

Applies to: `packages/frontend/editor-ui` node and credential pickers.

- A new picker or type list that skips the restricted-state UX (sort restricted rows last, `RestrictedNodePopover`) that `NodeItem.vue`/`CredentialsSelect.vue` already use — table in `packages/modules/type-availability-policies/frontend/README.md`

Do NOT flag a type `useTypeAvailability` reports as unrestricted, or a surface that both sorts restricted rows last and shows `RestrictedNodePopover`/`RestrictedMenuItemMarker`.
