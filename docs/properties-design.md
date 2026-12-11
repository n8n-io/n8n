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
   or user ids in typed, indexed columns. No filter reads JSON.
5. **One type registry in code.** A new type is a registry entry, a nullable
   column and a picker.
6. **Properties travel with environment promotion.** Definitions and values
   move with source control and with `.n8np` packages. User values travel as
   email addresses.

```text
Property definition ─► Tags (built-in)  ─► tag_entity + workflows_tags / agents_tags
                    └► Custom property  ─► property_definition + property_option + property_value
```

Plain words: tags keep their data and their ids. New properties get their own
tables, and they move between instances with the work.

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
- A property can be required. The required rule runs only when a request
  includes `properties`.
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

Tag names are global, unique and case-sensitive, with a maximum of 24
characters (`packages/@n8n/db/src/entities/tag-entity.ts:12`).

**Agents.** Agents already have `agents_tags` in the backend (added in
#43324), with no UI. The Tags property for Agents reads that table. Agent
filters already use the same subquery shape
(`packages/cli/src/modules/agents/repositories/agent.repository.ts:548`).

Phase 3 moves the tag rows into the property tables. Its cost is in the
appendix.

Plain words: tags do not move in v1. The Tags property is a new face on the
old tables, so every id that exists today stays valid.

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
- `resourceType` is `workflow` or `agent`. `resourceId` has no FK, because
  it points at two tables. Reads join to live resources, and a periodic
  sweep deletes orphan values.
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
- `userId` references `user` with `ON DELETE CASCADE`: the value clears,
  and a row delete has no conflict with the check constraint. The FK must
  handle `n8n user-management:reset` (`reset.ts:38`) and `n8n ldap:reset`
  (`ldap/reset.ts:126`), which skip the module handler. When a transfer
  applies, the handler moves the value before the delete.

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

We do not use a JSON column. `ExecutionMetadata` is the precedent for
key-value rows (`packages/@n8n/db/src/entities/execution-metadata.ts`).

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
operator adds `GROUP BY pv.resourceId HAVING COUNT(DISTINCT pv.optionId) =
:optionCount`, the same shape as `applyTagsFilter`.

The filter goes into two places:

| Path | File | Reach |
| --- | --- | --- |
| Workflows | `applyFilters`, `packages/@n8n/db/src/repositories/workflow.repository.ts:1764` | `getManyQuery` and `getManyQueryWithSharingSubquery` call it. Both UNION builders (`:982`, `:1346`) and the public API (`workflow-finder.service.ts:506`) get the filter from this one change |
| Agents | `agent.repository.ts:518` | Agent list |

**Folders.** Folders have no property values. As with tags
(`WorkflowsView.vue:948`), the frontend hides folders when a property filter
is on, and `FolderRepository.getManyQuery` (`folder.repository.ts:288`)
ignores the `properties` key.

The legacy `WorkflowRepository` and `AgentRepository` call
`buildPropertyValueSubquery()` with plain parameters, because the filter is
part of their query.

Plain words: one row for each value, ids instead of labels, indexes for the
two questions we ask ("which resources have X" and "what does this resource
have"). The list filter is a subquery, like the tag filter today.

## Where the code lives

### Recommendation: a workspace module, with the table code in `@n8n/db`

[![Where it sits](properties-design/where-it-sits.svg)](properties-design/where-it-sits.excalidraw)

Source: [`where-it-sits.excalidraw`](properties-design/where-it-sits.excalidraw).
The SVGs in this folder are hand-drawn, not Excalidraw exports. The
`.excalidraw` file is the source. After an edit, export each SVG again from
excalidraw.com.

Two options, A and B, plus a split C that applies to both:

- **A: cli module.** `packages/cli/src/modules/asset-properties`.
- **B: workspace module.** `packages/modules/asset-properties/backend` and
  `/frontend`, like `packages/modules/data-table/backend`. A backend module
  never imports `packages/cli`. A frontend module never imports `@/…`, the
  editor-ui shell.
- **C: a split.** The entities, migrations and `buildPropertyValueSubquery()`
  stay in `@n8n/db` and register there, because the list filter
  (`workflow.repository.ts:1764`) and the module repositories share their
  table names and typed column names.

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
| User deletion with `transferId` | Handler in `OwnershipTransferHandlerRegistry` | Module registers in the same registry. No cli import | Same registry. Data-table registers `transferAll` only (`data-table.module.ts:19`). Properties is the first packaged module to register `deleteAllForUser` |
| Permissions | Scopes in `@n8n/permissions` | Same | Data-table depends on `@n8n/permissions` |
| Public API | Controller in `public-api/v1` | Controller in cli → module | `data-tables.public.controller.ts:61` |
| Option create: `workflow:update` on the resource | Direct `userHasScopes` | Module → cli through an adapter | See below |
| Telemetry event map | Direct | cli imports the event map type | `events/maps/relay.event-map.ts:2` |
| Admin settings page | editor-ui shell | `settingsPages` and `routes` in the module descriptor | `mcp-servers.module.ts`, `log-streaming.module.ts` |
| Picker on the workflow and Agent pages, filter bar | editor-ui shell | Shell imports the module components | `WorkflowsView.vue:61` imports `InsightsSummary` from `@n8n/frontend-module-insights` |

Data-table reaches cli only in the direction cli → module. cli loads it in
`modules.manifest.ts:9` and imports it in many places, for example the rows
above and `check-access.ts:174`. The module calls no cli code.

**The one call in the other direction (proposal).** Option create checks
`workflow:update` or `agent:update` on one resource. That check includes the
sharing roles of the resource. Only `userHasScopes` in
`packages/cli/src/permissions.ee/check-access.ts:54` does it.
`ProjectScopeService.hasScopes` in `@n8n/backend-services` checks project
roles only. The proposal: the module declares an access adapter, and cli
gives the implementation in `modules.manifest.ts`, as the apps and
mcp-servers modules do (`modules.manifest.ts:14-55`). This is a design
proposal, and the product lead can change it.

**Transaction ownership (verified).** `WorkflowService.update` calls
`savePreparedUpdate(prepared)` with no context, so a workflow `PATCH` opens
no shared transaction today (`workflow.service.ts:616-626`).
`savePreparedUpdate` accepts a context. Instance AI suggestions call it
inside a transaction with row locks
(`workflow-suggestion-actions.service.ts:182`). The Agent config update and
its tag write are separate writes with no shared transaction
(`agents-config.controller.ts:112-129`). So the property write needs a new
`txRunner.run` in both callers, and the module locks the row inside it.

**The frontend.** The settings page fits the `settingsPages` descriptor
surface. No surface puts a component into the workflow page, the Agent page
or the filter bar (`packages/@n8n/module-cli/frontend-module-guide.md`), so
the shell imports those components from the module package. The components
take data through props and `@n8n/stores`, because they cannot import `@/…`.

### The case for each option

| | A: cli module | B: workspace module (+ C) |
| --- | --- | --- |
| For | Every caller is in cli. The scope check is one direct call. No new package and no build step | The backend module guide sends new modules here. cli is the only caller, and data-table already proves each path. The frontend parts sit next to the backend parts |
| Against | The guide permits a cli module only when it depends on cli code, "which should be rare". A later move to a package costs a second change | One adapter for the scope check. A new package with its own build. A static import in cli loads the package also when the module is off. `source-control-export.service.ee.ts:22` imports data-table this way. `check-access.ts:170-174` shows the other way: a lazy import after `moduleRegistry.isActive('data-table')` |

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

The registry serves API validation, the list filter and the picker. The
frontend imports the shared parts from `@n8n/api-types`.

**Worked example: owner.** An admin creates an optional definition `owner`
of type user. A member sets it, and the list filters by
`?properties[owner]=<userId>`. Owner has no special storage or rules.

### Worked example: add a type after v1

```text
Registry entry ─► Migration: nullable column + index ─► Picker component ─► Done
```

Free text is the first type after v1. Number and date use the same recipe.

1. Add the entry to the registry. Free text: `textValue`, a length limit,
   operators `eq` and `contains`, and a distinct-values endpoint that returns
   only values the user can read. Number and date: `numberValue` or
   `dateValue`, operators `eq`, `gt`, `lt`, `between`.
2. Add a migration with the nullable column and an index
   `(definitionId, <column>)`. Extend the check constraint.
3. Add a picker from the design system.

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

- **Create at the time of add.** When no option matches, the picker shows
  "Create <label>". The label goes into the resource `PATCH` as
  `{ "label": "..." }`, and the server finds or creates the option with the
  value. An abandoned picker leaves no unused option.
- **Tags.** `GET /rest/tags` returns all tags with no limit, as today. Move
  to a server search in phase 3.
- **Counts.** Any count must only include resources that the user can
  access. Tag usage counts today are instance-wide
  (`tag.repository.ts:48`). This shows tag names from projects that the user
  cannot open. New endpoints must not copy this.

### The filter bar: key first, then value

```text
[ + Filter ] ─► pick key (definitions, client filter) ─► pick value (by type source) ─► chip "Department: Finance"
```

The chip writes the filter into the URL as
`?properties[department]=<optionId>`. The filter bar offers no "Create". The property URL uses ids only. The
property store is a new store, not an extension of the tag store factory
(`tags.store.ts:34`).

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
- **An import (lead decision).** The check is the scope of the import
  itself: `sourceControl:pull` for a pull, and the package import scope
  (`workflow:import` or `agent:import`) for a package. Reason: the import
  creates definitions and options before any workflow exists on the target.
  This departs on purpose from the tag importer, which requires
  instance-level `tag:create` (`tag-importer.ts:76`). Options follow the
  picker, where any resource editor creates an option, so a project-level
  `workflow:import` or `agent:import` can create options. Do not align this
  with the tag importer.

The method checks the rule for its `authority`. Then it inserts with
`.orIgnore()`, the existing `@n8n/db` idiom (`settings.repository.ts`), and
reads the option by `labelKey`. The read throws when it finds no row,
because SQLite `INSERT OR IGNORE` also ignores NOT NULL and CHECK failures.

**Archived match (lead decision).** `findOrCreate` never unarchives. When
the label matches an archived option, the server returns HTTP 400: the
option is archived, and an admin must unarchive it with
`PATCH /properties/:id`. Reason: a resource editor must not revive an option
that an admin removed. The picker shows archived options as disabled, with
the same hint, so that no user types a label and gets a bare error.

The product lead expects a later permission that limits who can create a
value. That permission changes the authority check only.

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
other save passes, for example canvas, template, CLI import, paste, pull
and package import. A resource with no required value shows "missing
required" in the list and in the API response. This follows the AGENTS.md
principle of no friction for the common case.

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

For comparison, members have `tag:create` but no `tag:delete`
(`global-scopes.ee.ts:236`).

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

The file format depends on open decision 1 (next section). Rules that hold
for both options:

1. The import applies definitions and options before the workflow and Agent
   files, so that values always find their definitions.
2. A source control pull archives local-only definitions. It never deletes
   them, because values reference them with `ON DELETE RESTRICT`. An archived
   definition stays in the file with `archivedAt` set.
3. A pull never archives an option. An import only adds options. Users
   create options on every instance at the time of add. If a pull archived
   them, validation would then reject values that exist on the target.
4. User values travel as email addresses, as source control already maps
   owners (`source-control.ee/types/source-control-context.ts:52`). When no
   member matches, the value clears and the import result lists it. A
   cleared required value never stops the import.
5. Values are part of the resource. A Git diff shows a value change, and a
   pull overwrites a value that someone changed on the target.

**Packages.** Properties need an exporter, a requirements extractor and an
importer, the same as tags (`n8n-packages/entities/tag/`).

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

File shape: `properties.json` is keyed by definition id, and a workflow
file holds `{ "4b1f…": ["9a7d…"] }`.

- **For:** the code pattern exists. An option rename on the source reaches
  the target.
- **Against:** both instances grow options on their own, so their ids never
  line up. Each same-name pair clashes once. `TagConflictPolicy.Rename`
  re-keys the target to the package id, but for an option the re-key must
  also update every `property_value` row under `ON DELETE RESTRICT`. Three
  policies apply to definitions and to options. Uuids make Git diffs hard to
  read.

### Option B: natural keys

A definition matches by `key`, which is fixed after create. An option
matches by label without case. A user matches by email. Ids stay local. The
import finds or creates.

File shape: `properties.json` is keyed by `key`, and a workflow file holds
`{ "department": ["Finance"], "owner": ["ada@acme.com"] }`.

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
  - **Archived match (lead decision).** The key or the label matches an
    archived definition or option on the target. No import unarchives. The
    import drops the values and lists them in the result, the same as a
    missing item. A member import also cannot unarchive a definition,
    because that needs the admin-only `property:update`. An admin fixes the
    item on the target, and a re-import then applies the values.

### Comparison

[![Promotion: ids travel or natural keys](properties-design/promotion-identity.svg)](properties-design/promotion-identity.excalidraw)

Source: [`promotion-identity.excalidraw`](properties-design/promotion-identity.excalidraw).

| Question | A: ids travel | B: natural keys |
| --- | --- | --- |
| Options created on both sides | Ids diverge, each pair clashes once, a re-key updates value rows | Same label, same option |
| Same key created on both sides | Clash once, then a re-key | Match, or the type clash rule |
| Option rename on source | Reaches target | New option on target, old one stays |
| Conflict rules to build | Three policies, for definitions and options | Two rules: type clash (drop and list), archived match (drop and list) |
| Git diff of a workflow file | Uuids | Keys and labels |
| Existing code to copy | Tag import decision | Option `findOrCreate` |
| `properties.json` keyed by | Definition id | Definition key |
| Missing definition on the target | Created on import, needs `property:create` | Same |

### Who can create a missing definition

Both options create a missing definition on import, which needs the
admin-only `property:create`:

- **Source control pull** needs `sourceControl:pull`, which only owner and
  admin hold (`global-scopes.ee.ts:78`). A pull can always create one.
- **Package import** runs as the caller. For tags it checks API key scopes
  (`import-gates.ts:205`) and the user role (`tag-importer.ts:77`). A member
  can import, but fails `property:create`.

Recommendation: a member import drops the values of a missing definition
and lists them, the same as `TagMissingMode.DoNothing`. Options still pass,
because an import creates options with the import scope.

### Recommendation: B

Create at the time of add makes ids diverge by design, so option A turns
each same-name pair into a conflict and a value-row rewrite. Option B
matches what a user means ("Finance" on dev is "Finance" on prod) and keeps
the files readable. A rename is rare, and an admin can merge the old option
on the target. The product lead decides.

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

- Execution annotation tags (`annotation_tag_entity`).
- Project-level definitions.

## Open questions

### Q1. Does a `PATCH` with only `properties` make a new workflow version?

No answer is decided yet. What the code does today (verified):

- **Version.** `WorkflowService.update` makes a new `versionId` only when
  `nodes`, `connections`, `nodeGroups` or a versioned setting change
  (`workflow.service.ts:750-773`). A `PATCH` with only `properties` keeps
  the `versionId`, the same as one with only `tags`.
- **`updatedAt`.** The update always sets `updatedAt` (`:818-819`), so a
  `PATCH` with only `properties` changes it.
- **Optimistic lock.** The conflict check compares a checksum of `name`,
  `description`, `nodes`, `connections`, `settings`, `meta`, `pinData`,
  `isArchived`, `activeVersionId` and `nodeGroups`
  (`workflow-checksum.ts:29-40`). Properties are not in the list, so a
  properties-only write does not trip the check for another editor.

So a separate `PUT /workflows/:id/properties` route is not needed for the
version.

## Open decisions

1. **Identity across instances: A or B.** See the section above.
   Recommendation: B, natural keys. The product lead decides.
2. **Tag-family conversion (`tier:1` tags to a property).** "Promotion"
   meant environment promotion, so this conversion is no longer a v1 item.
   Recommendation: leave it out of v1. A script against the public API can
   turn a family such as `tier:1`, `Tier 1` into a property.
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
     The clear is settled by `ON DELETE CASCADE`. `transferId` is a project
     id (`users.controller.ts:197`), and a module handler receives it in
     `deleteAllForUser` before the account row goes
     (`ownership-transfer.service.ts:131`). A personal project has one owner
     to move the value to. A team project has none, so the value clears.
4. **Where the code lives.** Recommendation: a workspace module in
   `packages/modules/asset-properties`, with the entities, migrations and
   filter helper in `@n8n/db`. The product lead decides.
5. **Tag filters keep names in the public API.** The public API and the n8n
   API node filter tags by name. The new API uses ids. Recommendation: keep
   both shapes in v1, because a change to names breaks callers.
6. **The limit of 50 custom properties.** Recommendation: keep 50. It keeps
   the filter bar and the definition response small. Raise it when a
   customer asks, with data.
7. **MCP and Instance AI tag case handling.** The two handle tag case in
   different ways, and Instance AI replaces all tags on a write.
   Recommendation, as a separate change: both use the `PATCH` partial map,
   and tag writes match names without case before they create a tag.

## Appendix: the cost of phase 3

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
