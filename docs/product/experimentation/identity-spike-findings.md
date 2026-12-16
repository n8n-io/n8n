# Unified analytics identity: n8n core spike (GROP-173)

This spike tests the n8n core part of step 4 of the Notion design
"Unifying identity in n8n's product analytics". It does not cover the
dashboard, hooks-api or instance-controller work.

## Second iteration (read this first)

The second iteration changes the first one as follows. The sections after this
one describe the first iteration, so some names in them are out of date.

- The column is now `analyticsUserId`. The migration is
  `1797446180803-AddAnalyticsUserIdToUserTable.ts`. Postgres stores a `uuid`,
  SQLite a `VARCHAR(36)`. A partial UNIQUE index covers the set values.
- The resolver is `AnalyticsUserIdService` in
  `packages/cli/src/services/analytics-user-id.service.ts`.
- Login, `GET /rest/login`, owner setup and invite accept call the resolver
  before they build the public user. `PublicUser.analyticsUserId` carries the
  id on these responses only.
- The time and the source of the last dashboard check are in
  `user.settings.analyticsUserIdCheck`. An id that the dashboard decided gets no
  new check. A minted id gets a new check once a day.
- A dashboard id that replaces a minted id sends `analytics_id_replaced` with
  `previous_distinct_id` to the new project.
- With telemetry off, the resolver mints nothing and asks nothing.
- `N8N_DIAGNOSTICS_POSTHOG_PROJECT_MODE` (`legacy`, `dual`, `new`) replaces
  `N8N_DIAGNOSTICS_POSTHOG_FLAG_SOURCE`. In `new` the legacy project gets no
  events and decides only the flags on the legacy list and the instance flags.
- The `n8n-system` distinct id is gone. The analytics user id of the owner
  writes the `instance` group of the new project, with `n8n_deployment_type`,
  `version_cli`, `instance_created_at` and `license_plan_name`.
- The editor starts a second, named posthog-js instance for the new project in
  `dual` and `new`. It does not load flags in `dual`.

Known gaps:

- On cloud, events that happen before the first current-user resolve of a
  person (for example `User signed up` on invite accept) have no id, so they
  do not reach the new project.
- A `save()` of a stale `Person` entity can write `null` over a stored id.
- Instance flags stay on the legacy project in every mode.

## What the spike builds

| Piece | File |
| --- | --- |
| Nullable UNIQUE column `analyticsDistinctId` on the `user` table | `packages/@n8n/db/src/migrations/common/1795100000000-AddAnalyticsDistinctIdToUserTable.ts` |
| Column on `Person` only, because service accounts have no analytics id | `packages/@n8n/db/src/entities/person.ts` |
| Write-once and replace methods | `packages/@n8n/db/src/repositories/person.repository.ts` |
| Hook point `analytics.resolveDistinctId` | `packages/cli/src/external-hooks.ts` |
| The resolver | `packages/cli/src/services/analytics-distinct-id.service.ts` |
| Resolver unit tests | `packages/cli/src/services/__tests__/analytics-distinct-id.service.test.ts` |

## Not built

- Calls to the resolver from login, `GET /rest/login`, owner setup and invite accept.
- `PublicUser` carrying the id.
- `PostHogClient` changes: resolver ids, `instance` group, `n8n-system`, email removal.
- Editor changes in `posthog.store.ts`.
- Persisted time of the last dashboard check. The spike keeps it in memory.

## Dual-project spike

The cutover runs the legacy project and the new project side by side. The
legacy project decides flag values at first. One config value then moves the
decision to the new project. A list names the flags that stay on legacy.

| Piece | Where |
| --- | --- |
| New project token and host, flag source, legacy flag list | `packages/@n8n/config/src/configs/diagnostics.config.ts` |
| Event mirror to the new project with the new id, the `instance` group and no email | `packages/@n8n/backend-services/src/services/posthog-client.ts` |
| Group write to the new project as `n8n-system` with three keys | same file |
| Flag source per project, with a list of flags that stay on legacy | same file |
| Id provider that `PostHogClient` calls, cached for 10 minutes | `packages/cli/src/services/analytics-distinct-id.service.ts` |
| Startup wiring | `packages/cli/src/commands/base-command.ts` |

### Config values

| Variable | Effect |
| --- | --- |
| `N8N_DIAGNOSTICS_POSTHOG_NEW_API_KEY` | Turns on the mirror to the new project. Unset means one project. |
| `N8N_DIAGNOSTICS_POSTHOG_NEW_API_HOST` | Host of the new project. Unset means the legacy host. |
| `N8N_DIAGNOSTICS_POSTHOG_FLAG_SOURCE` | `legacy` or `new` decides flags. |
| `N8N_DIAGNOSTICS_POSTHOG_LEGACY_FLAG_KEYS` | With source `new`, these flags still come from legacy. |

### Cutover steps this supports

