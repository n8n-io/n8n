# Tags evolve into properties: technical design

Status: draft for review. Scope: RFC option E.

## Summary: four decisions

1. **Tags stay where they are.** The built-in `Tags` property reads the
   current `tag_entity` table and its join tables. v1 copies no data.
2. **"Migration" means promotion.** An admin turns a `key:value` tag family,
   such as `tier:1`, into a custom property. A dry-run report comes first.
3. **Custom properties use three normalised tables.** Values hold option ids,
   user ids or text in typed columns. Filters use indexed columns, and no
   filter reads JSON.
4. **One type registry in code.** A type supplies its value column, its Zod
   schema, its filter operators and its autocomplete source. A new type is a
   registry entry, a nullable column and a picker.

```text
Property definition ─► Tags (built-in)  ─► tag_entity + workflows_tags / agents_tags
                    └► Custom property  ─► property_definition + property_option + property_value
```

Plain words: tags keep their data and their ids. New properties get their own
small set of tables. Each type plugs in at one place.

## Terms

| Term | Meaning |
| --- | --- |
| Property | A key with a type, allowed values, a required flag and `appliesTo`. |
| Definition | The instance-level record of one property. Admins own it. |
| Option | One allowed value of a select property. It has a stable id. |
| Value | The value of one property on one workflow or one Agent. |
| Resource | A workflow or an Agent. |
| Promotion | The admin flow that turns a tag family into a custom property. |

## Product scope (fixed by the RFC)

- Definitions are instance-level only. The limit is 50 custom properties.
- Only admins create, edit and archive definitions.
- v1 types: single-select, multi-select, user (one member), free text with a
  length limit. Later types: number, date.
- `Tags` is the first built-in property. Its vocabulary is open: any user with
  `tag:create` adds values.
- The API comes first. The UI uses the same endpoints.

## 1. How we migrate current tags

### Decision: the Tags property is a view over the current tables

The built-in `Tags` property reads and writes `tag_entity`, `workflows_tags`
and `agents_tags`. v1 copies no rows into `property_value`.

The reason is that tag ids are stable external keys. These consumers depend
on them:

| Consumer | What it uses | Where |
| --- | --- | --- |
| Source control | `tags.json`, all tags keyed by id | `packages/cli/src/modules/source-control.ee/constants.ts:9` |
| Public API v1 | `tags: [{ id }]`, `GET/PUT /workflows/:id/tags` | `packages/cli/src/public-api/v1/controllers/workflows.public.controller.ts:927` |
| Public API list filter | `?tags=a,b`, names, exact, case-sensitive, AND | `workflows.public.controller.ts:128`, `packages/@n8n/db/src/repositories/workflow.repository.ts:1959` |
| CLI import, canvas paste, templates | Resolve by name, create missing tags | Old exports carry `tags: [{ id, name, createdAt, updatedAt }]` |
| `.n8np` packages, MCP, Instance AI | Tag ids and names | n8n packages module, MCP `update_workflow` |
| n8n API node | Public API tag endpoints | `packages/nodes-base` |

A copy gives users nothing new. It breaks every row in the table above, or it
needs an id map for each one.

Facts about tags today:

- `tag_entity.name` is global, unique and case-sensitive, with a maximum of
  24 characters (`packages/@n8n/db/src/entities/tag-entity.ts:12`).
- Join tables: `workflows_tags`, `folder_tag`, `agents_tags`
  (`packages/@n8n/db/src/entities/agent-tag-mapping.ts:5`).
- Execution annotation tags (`annotation_tag_entity`) are a separate system.
- `GET /rest/tags?withUsageCount=true` counts usage across the whole instance
  (`packages/@n8n/db/src/repositories/tag.repository.ts:54`). It has no page
  limit.

