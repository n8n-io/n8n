Status: draft for review. Engineering addendum to the product RFC (option E); the product doc owns scope and UI behaviour.

<callout icon="📁" color="gray_bg">
Source of truth: `docs/properties-design.md` on branch `ship/custom-fields-lead-72802cd8`. The diagrams and an HTML version are in `docs/properties-design/`.
</callout>

**Terms:** **resource**: workflow or Agent. **Definition**: property record. **Option**: select choice. **Value**: assigned entry. **Promotion**: `.n8np` package transfer. **Natural key**: definition `key`, option label, or user email.

## 1. Architecture and module placement

Open decision 2 recommends **Option B** (`@n8n/db` split).

<callout icon="🖼️" color="gray_bg">
**Diagram: Where it sits.** See `docs/properties-design/where-it-sits.svg` (`.excalidraw` source) in the repo.
</callout>

`@n8n/db` holds entities, migrations and `buildPropertyValueSubquery()`, shared by `WorkflowRepository` and `AgentRepository` (`packages/cli/src/modules/agents`).

- **Option B — workspace module (recommended):** `packages/modules/asset-properties/{backend,frontend}` (like `data-table`; zero `packages/cli` imports); follows the module guide, keeps backend/frontend together, adds one build. Lazy-import after `moduleRegistry.isActive(...)`.
- **Option A — `cli` module:** `packages/cli/src/modules/asset-properties` plus `editor-ui`; zero setup, against the module guide, later extraction cost.

Under Option B, `cli` calls the module directly (workflows, Agents, `.n8np` packages, public API, permissions, telemetry, `OwnershipTransferHandlerRegistry`). Exception: descriptors mount settings; `editor-ui` imports picker/filter components.

**Transactions:** `WorkflowService.update` (`workflow.service.ts:616-626`) and Agent config updates (`agents-config.controller.ts:91-130`) run outside a transaction; both wrap resource and property writes in `txRunner.run`.

## 2. Data model and queries

Internal symbols use `assetProperty` (separate from `INodeProperties`); routes and payloads use `properties`. Repositories compose a file-private `BaseRepository` per `AGENTS.md`.

```mermaid
erDiagram
  property_definition ||--o{ property_option : has
  property_definition ||--o{ workflow_property_value : has
  property_definition ||--o{ agent_property_value : has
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
    string labelKey
    int position
    datetime archivedAt
  }
  workflow_property_value {
    string definitionId PK,FK
    string workflowId PK,FK
    string value PK
  }
  agent_property_value {
    string definitionId PK,FK
    string agentId PK,FK
    string value PK
  }
```

- **Tables and `value` column:** `workflow_property_value` and `agent_property_value` mirror `workflows_tags` and `agents_tags`. One `varchar` `value` column holds an option id (renames update one row) or user id, by `type`. Number/date types after v1 need a typed column because strings compare text.
- **Keys and cardinality:** `property_definition.key` is lowercase, unique and immutable; archived keys block reuse until unarchived. `property_option.labelKey` enforces concurrent case-insensitive uniqueness. One row holds one value; v1 limits `user` to one member in the service so multi-user needs zero migration.
- **Deletes:** `definitionId` uses `ON DELETE RESTRICT`. `workflowId` and `agentId` FK `workflow_entity(id)` and `agents(id)` with `ON DELETE CASCADE` (`AgentPropertyValue` keeps `agentId` plain in `@n8n/db`, like `AgentTagMapping`). `value` has no FK. Options archive safely (hard delete, open decision 3, clears values first). `deleteAllForUser` clears or moves values on member deletion. Reads join `user`, so missing users drop out and `user-management:reset` (`reset.ts:38`) / `ldap:reset` (`ldap/reset.ts:126`) rows stay invisible.
- **Single-value replace:** Postgres locks the resource row (`SELECT ... FOR UPDATE`), deletes and inserts in one transaction (`READ COMMITTED` safe). SQLite serialises writes with zero lock (`lease.repository.ts:161`).