1. Dual-send runs. The source is `legacy`. Long-lived flags are copied to the
   new project.
2. The source becomes `new`. The legacy list holds the experiments that are
   still running. Their users keep their variants, and their results stay in
   the legacy project.
3. A read-out ends an experiment. The team deletes the flag in code and in
   PostHog, and removes the key from the list.
4. The list is empty. The legacy project, the dual-send and the old id code go away.

New experiments exist only in the new project. They need no list entry.

### What this shows

- **Events:** one event produces two sends. Legacy gets `instanceId#userId` and
  the `company` group. The new project gets the UUID and the `instance` group.
- **Wire check:** two local sinks stood in for the projects. Real `posthog-node`
  sent to both. The new project got no email, and only `version_cli` and
  `n8n_deployment_type` in the group write. Legacy kept its old payload.
- **Flag evaluation id differs from event id:** the flag source can be legacy
  while events go to the new project.
- **A flag on the legacy list comes from legacy,** even when the new project has
  a copy.
- **A failing legacy read leaves that flag off.** The other flags still resolve
  from the new project.
- **A bug the tests found:** a request for a few keys shared its cache entry with
  the request for all flags. The cache key now includes the keys.

### Gaps

- **Editor:** `posthog-js` in the browser sends to one project. A flag on the
  legacy list logs its exposure through the editor, so that exposure must keep
  reaching legacy. Dual send in the editor shrinks but does not go away.
- **Shadow comparison:** not built. It would evaluate each copied flag in the new
  project, log differences, and use only the legacy value.
- **Forcing assignments from legacy to new:** open. Fully released flags need no
  forcing. Instance-level flags probably match, because `instanceId` does not
  change. User-level partial rollouts reshuffle once.
- **`identify`:** not mirrored.
- **Group write call site:** `Telemetry` calls `groupIdentify` only when an owner
  id exists. The mirror inherits that gate. The design moves this call to
  `n8n-system` with no owner.
- **Cost:** every mirrored event, and every flag on the legacy list, is billed twice.
- **Dashboard:** it needs the same two-id handling. Not in the spike.
- **Old identity code:** the new release keeps the old id and `company` group
  code until the last experiment on legacy ends. The design deletes it in the same
  release.

## Status of checks

Ran, in this worktree:

- `@n8n/backend-services`: 63 tests pass, including the 55 that existed. Typecheck passes.
- `@n8n/config`: 292 tests pass. Typecheck passes. The defaults test now lists the new values.
- `@n8n/db`: typecheck passes and the migration index regenerates.
- `cli`: the resolver test passes (11 tests). No type errors in the changed files.
- Biome format and oxlint are clean on the changed files.
- Two local sinks received the mirrored events as described above.

Not run:

- The full `cli` typecheck. It reports about 3,500 errors from packages that this
  worktree has not built, for example `nodes-base`. None point at the changed files.
- The migration on a real SQLite or Postgres database.
- Anything against a real PostHog project.
- The Notion design and the `@Env` descriptions need an owner review before this ships.

## Findings

1. **The Notion paths are out of date.** `PostHogClient` is now in
   `packages/@n8n/backend-services/src/services/posthog-client.ts`, not
   `packages/cli/src/posthog/index.ts`. Update the line references in the
   "Old code and docs" table.
2. **`uuid` 11.1.1 already exports `v7`.** The resolver needs no new dependency.
3. **The `user` table has two account kinds.** The column belongs on `Person`.
   A service account has no human to track. The design says "n8n user column"
   and does not mention this.
4. **SQLite cannot add a UNIQUE column.** The migration adds the column and a
   unique index in two statements. Both databases accept this.
5. **The unique index is the only race guard.** `UPDATE ... WHERE analyticsDistinctId IS NULL`
   plus a re-read gives one winner across main, worker and webhook processes.
6. **Cloud "replace" can hit the UNIQUE constraint.** Two n8n users on one
   instance can map to one dashboard id. The repository returns `'taken'`.
   The resolver keeps the stored id and logs a warning.
7. **`PostHogClient` sends `groups` only when `properties.instance_id` is a
   string.** After the change, every call needs the `instance` group from
   `InstanceSettings`, not from the properties.
8. **`PostHogClient.track` drops events whose id equals the instance id.**
   The design moves this guard to the PostHog id. Callers that pass no
   `user_id` still lose the event.

## Open points for the design owners

- The 24-hour check time in `user.settings` needs a write on a hot path.
  The spike used memory. Decide if one extra check after each restart is acceptable.
  Fleet scale: a restart wave makes every active user ask the dashboard once.
- The resolver is `async` and `PostHogClient.track` is `void`. The design
  already says the PostHog send is an unawaited promise. Confirm that a lost
  event on shutdown is acceptable. `stop()` flushes only what is queued.
- Telemetry off (`N8N_DIAGNOSTICS_ENABLED=false`) must never call `resolve`.
  The call sites must check this. The resolver does not.
