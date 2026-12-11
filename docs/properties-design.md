# Custom properties: technical design

Status: draft for review. This document is the engineering addendum to the product RFC (option E). The product document owns scope and UI behaviour.

**Terms:** a **resource** is a workflow or an Agent. A **definition** is a property record. An **option** is a select choice. A **value** is an assigned entry. **Promotion** moves work through source control or `.n8np` packages. A **natural key** is a definition `key`, an option label, or a user email.

## 1. Architecture and module placement

Open decision 2 recommends **Option B** with the `@n8n/db` split.

[![Where it sits](properties-design/where-it-sits.svg)](properties-design/where-it-sits.excalidraw)

Under both options, `@n8n/db` holds entities, migrations and `buildPropertyValueSubquery()`, shared with `WorkflowRepository` and `AgentRepository`.

- **Option B — workspace module (recommended):** `packages/modules/asset-properties/{backend,frontend}` (like `data-table`; imports zero code from `packages/cli`). It follows the module guide and keeps backend and frontend together. It adds one package build and one access adapter. Lazy-import after `moduleRegistry.isActive(...)` so `cli` loads it only when active.
- **Option A — `cli` module:** `packages/cli/src/modules/asset-properties` plus `editor-ui`; zero package setup, against the module guide, with a later extraction cost.

Under Option B, `cli` imports and calls the module directly (workflows, Agents, source control, `.n8np` packages, public API, permissions, telemetry, `OwnershipTransferHandlerRegistry`), like `data-table`. Two exceptions apply:

- **Access adapter (`module → cli`):** inline option creation checks `workflow:update` or `agent:update` with share roles. Only `userHasScopes` (`check-access.ts:54`) checks share roles. The module declares an interface; `cli` supplies the implementation in `modules.manifest.ts`.
- **Frontend shell imports:** module descriptors mount admin settings; `editor-ui` imports picker and filter components directly from the module.

**Transactions:** `WorkflowService.update` (`workflow.service.ts:616-626`) and Agent config updates run outside a transaction. Both callers wrap resource and property writes in `txRunner.run`.

## 2. Data model and queries

Internal symbols use `assetProperty` (separate from `INodeProperties`); external routes and payloads use `properties`. Every repository composes a file-private `BaseRepository` per `AGENTS.md`.

```mermaid
erDiagram
  property_definition ||--o{ property_option : has
  property_definition ||--o{ property_value : has
  property_definition {
    string id PK
    string key UK
    string label
    string type
    boolean required
    string appliesTo
    datetime archivedAt
    datetime createdAt
    datetime updatedAt
  }
  property_option {
    string id PK
    string definitionId FK
    string label
    string labelKey "lowercase, unique"
    int position
    datetime archivedAt
  }
  property_value {
    string id PK
    string definitionId FK
    string resourceType
    string resourceId
    string value "optionId or userId"
  }
```

- **Single `value` column:** `property_value.value` is one `varchar` column. The definition `type` states whether `value` holds an option id (renames update one option row) or a user id. Number and date types after v1 need a typed column because range operators on strings compare text.
- **Keys and cardinality:** `property_definition.key` is lowercase, unique and immutable; an archived key blocks reuse until unarchived. `property_option.labelKey` enforces concurrent case-insensitive uniqueness. One row holds one value; v1 enforces single-member `user` in the service so multi-user needs zero migration.
- **Deletes and orphans:** `definitionId` keeps `ON DELETE RESTRICT`; `value` has no FK. Options archive safely (if open decision 3 picks hard delete, the service clears values first). Without `userId ON DELETE CASCADE`, `deleteAllForUser` clears or moves values on member deletion, and the existing resource orphan sweep also clears values whose user is missing after CLI resets (`reset.ts:38`, `ldap/reset.ts:126`). Reads join live resources and `user` and skip missing rows until the sweep runs.
- **Single-value replace:** Postgres locks the resource row (`SELECT ... FOR UPDATE`), deletes the old row and inserts the new row in one transaction to prevent `READ COMMITTED` duplicates. SQLite serialises writes and needs zero row lock (`lease.repository.ts:161`).

