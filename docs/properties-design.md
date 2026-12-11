# Tags evolve into properties: technical design

Status: draft for review. Scope: RFC option E. Decisions from 2026-12-11
applied.

## Summary: six decisions

1. **Tags stay where they are.** The built-in `Tags` property reads the
   current `tag_entity` table and its join tables. v1 copies no data. The
   move into the property tables is phase 3.
2. **v1 types: single-select, multi-select, user.** Free text is the first
   type after v1. Number and date follow.
3. **Options grow at the time of add.** A user who can edit a workflow or an
   Agent can create a new option in the picker, the same as tags today.
4. **Custom properties use three normalised tables.** Values hold option ids
   or user ids in typed columns. Filters use indexed columns, and no filter
   reads JSON.
5. **One type registry in code.** A type supplies its value column, its Zod
   schema, its filter operators and its autocomplete source. A new type is a
   registry entry, a nullable column and a picker.
6. **Properties travel with environment promotion.** Definitions and values
   move with source control and with `.n8np` packages. User values travel as
   email addresses.

```text
Property definition ─► Tags (built-in)  ─► tag_entity + workflows_tags / agents_tags
                    └► Custom property  ─► property_definition + property_option + property_value
```

Plain words: tags keep their data and their ids. New properties get their own
small set of tables. Each type plugs in at one place. Properties move between
instances with the work.

## Terms

| Term | Meaning |
| --- | --- |
| Property | A key with a type, allowed values, a required flag and `appliesTo`. |
| Definition | The instance-level record of one property. Admins own it. |
| Option | One allowed value of a select property. It has a local id. Users create options at the time of add. |
| Value | The value of one property on one workflow or one Agent. |
| Resource | A workflow or an Agent. |
| Promotion | Environment promotion: work moves between instances through source control or `.n8np` packages (`packages/cli/src/modules/n8n-packages`). |
| Natural key | A value that names a record the same way on every instance: a definition `key`, an option label, a user email. |

## Product scope

- Definitions are instance-level only. The limit is 50 custom properties.
- Only admins create, edit and archive definitions.
- v1 types: single-select, multi-select, user (one member). Later types:
  free text first, then number and date.
- A property can be required. The required rule runs only when a request
  includes `properties`.
- Options are open: any user with `workflow:update` or `agent:update` on the
  resource adds an option at the time of add.
- `Tags` is the first built-in property. Its vocabulary is open: any user with
  `tag:create` adds values.
- Owner is an optional custom property of type user.
- The API comes first. The UI uses the same endpoints.

## 1. How we handle current tags

### Decision: the Tags property is a view over the current tables

The built-in `Tags` property reads and writes `tag_entity`, `workflows_tags`
and `agents_tags`. v1 copies no rows into `property_value`.

The reason is that tag ids are stable external keys. These consumers depend
on them:

| Consumer | What it uses | Where |
| --- | --- | --- |
| Source control | `tags.json`, all tags keyed by id | `packages/cli/src/modules/source-control.ee/constants.ts:9` |
| Public API v1 | `tags: [{ id }]`, `GET/PUT /workflows/:id/tags` | `packages/cli/src/public-api/v1/controllers/workflows.public.controller.ts:927` |
| Workflow list filter (UI and public API) | `?tags=a,b`, names, exact, case-sensitive, AND | `workflows.public.controller.ts:128`, shared filter `packages/@n8n/db/src/repositories/workflow.repository.ts:1963` |
| CLI import, canvas paste, templates | Resolve by name, create missing tags | Old exports carry `tags: [{ id, name, createdAt, updatedAt }]` |
| `.n8np` packages, MCP, Instance AI | Tag ids and names | `n8n-packages/entities/tag/`, MCP `update_workflow` |
| n8n API node | Public API tag endpoints | `packages/nodes-base` |

Facts about tags today:

- `tag_entity.name` is global, unique and case-sensitive, with a maximum of
  24 characters (`packages/@n8n/db/src/entities/tag-entity.ts:12`).
- Join tables: `workflows_tags`, `folder_tag`, `agents_tags`
  (`packages/@n8n/db/src/entities/agent-tag-mapping.ts:5`).
- Execution annotation tags (`annotation_tag_entity`) are a separate system.
- `GET /rest/tags?withUsageCount=true` counts usage across the whole instance
  (`findAllWithUsageCount`, `packages/@n8n/db/src/repositories/tag.repository.ts:48`).
  The function accepts a limit, but the REST controller passes none.

