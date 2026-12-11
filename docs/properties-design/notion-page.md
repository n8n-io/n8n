Status: draft for review. This document is the engineering addendum to the product RFC (option E). The product document owns scope and user behaviour. This document specifies the implementation.

<callout icon="📁" color="gray_bg">
Source of truth: `docs/properties-design.md` on branch `ship/custom-fields-lead-72802cd8`. The diagrams and an HTML version are in `docs/properties-design/`.
</callout>

**Terms:** a **resource** is a workflow or an Agent. A **definition** is the instance record for one property. An **option** is one allowed choice of a select property. A **value** is one assigned entry on a resource. **Promotion** moves work between instances through source control or `.n8np` packages. A **natural key** identifies a record across instances: a definition `key`, an option label, or a user email.

## 1. Architecture and module placement

This choice is open decision 2. The recommendation is **Option B** with the `@n8n/db` split.

<callout icon="🖼️" color="gray_bg">
**Diagram: Where it sits.** See `docs/properties-design/where-it-sits.svg` (`.excalidraw` source) in the repo.
</callout>

The `.excalidraw` files in `docs/properties-design/` are the diagram sources. The SVG files are hand-drawn. Export each SVG again from excalidraw.com after any edit.

**Database split (both options):** `@n8n/db` holds the entities, the migrations and `buildPropertyValueSubquery()`. `WorkflowRepository` and `AgentRepository` live in `@n8n/db`. They share table names and column names with the module repositories.

### Option B: workspace module (recommended)

Place the feature in `packages/modules/asset-properties/backend` and `packages/modules/asset-properties/frontend`, like `data-table`. A workspace module imports zero code from `packages/cli` or `@/…`. Instead, `cli` loads the module in `modules.manifest.ts:9` and imports it directly.

- **For:** the backend module guide directs new modules here. `data-table` proves every `cli → module` path. Backend and frontend code stay in one package.
- **Against:** the module adds one package build and one access adapter. A static import from `cli` loads the package even when the module is off (`source-control-export.service.ee.ts:22`). A lazy import after `moduleRegistry.isActive(...)` avoids that load (`check-access.ts:170-174`).

### Option A: cli module

Place backend code in `packages/cli/src/modules/asset-properties` and frontend code in `editor-ui`.

- **For:** every caller lives in `cli`. The resource scope check is a direct call. There is zero new package setup.
- **Against:** the module guide restricts `cli` modules to rare `cli`-coupled features. A later extraction requires a second refactor.

### Integration points

Under Option A, every backend call stays in `cli` and every UI component stays in `editor-ui`. Under Option B, each touch point connects as follows:

| Touch point | Path under Option B | Precedent |
| --- | --- | --- |
| Workflow GET and PATCH | `cli → module` | `source-control-export.service.ee.ts:22` imports `DataTableRepository` |
| Agent GET and PATCH | `cli → module` (`packages/cli/src/modules/agents`) | Same |
| List filter | `@n8n/db` helper | Built into `workflow.repository.ts` and `agent.repository.ts` |
| Source control | `cli → module` | `source-control-import.service.ee.ts:70` imports `@n8n/backend-module-data-table` |
| `.n8np` packages | `cli → module` | `n8n-packages/entities/data-table/data-table-importer.ts:11` |
| User deletion (`transferId`) | Module registers in `OwnershipTransferHandlerRegistry` | First packaged user of `deleteAllForUser`; `data-table.module.ts:19` registers `transferAll` only |
| Public API | `cli` controller `→ module` | `data-tables.public.controller.ts:61` |
| Permissions and telemetry | `@n8n/permissions`; `cli` imports event map type | `data-table` uses `@n8n/permissions`; `events/maps/relay.event-map.ts:2` |
| Resource scope check | `module → cli` through an access adapter | `modules.manifest.ts:14-55` (`apps`, `mcp-servers`) |
| Admin settings page | `settingsPages` and `routes` in module descriptor | `mcp-servers.module.ts`, `log-streaming.module.ts` |
| Pickers and filter bar | `editor-ui` shell imports module components (props + `@n8n/stores`) | `WorkflowsView.vue:61` imports `InsightsSummary`; no frontend descriptor covers these views (`packages/@n8n/module-cli/frontend-module-guide.md`) |

