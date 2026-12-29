# @n8n/backend-services

Backend services and HTTP error classes that many backend modules share.

## Why this package exists

Backend modules live in `packages/cli/src/modules/<name>` today. Most of them
import a small set of services from the rest of `cli`. A module cannot move
into its own workspace package while those imports point at `@/...` paths in
`cli`.

This package is the home for that shared set. It sits above `@n8n/db` and
below `n8n` (`cli`) in the dependency graph:

```mermaid
flowchart TD
  cli["n8n (cli) and backend modules"] --> bs["@n8n/backend-services"]
  bs --> db["@n8n/db"]
  bs --> bc["@n8n/backend-common"]
  db --> bc
```

`@n8n/backend-common` holds the foundation that `@n8n/db` also needs (logger,
license state, module registry, locks). `@n8n/backend-services` holds business
and infrastructure services that need the persistence layer or that only
`cli` and the modules consume.

## What lives here

- `EventService`: the shared, typed event bus.
- `EventRelay`: the base class for a service that listens to `EventService`
  events. Its listener map uses the open `EventMap`.
- `loginOf`: the login id of a service account in an `OperationContext` and
  the trusted source that issued it, for audit events.
- `UserDeactivationHooks`: modules register cleanup steps that run in the
  transaction that deactivates a user.
- `PasswordUtility`: password hashes and checks with bcrypt.
- `ExecutionDataJsonStore`: execution data bundles in blob storage, with the
  bundle types and the read and write errors. `DbStore` stays in `cli`.
- `UrlService`: instance and webhook URLs.
- `CacheService`: application cache access.
- `RedisClientService`: shared Redis connections and support code.
- `PostHogClient`: product analytics events and feature flags from PostHog.
- `Publisher` and `Subscriber`: the scaling-mode pubsub channels. The command
  payload types (`PubSubCommandMap`) live in `@n8n/decorators`, next to
  `@OnPubSubEvent`.
- `ProjectScopeService`: project-level scope checks. A module calls
  `hasScopes(user, projectId, scopes)`, not `userHasScopes` from `cli`.
  `userHasScopes` stays in `cli` for the route decorators and for checks on
  shared credentials and workflows.
- `McpObservability` and `InternalMetrics`: spans and metrics about MCP requests
  for n8n engineers. Import them from `@n8n/backend-services/observability`. The
  `mcp-servers` module uses them, and the `mcp` module in `cli` is next.

The next PRs move `ProtectedResourceRegistry`, `RoleService` and the finder
services here, one area at a time.

### Register event payloads

`EventMap` is an open interface. Each event owner augments it with its payload
types. This keeps domain dependencies out of the shared event bus.

```typescript
import type {} from '@n8n/backend-services';

declare module '@n8n/backend-services' {
	interface EventMap {
		'example-completed': { id: string };
	}
}
```

Include the augmentation file in the owner's TypeScript project. If another
package uses these events, include the augmentation in the owner's exported
types. The CLI registers its existing maps in `src/events/event-map.ts`.
Augmentation needs no runtime registration. All consumers import `EventService`
from `@n8n/backend-services` and use the same DI token.

## Compatibility with cli

The package config mirrors `packages/cli`, so a file moved from `cli` compiles,
lints and tests here without edits:

| Concern | Setup | Mirrors |
| --- | --- | --- |
| TypeScript | `common.go` + `backend.go`, `lib` es2023, `strictFunctionTypes`, `strictPropertyInitialization` and `useUnknownInCatchVariables` off | `packages/cli/tsconfig.json` |
| Lint | `oxlint --type-aware`. `eslint.config.mjs` is the policy twin that code-health reads | `packages/cli/oxlint.config.mts`, `eslint.config.mjs` |
| Tests | Vitest with the decorators config, one fork per file, the same `N8N_USER_FOLDER` and `N8N_ENCRYPTION_KEY` setup | `packages/cli/vitest.config.base.ts`, `test/setup-test-folder.ts` |

Two things do not carry over on purpose:

- There is no `@/` path alias. `cli` tests load this package from `dist/`
  and other consumers inline it from `src/`. `tsc` does not rewrite an alias
  in `dist/`, so it resolves in neither. Use relative imports inside the
  package.
- `cli` turns a set of rules down to `warn` for its whole tree. This package
  keeps the shared backend layer as is. Fix such findings when you move a file.

## Rules for adding code

- The code must not import from `n8n` (`cli`). If it needs a `cli` seam,
  define a narrow DI port here and bind it in `cli` at bootstrap.
- At least two backend modules must use the code. A service that one module
  uses belongs to that module.
- Keep the file layout of `cli` (`errors/`, `services/`). A move with `git mv`
  keeps the history readable.
- Add shared exports to `src/index.ts`. Use `@n8n/backend-services/auth` for
  auth registries and provider proxies. This entry point does not load the
  cache, Redis, or database-backed services. Use
  `@n8n/backend-services/observability` for internal spans and metrics, for the
  same reason. Keep internal file paths private.
- Keep `oxlint.config.mts` and `eslint.config.mjs` in step. A ratchet
  allowlist for a moved TypeORM leak goes into both.
