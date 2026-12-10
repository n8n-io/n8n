# AGENTS.md

Non-lintable `@n8n/db` and persistence patterns. TypeORM imports, repository
composition, and deprecated `withTransaction` calls are checked by
`@n8n/code-health` (`typeorm-persistence-boundary`, `repository-composition`).

## Repositories & Transactions

- **Compose, do not extend:** A new repository is a plain `@Service()` class
  that holds a file-private `BaseRepository` subclass (the table) as a private
  field and resolves the manager with `this.table.managerFor(ctx)`. Never export
  the table or register it with DI. Exemplar:
  `packages/cli/src/modules/inbound-auth-core/database/repositories/trusted-source.repository.ts`.
  Legacy repositories still extend `BaseRepository` or `Repository` — do not
  copy them, and do not convert them in unrelated PRs.
- **Keep TypeORM behind use-case methods:** Name repository methods for the use
  case and take/return domain types. Do not add generic `find(options)`
  passthroughs or expose `.manager`, `createQueryBuilder`, or `managerFor(ctx)`
  to services.
- **Transactions:** Inject `TransactionRunner` from `@n8n/db` and wrap the unit
  of work in `txRunner.run(ctx, async (ctx) => ...)`. Pass `{}` at the entry
  point and thread `ctx` into every repository call below it so nested calls
  join the active transaction instead of nesting. Do not use
  `.manager.transaction(...)` or the deprecated `withTransaction(...)` helper.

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
