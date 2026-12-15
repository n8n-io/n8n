<callout icon="📁" color="gray_bg">
Source of truth: `docs/properties-design.md` on branch `ship/custom-fields-lead-72802cd8`. The diagrams and an HTML version are in `docs/properties-design/`.
</callout>

## Part 1: Important aspects

Status: draft for review. This addendum accompanies the product RFC (option E), which owns scope and UI behaviour.

**Terms:** a **resource** is a workflow or an Agent. A **definition** is a property record, an **option** is a select choice, and a **value** is an entry. **Promotion** uses `.n8np` packages. A **natural key** is a key, label, or email.

### Module placement (open decision 2)

<callout icon="🖼️" color="gray_bg">
**Diagram: Where it sits.** See `docs/properties-design/where-it-sits.svg` (`.excalidraw` source) in the repo.
</callout>

- **Option B — workspace module (recommended):** `packages/modules/custom-properties/{backend,frontend}` follows the module guide like `data-table`, imports zero `packages/cli` code, and adds one build.
- **Option A — `cli` module:** `packages/cli/src/modules/custom-properties` and `editor-ui` need zero setup, break the module guide, and add extraction cost.

### Data model

```mermaid
erDiagram
  property_definition ||--o{ property_option : has
  property_definition ||--o{ workflow_property_value : has
  property_definition ||--o{ agent_property_value : has
  property_option ||--o{ workflow_property_value : fills
  property_option ||--o{ agent_property_value : fills
  property_definition {
    string id PK
    string key UK
    string label
    string type
    boolean required
    string appliesTo
    datetime createdAt
    datetime updatedAt
  }
  property_option {
    string id PK
    string definitionId FK
    string label
    string labelKey
    int position
  }
  workflow_property_value {
    string id PK
    string definitionId FK
    string workflowId FK
    string optionId FK
    string userId FK
  }
  agent_property_value {
    string id PK
    string definitionId FK
    string agentId FK
    string optionId FK
    string userId FK
  }
```

- **Storage:** workflows and Agents each have a value table with one typed column for each value kind: `optionId` and `userId`. The definition `type` selects the column, and a check constraint permits exactly one filled column in each row. Each typed column has a real foreign key. An option rename updates one row.
- **Keys:** `property_definition.key` is lowercase, unique and immutable. A deleted key is free for reuse. `property_option.labelKey` enforces case-insensitive uniqueness.
- **Cardinality:** each row holds one value. v1 limits `user` to one member in the service, so multi-user needs zero migration.
- **Deletes:** each foreign key uses `ON DELETE CASCADE`. A definition delete removes its options and its values. An option delete removes its values. Each user deletion clears the values of that user (open decision 3e).
- **Single-value replace:** no index limits single-value rows. The service deletes the old row and inserts the new row in one transaction. Part 2 gives the lock.
- **Folders:** folders hold zero values, and the UI hides them during a property filter.

### API and permissions

`/rest/properties` and `/api/v1/properties` share routes. API key scopes apply to `/api/v1` only.

|Route or action|Scope|Owner, admin|Member|API key (admin, member)|
|---|---|---|---|---|
|`GET /properties`|`property:read`|yes|yes|yes, yes|
|`POST /properties`|`property:create`|yes|no|yes, no|
|`PATCH /properties/:id` (edit)|`property:update`|yes|no|yes, no|
|`DELETE /properties/:id` (hard delete)|`property:delete`|yes|no|yes, no|
|`DELETE /properties/:id/options/:optionId` (hard delete)|`property:delete`|yes|no|yes, no|
|Write values or create option|`workflow:update` or `agent:update`|resource|resource|resource|

- **Option creation:** one service method creates each inline option, so a future option-create permission gets one place. Admins edit options through `PATCH /properties/:id`, and an omitted option stays. An option delete has its own route.
- **Hard delete:** a delete of a definition or an option is permanent, and no restore exists. Any user with `workflow:update` or `agent:update` can create a deleted option again with the same label. A deleted option can leave a required property empty, and the resource then shows "missing required".
- **Validation:** a write to an unknown key, or to a key with the wrong `appliesTo`, returns HTTP 400. Part 2 has the list.
- **Required rule:** the API rejects empty required properties when a request includes `properties` (open decision 7). Requests without `properties` skip required checks. Resources with empty required properties show "missing required".
- **Versions:** values sit outside workflow versions. A properties-only write keeps `versionId` and stays outside the optimistic-lock checksum, and publish and rollback leave values intact.

