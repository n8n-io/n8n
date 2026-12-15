Status: draft for review. This addendum accompanies the product RFC (option E), which owns scope and UI behaviour.

<callout icon="📁" color="gray_bg">
Source of truth: `docs/properties-design.md` on branch `ship/custom-fields-lead-72802cd8`. The diagrams and an HTML version are in `docs/properties-design/`.
</callout>

**Terms:** a **resource** is a workflow or an Agent. A **definition** is a property record, an **option** is a select choice, and a **value** is an entry. **Promotion** uses `.n8np` packages. A **natural key** is a key, label, or email.

## 1. Architecture and module placement

<callout icon="🖼️" color="gray_bg">
**Diagram: Where it sits.** See `docs/properties-design/where-it-sits.svg` (`.excalidraw` source) in the repo.
</callout>

The `.excalidraw` files are diagram sources. Export each SVG again after an edit.

`@n8n/db` holds entities, migrations and `buildPropertyValueSubquery()` for `WorkflowRepository` and `AgentRepository` (`packages/cli/src/modules/agents`).

- **Option B — workspace module (recommended, open decision 2):** `packages/modules/asset-properties/{backend,frontend}` follows the module guide like `data-table`, imports zero `packages/cli` code, and adds one build. Lazy-import it after `moduleRegistry.isActive(...)`.
- **Option A — `cli` module:** `packages/cli/src/modules/asset-properties` and `editor-ui` need zero setup, break the module guide, and add extraction cost.

Under Option B, the module registers in `OwnershipTransferHandlerRegistry` (`@n8n/backend-services`) and uses `@n8n/permissions` scopes. `cli` calls the module for workflows, Agents, `.n8np` packages, the public API and telemetry. Descriptors mount settings, and `editor-ui` imports picker and filter components.

**Transactions:** `WorkflowService.update` (`workflow.service.ts:616-626`) and Agent config updates (`agents-config.controller.ts:91-130`) run outside a transaction. Both wrap writes in `txRunner.run`.

## 2. Data model and queries

Internal symbols use `assetProperty` (separate from `INodeProperties`). Routes and payloads use `properties`. Every repository composes a file-private `BaseRepository`.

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

- **Tables and `value` column:** `workflow_property_value` and `agent_property_value` mirror `workflows_tags` and `agents_tags`. One `varchar` column (`value`) holds an option id or user id. The definition `type` sets the kind, so option renames update one row. Number and date types need a typed column after v1 because string ranges compare text.
- **Keys and cardinality:** `property_definition.key` is lowercase, unique and immutable. Archived keys block reuse until an admin unarchives them. `property_option.labelKey` enforces case-insensitive uniqueness. Each row holds one value; v1 limits `user` to one member in the service so multi-user needs zero migration.
- **Deletes:** `definitionId` uses `ON DELETE RESTRICT`. `workflowId` references `workflow_entity(id)` and `agentId` references `agents(id)` with `ON DELETE CASCADE`. Like `AgentTagMapping`, `AgentPropertyValue` keeps `agentId` plain in `@n8n/db`. `value` has no foreign key. Options archive safely; hard delete (open decision 3) clears values first. `deleteAllForUser` clears values on member deletion. Reads join `user`, so missing users drop out and `user-management:reset` (`reset.ts:38`) and `ldap:reset` (`ldap/reset.ts:126`) rows stay invisible.
- **Single-value replace:** no index enforces one row for a single-value property. Postgres locks the resource row (`SELECT ... FOR UPDATE`), deletes the old row and inserts the new row in one transaction. SQLite serialises writes with zero lock (`lease.repository.ts:161`).

Each value table has two indexes:

|Table|Index|Purpose|
|---|---|---|
|Value tables|PK `(definitionId, value, <resourceId>)`|Filter and duplicates|
|Value tables|`(<resourceId>)`|Resource load|
|`property_option`|Unique `(definitionId, labelKey)`|Unique labels|

### Read, write and list filter

<callout icon="🖼️" color="gray_bg">
**Diagram: Read and write paths.** See `docs/properties-design/read-write-paths.svg` (`.excalidraw` source) in the repo.
</callout>

**List read:** a list page loads resource values with one batched query.

**List filter:** `buildPropertyValueSubquery()` takes the value table for an `IN (subquery)`. Filters combine with `AND` across keys. Multi-select `all` adds `GROUP BY pv.<resourceId> HAVING COUNT(DISTINCT pv.value) = :valueCount`.

