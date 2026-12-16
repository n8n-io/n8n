# Review rules

See the root [`REVIEW.md`](../../../REVIEW.md) for the format. The nearest `REVIEW.md` wins, so this file's rule applies only to files under this directory.

## Picker restricted state

Applies to: node and credential pickers in this package.

- A new picker or type list that skips the restricted-state UX (sort restricted rows last, `RestrictedNodePopover`) that `NodeItem.vue`/`CredentialsSelect.vue` already use — table in `packages/modules/type-availability-policies/frontend/README.md`

Do NOT flag a type `useTypeAvailability` reports as unrestricted, or a surface that both sorts restricted rows last and shows `RestrictedNodePopover`/`RestrictedMenuItemMarker`.