**Indexes (two per value table):**

|Table|Index|Purpose|
|---|---|---|
|Value tables|Composite PK `(definitionId, value, <resourceId>)`|Filter + duplicate rule|
|Value tables|`(<resourceId>)`|Load resource values|
|`property_option`|Unique `(definitionId, labelKey)`|Unique option labels|

### Read, write and list filter

<callout icon="🖼️" color="gray_bg">
**Diagram: Read and write paths.** See `docs/properties-design/read-write-paths.svg` (`.excalidraw` source) in the repo.
</callout>

**List read:** list pages load resource values in one batched query per page.

**List filter:** `buildPropertyValueSubquery()` takes the value table for `IN (subquery)`, combined with `AND` across keys. Multi-select `all` adds `GROUP BY pv.<resourceId> HAVING COUNT(DISTINCT pv.value) = :valueCount`.

```sql
workflow.id IN (
  SELECT pv.workflowId FROM workflow_property_value pv
  WHERE pv.definitionId = :definitionId AND pv.value IN (:...values)
)
```

`WorkflowRepository.applyFilters` covers workflow lists and public API; `agent.repository.ts` covers Agents. Folders hold zero values, ignore `properties`, and hide during filters.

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

`owner` is a standard `user` property (`?properties[owner]=<userId>`). Usage counts cover readable resources only. After v1, free text reuses `value` (length cap, access-scoped values); number/date add a typed column, index, registry entry and picker.

## 4. API, option creation and permissions

`/rest/properties` and `/api/v1/properties` share routes; API key scopes apply to `/api/v1` only. Register scopes in `@n8n/permissions` and public API maps.

|Route or action|Scope|Admin|Member|API key (admin/member)|
|---|---|---|---|---|
|`GET /properties`|`property:read`|yes|yes|yes/yes|
|`POST /properties`|`property:create`|yes|no|yes/no|
|`PATCH /properties/:id` (edit, unarchive)|`property:update`|yes|no|yes/no|
|`DELETE /properties/:id` (archive)|`property:delete`|yes|no|yes/no|
|Write values / create option|`workflow:update` or `agent:update`|resource|resource|resource|

- **Payloads:** `GET` adds `properties` (`key` → `{ type, value }`: `{ id, label }` or `{ id, name, email }`). `PATCH` takes a partial map (`null` clears; select takes option id or `{ "label": "..." }`). Public `PUT /workflows/:workflowId` keeps omitted properties and applies present ones. Filters (`?properties[department]=finance`) take id or case-insensitive label.
- **Versions and telemetry:** `WorkflowService.update` bumps `versionId` only on `nodes`, `connections`, `nodeGroups` or versioned settings (`workflow.service.ts:750-773`). Properties-only `PATCH` keeps `versionId`, updates `updatedAt`, and stays outside checksum (`workflow-checksum.ts:29-40`); zero separate route needed. Verify frontend `expectedChecksum` on properties-only saves. Publish/rollback keep values intact. Emit `@n8n/telemetry` events.
- **Validation (HTTP 400):** reject unknown, archived or wrong-`appliesTo` keys, unknown/archived option ids, and non-member or multi-member users. Also reject empty required properties when `properties` is present (open decision 7). Requests without `properties` pass; empty required ones show "missing required".
- **Option creation (`PropertyOptionService.findOrCreate(definitionId, label)`):** inline creation entry point for `PATCH`, public `PUT` and `.n8np` import (admins edit via `PATCH /properties/:id`).
  1. **Authorisation:** zero scope check; callers are authorised. Routes enforce `@ProjectScope('workflow:update')` (`workflows.controller.ts:246`) and `@ProjectScope('agent:update')` (`agents-config.controller.ts:92`) via `userHasScopes` (`controller.registry.ts:323`); imports pass import checks. One entry point gives a future option-create permission one place.
  2. **Insert:** `.orIgnore()`, then query by `labelKey`. Throw on zero rows because SQLite `INSERT OR IGNORE` ignores `NOT NULL` and `CHECK` failures.
  3. **Archived match:** keep archived. Writes return HTTP 400 with unarchive hint; imports drop those values and list them.