**Agents.** Agents already have `agents_tags` in the backend (added in
#43324), with no UI. The Tags property for Agents reads that table. Agent
filters already use the same subquery shape
(`packages/cli/src/modules/agents/repositories/agent.repository.ts:548`).

**Later (phase 3).** The tags API becomes an alias of the properties API. We
keep the old tag endpoints and the old response shape.

Plain words: tags do not move. The Tags property is a new face on the old
tables, so every id that exists today stays valid.

### Promotion: from a tag family to a custom property

Many teams encode properties in tag names: `tier:1`, `Tier 1`, `env-prod`.
Promotion moves these into a real property. v1 is a scripted API flow with a
dry-run report. A built-in UI action comes later.

```text
1. Admin picks tags   ─► 2. Dry run            ─► 3. Admin confirms  ─► 4. Apply
   (pattern or list)      report: mapping,         merge list,          create definition,
                          conflicts, counts        conflict choices     options, values;
                                                                        remove old tags (optional)
```

Steps:

1. The admin selects source tags by a pattern (`tier:*`) or by a list of
   tag ids.
2. The admin gives the target key, label and type.
3. The server maps each tag name to an option. The match is
   case-insensitive and ignores spaces and separators.
4. The server returns a dry-run report. The report lists the proposed
   options, the merge groups, the resource count for each option and each
   conflict.
5. The admin confirms the merge list and a choice for each conflict.
6. The server applies all writes in one transaction.
7. Optional: the server removes the old tags from the promoted resources.

Conflict cases:

| Case | Example | Default in the report | Admin choice |
| --- | --- | --- | --- |
| Two values on a single-select | A workflow has `tier:1` and `tier:2` | Skip the resource, list it | Pick one value, or change the type to multi-select |
| Case twins | `Prod` and `prod` | One merge group, one option | Split the group, or pick the label |
| Name longer than the limit | Free-text limit is shorter than the tag | Flag it | Edit the value, or skip it |
| Existing value | The resource already has a value for the key | Keep the existing value | Overwrite |
| Resource out of scope | Tag is on a folder | Ignore, list it | None in v1 |

The flow must be idempotent. A second run with the same input writes no new
rows.

Plain words: an admin turns "tag names that look like `key:value`" into a
proper property. They see a report first, they confirm the merges, and only
then does the server write.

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
    string textValue "nullable"
  }