### Key boundaries

- **Access adapter:** inline option creation checks `workflow:update` or `agent:update` with resource share roles. Only `userHasScopes` (`packages/cli/src/permissions.ee/check-access.ts:54`) checks share roles. `ProjectScopeService.hasScopes` checks project roles only. The module declares an adapter interface, and `cli` supplies the implementation in `modules.manifest.ts`.
- **Transactions:** `WorkflowService.update` calls `savePreparedUpdate` without a transaction context (`workflow.service.ts:616-626`). Agent config updates and tag writes run as separate queries (`agents-config.controller.ts:112-129`). Both callers wrap the resource write and property write in `txRunner.run`, like Instance AI suggestions (`workflow-suggestion-actions.service.ts:182`).

## 2. Data model and queries

Internal symbols use the `assetProperty` prefix (such as `AssetPropertyDefinition`) so they stay separate from `INodeProperties`. External API routes and payloads use `properties`. Every repository composes a file-private `BaseRepository` per `AGENTS.md`, like `trusted-source.repository.ts`.

```mermaid
erDiagram
  property_definition ||--o{ property_option : has
  property_definition ||--o{ property_value : has
  property_option ||--o{ property_value : "selected by"
  user ||--o{ property_value : "referenced by"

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
    string labelKey "lower case, unique per definition"
    int position
    datetime archivedAt
  }
  property_value {
    string id PK
    string definitionId FK
    string resourceType
    string resourceId
    string optionId FK "nullable"
    string userId FK "nullable"
  }
```

### Storage rules

- **Typed columns:** every filter reads an indexed column instead of JSON, like `ExecutionMetadata` (`packages/@n8n/db/src/entities/execution-metadata.ts`). Select values store option ids, so an option rename updates one `property_option` row.
- **Keys and case:** `property_definition.key` is lowercase, unique and immutable. An archived key blocks a new definition with that key until an admin unarchives it. `property_option.labelKey` stores the lowercase label for concurrent case-insensitive uniqueness.
- **Row cardinality:** one row holds one value. Multi-select and user values store one row per item. v1 enforces a single member in the service so a future multi-user type needs zero schema migration. A `CHECK` constraint enforces exactly one typed column on each row where the database supports it.
- **Deletes and orphans:** `definitionId` and `optionId` use `ON DELETE RESTRICT`. The API and source control pulls archive definitions and options and leave rows intact. `userId` uses `ON DELETE CASCADE`, so member deletion clears values even when CLI resets bypass module handlers (`reset.ts:38`, `ldap/reset.ts:126`). `resourceId` has no FK because it points at workflows and Agents. Reads join live resources, and a periodic sweep removes orphans.
- **Single-value replace:** no index enforces "at most one row" for single-select or user values. On Postgres, the service locks the resource row (`SELECT ... FOR UPDATE`), deletes the old row and inserts the new row inside one transaction. That lock prevents duplicates under `READ COMMITTED`. SQLite runs one write transaction at a time and runs safely without a row lock (`lease.repository.ts:161`).

### Indexes

| Index | Purpose |
| --- | --- |
| `(definitionId, optionId, resourceType, resourceId)` | Index-only filter by select value |
| `(definitionId, userId, resourceType, resourceId)` | Index-only filter by user value |
| `(resourceType, resourceId)` | Load all values for one resource |
| Unique `(definitionId, resourceType, resourceId, optionId)` | Prevent duplicate multi-select rows |
| Unique `(definitionId, labelKey)` on `property_option` | Enforce unique option labels per definition in any case |

### Read, write and list filter

<callout icon="🖼️" color="gray_bg">
**Diagram: Read and write paths.** See `docs/properties-design/read-write-paths.svg` (`.excalidraw` source) in the repo.
</callout>

The list filter uses an `IN (subquery)` on `property_value`. Filters on different keys combine with `AND`. The multi-select `all` operator adds `GROUP BY pv.resourceId HAVING COUNT(DISTINCT pv.optionId) = :optionCount`.

```sql
workflow.id IN (
  SELECT pv.resourceId FROM property_value pv
  WHERE pv.resourceType = 'workflow'
    AND pv.definitionId = :definitionId
    AND pv.optionId IN (:...optionIds)
)
```