### Package import

Packages carry workflows and Agents, with the values inside each file. Definitions and options travel as package requirements. User values travel as emails; their export is opt-in and off by default.

**Import rules (both identity options):**
1. Apply definitions and options before resources, for applied (non-skipped) resources only.
2. Imports only add options and never delete a target option. Thus an import can create a deleted definition or option again. Rule 3 applies to the definition. The values of other resources stay deleted.
3. Missing definitions need `property:create`. A member import drops values for missing definitions and lists them.
4. When an email matches zero users, the import drops that user value and lists it. A dropped value never clears a target value. When the import drops every value of a key, that key stays intact (open decision 8). Every import skips required checks and finishes.
5. An update of an existing resource replaces each key present in `properties`. Omitted keys stay intact. A replace for each key keeps the values of a target-only definition.

### Identity across instances (open decision 1)

<callout icon="🖼️" color="gray_bg">
**Diagram: Promotion: ids travel or natural keys.** See `docs/properties-design/promotion-identity.svg` (`.excalidraw` source) in the repo.
</callout>

- **Option B — natural keys (recommended):** match definitions by `key`, options by case-insensitive label and users by email; ids stay local. On a type clash (same `key`, different type), the import drops and lists those values, and the target keeps its label and required flag.
- **Option A — ids travel:** copy the tag importer (`skip`, `fail`, `rename`).

|Dimension|Option A: ids travel|Option B: natural keys|
|---|---|---|
|Shared options|Ids diverge; shared labels clash and re-key|Same label matches|
|Shared key|Clashes once, then re-keys|Matches, or type-clash rule|
|Option rename|Reaches target|New option; old stays|
|Conflict rules|Three policies (definitions, options)|Type clash|
|Requirement key|Definition id|Definition key|

Inline option creation makes ids diverge on each instance, so Option A causes clashes and value rewrites on shared labels while renames stay rare.

### Relationship to tags

Tags stay in `tag_entity`, `workflows_tags` and `agents_tags` (`#43324`) in v1, which copies zero tag rows and leaves tag endpoints, filters and telemetry unchanged.

**Departures from tags:**
- Option creation on import needs resource and import scopes only; tag creation needs instance-level `tag:create`.
- Property usage counts include readable resources only; tag counts are instance-wide.
- Members hold zero `property:create`, `property:update` or `property:delete` scopes, unlike `tag:create`.

### Open decisions

The product lead decides each item.

|#|Decision|Position|
|---|---|---|
|1|Identity across instances|Option B (natural keys) is recommended|
|2|Module location|Option B (workspace module) is recommended|
|3|Proposed simplifications|3a, 3b, 3d and 3e are deferred until confirmed|
|3a|Option-list lock|Omit it in v1. A later option-create permission covers it|
|3b|Tags in the properties API|Keep Tags outside it, to avoid a second write path|
|3c|Hard delete|Decided: definitions and options use hard delete. The tables have no archive column|
|3d|`appliesTo`|Drop it, so every definition applies to workflows and Agents|
|3e|User values on user deletion|Move them to a personal transfer owner. Clear them on team transfer|
|4|Tag-family conversion (`tier:1` tags)|Leave out of v1. A public API script can run it|
|5|Tag filters and property limit|Keep name-based tag filters in the public API and the 50-property limit|
|6|MCP and Instance AI tag case behaviour|Address separately with the `PATCH` partial map and case-insensitive match|
|7|Required check on partial `PATCH`|A partial `PATCH` that sets one key fails when another required key is empty. Reject only writes that clear a required key (recommended)|
|8|Dropped value on a matched resource|The import keeps the target value (recommended). The alternative clears it|

## Part 2: Useful for AI implementation

This part is a reference for the coding agent that builds the feature. It gives the location of each piece and the idiom to copy. Part 1 holds each rule. The line numbers matched the code at the time of writing. Confirm each line before you use it, because `master` moves.

### Where the code goes

