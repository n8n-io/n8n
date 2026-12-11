# Tags evolve into properties: technical design

Status: draft for review. This is the engineering addendum to the product
document (RFC option E). It describes how we build the feature. The product
document owns the scope and the behaviour.

## Summary

1. **Tags stay in their tables.** The built-in `Tags` property reads
   `tag_entity`, `workflows_tags` and `agents_tags`. v1 copies no data.
   Phase 3 moves the rows.
2. **Three normalised tables.** Values hold option ids or user ids in typed,
   indexed columns. No filter reads JSON.
3. **One type registry.** A new type is a registry entry, a nullable column
   and a picker.
4. **One method creates options.** `PropertyOptionService.findOrCreate`
   checks the authority of the caller. A unique index holds the case rule.
5. **Properties use the promotion paths that exist.** Source control and
   `.n8np` packages carry definitions, options and values. User values map
   by email.

```text
Property definition ─► Tags (built-in) ─► tag_entity + workflows_tags / agents_tags
                    └► Custom property ─► property_definition + property_option + property_value
```

## Terms

| Term | Meaning |
| --- | --- |
| Definition | The instance-level record of one property: key, label, type, required flag and `appliesTo`. Admins own it. |
| Option | One allowed value of a select property, with a local id. |
| Value | The value of one property on one resource. |
| Resource | A workflow or an Agent. |
| Promotion | Work moves between instances through source control or `.n8np` packages. |
| Natural key | A name that is the same on every instance: a definition `key`, an option label, a user email. |

## 1. Tags

The built-in `Tags` property reads and writes the current tag tables. Tag ids
are external keys. These consumers use them:

| Consumer | What it uses | Where |
| --- | --- | --- |
| Source control | `tags.json`, all tags keyed by id | `packages/cli/src/modules/source-control.ee/constants.ts:9` |
| Public API v1 | `tags: [{ id }]`, `GET/PUT /workflows/:id/tags` | `packages/cli/src/public-api/v1/controllers/workflows.public.controller.ts:927` |
| Workflow list filter (UI and public API) | `?tags=a,b`: names, exact, case-sensitive, AND | `workflows.public.controller.ts:128`, `packages/@n8n/db/src/repositories/workflow.repository.ts:1963` |
| CLI import, canvas paste, templates | Resolve by name, create missing tags | Old exports carry `tags: [{ id, name, createdAt, updatedAt }]` |
| `.n8np` packages, MCP, Instance AI | Tag ids and names | `n8n-packages/entities/tag/`, MCP `update_workflow` |
| n8n API node | Public API tag endpoints | `packages/nodes-base` |