| Resource | Hook point | Coverage |
| --- | --- | --- |
| Workflow | `applyFilters` (`packages/@n8n/db/src/repositories/workflow.repository.ts:1764`) | `getManyQuery`, `getManyQueryWithSharingSubquery`, both UNION builders (`:982`, `:1346`) and public API (`workflow-finder.service.ts:506`) |
| Agent | `agent.repository.ts:518` | Agent list |

Both legacy repositories call `buildPropertyValueSubquery()` with plain parameters. Folders hold zero property values. `FolderRepository.getManyQuery` (`folder.repository.ts:288`) ignores `properties`, and the UI hides folders while a property filter is active (`WorkflowsView.vue:948`).

## 3. Type registry and UI pickers

One registry drives API validation, filter operators and picker sources. The frontend imports shared metadata from `@n8n/api-types`.

```ts
type PropertyTypeSpec = {
  valueColumn: 'optionId' | 'userId';
  multiple: boolean;
  valueSchema: (definition: Definition) => z.ZodType;
  filterOperators: Array<'eq' | 'in' | 'all'>;
  autocomplete: 'definitionOptions' | 'memberSearch';
};
```

| Type | Column | Multi | Validation | Filter ops | Picker source (`N8nCombobox2`) |
| --- | --- | --- | --- | --- | --- |
| `single-select` | `optionId` | no | Active option id or new label | `in` | Definition options (client filter, few hundred max) |
| `multi-select` | `optionId` | yes | Unique active option ids or new labels | `in` (any), `all` | Definition options (client filter) |
| `user` | `userId` | no in v1 | Active member | `eq`, `in` | `GET /rest/users` (server paged) |

An `owner` definition is an ordinary `user` property with zero special storage (`?properties[owner]=<userId>`).

### Add a type after v1

Follow three steps to add free text (first after v1), number or date:

1. Add a registry entry. Free text uses `textValue`, a length limit, `eq`/`contains` operators and an access-scoped distinct-values endpoint. Number and date use `numberValue` or `dateValue` with `eq`, `gt`, `lt` and `between`.
2. Add a migration with the nullable column, a `(definitionId, <column>)` index and the updated `CHECK` constraint.
3. Add a design-system picker component.

Current rows and types stay intact.

### UI behaviour

- **Pickers:** all pickers use `N8nCombobox2` (`packages/frontend/@n8n/design-system/src/v2/components/Combobox`). When no active option matches the search text, the picker shows `Create <label>` and sends `{ "label": "..." }` in the resource `PATCH`. An abandoned picker creates zero rows. Archived options render as disabled with an admin-unarchive hint (`Combobox.types.ts:14`).
- **Filter bar:** `[ + Filter ] ─► pick key ─► pick value ─► chip`. The chip writes `?properties[key]=<id>` into the URL (ids only; zero inline create). A dedicated property store backs the UI, separate from `tags.store.ts:34`.
- **Usage counts:** every count includes only resources that the caller can read.

## 4. API, option creation and permissions

The REST API (`/rest/properties`) and the public API (`/api/v1/properties`) expose identical routes. API key scopes apply to `/api/v1` only. Register the new scopes in `constants.ee.ts`, global role lists, `custom-role-scopes.ee.ts:198` and `public-api-permissions.ee.ts`.

| Route or action | Scope | Owner / admin | Member | API key (admin / member) |
| --- | --- | --- | --- | --- |
| `GET /properties` (list definitions + options) | `property:read` | yes | yes | yes / yes |
| `POST /properties` (create definition) | `property:create` | yes | no | yes / no |
| `PATCH /properties/:id` (edit, unarchive) | `property:update` | yes | no | yes / no |
| `DELETE /properties/:id` (archive definition) | `property:delete` | yes | no | yes / no |
| Write values / create option on resource | `workflow:update` or `agent:update` | resource check | resource check | resource check |

### Resource payloads and versions