|Piece|Location|
|---|---|
|Module (Option B)|`packages/modules/custom-properties/backend` and `/frontend`. Guides: `docs/backend/how-to/build-a-backend-module.md`, `packages/@n8n/module-cli/frontend-module-guide.md`|
|Names|Internal symbols use the `customProperty` prefix (for example `CustomPropertyDefinition`), because a bare `properties` name clashes with `INodeProperties`. Routes and payloads use `properties`|
|Migrations|`packages/@n8n/db/src/migrations/` (`common/`, `postgresdb/`, `sqlite/`). Use the `n8n:db-migrations` skill|
|Module load|Add a thunk to `packagedModules` (`packages/cli/src/modules/modules.manifest.ts:8`; `data-table` is at `:9`)|
|Entities, migrations, `buildPropertyValueSubquery()`|`@n8n/db`. `AgentPropertyValue` keeps `agentId` as a plain column, like `AgentTagMapping` (`packages/@n8n/db/src/entities/agent-tag-mapping.ts:6`)|
|Value tables|`workflow_property_value` and `agent_property_value` reference their resource like `workflows_tags` and `agents_tags`. `workflowId` references `workflow_entity(id)`. `agentId` references `agents(id)`. `optionId` references `property_option(id)`. `userId` is a `uuid` column that references `user(id)`, like `project_relation` (`packages/@n8n/db/src/migrations/common/1714133768519-CreateProject.ts:56`, `:66-70`). Each row has a surrogate `id` primary key, because Postgres rejects a nullable column in a primary key. Add the check with `withCheck` (`packages/@n8n/db/src/migrations/dsl/table.ts:91`). The precedent is `packages/@n8n/db/src/migrations/common/1794906454000-CreateLeaseTables.ts:33`|
|Type registry metadata|`@n8n/api-types`; the frontend imports it from there|
|Scopes|`@n8n/permissions` (see Scope registration)|
|Telemetry events|`@n8n/telemetry` (see Telemetry registration)|

### Integration points under Option B

|Touch point|Path|Precedent|
|---|---|---|
|Workflow `GET` and `PATCH`, Agent `GET` and `PUT`|`cli` calls the module|`packages/cli/src/permissions.ee/check-access.ts:168-174` loads `DataTableRepository` from the module package|
|`.n8np` packages|`cli` calls the module|`n8n-packages/entities/data-table/data-table-importer.ts:6-11`|
|Public API|`cli` controller calls the module|`packages/cli/src/public-api/v1/controllers/data-tables.public.controller.ts:61`|
|Telemetry|`cli` imports the event map type of the module|`packages/cli/src/events/maps/relay.event-map.ts:2`|
|User deletion|v1 registers zero handler. Only the transfer of open decision 3e needs a handler. The module then registers it in `OwnershipTransferHandlerRegistry` (`@n8n/backend-services`)|`packages/modules/data-table/backend/src/data-table.module.ts:19-24` registers `transferAll`. `packages/cli/src/modules/agents/register-user-deletion-handler.ts:20-29` registers `deleteAllForUser`|
|Admin settings page|The module descriptor mounts it (`settingsPages`)|`packages/modules/mcp-servers/frontend/src/mcp-servers.module.ts:119`|
|Picker and filter components|`editor-ui` imports the module components|`packages/frontend/editor-ui/src/app/views/WorkflowsView.vue:61` imports `InsightsSummary`|

### Hook points