```

Column notes:

- `key` is unique, lower case and stable. The label can change.
- `appliesTo` is `workflow`, `agent` or `both`.
- `resourceType` is `workflow` or `agent`. `resourceId` has no database FK,
  because it points at two tables. The module deletes values when a resource
  is deleted, through the existing delete events.
- A multi-select value is one row for each selected option.
- Exactly one typed column is set on each row. A check constraint enforces
  it where the database supports it.
- `optionId` references `property_option` with `ON DELETE RESTRICT`. Options
  are archived, never deleted, while values use them.
- `userId` references `user` with `ON DELETE SET NULL`. See the open question
  on member deletion.

Indexes:

| Index | Use |
| --- | --- |
| `(definitionId, optionId)` | Filter by a select value |
| `(definitionId, userId)` | Filter by a user value |
| `(resourceType, resourceId)` | Load all values of one resource |
| Unique `(definitionId, resourceType, resourceId, optionId)` | No duplicate multi-select rows |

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
| Module | `packages/cli/src/modules/asset-properties` |
| API field and route | `properties`, `/properties` (public name) |

### Module and repositories

Build it as a backend module. Follow
`docs/backend/how-to/build-a-backend-module.md`.

The new repositories follow the composition rule in `AGENTS.md`. Each one is
a plain `@Service()` with a file-private table class. The worked example is
`packages/cli/src/modules/inbound-auth-core/database/repositories/trusted-source.repository.ts`.
Every query is a named method, for example `findValuesForResources(type, ids)`.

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

Two filters on different keys add two `AND` clauses.

The filter must go into three places:

| Path | File |
| --- | --- |
| Workflow list | `getManyQuery`, `packages/@n8n/db/src/repositories/workflow.repository.ts:1740` |
| Folder and workflow list (UNION) | `buildBaseUnionQuery`, `workflow.repository.ts:982`, and `buildBaseUnionQueryWithSharingSubquery`, `:1346` |
| Agent list | `agent.repository.ts:518` |

`WorkflowRepository` (`workflow.repository.ts:131`) and `AgentRepository`
(`agent.repository.ts:94`) are legacy classes that extend `BaseRepository`.
The filter must sit inside them, because it is part of their query. The
property module exports a function that builds the subquery from plain
parameters. The legacy repositories call it. The module keeps its own tables
behind the composition rule.

Plain words: one row for each value, ids instead of labels, indexes for the
two questions we ask ("which resources have X" and "what does this resource
have"). The list filter is a subquery, like the tag filter today.

## 3. How we extend it to support different types

### Decision: one type registry in code

Each type is one registry entry:

```ts
type PropertyTypeSpec = {
  valueColumn: 'optionId' | 'userId' | 'textValue' | 'numberValue' | 'dateValue';
  multiple: boolean;
  valueSchema: (definition: Definition) => z.ZodType;
  filterOperators: Array<'eq' | 'in' | 'gt' | 'lt' | 'between' | 'contains'>;
  autocomplete: 'definitionOptions' | 'memberSearch' | 'distinctValues' | 'none';
};
```

| Type | Value column | Multiple | Validation | Filter operators | Autocomplete |
| --- | --- | --- | --- | --- | --- |
| single-select | `optionId` | no | Option id is in the definition and not archived | `in` | Options from the definition |
| multi-select | `optionId` | yes | Each id is valid, no duplicates | `in` (any), all | Options from the definition |
| user | `userId` | no | User is an existing member | `eq`, `in` | Server member search |
| free text | `textValue` | no | Length limit, trimmed | `eq`, `contains` | Distinct values endpoint |
| Tags (built-in) | `tag_entity` | yes | Name ≤ 24 characters | AND by name (today) | `GET /rest/tags` |

The same registry serves the API validation, the list filter and the
frontend picker. The frontend imports the shared parts from
`@n8n/api-types`.

### Worked example: add number and date

```text
Registry entry ─► Migration: nullable column + index ─► Picker component ─► Done
```

1. Add `number` and `date` entries to the registry.
   - number: `valueColumn: 'numberValue'`, `z.number()` with optional
     min and max on the definition, operators `eq`, `gt`, `lt`, `between`.
   - date: `valueColumn: 'dateValue'`, ISO date string in the API,
     operators `eq`, `gt`, `lt`, `between`.
2. Add a migration. It adds `numberValue` (decimal) and `dateValue` (date)
   as nullable columns. It adds the indexes `(definitionId, numberValue)` and
   `(definitionId, dateValue)`.
3. Extend the check constraint to the new columns.
4. Add a picker: a number input and a date picker from the design system.
5. Set `autocomplete: 'none'`.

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
| single-select, multi-select | Options in the definition response | Client | Small list, at most a few hundred options |
| user | Existing member search (`GET /rest/users`) with paging | Server | Page size of the endpoint |
| free text | New `GET /properties/:id/values?search=` | Server | 20 results |
| Tags | `GET /rest/tags`, as today | Client | No limit today |

Notes:

- **Free text.** The endpoint returns distinct values for one key. It
  returns only values from resources that the user can read.
- **Tags.** v1 keeps the current behaviour. `GET /rest/tags` returns all
  tags with no limit. This becomes slow at a few thousand tags. Move to a
  server search when we make the tags API an alias.
- **Counts.** Any count must only include resources that the user can
  access. Tag usage counts today are instance-wide
  (`tag.repository.ts:54`). This shows tag names from projects that the user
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

The current tag URL holds ids, `?tags=<id>`, but the public API tag filter
uses names. The new property URL uses ids only. The frontend tag store is one
factory for tags and annotation tags
(`packages/frontend/editor-ui/src/features/shared/tags/tags.store.ts:34`).
The property store is a new store. It does not extend this factory.

Plain words: one picker everywhere. Small lists load at once. Big lists
(users, free text) ask the server as the user types.

## API shape

### Definitions

| Method and path | Use | Scope |
| --- | --- | --- |
| `GET /properties` | List definitions with options | `property:list` |
| `POST /properties` | Create a definition | `property:create` |
| `PATCH /properties/:id` | Change label, options, required flag | `property:update` |
| `DELETE /properties/:id` | Archive the definition | `property:delete` |
| `GET /properties/:id/values?search=` | Distinct free-text values | `property:list` |

### Values on resources

Workflow and Agent `GET` responses add `properties`:

```json
{
  "properties": {
    "department": { "type": "single-select", "value": { "id": "opt_1", "label": "Finance" } },
    "owner": { "type": "user", "value": { "id": "usr_9", "name": "Ada" } },
    "summary": { "type": "text", "value": "Monthly invoice sync" }
  }
}
```

Workflow and Agent `PATCH` accept `properties` as a partial map. A key set
to `null` clears the value.

Validation returns HTTP 400 when:

- the key is unknown or archived,
- the key does not apply to this resource type,
- a select value is outside the option list,
- a user value is not an existing member,
- a required property has no value after the write.

List filter: `?properties[department]=finance`. The API accepts an option id
or the option label. The label match is case-insensitive.

Existing tag endpoints keep their current behaviour.

Plain words: definitions have their own CRUD. Values ride along on the
workflow and Agent objects, so one `PATCH` saves everything.

## Permissions and scopes

| Scope | Owner, admin | Member | API key (admin) | API key (member) |
| --- | --- | --- | --- | --- |
| `property:create`, `property:update`, `property:delete` | yes | no | yes | no |
| `property:list`, `property:read` | yes | yes | yes | yes |
| Write a value | Needs `workflow:update` or the Agent update scope on the resource | same | same | same |

Facts today: `tag:*` is global. Members have no `tag:delete`
(`packages/@n8n/permissions/src/roles/scopes/global-scopes.ee.ts:236`). API
keys use `tag:*`, `workflowTags:*` and `executionTags:*`
(`packages/@n8n/permissions/src/public-api-permissions.ee.ts:72`).

Work items:

1. Add the `property` resource to `packages/@n8n/permissions/src/constants.ee.ts`.
2. Add the scopes to the global role lists.
3. Add them to `custom-role-scopes.ee.ts` so custom roles can hold them.
4. Add them to the API key scope lists.

A value write needs no new scope. It uses the update scope of the resource,
because a value is part of the resource.

Plain words: only admins shape the properties. Anyone who can edit a
workflow or an Agent can set its values.

## Source control

| Item | In source control | How |
| --- | --- | --- |
| Definitions and options | Yes | New `properties.json`, keyed by definition id, options keyed by option id |
| Tags | Yes, as today | `tags.json` |
| Values | Open question | See below |

Pull rules for definitions copy the tag rules. A pull deletes local-only
definitions. A key clash with a different id stops the pull with a clear
message. Today the tag pull does the same: it deletes local-only tags
(`source-control-import.service.ee.ts:2127`) and stops on a name clash
(`:1465`).

An archived definition stays in the file with `archivedAt` set. Values that
point at it stay readable.

Plain words: definitions travel between instances, the same as tags do
today.

## Versioning

Values are not versioned with workflow history. This is the same as tags
today: publish and rollback do not touch tags. Definitions are versioned in
source control.

## Telemetry

`num_tags`, `tag_count` and `User edited workflow tags` keep their meaning.
They count the Tags property only. Custom properties get new events through
the `@n8n/telemetry` registry.

## Out of scope for v1

- Folder tags (`folder_tag`).
- Execution annotation tags (`annotation_tag_entity`).
- Project-level definitions.
- Number and date types.
- A built-in promotion action in the UI.
- Tags API as an alias of the properties API (phase 3).
- A data copy of tags into `property_value`.

## Open questions

### Q1. What happens to a user value when the member is deleted?

| Option | For | Against |
| --- | --- | --- |
| A. Clear and flag (`ON DELETE SET NULL`) | Simple. No dangling ids. The UI shows "missing required" where it matters | The old value is lost |
| B. Move the value to the transferee | Fits the transfer step at user deletion | The transferee may be the wrong owner for the property |
| C. Block deletion while values exist | No silent change | Friction for admins, against the design principles |

**Recommendation: A, with B as an option.** The FK clears the value. If the
admin picks a transferee at deletion (`users.controller.ts:197`,
`transferId`), the delete step first moves user values to the transferee,
then deletes the user. A required property with no value shows a "missing
required" signal in the list and in the API.

### Q2. Do values travel with source control?

| Option | For | Against |
| --- | --- | --- |
| A. Yes, in the workflow and Agent files | Same values on every instance. Promotion runs once | Value changes create Git diffs. Prod edits fight with pulls |
| B. No, values stay local | Each instance owns its values. No diff noise | Values set on dev do not reach prod |

**Recommendation: A for workflows and Agents.** Tags already travel with the
workflow file. Properties that do not travel feel broken next to tags. User
values travel as user ids. A pull clears an id that does not exist on the
target.

### Q3. Owner: built-in property or custom property?

An owner field (`ownerUserId`) is in progress on branches that are not
merged. Treat it as context only.

| Option | For | Against |
| --- | --- | --- |
| A. Built-in property backed by `ownerUserId` | One concept in the UI. Owner has product rules (notifications, transfer) | Two storage paths for user values |
| B. Custom user property | One storage path | Admins must create it. Product rules cannot rely on it |

**Recommendation: A.** Owner becomes the second built-in property, the same
pattern as Tags: a property view over a column that already exists.

### Q4. Do Tags keep AND-by-name filters, or move to ids?

| Option | For | Against |
| --- | --- | --- |
| A. Keep names in the public API, ids in the new API | No breaking change | Two filter shapes for one concept |
| B. Names everywhere | One shape | Case-sensitive names are fragile |

**Recommendation: A.** The public API and the n8n API node use names. We
change nothing there in v1.

### Q5. Is the limit of 50 custom properties per instance enough?

**Recommendation: keep 50.** The limit keeps the filter bar and the
definition response small. We raise it when a customer asks, with data.

### Q6. How do MCP and Instance AI write properties?

Today MCP `update_workflow` and Instance AI handle tag case in different
ways. Instance AI replaces all tags on a write.

**Recommendation:** both use the `PATCH` partial map. A tool never replaces
all values. Tag writes through these tools match names case-insensitively
before they create a new tag. This is a separate change.

## Decisions that need James

1. Q1: clear and flag, plus move to the transferee.
2. Q2: values travel with source control.
3. Q3: owner as a built-in property.
4. Q6: align MCP and Instance AI tag writes as a separate change.