Tag names are global, unique, case-sensitive and at most 24 characters
(`packages/@n8n/db/src/entities/tag-entity.ts:12`). Agents use `agents_tags`
(#43324, no UI yet) and the same filter shape (`agent.repository.ts:548`).
The appendix gives the cost of phase 3.

## 2. Storage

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

Rules:

- `key` is lower case, unique and fixed after create. An archived key blocks
  a new definition with the same key. Unarchive is the only way to reuse it.
- `appliesTo` is `workflow`, `agent` or `both`.
- `resourceType` is `workflow` or `agent`. `resourceId` has no FK, because
  it points at two tables. Reads join to live resources. A periodic sweep
  deletes orphan values.
- One row holds one value. A multi-select or user value has one row for each
  option or member. v1 allows one member, and the service enforces it.
- Each row sets exactly one typed column. A check constraint enforces this
  where the database supports it.
- `definitionId` and `optionId` use `ON DELETE RESTRICT`. The API and a pull
  archive definitions and options. They never delete them.
- `labelKey` is the lower-case label. The unique index
  `(definitionId, labelKey)` holds the case rule under concurrent creates.
- `userId` uses `ON DELETE CASCADE`, so a deleted member clears the value.
  This also covers `n8n user-management:reset` (`reset.ts:38`) and
  `n8n ldap:reset` (`ldap/reset.ts:126`), which skip the module handler.
  Open decision 3 covers a move to a transferee.

| Index | Use |
| --- | --- |
| `(definitionId, optionId, resourceType, resourceId)` | Filter by a select value (covering) |
| `(definitionId, userId, resourceType, resourceId)` | Filter by a user value (covering) |
| `(resourceType, resourceId)` | Load all values of one resource |
| Unique `(definitionId, resourceType, resourceId, optionId)` | No duplicate multi-select rows |
| Unique `(definitionId, labelKey)` on `property_option` | One option for each label, in any case |

**Single-value replace.** No index can hold "one row" for single-select and
user values. On Postgres, the service locks the workflow or Agent row
(`SELECT ... FOR UPDATE`). Then it deletes the old row and writes the new
row in one transaction. Without the lock, two writes under READ COMMITTED
can leave two rows. SQLite has no row locks and runs one write transaction
at a time, so it needs no lock.

**Ids, no JSON.** Values store option ids, so a rename changes one
`property_option` row. `ExecutionMetadata` is the precedent for key-value
rows (`packages/@n8n/db/src/entities/execution-metadata.ts`).

**Names.** Internal names use `assetProperty` (for example
`AssetPropertyDefinition`), because `properties` clashes with
`INodeProperties`. The API uses `properties`. Repositories follow the
composition rule in `AGENTS.md`, as `trusted-source.repository.ts` does.

### Read, write and filter

[![Read and write paths](properties-design/read-write-paths.svg)](properties-design/read-write-paths.excalidraw)

The SVGs in `docs/properties-design/` are hand-drawn. After an edit to an
`.excalidraw` file, export its SVG again from excalidraw.com. The Agent
paths are the same, through `agent.repository.ts`.

```sql
workflow.id IN (
  SELECT pv.resourceId FROM property_value pv
  WHERE pv.resourceType = 'workflow'
    AND pv.definitionId = :definitionId
    AND pv.optionId IN (:...optionIds)
)
```

Two keys add two `AND` clauses. The multi-select "all" operator adds
`GROUP BY pv.resourceId HAVING COUNT(DISTINCT pv.optionId) = :optionCount`,
as `applyTagsFilter` does.

| Path | Where | Reach |
| --- | --- | --- |
| Workflows | `applyFilters`, `workflow.repository.ts:1764` | `getManyQuery`, `getManyQueryWithSharingSubquery`, both UNION builders (`:982`, `:1346`) and the public API (`workflow-finder.service.ts:506`) |
| Agents | `agent.repository.ts:518` | Agent list |

Folders hold no values. When a property filter is on, the frontend hides
folders, as it does for tags (`WorkflowsView.vue:948`).
`FolderRepository.getManyQuery` (`folder.repository.ts:288`) ignores
`properties`. The legacy `WorkflowRepository` and `AgentRepository` call
`buildPropertyValueSubquery()` with plain parameters.

## 3. Where the code lives

This is open decision 4. The recommendation is B, with C.

[![Where it sits](properties-design/where-it-sits.svg)](properties-design/where-it-sits.excalidraw)

| Option | Location |
| --- | --- |
| A | A cli module: `packages/cli/src/modules/asset-properties` |
| B | A workspace module: `packages/modules/asset-properties/backend` and `/frontend`, like data-table. It never imports `packages/cli` or `@/…` |
| C (with A or B) | The entities, migrations and `buildPropertyValueSubquery()` stay in `@n8n/db`, because the list filter (`workflow.repository.ts:1764`) and the module share table and column names |

"cli → module" means that cli imports the module package and calls it.
Data-table is the reference. It calls no cli code, and cli loads it in
`modules.manifest.ts:9`.

| Touch point | A: cli module | B: workspace module | Precedent for B |
| --- | --- | --- | --- |
| Workflow GET and PATCH | Direct call | cli → module | `source-control-export.service.ee.ts:22` imports `DataTableRepository` |
| Agent GET and PATCH | Direct call (`packages/cli/src/modules/agents`) | cli → module | Same |
| List filter | `@n8n/db` helper (C) | `@n8n/db` helper (C) | None needed |
| Source control import and export | Direct call | cli → module | `source-control-import.service.ee.ts:70` imports `@n8n/backend-module-data-table` |
| `.n8np` packages | Direct call | cli → module | `n8n-packages/entities/data-table/data-table-importer.ts:11` |
| User deletion with `transferId` | Handler in `OwnershipTransferHandlerRegistry` | Module registers in the same registry | Data-table registers `transferAll` only (`data-table.module.ts:19`). Properties is the first packaged user of `deleteAllForUser` |
| Permissions | Scopes in `@n8n/permissions` | Same | Data-table depends on `@n8n/permissions` |
| Public API | Controller in `public-api/v1` | Controller in cli → module | `data-tables.public.controller.ts:61` |
| Option create: scope check on the resource | Direct `userHasScopes` | Module → cli through an adapter | See "Reverse call" |
| Telemetry event map | Direct | cli imports the event map type | `events/maps/relay.event-map.ts:2` |
| Admin settings page | editor-ui shell | `settingsPages` and `routes` in the module descriptor | `mcp-servers.module.ts`, `log-streaming.module.ts` |
| Picker and filter bar | editor-ui shell | Shell imports the module components | `WorkflowsView.vue:61` imports `InsightsSummary` from `@n8n/frontend-module-insights` |

**Reverse call.** Option create checks `workflow:update` or `agent:update` on
one resource, with its sharing roles. Only `userHasScopes`
(`packages/cli/src/permissions.ee/check-access.ts:54`) does this.
`ProjectScopeService.hasScopes` in `@n8n/backend-services` checks project
roles only. Proposal: the module declares an access adapter, and cli
implements it in `modules.manifest.ts`, as the apps and mcp-servers modules
do (`modules.manifest.ts:14-55`).

**Transactions.** A workflow `PATCH` opens no shared transaction.
`WorkflowService.update` calls `savePreparedUpdate` with no context
(`workflow.service.ts:616-626`). The Agent config and its tags are separate
writes (`agents-config.controller.ts:112-129`). Both callers need a
`txRunner.run` that holds the row lock, as Instance AI suggestions do
(`workflow-suggestion-actions.service.ts:182`).

**Frontend.** The settings page uses the `settingsPages` descriptor. No
descriptor reaches the workflow page, the Agent page or the filter bar
(`packages/@n8n/module-cli/frontend-module-guide.md`). So the shell imports
those components from the module package. They take data through props and
`@n8n/stores`.

| | A: cli module | B: workspace module (+ C) |
| --- | --- | --- |
| For | Every caller is in cli. The scope check is one direct call. No new package | The backend module guide sends new modules here. Data-table already proves each path. Frontend and backend parts sit together |
| Against | The guide permits a cli module only when it depends on cli code, "which should be rare". A later move costs a second change | One adapter. A new package with its own build. A static import loads the package also when the module is off (`source-control-export.service.ee.ts:22`). A lazy import after `moduleRegistry.isActive` avoids this (`check-access.ts:170-174`) |

Recommendation: B, with C. The module needs one thing from cli, the scope
check, and the adapter already solves that for two modules.

## 4. Types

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
| single-select | `optionId` | no | Active option id of the definition, or a new label | `in` | Options from the definition |
| multi-select | `optionId` | yes | Each id valid or a new label, no duplicates | `in` (any), `all` | Options from the definition |
| user | `userId` | no in v1 (rows ready for many) | Existing member | `eq`, `in` | Server member search |
| Tags (built-in) | `tag_entity` | yes | Name ≤ 24 characters | AND by name (today) | `GET /rest/tags` |

The registry serves API validation, the list filter and the picker. The
frontend imports the shared parts from `@n8n/api-types`. An `owner`
definition of type user needs no special storage. The list filters it with
`?properties[owner]=<userId>`.

To add a type after v1 (free text first, then number and date):

1. Add a registry entry. Free text: `textValue`, a length limit, `eq` and
   `contains`, and a distinct-values endpoint that returns only values the
   user can read. Number and date: `numberValue` or `dateValue`, with `eq`,
   `gt`, `lt` and `between`.
2. Add a migration with the nullable column, an index
   `(definitionId, <column>)` and the extended check constraint.
3. Add a picker from the design system.

No existing row or type changes.

## 5. Pickers and the filter bar

All pickers use `N8nCombobox2`
(`packages/frontend/@n8n/design-system/src/v2/components/Combobox`).

| Type | Source | Filters in | Limit |
| --- | --- | --- | --- |
| single-select, multi-select | Options in the definition response, plus "Create" | Client | A few hundred options |
| user | Member search (`GET /rest/users`) with paging | Server | Page size |
| Tags | `GET /rest/tags`, as today | Client | None today. Phase 3 moves it to a server search |

- **Create at the time of add.** With no match, the picker shows
  "Create \<label>". The resource `PATCH` sends `{ "label": "..." }`, and
  the server creates the option with the value. An abandoned picker leaves
  no option. A label that matches an active option in any case returns that
  option.
- **Archived options** show as disabled, with a hint
  (`Combobox.types.ts:14`). "Option creation" gives the rule.
- **Counts** include only resources that the user can access. Tag counts
  today are instance-wide (`tag.repository.ts:48`) and show names from
  hidden projects.

```text
[ + Filter ] ─► pick key ─► pick value (source by type) ─► chip "Department: Finance"
```

The chip writes `?properties[department]=<optionId>`. The filter bar has no
"Create", and the URL holds ids only. The property store is a new store,
separate from the tag store factory (`tags.store.ts:34`).

## 6. API

### Definitions

The REST API (`/rest/properties`) and the public API (`/api/v1/properties`)
have the same endpoints. API key scopes apply to the public API only.

| Method and path | Use | Scope |
| --- | --- | --- |
| `GET /properties` | List definitions with options | `property:read` |
| `POST /properties` | Create a definition | `property:create` |
| `PATCH /properties/:id` | Change label, options, required flag; unarchive | `property:update` |
| `DELETE /properties/:id` | Archive the definition | `property:delete` |

### Values

- `GET` on a workflow or Agent adds `properties`: a map from `key` to
  `{ type, value }`. A value is `{ id, label }` or `{ id, name, email }`.
- `PATCH` takes a partial map. `null` clears a key. A select value is an
  option id or `{ "label": "..." }`.
- The public API replaces a workflow with `PUT /workflows/:workflowId`
  (`workflows.public.controller.ts:482`). As with tags, a `PUT` without
  `properties` keeps the values. A `PUT` with `properties` applies the
  partial map.

### Option creation

`PropertyOptionService.findOrCreate(definitionId, label, actor, authority)`
creates every option. The callers are the resource `PATCH` and public `PUT`,
the package import and the source control pull. Admins edit options through
`PATCH /properties/:id`.

| Authority | Check |
| --- | --- |
| Resource | `workflow:update` or `agent:update` on the workflow or Agent |
| Import | The import scope: `sourceControl:pull`, or `workflow:import` / `agent:import` for a package. The import creates options before the workflow exists |

The import rule departs on purpose from the tag importer, which needs
instance-level `tag:create` (`tag-importer.ts:77`). Options follow the
picker, where any resource editor creates one. Keep the two rules apart.

The method checks the authority. Then it inserts with `.orIgnore()`, the
`@n8n/db` idiom (`settings.repository.ts`), and reads the option by
`labelKey`. The read throws when it finds no row, because SQLite
`INSERT OR IGNORE` also skips NOT NULL and CHECK failures.

**Archived match.** `findOrCreate` reports the match and never unarchives,
so an editor cannot revive an option that an admin removed. A resource
write returns HTTP 400, with the hint that an admin must unarchive the
option. An import drops the values and lists them.

A later permission on option create changes only the authority check.

### Validation

The API returns HTTP 400 when:

- the key is unknown or archived,
- the key does not apply to the resource type,
- a select value is an unknown or archived option id,
- a user value is not an existing member, or holds more than one member,
- the request includes `properties`, and a required property has no value
  after the write.

The required rule runs only on requests that include `properties`. Other
saves pass: canvas, template, CLI import, paste, pull and package import.
The resource then shows "missing required" in the list and in the API.

The list filter `?properties[department]=finance` takes an option id or a
label in any case. Tag endpoints keep their behaviour.

## 7. Permissions

| Scope | Owner, admin | Member | API key (admin) | API key (member) |
| --- | --- | --- | --- | --- |
| `property:create`, `property:update`, `property:delete` | yes | no | yes | no |
| `property:read` | yes | yes | yes | yes |
| Write a value, create an option | `workflow:update` or `agent:update` on the resource | same | same | same |

Members have `tag:create` but no `tag:delete` (`global-scopes.ee.ts:236`).
The new scopes go into `constants.ee.ts`, the global role lists,
`custom-role-scopes.ee.ts` (copy the tag entry at `:198`) and
`public-api-permissions.ee.ts`.

## 8. Promotion

Values travel in the workflow and Agent files on both paths.

| | Source control | `.n8np` packages |
| --- | --- | --- |
| Definitions and options | `properties.json`, with a new `SourceControlledFile` type `'properties'` (`packages/@n8n/api-types/src/schemas/source-controlled-file.schema.ts`). Status, push and pull handle it | Property requirements, an exporter and an importer, as for tags (`n8n-packages/entities/tag/`) |

Rules for both identity options:

1. The import applies definitions and options before the workflow and Agent
   files.
2. A pull archives local-only definitions. The file keeps them with
   `archivedAt` set.
3. An import only adds options. Users create options on every instance, so
   an archive on pull would reject values that exist.
4. User values travel as email addresses, as source control maps owners
   (`source-control.ee/types/source-control-context.ts:52`). When no member
   matches, the value clears and the import result lists it. A cleared
   required value never stops the import.
5. A pull overwrites a value that someone changed on the target.

Example: `department: Finance` and `owner: ada@acme.com` leave dev and
arrive on prod. If Ada has no account on prod, the owner value clears.

## 9. Identity across instances

This is open decision 1. The recommendation is B.

- **A: ids travel**, as the tag import does (`tag-import-decision.ts`). A
  missing item gets its source id (`TagMissingMode.Create`). A clash follows
  `TagConflictPolicy` (`skip`, `fail`, `rename`). A workflow file holds
  `{ "4b1f…": ["9a7d…"] }`.
- **B: natural keys.** A definition matches by `key`, an option by label in
  any case, and a user by email. Ids stay local, and the import finds or
  creates. A workflow file holds
  `{ "department": ["Finance"], "owner": ["ada@acme.com"] }`.

[![Promotion: ids travel or natural keys](properties-design/promotion-identity.svg)](properties-design/promotion-identity.excalidraw)

| Question | A: ids travel | B: natural keys |
| --- | --- | --- |
| Options created on both sides | Ids diverge. Each pair clashes once, and a re-key updates value rows under `ON DELETE RESTRICT` | Same label, same option |
| Same key created on both sides | Clash once, then a re-key | Match, or the type clash rule |
| Option rename on source | Reaches the target | New option on the target. The old one stays |
| Conflict rules to build | Three policies, for definitions and options | Two: type clash, archived match |
| Git diff of a workflow file | Uuids | Keys and labels |
| Code to copy | Tag import decision | Option `findOrCreate` |
| `properties.json` keyed by | Definition id | Definition key |
| Missing definition on the target | Created on import, needs `property:create` | Same |

Option B conflict rules:

- **Type clash.** The key has a different type on each side. The import
  drops the values of that property and lists them. The target keeps its
  label and required flag.
- **Archived match.** The key or the label matches an archived definition or
  option on the target. The import drops the values, lists them and never
  unarchives. A re-import applies the values after an admin fixes the item.

**Missing definitions.** Both options need the admin-only `property:create`
to create one. A pull always has it, because only owners and admins hold
`sourceControl:pull` (`global-scopes.ee.ts:78`). A package import runs as
the caller. It checks API key scopes (`import-gates.ts:205`) and the user
role (`tag-importer.ts:77`), so a member import fails. Recommendation: a
member import drops those values and lists them, as
`TagMissingMode.DoNothing` does. Options still pass with the import scope.

**Why B.** Create at the time of add makes ids diverge, so A turns each
same-name pair into a conflict and a value-row rewrite. B matches what users
mean ("Finance" on dev is "Finance" on prod) and keeps the files readable.
A rename is rare, and an admin can merge the old option on the target.

## 10. Versioning and telemetry

Values have no workflow-history versions, the same as tags: publish and
rollback leave them as they are. Source control versions the definitions.

`num_tags`, `tag_count` and `User edited workflow tags` count the Tags
property only. Custom properties get new events in the `@n8n/telemetry`
registry.

## Open question

**Q1. Does a `PATCH` with only `properties` make a new workflow version?**
The code today says no:

- `WorkflowService.update` makes a new `versionId` only when `nodes`,
  `connections`, `nodeGroups` or a versioned setting change
  (`workflow.service.ts:750-773`). A properties-only `PATCH` keeps the
  `versionId`, as a tags-only `PATCH` does.
- Every update sets `updatedAt` (`:818-819`).
- The optimistic lock compares a checksum of `name`, `description`, `nodes`,
  `connections`, `settings`, `meta`, `pinData`, `isArchived`,
  `activeVersionId` and `nodeGroups` (`workflow-checksum.ts:29-40`).
  Properties are outside it, so a properties-only write leaves other editors
  unblocked.

So the version needs no separate `PUT /workflows/:id/properties` route.
Still to verify: whether the frontend sends `expectedChecksum` on a
properties-only save.

## Open decisions

The product lead decides each item.

1. **Identity across instances.** Recommendation: B, natural keys.
2. **Tag-family conversion** (`tier:1` tags to a property). Recommendation:
   leave it out of v1. A script against the public API can do it.
3. **Recommendations that the body does not apply yet:**
   - No option-list lock in v1. A lock is the later permission on option
     create.
   - Tags stay outside the properties API. A Tags view adds a second write
     path.
   - One value table for each resource with `ON DELETE CASCADE`, and no
     orphan sweep.
   - Real delete in place of archive, as tags do. One rule is simpler. The
     body uses archive until this is confirmed.
   - No `appliesTo`. A definition applies to workflows and Agents. One less
     field to validate and filter.
   - Member deletion: move the value to the owner of a personal transfer
     project. `transferId` is a project id (`users.controller.ts:197`) and
     reaches `deleteAllForUser` (`ownership-transfer.service.ts:131`). A team
     project clears the value.
4. **Where the code lives.** Recommendation: B, a workspace module, with the
   table code in `@n8n/db`.
5. **Tag filters.** Recommendation: names in the public API and ids in the
   new API, because a change to names breaks callers.
6. **The limit of 50 custom properties.** Recommendation: keep 50. It keeps
   the filter bar and the definition response small.
7. **MCP and Instance AI tag case handling.** Recommendation, as a separate
   change: both use the `PATCH` partial map and match tag names in any case.

## Appendix: the cost of phase 3

Phase 3 moves the tag rows and makes the tags API an alias of the properties
API.

- **About 45 production call sites** read or write tags directly.
- **Silent loss of writes.** A workflow create sets `newWorkflow.tags`
  (`workflow-creation.service.ts:259`), and `save` writes `workflows_tags`
  through the ManyToMany cascade (`workflow.repository.ts:516`). Without the
  relation, the save passes and writes no tag row.
- **Case twins.** Tag names are case-sensitive, and option labels are unique
  in any case. `Prod` and `prod` must merge, and someone picks the label.
- **Folder tags.** `folder_tag` has no property equivalent.
- **One Postgres transaction.** Postgres runs all pending migrations in one
  transaction under an advisory lock (`db-connection.ts:208-252`). The tag
  copy must run outside the schema migration.