|Hook|Citation|Note|
|---|---|---|
|Workflow write|`WorkflowService.update` (`packages/cli/src/workflows/workflow.service.ts:616-626`)|Runs outside a transaction today: `:624` calls `savePreparedUpdate` without a transaction context|
|Agent write|`putConfig` (`packages/cli/src/modules/agents/agents-config.controller.ts:91-130`)|Runs outside a transaction today|
|Workflow read|`getWorkflow` (`packages/cli/src/workflows/workflows.controller.ts:165-167`)|Add `properties` to the response|
|Workflow list read|`WorkflowService.getMany` (`workflow.service.ts:326`), from `getAll` (`workflows.controller.ts:120-129`)|The batched value query goes after the rows load. `addUserScopes` at `workflow.service.ts:417-419` is the precedent for a step on the loaded rows|
|Agent read|`get` (`packages/cli/src/modules/agents/agents.controller.ts:140-153`)|`agentResponseMapper.toAgentDto` builds the response (`:153`)|
|Agent list read|`list` (`agents.controller.ts:92-108`) and the cross-project `list` (`packages/cli/src/modules/agents/agents-list.controller.ts:33-43`)|`toAgentListItem` maps each row. The batched value query goes before the map|
|Public workflow write|`PUT /workflows/:workflowId` (`packages/cli/src/public-api/v1/controllers/workflows.public.controller.ts:482`)| |
|Route scope checks|`@ProjectScope('workflow:update')` (`workflows.controller.ts:246`), `@ProjectScope('agent:update')` (`agents-config.controller.ts:92`)|Both run through `userHasScopes` (`packages/cli/src/controller.registry.ts:323`)|
|Workflow list filter|`WorkflowRepository.applyFilters` (`packages/@n8n/db/src/repositories/workflow.repository.ts:1764`)|Covers `getManyQuery` (`:1740`), `getManyQueryWithSharingSubquery` (`:1543`), the two UNION builders (`:982`, `:1346`) and the public API (`workflow-finder.service.ts:498-509`)|
|Agent list filter|`AgentRepository.applyFilters` (`packages/cli/src/modules/agents/repositories/agent.repository.ts:496`)|The tag filter at `:518` is the precedent|
|Folders|`FolderRepository.getManyQuery` (`packages/@n8n/db/src/repositories/folder.repository.ts:153`)|The query ignores `properties`. The folder fetch condition of the UI is at `WorkflowsView.vue:948-951` (see Important aspects, data model, folders)|
|User deletion|`deleteUserOwnedModuleResources` (`packages/cli/src/services/ownership-transfer/ownership-transfer.service.ts:131`). The caller is `packages/cli/src/services/user.service.ts:814`. The route is `deleteUser` (`packages/cli/src/controllers/users.controller.ts:197`)|Calls `deleteAllForUser` of each handler. v1 needs zero handler, because the `userId` foreign key clears the values. The transfer of open decision 3e goes through `deleteAllForUser`|
|CLI resets|`user-management:reset` (`packages/cli/src/commands/user-management/reset.ts:38`), `ldap:reset` (`packages/cli/src/commands/ldap/reset.ts:126`)|Both commands delete user rows, so the `userId` foreign key clears their values (see Important aspects, data model, deletes)|

### Idioms to copy

|Idiom|How|Copy from|
|---|---|---|
|One transaction for the resource write and the property write|Wrap the two writes in `txRunner.run` in `WorkflowService.update` and in the Agent config update|`packages/cli/src/modules/instance-ai/workflow-suggestions/workflow-suggestion-actions.service.ts:174-184`. Line `:174` opens the transaction through `runInTransaction`, which calls `txRunner.run` (`packages/cli/src/modules/instance-ai/after-commit.ts:10-18`). Line `:182` passes `ctx` to `savePreparedUpdate`|
|Insert an option, then find it|Insert with `.orIgnore()`, then query by `labelKey`. Throw on zero rows, because SQLite `INSERT OR IGNORE` ignores `NOT NULL` and `CHECK` failures|`packages/@n8n/db/src/repositories/settings.repository.ts:32-43`|
|Row lock for single-value replace|Postgres: lock the resource row with `setLock('pessimistic_write')` (`SELECT ... FOR UPDATE`). Do not use `skip_locked`, because the write must wait for the lock. SQLite serialises writes with zero lock|Postgres lock that waits: `packages/@n8n/db/src/repositories/settings.repository.ts:67-71` (`pessimistic_write`, Postgres only). SQLite reason: `packages/@n8n/db/src/repositories/lease.repository.ts:161`. Line `:163` of that file has `skip_locked`: leave it out|
|Composed repositories|Each repository composes a file-private `BaseRepository`|`packages/cli/src/modules/inbound-auth-core/database/repositories/trusted-source.repository.ts:16`, `:65-66`|
|Lazy import of the module|Import the module after `moduleRegistry.isActive(...)`|`packages/cli/src/permissions.ee/check-access.ts:169-174`|

`PropertyOptionService.findOrCreate(definitionId, label)` has four callers: workflow `PATCH`, Agent `PUT`, public `PUT` and `.n8np` import. It runs zero scope check, because its callers are authorised. See the Route scope checks row and the Import scopes table.

### Type registry

One registry drives validation, filter operators and autocomplete.

```ts
type PropertyTypeSpec = {
  valueKind: 'optionId' | 'userId';
  multiple: boolean;
  valueSchema: (def: Definition) => z.ZodType;
  filterOperators: Array<'eq' | 'in' | 'all'>;
  autocomplete: 'definitionOptions' | 'memberSearch';
};
```