**Agents.** Agents already have `agents_tags` in the backend (added in
#43324), with no UI. The Tags property for Agents reads that table. Agent
filters already use the same subquery shape
(`packages/cli/src/modules/agents/repositories/agent.repository.ts:548`).

### Later (phase 3): tags move into the property tables

Phase 3 makes the tags API an alias of the properties API and moves the tag
rows. The cost is known now:

- **About 45 production call sites** read or write tags directly.
- **A silent loss of writes.** A workflow create sets `newWorkflow.tags`
  (`workflow-creation.service.ts:259`). The `save` call writes the
  `workflows_tags` rows through the ManyToMany cascade
  (`workflow.repository.ts:516`). If the relation goes, the save still
  passes, but no tag row is written.
- **Case twins.** Tag names are case-sensitive. Option labels are unique
  without case. `Prod` and `prod` must merge, and someone picks the label.
- **Folder tags.** `folder_tag` has no property equivalent.
- **One transaction on Postgres.** Postgres runs all pending migrations in
  one transaction under an advisory lock (`db-connection.ts:208-252`). A large
  data copy inside a schema migration holds that transaction open. The copy
  must run outside the schema migration.

Plain words: tags do not move in v1. The Tags property is a new face on the
old tables, so every id that exists today stays valid. Moving them later is
real work, and the list above is the bill.

## 2. How we store custom properties

### Decision: three normalised tables in a backend module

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

Column notes:

- `key` is unique, lower case and fixed after create. The label can change.
  An archived key blocks a new definition with that key. Unarchive is the
  only path to reuse it.
- `appliesTo` is `workflow`, `agent` or `both`.
- `resourceType` is `workflow` or `agent`. `resourceId` has no database FK,
  because it points at two tables. All reads join to live workflows and
  Agents, so a value whose resource is gone (an orphan) is invisible. A
  periodic sweep deletes orphans.
- Each value is one row. A multi-select value is one row for each selected
  option. A user value is one row for each member. v1 allows one member, and
  the service enforces it.
- Exactly one typed column is set on each row. A check constraint enforces
  it where the database supports it.
- `definitionId` references `property_definition` with `ON DELETE RESTRICT`.
  `optionId` references `property_option` with `ON DELETE RESTRICT`.
  Definitions and options are archived, never deleted. This applies to the
  API and to a source control pull.
- `labelKey` is the lower-case label. A unique index on
  `(definitionId, labelKey)` makes option labels unique without case. Many
  users create options at the same time, so the database holds this rule,
  not the service.
- `userId` references `user` with `ON DELETE CASCADE`. A deleted user
  deletes the value row, so the value clears. A row delete has no conflict
  with the check constraint. `n8n user-management:reset`
  (`commands/user-management/reset.ts:38`) and `n8n ldap:reset`
  (`commands/ldap/reset.ts:126`) delete users without the module handler, so
  the FK must handle them. When a transfer applies, the handler moves the
  value before the delete.

Indexes:

| Index | Use |
| --- | --- |
| `(definitionId, optionId, resourceType, resourceId)` | Filter by a select value (covering) |
| `(definitionId, userId, resourceType, resourceId)` | Filter by a user value (covering) |
| `(resourceType, resourceId)` | Load all values of one resource |
| Unique `(definitionId, resourceType, resourceId, optionId)` | No duplicate multi-select rows |
| Unique `(definitionId, labelKey)` on `property_option` | One option for each label, without case |

**Single-value replace.** Single-select and user values hold one row in v1,
but the schema permits many. No index can express "one row". The service
replaces the value in one transaction: it locks the workflow or Agent row
(`SELECT ... FOR UPDATE`), deletes the old row and writes the new row.
Without the lock, two writes on Postgres READ COMMITTED can leave two rows.
The lock applies to every single-value replace, single-select and user.

We store option ids, not labels. A rename changes one `property_option` row
and no value rows.

We do not use a JSON column. `WorkflowEntity.meta` is JSON, and no filter
reads it today. `ExecutionMetadata` is the precedent for key-value rows
(`packages/@n8n/db/src/entities/execution-metadata.ts`).

### Naming

`properties` clashes with `INodeProperties` everywhere in the code base. The
internal names use `assetProperty`:

| Layer | Name |
| --- | --- |
| Entities | `AssetPropertyDefinition`, `AssetPropertyOption`, `AssetPropertyValue` |
| Module | `packages/modules/asset-properties/backend` and `/frontend` (see "Where the code lives") |
| API field and route | `properties`, `/properties` (public name) |

### Repositories

The package split is in "Where the code lives". The new repositories follow the composition rule in `AGENTS.md`. Each one is
a plain `@Service()` with a file-private table class. The worked example is
`packages/cli/src/modules/inbound-auth-core/database/repositories/trusted-source.repository.ts`.
Every query is a named method, for example `findValuesForResources(type, ids)`.

### Read and write paths

[![Read and write paths](properties-design/read-write-paths.svg)](properties-design/read-write-paths.excalidraw)

Source: [`read-write-paths.excalidraw`](properties-design/read-write-paths.excalidraw).
The Agent paths are the same, through the agents module and
`agent.repository.ts`.

### Filter

The filter uses an `IN (subquery)` on `property_value`. This is the same
shape as the tag filter today.

```sql
workflow.id IN (
  SELECT pv.resourceId FROM property_value pv
  WHERE pv.resourceType = 'workflow'
    AND pv.definitionId = :definitionId
    AND pv.optionId IN (:...optionIds)
)
```

Two filters on different keys add two `AND` clauses. The multi-select "all"
operator uses the same shape as `applyTagsFilter`:

```sql
workflow.id IN (
  SELECT pv.resourceId FROM property_value pv
  WHERE pv.resourceType = 'workflow'
    AND pv.definitionId = :definitionId
    AND pv.optionId IN (:...optionIds)
  GROUP BY pv.resourceId
  HAVING COUNT(DISTINCT pv.optionId) = :optionCount
)
```

The filter goes into two places:

| Path | File | Reach |
| --- | --- | --- |
| Workflows | `applyFilters`, `packages/@n8n/db/src/repositories/workflow.repository.ts:1764` | `getManyQuery` and `getManyQueryWithSharingSubquery` call it. Both UNION builders (`:982`, `:1346`) and the public API (`workflow-finder.service.ts:506`) get the filter from this one change |
| Agents | `agent.repository.ts:518` | Agent list |

**Folders.** The UNION builders pass the same filter object to
`FolderRepository.getManyQuery`, which applies tag filters to folders
(`folder.repository.ts:288`). Folders have no property values. The frontend
hides folders when a tag filter is on (`WorkflowsView.vue:948`). Properties
use the same rule: the frontend hides folders when a property filter is on,
and `FolderRepository` ignores the `properties` key.

`WorkflowRepository` (`workflow.repository.ts:131`) and `AgentRepository`
(`agent.repository.ts:94`) are legacy classes that extend `BaseRepository`.
The filter must sit inside them, because it is part of their query. They call
`buildPropertyValueSubquery()` from `@n8n/db` with plain parameters. The
module keeps its own tables behind the composition rule.

Plain words: one row for each value, ids instead of labels, indexes for the
two questions we ask ("which resources have X" and "what does this resource
have"). The list filter is a subquery, like the tag filter today.

## Where the code lives

### Recommendation: a workspace module, with the table code in `@n8n/db`

[![Where it sits](properties-design/where-it-sits.svg)](properties-design/where-it-sits.excalidraw)

Source: [`where-it-sits.excalidraw`](properties-design/where-it-sits.excalidraw).
Open it on excalidraw.com to edit it. The SVG files are separate exports:
after an edit, export the SVG again from excalidraw.com.

Three options:

- **A: cli module.** `packages/cli/src/modules/asset-properties`.
- **B: workspace module.** `packages/modules/asset-properties/backend` and
  `/frontend`, like `packages/modules/data-table/backend` and
  `packages/modules/promotions/frontend`. A backend module never imports
  `packages/cli`. A frontend module never imports `@/…`, the editor-ui shell.
- **C: a split.** The entities, the migrations and
  `buildPropertyValueSubquery()` stay in `@n8n/db`. The rest goes in A or B.

C is needed with A and with B. `WorkflowRepository.applyFilters` is in
`@n8n/db` (`workflow.repository.ts:1764`), and `@n8n/db` imports neither
`packages/cli` nor a module. Migrations are in `@n8n/db` for every module:
the data-table migrations are in `packages/@n8n/db/src/migrations/`, but its
entities are in the module. The filter helper could use a table name
string, but the entities in `@n8n/db` give it the table prefix and
type-safe column names. The entities then register through `@n8n/db`, not
through the module `entities()` hook. The real choice is A or B.

### How each touch point reaches the code

"cli → module" means that cli imports the module package and calls it. That
direction is permitted. Data-table is the worked reference.

| Touch point | A: cli module | B: workspace module | Precedent for B |
| --- | --- | --- | --- |
| Workflow GET and PATCH | Direct call in cli | cli → module | Source control imports `DataTableRepository` (`source-control-export.service.ee.ts:22`) |
| Agent GET and PATCH | Direct call. Agents is a cli module (`packages/cli/src/modules/agents`) | cli → module | Same |
| List filter | `@n8n/db` helper (C) | `@n8n/db` helper (C) | None needed |
| Source control import and export | Direct call | cli → module | `source-control-import.service.ee.ts:70` imports from `@n8n/backend-module-data-table` |
| `.n8np` packages | Direct call | cli → module | `n8n-packages/entities/data-table/data-table-importer.ts:11` |
| User deletion with `transferId` | Handler in `OwnershipTransferHandlerRegistry` | Module registers in the same registry. No cli import | Same registry as `data-table.module.ts:19` (`transferAll`). This is the first packaged user of `deleteAllForUser` |
| Permissions | Scopes in `@n8n/permissions` | Same | Data-table depends on `@n8n/permissions` |
| Public API | Controller in `public-api/v1` | Controller in cli → module | `data-tables.public.controller.ts:61` |
| Option create: `workflow:update` on the resource | Direct `userHasScopes` | Module → cli through an adapter | See below |
| Telemetry event map | Direct | cli imports the event map type | `events/maps/relay.event-map.ts:2` |
| Admin settings page | editor-ui shell | `settingsPages` and `routes` in the module descriptor | `mcp-servers.module.ts`, `log-streaming.module.ts` |
| Picker on the workflow and Agent pages, filter bar | editor-ui shell | Shell imports the module components | `WorkflowsView.vue:61` imports `InsightsSummary` from `@n8n/frontend-module-insights` |

Data-table reaches cli only in the direction cli → module. cli loads it
lazily in `modules/modules.manifest.ts:9`. cli also imports it in about 40
files, for example source control export and import, `.n8np` packages and
the public API. The module calls no cli code. It registers its handlers in shared
registries from `@n8n/backend-services`.

**The one call in the other direction.** Option create checks
`workflow:update` or `agent:update` on one resource. That check includes the
sharing roles of the resource. Only `userHasScopes` in
`packages/cli/src/permissions.ee/check-access.ts:54` does it.
`ProjectScopeService.hasScopes` in `@n8n/backend-services` checks project
roles only. So in B the module declares an access adapter, and cli gives the
implementation in `modules.manifest.ts`. The apps module
(`AppBindingAdapters`) and the mcp-servers module (`McpServerAdapters`)
already do this (`modules.manifest.ts:14-55`).

**The frontend.** The descriptor surfaces that work today are `routes`,
`projectTabs`, `resources`, `modals`, `settingsPages`, `pushHandlers`,
`parameterInputs` and `runDataDisplayModes`
(`packages/@n8n/module-cli/frontend-module-guide.md`). The settings page fits
`settingsPages`. No surface puts a component into the workflow page, the
Agent page or the list filter bar. The shell imports those components from
the module package, the same as `WorkflowsView.vue` imports `InsightsSummary`
today.
The components take data through props and `@n8n/stores`, because they
cannot import `@/…`.

### The case for each option

| | A: cli module | B: workspace module (+ C) |
| --- | --- | --- |
| For | Every caller is in cli. The scope check is one direct call. No new package and no build step | The backend module guide sends new modules here. cli is the only caller, and data-table already proves each path. The frontend parts sit next to the backend parts |
| Against | The guide permits a cli module only when it depends on cli code, "which should be rare". A later move to a package costs a second change | One adapter for the scope check. A new package with its own build. cli imports the package statically, so the package loads also when the module is off |

**Recommendation: B, with the C split for the table code.** The module needs
only one thing from cli, the resource scope check, and the manifest adapter
already solves that for two modules. Every other touch point is a cli → module
call that data-table already makes. The product lead decides.

Plain words: put the feature in its own package, like data tables. cli calls
into it. The one question the module asks cli goes through an adapter that
two other modules already use.

## 3. How we extend it to support different types

### Decision: one type registry in code

Each type is one registry entry:

```ts
type PropertyTypeSpec = {
  valueColumn: 'optionId' | 'userId';
  multiple: boolean;
  valueSchema: (definition: Definition) => z.ZodType;
  filterOperators: Array<'eq' | 'in' | 'all'>;
  autocomplete: 'definitionOptions' | 'memberSearch';
};
```

| Type | Value column | Multiple | Validation | Filter operators | Autocomplete |
| --- | --- | --- | --- | --- | --- |
| single-select | `optionId` | no | Option id is in the definition and not archived, or a new label | `in` | Options from the definition |
| multi-select | `optionId` | yes | Each id is valid or a new label, no duplicates | `in` (any), `all` | Options from the definition |
| user | `userId` | no in v1 (rows ready for many) | User is an existing member | `eq`, `in` | Server member search |
| Tags (built-in) | `tag_entity` | yes | Name ≤ 24 characters | AND by name (today) | `GET /rest/tags` |

The same registry serves the API validation, the list filter and the
frontend picker. The frontend imports the shared parts from
`@n8n/api-types`.

**Worked example: owner.** An admin creates a definition with key `owner`
and type user. It is optional. A member sets it on a workflow, and the list
filters by it with `?properties[owner]=<userId>`. Owner has no special
storage and no product rules in v1.

### Worked example: add a type after v1

```text
Registry entry ─► Migration: nullable column + index ─► Picker component ─► Done
```

Free text is the first type after v1. Number and date use the same recipe.

1. Add the entry to the registry.
   - free text: `valueColumn: 'textValue'`, a length limit, trimmed,
     operators `eq` and `contains`, autocomplete from a new distinct-values
     endpoint, `GET /properties/:id/values?search=`. The endpoint returns
     only values from resources that the user can read.
   - number: `valueColumn: 'numberValue'`, `z.number()` with optional
     min and max on the definition, operators `eq`, `gt`, `lt`, `between`.
   - date: `valueColumn: 'dateValue'`, ISO date string in the API,
     operators `eq`, `gt`, `lt`, `between`.
2. Add a migration. It adds the nullable column and an index
   `(definitionId, <column>)`.
3. Extend the check constraint to the new column.
4. Add a picker: a text input, a number input or a date picker from the
   design system.

No existing row changes. No existing type changes.

Plain words: a new type is a small recipe. Add it to one list, add one
column, add one input. Everything else reads the list.

## 4. How autocomplete works for each type

### Decision: one combobox for all types

All pickers use `N8nCombobox2` from
`packages/frontend/@n8n/design-system/src/v2/components/Combobox`. The data
source changes by type:

| Type | Source | Where it filters | Limit |
| --- | --- | --- | --- |
| single-select, multi-select | Options in the definition response, plus "Create" | Client | Small list, at most a few hundred options |
| user | Existing member search (`GET /rest/users`) with paging | Server | Page size of the endpoint |
| Tags | `GET /rest/tags`, as today | Client | No limit today |

Notes:

- **Create at the time of add.** The select picker searches the options.
  When no option matches, it shows "Create <label>". The new label goes into
  the resource `PATCH` as `{ "label": "..." }`. The server finds or creates
  the option in the same transaction as the value. A label that matches an
  existing option without case returns that option. An abandoned picker
  therefore leaves no unused option.
- **Tags.** v1 keeps the current behaviour. `GET /rest/tags` returns all
  tags with no limit. This becomes slow at a few thousand tags. Move to a
  server search in phase 3.
- **Counts.** Any count must only include resources that the user can
  access. Tag usage counts today are instance-wide
  (`tag.repository.ts:48`). This shows tag names from projects that the user
  cannot open. New endpoints must not copy this.

### The filter bar: key first, then value

```text
[ + Filter ] ─► pick key (definitions, client filter) ─► pick value (by type source) ─► chip "Department: Finance"
```

1. The user opens the filter bar. The combobox lists the definitions that
   apply to the current list (workflows or Agents).
2. The user picks a key.
3. The combobox switches to the value source of that type.
4. The chip writes the filter into the URL as
   `?properties[department]=<optionId>`.

The filter bar offers no "Create": a filter reads options only.

The current tag URL holds ids, `?tags=<id>`, but the public API tag filter
uses names. The new property URL uses ids only. The frontend tag store is one
factory for tags and annotation tags
(`packages/frontend/editor-ui/src/features/shared/tags/tags.store.ts:34`).
The property store is a new store. It does not extend this factory.

Plain words: one picker everywhere. Options load at once, and a user can add
a missing one in place. Members load from the server as the user types.

## API shape

### Definitions

The endpoints exist in the internal REST API (`/rest/properties`) and in the
public API (`/api/v1/properties`). API key scopes apply to the public API
only.

| Method and path | Use | Scope |
| --- | --- | --- |
| `GET /properties` | List definitions with options | `property:read` |
| `POST /properties` | Create a definition | `property:create` |
| `PATCH /properties/:id` | Change label, options, required flag | `property:update` |
| `DELETE /properties/:id` | Archive the definition | `property:delete` |

### Values on resources

Workflow and Agent `GET` responses add `properties`:

```json
{
  "properties": {
    "department": { "type": "single-select", "value": { "id": "opt_1", "label": "Finance" } },
    "owner": { "type": "user", "value": { "id": "usr_9", "name": "Ada", "email": "ada@acme.com" } }
  }
}
```

Workflow and Agent `PATCH` accept `properties` as a partial map. A key set
to `null` clears the value. A select value is an option id or
`{ "label": "..." }` for a new option.

The public API updates a workflow with `PUT /workflows/:workflowId`
(`workflows.public.controller.ts:482`), a full replace. Tags use a separate
`PUT /workflows/:workflowId/tags`. Properties follow the tag behaviour: a
`PUT` without `properties` keeps the values. A `PUT` with `properties`
applies it as the same partial map, and accepts `{ "label": "..." }`.

### Option creation: one method, one check

Every new option goes through one service method,
`PropertyOptionService.findOrCreate(definitionId, label, actor, authority)`.
Three callers use it: the resource `PATCH` (and public `PUT`), the package
import and the source control pull. Admins also edit options through
`PATCH /properties/:id`.

`authority` is one of two things:

- **A resource.** The picker and the resource write pass the workflow or
  Agent. The check is `workflow:update` or `agent:update` on it.
- **An import.** An import applies the options of `properties.json` before
  any workflow exists on the target. The check is the scope of that import:
  `sourceControl:pull` for a pull, and the import scope of the package
  (`workflow:import` or `agent:import`) for a package.

The method runs three steps:

1. It checks the one rule for its `authority`.
2. It inserts the option with `.orIgnore()`, the idiom that `@n8n/db`
   already uses (`settings.repository.ts`). This emits `ON CONFLICT DO
   NOTHING` on Postgres and `INSERT OR IGNORE` on SQLite.
3. It reads the option by `labelKey` and returns it. It throws when no row
   exists, because SQLite `INSERT OR IGNORE` also ignores NOT NULL and CHECK
   failures.

The product lead expects a later permission that limits who can create a value. That
permission changes step 1 only.

### Validation

Validation returns HTTP 400 when:

- the key is unknown or archived,
- the key does not apply to this resource type,
- a select value is an unknown or archived option id,
- a user value is not an existing member,
- a user value holds more than one member,
- the request includes `properties` and a required property has no value
  after the write.

The required rule runs only when the request includes `properties`. Every
other save passes, including a create without `properties`. Such creates
come from the canvas, templates, CLI import, canvas paste, source control
pull and package import. When an admin marks a property required, existing
resources with no value show a "missing required" signal in the list and in
the API response. This follows the AGENTS.md principle of no friction for
the common case.

List filter: `?properties[department]=finance`. The API accepts an option id
or the option label. The label match is case-insensitive.

Existing tag endpoints keep their current behaviour.

Plain words: definitions have their own CRUD. Values ride along on the
workflow and Agent objects, so one `PATCH` saves everything, new options
included.

## Permissions and scopes

| Scope | Owner, admin | Member | API key (admin) | API key (member) |
| --- | --- | --- | --- | --- |
| `property:create`, `property:update`, `property:delete` | yes | no | yes | no |
| `property:read` | yes | yes | yes | yes |
| Write a value | Needs `workflow:update` or `agent:update` on the resource | same | same | same |
| Create an option at the time of add | Needs `workflow:update` or `agent:update` on the resource | same | same | same |

Facts today: `tag:*` is global. Members have `tag:create` but no
`tag:delete` (`packages/@n8n/permissions/src/roles/scopes/global-scopes.ee.ts:236`).
API keys use `tag:*`, `workflowTags:*` and `executionTags:*`
(`packages/@n8n/permissions/src/public-api-permissions.ee.ts:72`).

Work items:

1. Add the `property` resource to `packages/@n8n/permissions/src/constants.ee.ts`.
2. Add the scopes to the global role lists.
3. Add them to `custom-role-scopes.ee.ts` so custom roles can hold them.
   Copy the tag entry (`custom-role-scopes.ee.ts:198`), which maps tag scopes
   to View and Manage bundles.
4. Add them to the API key scope lists in `public-api-permissions.ee.ts`.
   Admin keys get all four `property:*` scopes. Member keys get
   `property:read` only, the same split as the member role.

A value write and an option create need no new scope. They use the update
scope of the resource, because a value is part of the resource.

Plain words: only admins shape the definitions. Anyone who can edit a
workflow or an Agent can set its values and add a missing option.

## Environment promotion: source control and packages

Properties travel with the work. Both paths carry definitions, options and
values.

| Item | Source control | `.n8np` packages |
| --- | --- | --- |
| Definitions and options | New `properties.json` | New property requirements in the package, next to tags |
| Values | In the workflow and Agent files | In the workflow and Agent files |
| Tags | `tags.json`, as today | Tag id and name, as today (`n8n-packages/entities/tag/`) |
| User values | Email address | Email address |

The file format of definitions and values depends on open decision 1, how a
property is identified across instances. The next section compares the two
options.

Rules that hold for both options:

1. The import applies definitions and options before the workflow and Agent
   files, so that values always find their definitions.
2. A source control pull archives local-only definitions. It never deletes
   them, because values reference them with `ON DELETE RESTRICT`. An archived
   definition stays in the file with `archivedAt` set.
3. A pull never archives an option. An import only adds options. Users
   create options on every instance at the time of add. If a pull archived
   them, validation would then reject values that exist on the target.
4. User values travel as email addresses. Source control already maps owners
   by email (`personalEmail`,
   `source-control.ee/types/source-control-context.ts:52`). The import maps each
   email to a member on the target. When no member matches, the value
   clears, and the import result lists it. A cleared required value shows
   "missing required" and never stops the import.
5. Values are part of the resource. A Git diff shows a value change, and a
   pull overwrites a value that someone changed on the target.

**Packages.** The packages module has an exporter, a requirements
extractor and an importer for each entity
(`n8n-packages/entities/tag/`). Properties need the same three parts.
Import options and the result shape follow the tag pattern: decisions on
missing and clashing items, and a list of skipped items in the result.

**Source control.** `properties.json` needs a new `SourceControlledFile`
type, `'properties'`, next to `'tags'` in
`packages/@n8n/api-types/src/schemas/source-controlled-file.schema.ts`.
Status, push and pull must handle it.

Plain words: a workflow that leaves dev with `department: Finance` and
`owner: ada@acme.com` arrives on prod with the same values. Ada must be a
member on prod, or the owner value clears.

## How a property is identified across instances

This is open decision 1. The product lead decides.

The question: when a workflow moves from dev to prod, how does prod know
which definition, option and user a value points at?

### Option A: ids travel (the tag pattern)

Packages carry tags by id and name today
(`n8n-packages/entities/tag/tag-import-decision.ts`). A missing tag is
created with its source id (`TagMissingMode.Create`). A clash follows
`TagConflictPolicy`: `skip`, `fail` or `rename`. Source control keys
`tags.json` by id. Properties copy this.

```json
// properties.json
{
  "4b1f0c2e-…": {
    "key": "department", "label": "Department", "type": "single-select",
    "options": { "9a7d31e0-…": "Finance", "c02e5b17-…": "Legal" }
  }
}
// workflow file
"properties": { "4b1f0c2e-…": ["9a7d31e0-…"], "71d0a9f3-…": ["ada@acme.com"] }
```

- **For:** the code pattern exists. An option rename on the source reaches
  the target.
- **Against:** with create at the time of add, both instances grow options
  on their own, so their ids never line up. Each same-name pair clashes once.
  `TagConflictPolicy.Rename` resolves a tag clash by re-keying the target
  tag to the package id. For an option, a re-key must also update every
  `property_value` row that holds the old id, under `ON DELETE RESTRICT`.
  The three conflict policies must be carried for definitions and again for
  options. Workflow files hold uuids, so a Git diff is hard to read.

### Option B: natural keys

A definition matches by `key`, which is fixed after create. An option
matches by label without case. A user matches by email. Ids stay local. The
import finds or creates.

```json
// properties.json
{
  "department": { "label": "Department", "type": "single-select", "options": ["Finance", "Legal"] }
}
// workflow file
"properties": { "department": ["Finance"], "owner": ["ada@acme.com"] }
```

- **For:** options that grow on both sides match by label, with no
  conflict. A Git diff reads as plain words. One lookup rule serves source
  control and packages. A missing option uses
  `PropertyOptionService.findOrCreate`, the same method as the picker.
- **Against:** an option renamed on the source arrives as a new option. The
  old option stays on the target with its values. Two conflicts remain, and
  each needs a rule:
  - **Type clash.** The key exists on both sides with a different type,
    for example single-select on dev and user on prod. Rule: the import
    drops the values of that property and lists them in the result. For the
    label and the required flag, the target keeps its own.
  - **Archived match.** The key or the label matches an archived definition
    or option on the target. Rule: the import treats it as missing for
    values. It drops the values and lists them. It does not unarchive.

### Comparison

[![Promotion: ids travel or natural keys](properties-design/promotion-identity.svg)](properties-design/promotion-identity.excalidraw)

Source: [`promotion-identity.excalidraw`](properties-design/promotion-identity.excalidraw).

| Question | A: ids travel | B: natural keys |
| --- | --- | --- |
| Options created on both sides | Ids diverge, each pair clashes once, a re-key updates value rows | Same label, same option |
| Same key created on both sides | Clash once, then a re-key | Match, or a type mismatch rule |
| Option rename on source | Reaches target | New option on target, old one stays |
| Conflict rules to build | Three policies, for definitions and options | Two rules: type clash (drop and list), archived match (drop and list) |
| Git diff of a workflow file | Uuids | Keys and labels |
| Existing code to copy | Tag import decision | Option `findOrCreate` |
| `properties.json` keyed by | Definition id | Definition key |
| Missing definition on the target | Created on import, needs `property:create` | Same |

### Who can create a missing definition

Both options create a missing definition on import. That needs
`property:create`, which only admins hold. What runs the import today:

- **Source control pull** needs `sourceControl:pull`. Only the owner and
  admin roles hold it (`global-scopes.ee.ts:78`). A pull can always create a
  definition.
- **Package import** runs as the caller, with a check for each entity it
  writes. For tags, `n8n-packages/engine/import-gates.ts:205` checks the
  API key scopes, and `entities/tag/tag-importer.ts:77` checks the user
  role with `hasGlobalScope`. Members can
  import (`workflow:import` API key scope), and members hold `tag:create`, so
  tags pass today. A member's import that needs a new definition fails the
  `property:create` check.

Recommendation for that case: the import drops the values of a missing
definition and lists them in the result, the same as
`TagMissingMode.DoNothing`. Options pass for members, because option create
needs the resource update scope only.

### Recommendation: B

Create at the time of add makes ids diverge by design. Option A then turns
each same-name pair into a conflict, and each re-key rewrites value rows. Option B matches what a user means
("Finance" on dev is "Finance" on prod) and keeps the files readable. The
rename cost is small: a rename is rare, and an admin can merge the old
option on the target. The product lead decides.

This choice also sets the source control format: `properties.json` keyed by
id (A) or by key (B).

Plain words: ids are local, names travel. Options grow on every instance, so
their names are the only thing that lines up.

## Versioning

Values are not versioned with workflow history. This is the same as tags
today: publish and rollback do not touch tags. Definitions are versioned in
source control.

## Telemetry

`num_tags`, `tag_count` and `User edited workflow tags` keep their meaning.
They count the Tags property only. Custom properties get new events through
the `@n8n/telemetry` registry.

## Out of scope for v1

- Free text, number and date types.
- Folder tags (`folder_tag`).
- Execution annotation tags (`annotation_tag_entity`).
- Project-level definitions.
- Built-in product rules for owner.
- Tags API as an alias of the properties API, and a data copy of tags into
  `property_value` (phase 3).

**Later: convert a tag family.** Many teams encode properties in tag names:
`tier:1`, `Tier 1`, `env-prod`. A conversion turns such a family into a
custom property with a dry-run report first. Open decision 2 covers whether
it is in v1.

## Open questions

### Q1. Do Tags keep AND-by-name filters, or move to ids?

| Option | For | Against |
| --- | --- | --- |
| A. Keep names in the public API, ids in the new API | No breaking change | Two filter shapes for one concept |
| B. Names everywhere | One shape | Case-sensitive names are fragile |

**Recommendation: A.** The public API and the n8n API node use names. We
change nothing there in v1.

### Q2. Is the limit of 50 custom properties per instance enough?

**Recommendation: keep 50.** The limit keeps the filter bar and the
definition response small. We raise it when a customer asks, with data.

### Q3. Does a `PATCH` with only `properties` make a new workflow version?

No answer is decided yet. What the code does today:
`WorkflowService.update` makes a new `versionId` and saves a history version
only when `nodes`, `connections`, `nodeGroups` or a versioned setting change
(`packages/cli/src/workflows/workflow.service.ts:750-773`). Otherwise it
keeps the current `versionId`. A `PATCH` that carries only `tags` therefore
makes no version, and a `PATCH` with only `properties` follows the same
path. A separate `PUT /workflows/:id/properties` route is therefore not
needed for this reason.

## Open decisions

1. **Identity across instances: A or B.** See the section above.
   Recommendation: B, natural keys. The product lead decides.
2. **Tag-family conversion (`tier:1` tags to a property).** "Promotion"
   meant environment promotion, so this conversion is no longer a v1 item.
   Recommendation: leave it out of v1. A script against the public API can
   do it.
3. **Recommendations not yet confirmed.** The body above does not apply
   them yet.
   - **No flag that locks an option list in v1.** Create at the time of add
     is the v1 behaviour. A lock is the later permission on option create.
   - **Tags stay outside the properties API.** No Tags view in the
     `properties` map. Tags already have their own API, and a view adds a
     second write path.
   - **One value table for each resource.** `workflow_property_value` and
     `agent_property_value`, each with a real FK and `ON DELETE CASCADE`. A
     deleted resource deletes its values, so no orphan sweep runs.
   - **A delete removes definitions and options, like tags.** No archive and
     no `archivedAt`. One rule is simpler, and tags already work this way.
   - **No `appliesTo`.** A definition applies to workflows and Agents. One
     less field to validate and to filter on.
   - **Member deletion: move to the owner of a personal transfer project.**
     The clear is settled: `ON DELETE CASCADE` removes the value row. The
     open part is the move. User deletion takes `transferId`, which is a
     project id (`users.controller.ts:197`). A module handler receives
     `deleteAllForUser(userId, { transferId, ctx })` before the account row
     goes (`ownership-transfer.service.ts:131`). The Agents module uses this
     hook (`modules/agents/register-user-deletion-handler.ts`). When the
     transfer project is a personal project, the value moves to its owner. A
     team project has no single member, so the value clears.
4. **Where the code lives.** Recommendation: a workspace module in
   `packages/modules/asset-properties`, with the entities, migrations and
   filter helper in `@n8n/db`. The product lead decides.
5. **MCP and Instance AI tag case handling.** Today MCP `update_workflow`
   and Instance AI handle tag case in different ways. Instance AI replaces
   all tags on a write. Recommendation: both use the `PATCH` partial map, and
   a tool never replaces all values. Tag writes through these tools match
   names case-insensitively before they create a new tag. This is a separate
   change.