- **`GET`:** workflow and Agent responses add `properties`, a map from `key` to `{ type, value }`. Each value is `{ id, label }` or `{ id, name, email }`.
- **`PATCH`:** accepts a partial `properties` map. `null` clears a key. Select values accept an option id or `{ "label": "..." }`.
- **Public API `PUT`:** `PUT /workflows/:workflowId` (`workflows.public.controller.ts:482`) preserves properties when the payload omits `properties`. It applies the partial map when present.
- **List filter:** `?properties[department]=finance` accepts an option id or a case-insensitive label.
- **Workflow versions and optimistic lock:** `WorkflowService.update` creates a new `versionId` only when `nodes`, `connections`, `nodeGroups` or versioned settings change (`workflow.service.ts:750-773`). A properties-only `PATCH` keeps `versionId`, updates `updatedAt` (`:818-819`), and stays outside the optimistic-lock checksum (`workflow-checksum.ts:29-40`). The version logic needs zero separate `PUT /workflows/:id/properties` route. Still to verify: whether the frontend sends `expectedChecksum` on a properties-only save.
- **History and telemetry:** workflow publish and rollback leave property values unchanged; source control versions definitions. Custom properties emit new events through the `@n8n/telemetry` registry.

### Option creation (`findOrCreate`)

Every inline option create goes through `PropertyOptionService.findOrCreate(definitionId, label, actor, authority)`. Callers are resource `PATCH`, public `PUT`, source control pull and package import. Admins manage options directly through `PATCH /properties/:id`.

1. **Check authority:** a resource write checks `workflow:update` or `agent:update` on that resource. An import checks `sourceControl:pull`, `workflow:import`, or `agent:import`, because imports create options before workflows exist. A future permission on option creation changes only this check.
2. **Insert safely:** insert with `.orIgnore()` (the `@n8n/db` idiom, e.g. `settings.repository.ts`). Then query by `labelKey`. Throw if the read returns zero rows, because SQLite `INSERT OR IGNORE` also ignores `NOT NULL` and `CHECK` failures.
3. **Handle archived matches:** `findOrCreate` reports an archived match and leaves the option archived so editors stay unable to revive removed options. Resource writes return HTTP 400 with a hint to unarchive through `PATCH /properties/:id`. Imports drop those values and list them in the report.

### Validation (HTTP 400)

The API returns HTTP 400 when any of these conditions occur:

- the key is unknown, archived, or invalid for `appliesTo`;
- a select value references an unknown or archived option id;
- a user value references a non-member, or supplies more than one member;
- the request includes `properties` and a required property stays empty after the write.

Requests that omit `properties` (canvas save, template, CLI import, paste, pull, package import) always pass validation. Resources with empty required properties display as "missing required" in lists and API responses.

## 5. Environment promotion

Values travel inside workflow and Agent files on both promotion paths. User values travel as email addresses, like owner email resolution (`source-control.ee/types/source-control-context.ts:52`).

| Transport | Definitions and options |
| --- | --- |
| Source control | `properties.json` via a new `SourceControlledFile` type `'properties'` (`packages/@n8n/api-types/src/schemas/source-controlled-file.schema.ts`); handled by status, push and pull |
| `.n8np` packages | Property requirements, exporter, extractor and importer under `n8n-packages/` |

### Promotion rules (both identity options)

1. Apply definitions and options before workflow and Agent files.
2. Source control pull archives local-only definitions (`archivedAt` set) and leaves rows intact.
3. Imports only add options. Pulls leave target-created options active so current target values stay valid.
4. An unmatched email clears the user value and adds an entry to the import report. The import still finishes, even for a required property.
5. Source control pull overwrites local values on the target.
6. A missing definition requires `property:create`. Source control pull always holds it (`sourceControl:pull` is owner/admin only, `global-scopes.ee.ts:78`). Package import runs as the caller (API key check at `import-gates.ts:205`, user role check at `tag-importer.ts:77`). Recommendation: member imports drop values for missing definitions and list them, while options still create under the import scope.

### Identity across instances (open decision 1)

The recommendation is **Option B (natural keys)**.

<callout icon="🖼️" color="gray_bg">
**Diagram: Promotion: ids travel or natural keys.** See `docs/properties-design/promotion-identity.svg` (`.excalidraw` source) in the repo.
</callout>

- **Option B — natural keys (recommended):** match definitions by `key`, options by case-insensitive label and users by email. Ids stay local. Workflow files store `{ "department": ["Finance"], "owner": ["ada@acme.com"] }`. Two conflict rules apply:
  - *Type clash:* when a `key` has a different type on the target, drop those values and list them. The target keeps its label and required flag.
  - *Archived match:* when a definition or option is archived on the target, drop those values and list them. The item stays archived until an admin unarchives it.