|Type|Kind|Multi|Validation|Filter ops|Autocomplete|
|---|---|---|---|---|---|
|`single-select`|`optionId`|no|Id or label|`in`|Definition options|
|`multi-select`|`optionId`|yes|Unique ids or labels|`in`, `all`|Definition options|
|`user`|`userId`|no (v1)|Active member|`eq`, `in`|`GET /rest/users`|

- `owner` is a standard `user` property (`?properties[owner]=<userId>`).
- `valueKind` names the value column that a type fills.
- After v1, free text adds a `text` column (length cap, access-scoped values).
- After v1, number and date add a typed column, an index, a registry entry and a picker. They need a typed column because string ranges compare text. Each new typed column also changes the check constraint.

### Indexes

Each value table has a surrogate primary key and four indexes.

|Table|Index|Purpose|
|---|---|---|
|Value tables|Unique `(definitionId, optionId, <resourceId>)`|Filter and duplicates for option values|
|Value tables|Unique `(definitionId, userId, <resourceId>)`|Filter and duplicates for user values|
|Value tables|`(optionId)`|Cascade of an option delete and of a definition delete|
|Value tables|`(<resourceId>)`|Resource load|
|`property_option`|Unique `(definitionId, labelKey)`|Unique labels|

Postgres and SQLite treat `NULL` values as distinct in a unique index. Thus a user row never collides in the option index. The `userId` cascade scans the value table, because `userId` is the second column of its index. Add a `(userId)` index if user deletion becomes slow. A definition delete removes each option. Each option delete runs the `optionId` cascade on both value tables, and the `(optionId)` index serves it.

### Read, write and list filter

<callout icon="🖼️" color="gray_bg">
**Diagram: Read and write paths.** See `docs/properties-design/read-write-paths.svg` (`.excalidraw` source) in the repo.
</callout>

- **List read:** a list page loads resource values with one batched query.
- **List filter:** `WorkflowRepository` and `AgentRepository` call `buildPropertyValueSubquery()`. It takes the value table for an `IN (subquery)`, joined by `AND` across keys. The `valueKind` of the type selects the column.
- **Multi-select `all`:** add `GROUP BY pv.<resourceId> HAVING COUNT(DISTINCT pv.optionId) = :valueCount`.

```sql
workflow.id IN (
  SELECT pv.workflowId FROM workflow_property_value pv
  WHERE pv.definitionId = :definitionId AND pv.optionId IN (:...values)
)
```

### Payload shapes

|Request|Shape|
|---|---|
|Workflow or Agent `GET`|Adds `properties`: `key` to `{ type, value }`. The value is `{ id, label }` or `{ id, name, email }`|
|Workflow `PATCH`, Agent `PUT /:agentId/config`|A partial map. `null` clears a key. A select takes an id or `{ "label": "..." }`|
|Public `PUT /workflows/:workflowId`|Keeps omitted properties and applies present ones|
|List filter|`?properties[department]=finance` takes an id or a case-insensitive label|
|Package file, identity Option B|`{ "department": ["Finance"], "owner": ["ada@acme.com"] }`|
|Package file, identity Option A|UUIDs|
|Package file, cleared key|Export emits `[]`, so a `new-version` import clears the key|
|Package file, omitted key|The key stays intact on the target. Example: `user` keys when `includeUserReferences` is off|

### Validation (HTTP 400)

The API rejects these values. The required rule is in Important aspects, API and permissions.

- An unknown key, or a key with the wrong `appliesTo`.
- An unknown option id.
- An option that an admin deletes during the request. The foreign key rejects the insert, and the repository returns a typed error.
- A user who is a non-member, or more than one member.

### Workflow versions

The rule is in Important aspects, API and permissions. These lines support it.

- `WorkflowService.update` bumps `versionId` only on `nodes`, `connections`, `nodeGroups` or versioned settings (`workflow.service.ts:750-773`).
- A properties-only `PATCH` updates `updatedAt` (`workflow.service.ts:818-819`).
- The checksum fields are in `packages/workflow/src/workflow-checksum.ts:29-40`.

### Import mechanics

All paths are under `packages/cli/src/modules/n8n-packages/`.