**Indexes:** `(definitionId, value, resourceType, resourceId)` (filter), `(resourceType, resourceId)` (resource load), unique `(definitionId, resourceType, resourceId, value)` (multi-select), unique `(definitionId, labelKey)` on `property_option`.

### Read, write and list filter

[![Read and write paths](properties-design/read-write-paths.svg)](properties-design/read-write-paths.excalidraw)

List filters run `IN (subquery)` on `property_value` via `buildPropertyValueSubquery()`, combined with `AND` across keys. Multi-select `all` adds `GROUP BY pv.resourceId HAVING COUNT(DISTINCT pv.value) = :valueCount`.

```sql
workflow.id IN (
  SELECT pv.resourceId FROM property_value pv
  WHERE pv.resourceType = 'workflow' AND pv.definitionId = :definitionId AND pv.value IN (:...values)
)
```

`WorkflowRepository.applyFilters` covers workflow lists and public API; `agent.repository.ts` covers Agent lists. Folders hold zero values, ignore `properties`, and hide while a property filter is active.

## 3. Type registry

One registry drives validation, filter operators and autocomplete; frontend imports metadata from `@n8n/api-types`.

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
|`single-select`|`optionId`|no|Active id or label|`in`|Definition options|
|`multi-select`|`optionId`|yes|Unique active ids/labels|`in`, `all`|Definition options|
|`user`|`userId`|no (v1)|Active member|`eq`, `in`|`GET /rest/users`|

`owner` is a standard `user` property (`?properties[owner]=<userId>`). Usage counts include only readable resources. After v1, free text reuses `value` (length cap and access-scoped distinct values); number and date add a typed column, index, registry entry and picker.

## 4. API, option creation and permissions

`/rest/properties` and `/api/v1/properties` share routes; API key scopes apply to `/api/v1` only. Register scopes in `@n8n/permissions` and public API permission maps.

|Route or action|Scope|Admin|Member|API key (admin/member)|
|---|---|---|---|---|
|`GET /properties`|`property:read`|yes|yes|yes/yes|
|`POST /properties`|`property:create`|yes|no|yes/no|
|`PATCH /properties/:id` (edit, unarchive)|`property:update`|yes|no|yes/no|
|`DELETE /properties/:id` (archive)|`property:delete`|yes|no|yes/no|
|Write values / create option|`workflow:update` or `agent:update`|resource|resource|resource|

- **Payloads:** `GET` adds `properties` (`key` → `{ type, value }`: `{ id, label }` or `{ id, name, email }`). `PATCH` takes a partial map (`null` clears; select accepts option id or `{ "label": "..." }`). Public `PUT /workflows/:workflowId` preserves properties when omitted and applies the partial map when present. List filters (`?properties[department]=finance`) accept option id or case-insensitive label.
- **Versions and telemetry:** `WorkflowService.update` bumps `versionId` only when `nodes`, `connections`, `nodeGroups` or versioned settings change (`workflow.service.ts:750-773`). A properties-only `PATCH` keeps `versionId`, updates `updatedAt`, and stays outside the optimistic-lock checksum (`workflow-checksum.ts:29-40`), so zero separate route is needed. Still to verify: whether the frontend sends `expectedChecksum` on a properties-only save. Publish and rollback leave values unchanged. Emit new `@n8n/telemetry` events.
- **Validation (HTTP 400):** reject unknown, archived or wrong-`appliesTo` keys; unknown or archived option ids; non-member or multi-member user values; or empty required properties when `properties` is present. Requests omitting `properties` pass; empty required properties appear as "missing required".
- **Option creation (`PropertyOptionService.findOrCreate`):** handles inline creation from `PATCH`, public `PUT`, source control pull and package import (admins also edit via `PATCH /properties/:id`).
  1. **Authority:** resource writes check `workflow:update` or `agent:update`; imports check `sourceControl:pull`, `workflow:import`, or `agent:import` (options precede resources). A future option-create permission changes only this check.
  2. **Insert:** `.orIgnore()`, then query by `labelKey`. Throw on zero rows because SQLite `INSERT OR IGNORE` also ignores `NOT NULL` and `CHECK` failures.
  3. **Archived match:** keep archived. Resource writes return HTTP 400 with an unarchive hint; imports drop those values and report them.

