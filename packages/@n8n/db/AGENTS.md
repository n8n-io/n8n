# AGENTS.md

Non-lintable `@n8n/db` gotchas. Repository composition and migration rules are
enforced by `@n8n/code-health`.

## Account Kinds (`User`, `Person`, `ServiceAccount`)

One `user` table holds both kinds split by `kind`.

- **Pick the type and repository by who the flow serves:** `Person`
  (`PersonRepository`) for human-only flows (login, password, MFA, SSO, LDAP,
  SCIM, invites, email); `ServiceAccount` (`ServiceAccountRepository`) for
  service accounts; `User` (`UserRepository`) for shared flows (ownership,
  roles, project relations, audit, `settings`).
- **Narrow once at the entry point** with `isPerson` / `isServiceAccount`
  (`src/utils/account-guards.ts`), never `as Person`.
- **Guards require real entity instances:** plain objects and `mock<User>()` fail
  them. In tests, build with `Object.assign(new Person(), ...)`.
- **Keep person-only columns on `Person`** (`email`, `firstName`, `lastName`,
  `password`, `mfaSecret`, `personalizationAnswers`, `lastActiveAt`,
  `authIdentities`, `apiKeys`).
- `UserRepository` counts/lists include both kinds unless `kind` is passed;
  license seats and the users list count people only.