## 5. Environment promotion

Packages carry workflows (`entities/workflow`) and Agents (`entities/agent`), values inside each file. Definitions and options travel via requirements, exporter, extractor and importer under `n8n-packages/`.

Non-test `n8n-packages` code has zero email references, so user values are its first user reference. User values travel as emails; export is opt-in and off by default under planned `includeUserReferences`.

**Import rules (both identity options):**
1. Apply definitions and options before resources.
2. Imports only add options, so target options stay active.
3. Missing definitions need `property:create`; member imports drop and list those values, while options create under import checks.
4. Unmatched emails clear and list the user value; import finishes, even for required properties.
5. Matched resources keep their id (`import-id-policy.ts`). `conflictPolicy` (`import-conflict-policy.ts`) governs existing resources: `fail` blocks, `skip` leaves unchanged, `new-version` (default) updates and replaces included properties. Omitted `properties`, or user values with `includeUserReferences` off, stay intact.

### Identity across instances (open decision 1)

Recommended: **Option B (natural keys)**.

<callout icon="🖼️" color="gray_bg">
**Diagram: Promotion: ids travel or natural keys.** See `docs/properties-design/promotion-identity.svg` (`.excalidraw` source) in the repo.
</callout>

- **Option B — natural keys (recommended):** match definitions by `key`, options by case-insensitive label, users by email; ids stay local. Files store `{ "department": ["Finance"], "owner": ["ada@acme.com"] }`. On type clash (same `key`, different type), drop and list values; target keeps label and required flag. On archived match, apply section 4.
- **Option A — ids travel:** mirror tag importer (`skip`, `fail`, `rename`); files store UUIDs.

|Dimension|Option A: ids travel|Option B: natural keys|
|---|---|---|
|Shared options|Ids diverge; shared labels clash and re-key|Same label matches|
|Shared key|Clashes once, then re-keys|Matches, or type-clash rule|
|Option rename|Reaches target|New option; old stays|
|Conflict rules|Three policies (defs + options)|Type clash + archived match|
|Requirement key|Definition id|Definition key|

Inline option creation makes ids diverge per instance, so Option A clashes and rewrites values on shared labels while renames stay rare.

## 6. Relationship to tags

Tags stay in `tag_entity`, `workflows_tags` and `agents_tags` (`#43324`) in v1. v1 copies zero tag rows and leaves tag endpoints, filters and telemetry unchanged.

**Departures from tag behaviour:**
- Option creation on import needs no instance-level scope like `tag:create` (`tag-importer.ts:77`).
- Property counts are access-scoped; tag counts are instance-wide.
- Members hold zero `property:create/update/delete` scopes, unlike `tag:create`.

## 7. Open decisions

Product lead decides each item:

1. **Identity across instances:** Option B (natural keys).
2. **Module location:** Option B (workspace module) with `@n8n/db` split.
3. **Proposed simplifications (deferred until confirmed):**
   - Omit option-list lock in v1 (covered later by option-create permission).
   - Keep Tags outside properties API (avoids a second write path).
   - Hard-delete definitions and options instead of archive (simpler; matches tags; clears values first; archive stands until confirmed).
   - Drop `appliesTo` so every definition applies to workflows and Agents.
   - Member deletion: move user values to personal transfer project owner via `deleteAllForUser` (`ownership-transfer.service.ts:131`, `users.controller.ts:197`); clear on team transfer.
4. **Tag-family conversion** (`tier:1` tags): out of v1; public-API script can run it.
5. **Tag filters and property limit:** keep name-based tag filters in public API and 50-property limit.
6. **MCP and Instance AI tag case behaviour:** address separately with `PATCH` partial map and case-insensitive match.
7. **Required check on partial `PATCH`:** a partial `PATCH` that sets one key fails when another required key is empty. Recommend narrower rule: reject only writes that clear a required key.