## 5. Environment promotion

Values travel inside resource files (users as emails). Source control tracks definitions and options in `properties.json` (`SourceControlledFile` type `'properties'`); `.n8np` packages add property requirements, exporter, extractor and importer under `n8n-packages/`.

**Rules (both options):**
1. Apply definitions and options before resource files.
2. Source control pull archives local-only definitions (`archivedAt`) and keeps rows.
3. Imports only add options so target options stay active.
4. An unmatched email clears the user value and adds a report entry; the import finishes, even for required properties.
5. Source control pull overwrites local values.
6. Missing definitions need `property:create`. Source control pull holds it (`sourceControl:pull` is owner/admin only, `global-scopes.ee.ts:78`). Package import runs as caller: recommend member imports drop values for missing definitions and report them, while options still create under the import scope (section 4).

### Identity across instances (open decision 1)

Recommended: **Option B (natural keys)**.

[![Promotion: ids travel or natural keys](properties-design/promotion-identity.svg)](properties-design/promotion-identity.excalidraw)

- **Option B — natural keys (recommended):** match definitions by `key`, options by case-insensitive label and users by email; ids stay local. Files store `{ "department": ["Finance"], "owner": ["ada@acme.com"] }`. On a **type clash** (same `key`, different type), drop those values and report them; target keeps label and required flag. On an **archived match**, apply section 4.
- **Option A — ids travel:** mirror tag importer (`skip`, `fail`, `rename` policies); files store UUIDs.

|Dimension|Option A: ids travel|Option B: natural keys|
|---|---|---|
|Shared options|Ids diverge; shared labels clash and re-key values|Same label matches|
|Shared key|Clashes once, then re-keys|Matches, or type-clash rule|
|Option rename|Reaches target|New option; old stays|
|Conflict rules|Three policies (defs + options)|Type clash + archived match|
|Git diff & key|UUIDs; definition id|Keys and labels; definition key|

Inline option creation makes ids diverge by design, so Option A causes clashes and value rewrites on every shared label; Option B keeps diffs readable while renames stay rare.

## 6. Relationship to tags

Tags stay in `tag_entity`, `workflows_tags` and `agents_tags` (`#43324`) in v1. v1 copies zero tag rows and leaves tag endpoints, filters and telemetry unchanged.

**Departures from tags:**
- Imports create options under the import scope (section 4), whereas tags need `tag:create` (`tag-importer.ts:77`).
- Property counts are access-scoped; tag counts are instance-wide.
- Members hold zero `property:create/update/delete` scopes, unlike `tag:create`.

## 7. Open decisions

The product lead decides each item:

1. **Identity across instances:** recommend Option B (natural keys).
2. **Module location:** recommend Option B (workspace module) with `@n8n/db` split.
3. **Proposed simplifications (deferred until confirmed):**
   - Omit option-list lock in v1 (covered later by option-create permission).
   - Keep Tags outside the properties API (avoids a second write path).
   - One value table per resource with `ON DELETE CASCADE` to drop the resource orphan sweep (user sweep still covers CLI resets).
   - Hard-delete definitions and options instead of archive (simpler; matches tags; service clears values first; archive stands until confirmed).
   - Drop `appliesTo` so every definition applies to workflows and Agents.
   - Member deletion: move user values to a personal transfer project owner via `deleteAllForUser` (`ownership-transfer.service.ts:131`, `users.controller.ts:197`); clear on team project transfer (CLI resets still rely on the orphan sweep).
4. **Tag-family conversion** (`tier:1` tags): out of v1; public-API script can run it.
5. **Tag filters and property limit:** keep name-based tag filters in public API and the 50-property limit.
6. **MCP and Instance AI tag case behaviour:** address separately with `PATCH` partial map and case-insensitive match.