```sql
workflow.id IN (
  SELECT pv.workflowId FROM workflow_property_value pv
  WHERE pv.definitionId = :definitionId AND pv.value IN (:...values)
)
```

`WorkflowRepository.applyFilters` covers workflows and the public API. `agent.repository.ts` covers Agents. Folders hold zero values and ignore `properties`. The UI hides folders during property filters.

## 3. Type registry

One registry drives validation, filter operators and autocomplete. The frontend imports metadata from `@n8n/api-types`.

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
|`multi-select`|`optionId`|yes|Unique active ids or labels|`in`, `all`|Definition options|
|`user`|`userId`|no (v1)|Active member|`eq`, `in`|`GET /rest/users`|

`owner` is a standard `user` property (`?properties[owner]=<userId>`). Usage counts include readable resources only. After v1, free text reuses `value` with a length cap and access-scoped values. Number and date add an index, registry entry and picker.

## 4. API, option creation and permissions

`/rest/properties` and `/api/v1/properties` share routes. API key scopes apply to `/api/v1` only. Register scopes in `@n8n/permissions` and public API maps.

|Route|Scope|Owner / admin|Member|API key (admin, member)|
|---|---|---|---|---|
|`GET /properties`|`property:read`|yes|yes|yes, yes|
|`POST /properties`|`property:create`|yes|no|yes, no|
|`PATCH /properties/:id` (edit, unarchive)|`property:update`|yes|no|yes, no|
|`DELETE /properties/:id` (archive)|`property:delete`|yes|no|yes, no|
|Write values or create option|`workflow:update` or `agent:update`|resource|resource|resource|

- **Payloads:** `GET` adds `properties`, which maps each `key` to `{ type, value }` (`{ id, label }` or `{ id, name, email }`). Workflow `PATCH` and Agent `PUT /:agentId/config` (`agents-config.controller.ts:91`) take a partial map. `null` clears a key, and select takes an id or `{ "label": "..." }`. Public `PUT /workflows/:workflowId` keeps omitted properties and applies present keys. Filters (`?properties[department]=finance`) take an id or case-insensitive label.
- **Versions and telemetry:** `WorkflowService.update` bumps `versionId` only when `nodes`, `connections`, `nodeGroups` or versioned settings change (`workflow.service.ts:750-773`). A properties-only `PATCH` keeps `versionId`, updates `updatedAt`, and stays outside the checksum (`workflow-checksum.ts:29-40`), so it needs zero separate route. Verify whether the frontend sends `expectedChecksum` on a properties-only save. Publish and rollback keep values intact. Custom properties emit `@n8n/telemetry` events.
- **Validation (HTTP 400):** the API rejects unknown, archived or wrong-`appliesTo` keys, unknown or archived option ids, and non-member or multi-member users. It rejects empty required properties when a request includes `properties` (open decision 7). Requests without `properties` and imports skip the required rule. Resources with empty required properties show "missing required".
- **Option creation (`PropertyOptionService.findOrCreate(definitionId, label)`):** this entry point creates inline options for workflow `PATCH`, Agent `PUT /:agentId/config`, public `PUT` and `.n8np` import. Admins edit options through `PATCH /properties/:id`.
  1. **Authorisation:** `findOrCreate` runs zero scope check because callers are authorised. Routes enforce `@ProjectScope('workflow:update')` (`workflows.controller.ts:246`) and `@ProjectScope('agent:update')` (`agents-config.controller.ts:92`) through `userHasScopes` (`controller.registry.ts:323`). Imports enforce import checks (section 5). One entry point gives a future option-create permission one place.
  2. **Insert:** insert with `.orIgnore()`, then query by `labelKey`. Throw on zero rows because SQLite `INSERT OR IGNORE` ignores `NOT NULL` and `CHECK` failures.
  3. **Archived match:** when a definition or option is archived on the target, keep it archived. A resource write returns HTTP 400 with an unarchive hint. An import drops those values and lists them.

## 5. Environment promotion

Packages carry workflows (`entities/workflow`) and Agents (`entities/agent`) with values inside each file. Definitions and options travel through requirements, exporter, extractor and importer under `n8n-packages/`.

Non-test `n8n-packages` code holds zero email references, so user values are its first user reference. User values travel as emails; export is opt-in and off by default under planned `includeUserReferences`.