- **Option A — ids travel:** copy the tag importer (`tag-import-decision.ts`, `TagMissingMode.Create`, `TagConflictPolicy`: `skip`, `fail`, `rename`). Workflow files store `{ "4b1f…": ["9a7d…"] }`.

| Dimension | Option A: ids travel | Option B: natural keys |
| --- | --- | --- |
| Options created on both sides | Ids diverge; each shared label clashes and a re-key updates value rows under `ON DELETE RESTRICT` | Same label resolves to the same option |
| Same key created on both sides | Clashes once, then re-keys | Matches, or runs the type-clash rule |
| Option rename on source | Reaches the target | Creates a new option on target; old option stays |
| Conflict rules to build | Three policies for definitions and options | Two rules: type clash and archived match |
| Git diff readability | UUIDs | Keys and labels |
| `properties.json` key | Definition id | Definition key |

**Why B:** inline option creation makes ids diverge by design, so Option A creates clashes and value-row rewrites for every shared label. Option B aligns human intent and keeps Git diffs readable, while option renames stay rare.

## 6. Relationship to tags

Tags stay in `tag_entity`, `workflows_tags` and `agents_tags` (`agents_tags` via #43324) in v1. v1 copies zero tag rows and leaves all tag endpoints, filters (`workflow.repository.ts:1963`, `agent.repository.ts:548`) and telemetry metrics (`num_tags`, `tag_count`, `User edited workflow tags`) unchanged.

- **Why tags stay separate in v1:** external systems depend on stable tag ids. Key consumers are source control (`tags.json`, `source-control.ee/constants.ts:9`), public API v1 (`workflows.public.controller.ts:128,927`) and `.n8np` packages. CLI exports, MCP, Instance AI and the n8n API node also use them. A storage move into the property tables touches about 45 production call sites and carries four risks:
  1. If we drop the `tags` ManyToMany relation, saves that rely on cascades lose tag writes silently (`workflow-creation.service.ts:259`, `workflow.repository.ts:516`).
  2. Tag names are case-sensitive (`tag-entity.ts:12`, max 24 characters), so case twins clash with `labelKey`.
  3. `folder_tag` has no property resource type.
  4. Postgres runs all queued migrations inside one transaction (`db-connection.ts:208-252`), so any backfill must run outside schema migrations.
- **Intentional departures from tag behaviour:**
  - Option creation on import uses the import scope, whereas the tag importer requires instance-level `tag:create` (`tag-importer.ts:77`). Keep the two rules separate.
  - Property counts are access-scoped, unlike instance-wide tag counts (`tag.repository.ts:48`).
  - Members hold zero `property:create/update/delete` scopes, unlike `tag:create` (`global-scopes.ee.ts:236`).
- **Phase 3 (later):** a future merge onto the property tables requires an out-of-band backfill and compile-time removal of the `tags` entity field. It also requires a plan for case twins, folder tags and server-side tag search.

## 7. Open decisions

The product lead decides each item:

1. **Identity across instances:** recommend Option B (natural keys).
2. **Module location:** recommend Option B (workspace module) with the `@n8n/db` split.
3. **Proposed simplifications (deferred until confirmed):**
   - Omit an option-list lock in v1 (covered later by the option-create permission).
   - Keep Tags outside the properties API (a Tags view adds a second write path).
   - Use one value table per resource with `ON DELETE CASCADE` to drop the orphan sweep.
   - Hard-delete definitions and options instead of archive (simpler; matches tags; design uses archive until confirmed).
   - Drop `appliesTo` so every definition applies to workflows and Agents.
   - On member deletion, move user values to the owner of a personal transfer project through `deleteAllForUser` (`ownership-transfer.service.ts:131`, `users.controller.ts:197`); clear on a team project transfer.
4. **Tag-family conversion** (`tier:1` tags to a property): leave out of v1; a public-API script can run it.
5. **Tag filters and property limit:** keep name-based tag filters in public API (preserves callers) and keep the 50-property limit.
6. **MCP and Instance AI tag case behaviour:** address as a separate change with the `PATCH` partial map and case-insensitive match.