|Piece|Files|
|---|---|
|Workflow file with its values|`entities/workflow/` (`workflow.serializer.ts`, `workflow.exporter.ts`, `workflow-importer.ts`)|
|Agent file with its values|`entities/agent/` (`agent.serializer.ts`, `agent.exporter.ts`, `agent-importer.ts`)|
|Definitions and options|New requirements, exporter, extractor and importer. `entities/tag/` shows the four file kinds. `RequirementsExtractor` (`entities/requirements-extractor.ts:3`) takes a `WorkflowEntity` only. `AgentRequirementsExtractor` (`entities/agent/agent-requirements.extractor.ts:17`) is a separate class and does not implement it|
|Report of dropped values|`ImportResult` (`n8n-packages.types.ts:985`), built in `engine/import-result.ts`. Precedent: `ImportTagSummary.skipped` (`n8n-packages.types.ts:975`), filled by `toTagSummary` (`engine/import-result.ts:235-241`). Public shape: `packages/@n8n/api-types/src/dto/packages/import-result.dto.ts`|
|Resource id|Matched resources keep their id (`entities/import-id-policy.ts`)|
|Tags differ from properties|`tagIds` replaces the full set (`entities/workflow/workflow-importer.ts:359-400`)|

`conflictPolicy` (`entities/import-conflict-policy.ts`) governs existing resources:

|Policy|Result|
|---|---|
|`fail`|Blocks the import|
|`skip`|Leaves the resource unchanged|
|`new-version`|Updates the resource (see Important aspects, import rule 5)|

Import scopes:

|Scope|Checked at|
|---|---|
|`workflow:import`, `agent:import`|`engine/import-gates.ts:51-53`|
|`workflow:create`, `workflow:update`|`entities/workflow/workflow-importer.ts:204-213`|
|`agent:create`, `agent:update`|`requiredAgentScopes` (`entities/agent/agent-import.types.ts:81-85`)|
|`property:create` for a missing definition|New check. The tag importer has the two places: the API key (`engine/import-gates.ts:205`) and the user (`entities/tag/tag-importer.ts:77`)|

Copy only the place of the two tag checks. The tag importer blocks the import. Option creation skips this instance-level check (see Important aspects, relationship to tags).

### Scope registration

All paths are under `packages/@n8n/permissions/src/`. The scope table in Part 1 gives the roles.

|File|Place|What goes in|
|---|---|---|
|`constants.ee.ts:5`|`RESOURCES` (`tag` is at `:73`)|`property` with `create`, `read`, `update` and `delete`|
|`constants.ee.ts:138`|`API_KEY_RESOURCES` (`tag` is at `:153`)|The same four operations|
|`roles/scopes/global-scopes.ee.ts:3`|`GLOBAL_OWNER_SCOPES`; the admin list copies it at `:234`|The four `property:*` scopes|
|`roles/scopes/global-scopes.ee.ts:236`|`GLOBAL_MEMBER_SCOPES`|`property:read` only|
|`roles/custom-role-scopes.ee.ts:91`|`GLOBAL_CUSTOM_ROLE_SCOPE_GROUPS`|Add a `property` group next to the `tag` group (`:198`)|
|`public-api-permissions.ee.ts:9`|`OWNER_API_KEY_SCOPES`; the admin list copies it at `:139`|The four `property:*` scopes|
|`public-api-permissions.ee.ts:141`|`MEMBER_API_KEY_SCOPES`|`property:read` only|

### Telemetry registration

Custom properties emit `@n8n/telemetry` events.

1. Define the events in a domain file under `packages/@n8n/telemetry/src/events/`.
2. Add the domain to `packages/@n8n/telemetry/src/telemetry-events.ts`.
3. Import the event map type of the module in `packages/cli/src/events/maps/relay.event-map.ts` (`DataTableEventMap` at `:2` is the precedent).
4. Add a handler in `packages/cli/src/events/relays/telemetry.event-relay.ts` that maps the module event to `TELEMETRY_EVENT`. The precedent is the map entry at `:452` and the handler at `:672-673`.

### Verify before you build

1. **`expectedChecksum`:** verify whether the frontend sends `expectedChecksum` on a properties-only save. Start in `packages/frontend/editor-ui/src/app/composables/useWorkflowSaving.ts`.
2. **`includeUserReferences`:** this export option is planned and absent from the code. Non-test `n8n-packages` code holds zero email references today, so user values are its first user reference.

### Diagram sources

The `.excalidraw` files in `docs/properties-design/` are the diagram sources. Update each `.svg` after any edit.