**Import rules (both identity options):**
1. Apply definitions and options before resources. The import creates them only for applied resources, like the tag importer (`import-orchestrator.ts:496-498`). Skipped resources create none.
2. Imports only add options, so target options stay active.
3. Missing definitions need `property:create`. A member import drops values for missing definitions and lists them. Options use the import checks: `workflow:create`, `workflow:update` (`workflow-importer.ts:193-212`), `agent:create`, `agent:update` (`agent-import.types.ts:85`), and API key scopes `workflow:import` and `agent:import`.
4. A dropped value (unmatched email, archived match, type clash, missing definition) never clears a target value; the import drops and lists it. When the import drops every value of a key, the target key stays unchanged. An unmatched email on a matched resource keeps the target user value; a new resource gets zero values. An import skips the required rule and finishes.
5. Matched resources keep their id (`import-id-policy.ts`). `conflictPolicy` (`import-conflict-policy.ts`) governs existing resources: `fail` blocks, `skip` leaves them unchanged, and `new-version` updates them (selection import default only, `import-package-request.dto.ts:291`). The exporter writes each source key for the resource, with `[]` for empty keys. It omits user keys when `includeUserReferences` is off. Under `new-version`, the import replaces each file key, and `[]` clears it. An omitted key stays unchanged on the target. This differs from `tagIds`, which replaces the full set (`workflow.serializer.ts:74-75`, `workflow-importer.ts:359-400`), so target-only definitions and omitted user keys keep their values.

### Identity across instances (open decision 1)

<callout icon="🖼️" color="gray_bg">
**Diagram: Promotion: ids travel or natural keys.** See `docs/properties-design/promotion-identity.svg` (`.excalidraw` source) in the repo.
</callout>

- **Option B — natural keys (recommended):** match definitions by `key`, options by case-insensitive label and users by email. Ids stay local. Files store `{ "department": ["Finance"], "owner": ["ada@acme.com"] }`. On a type clash (same `key`, different type), the import drops and lists those values; the target keeps its label and required flag. On an archived definition or option, the import applies section 4.
- **Option A — ids travel:** Option A copies tag importer policies (`skip`, `fail`, `rename`), and files store UUIDs.

|Dimension|Option A: ids travel|Option B: natural keys|
|---|---|---|
|Shared options|Ids diverge; shared labels clash and re-key|Same label matches|
|Shared key|Clashes once, then re-keys|Matches, or type clash|
|Option rename|Reaches target|New option; old stays|
|Conflict rules|Three policies (definitions, options)|Type clash, archived match|
|Requirement key|Definition id|Definition key|

Inline option creation makes ids diverge on each instance, so Option A clashes and rewrites values on shared labels while renames stay rare.

## 6. Relationship to tags

Tags stay in `tag_entity`, `workflows_tags` and `agents_tags` (`#43324`) in v1. v1 copies zero tag rows and leaves tag endpoints, filters and telemetry unchanged.

**Departures from tag behaviour:**
- Option creation on import needs no instance scope like `tag:create` (`tag-importer.ts:77`).
- Property counts are access-scoped; tag counts are instance-wide.
- Members hold zero `property:create`, `property:update` or `property:delete` scopes, unlike `tag:create`.

## 7. Open decisions

The product lead decides each item:

1. **Identity across instances:** choose Option A or Option B (recommended).
2. **Module location:** choose Option A or Option B with the `@n8n/db` split (recommended).
3. **Proposed simplifications (deferred until confirmed):**
   - Omit an option-list lock in v1; a later permission covers it.
   - Keep Tags outside the properties API to avoid a second write path.
   - Hard-delete definitions and options instead of archive; this clears values first, and archive stands until confirmed.
   - Drop `appliesTo` so every definition applies to workflows and Agents.
   - Move user values on member deletion to the personal transfer owner through `deleteAllForUser` (`ownership-transfer.service.ts:131`, `users.controller.ts:197`), and clear them on team transfers.
4. **Tag-family conversion** (`tier:1` tags): leave this out of v1; a public API script can run it.
5. **Tag filters and property limit:** keep public API name-based tag filters and the 50-property limit.
6. **MCP and Instance AI tag case behaviour:** address this separately with the `PATCH` partial map and case-insensitive match.
7. **Required check on partial `PATCH`:** a partial `PATCH` that sets one key fails when another required key is empty. The narrower rule rejects only writes that clear a required key.
