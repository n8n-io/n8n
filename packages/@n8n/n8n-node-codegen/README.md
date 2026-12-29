# @n8n/n8n-node-codegen

Generates version 2 of the [n8n node](../../nodes-base/nodes/N8n) from the
public API spec.

## Why

The n8n node calls the public API of an n8n instance. Version 1 is written
manually, and it falls behind the API. Version 2 comes from the spec, so a new
public API endpoint gets into the node with no manual node code.

## Commands

| Command | What it does |
|---------|--------------|
| `pnpm --filter @n8n/n8n-node-codegen generate` | Prints the operations of the node and writes the generated files again. It deletes the file of a tag that is not in the spec. |
| `pnpm --filter @n8n/n8n-node-codegen generate --check` | Fails when a generated file is out of date, missing or extra. It names these files, and the new and the removed operations. It does not write the files. |
| `pnpm --filter @n8n/n8n-node-codegen generate --check --base <file>` | Runs `generate --check`, and also fails when your changes break saved workflows. See [Check for breaking changes](#check-for-breaking-changes). |
| `pnpm --filter @n8n/n8n-node-codegen test` | Runs the tests. |

The `generate` commands fail when the node has errors, and then they do not
write the files. Do not edit the generated files manually.

## How it works

```mermaid
flowchart LR
  envelope["cli: openapi.yml<br/>tags and groups"] --> generator
  routes["cli: openapi.decorator-routes.generated.yml"] -->|redocly bundle| bundle["dist/routes.yml"] --> generator
  overrides["nodes-base: nodes/N8n/v2/overrides.ts"] --> generator
  generator --> report["operations of the node"]
  generator --> generated["nodes-base: nodes/N8n/v2/generated"]
```

- `packages/cli/src/public-api/v1/openapi.yml` gives the tags, their display
  names, and their groups.
- `packages/cli/src/public-api/v1/openapi.decorator-routes.generated.yml` gives
  the operations. The `generate` script bundle it with Redocly into `dist/routes.yml`.
- `packages/nodes-base/nodes/N8n/v2/overrides.ts` gives the decisions about the node.
  It has one entry for each `operationId` that needs a decision. An entry can have:
  - `exclude`: the reason why the operation is not in the node.
  - `summary`: the operation name in the node, when the name from the spec is
    not correct for the node. For example, `createUser` creates a list of
    users, but with `flatten` the node creates one user for each item.
  - `flatten`: the object, or the list that the operation sends with one
    item. Its fields become fields of the node. See
    [Send one item of a list](#send-one-item-of-a-list).
  - `pagination: 'offset'`: the operation gets pages with `skip` and `take`.
    See [Get pages with an offset](#get-pages-with-an-offset).
  - `splitItems`: the node returns one item for each element of the list in the
    response. Use `true` for one list, or the names of the lists. See
    [Split a list into items](#split-a-list-into-items).
  - `topLevel`: the optional fields that are outside `Options`. See
    [Show a field outside Options](#show-a-field-outside-options).
  - `eslintDisable`: the lint rules that the file of the resource turns off.
    See [Turn off a lint rule](#turn-off-a-lint-rule).
  - `fields`: changes to the fields of the operation. See
    [Change a field](#change-a-field).
  - `omitFields`: the optional fields that the node does not show or send.
  - `default: true`: the operation is the default operation of its resource.

  The entry `'*'` has only `fields`. These fields apply to all operations.
  The file also exports `defaultResource`, the default resource of the node.
  See [Defaults](#defaults).
- `packages/nodes-base/nodes/N8n/v2/generated` gets the generated files:
  - `<resource>.generated.ts` for each tag of the spec, for example
    `workflow.generated.ts`. It has the operation field and the fields of the
    resource. When the node has no operations of the tag, the file has no fields.
  - `properties.generated.ts`. It has the resource field and imports each
    resource file. `N8nV2.node.ts` imports this file.

The generator makes these parts of the node:

| Spec | Node |
|------|------|
| Tag `Executions` | Resource `execution`, with the display name `Execution`. The generator makes the tag name and `x-displayName` singular |
| `operationId` | Operation ID |
| `summary` | Operation name in title case, and the action as it is. A deprecated operation gets ` (deprecated)` |
| Parameter name | Field name. The display name is the parameter name in title case, for example `workflowVersionId` gives `Workflow Version ID` |
| Parameter description | Field description, as it is in the spec |
| Enum value | Dropdown option. The value stays as it is in the spec. The name is the value in title case. A lowercase letter or digit before an uppercase letter, `:`, `/`, `_`, and `-` are word breaks, for example `createdAt:desc` gives `Created At Desc` |
| Required parameter | Required field |
| Optional parameter | Field in the `Options` collection. The node sends it only when the user adds it |
| Header parameter in `headerParameters` of `src/n8n-node.config.ts`, for example `Idempotency-Key` | Field with the name from `headerParameters`, for example `idempotencyKey`. The node sends the value in the header |
| Path parameter | Part of the URL, through `toPathSegment`. A number path parameter, for example `executionId`, becomes a string field with an empty default |
| `cursor` query parameter | `Return All` field. When it is off, `limit` sets the number of items, from 1. The node does not show `offset` |
| List with enum items | Multi-select field. The options are the enum values, sorted by name |
| String parameter with `format: date-time` | Date and time field. The picker stores a time without a time zone. The node reads this time in the time zone of the workflow and sends it in ISO 8601 with the offset, for example `2024-03-10T09:30:00.000+01:00`. A value with a time zone keeps its point in time. The node does not send an empty value |
| Successful response without a body | The node returns `{ "success": true }` |
| Request body with `oneOf` and a `discriminator` | A required dropdown for the discriminator property, with the variant values. The default is the value of the first variant. Each field of a variant shows only for the values of its variants. Optional fields go in `Options`, and variants with the same optional fields share one collection. A `oneOf` without a `discriminator` becomes one JSON field |

The schema of a parameter gives the type and the default of its field. If the
schema has no default, a number gets its `minimum`, or `0` without a
`minimum`. Other fields get an empty value. A string enum becomes a dropdown
with the options sorted by name, except the enum `"true"`/`"false"`, which
becomes a boolean. A list with enum items becomes a multi-select field. Other
objects and lists become JSON fields.
The tests in `src/__tests__/build-properties.test.ts` show each rule.

### Add an operation to the node

1. Remove `exclude` from the entry of the operation in
   `packages/nodes-base/nodes/N8n/v2/overrides.ts`. If the entry has no other
   keys, remove the entry.
2. Run `generate`. If it shows errors, correct them. See [Errors](#errors).
3. If the operation sends a request in a way that no workflow test covers, for
   example the first flattened list or the first empty response, add one test
   to the test file of the resource in
   `packages/nodes-base/nodes/N8n/test/v2/node`, for example `workflow.test.ts`.
   If the resource has no test file, add one. `helpers.ts` has the shared setup.
4. Commit `overrides.ts` and the generated files together. The changes are in
   the file of the resource. `properties.generated.ts` changes only when the
   resource gets its first operation.

To keep an operation out of the node, give its entry `exclude` with a reason.
Put a new entry in the group of its resource.

### Send one item of a list

Some operations take a list of objects, but in a workflow each item is one
action. For example, `addUsersToProject` takes `relations`, a list of users and
roles. With `addUsersToProject: { flatten: 'relations' }`, the fields of one
list item (`userId` and `role`) become fields of the node. The node sends a
list with one item. To add two users, give the node two input items.

When the request body is the list, use `body` as the name. For example,
`createUser` takes a list of users. With `createUser: { flatten: 'body' }`, the
fields of one user (`email` and `role`) become fields of the node, and the node
sends a list with one user.

Flatten only a list of independent actions. Do not flatten a list that sets the
full new state, for example the tags of a workflow.

`flatten` also takes an object. For example, `generateAudit` takes
`additionalOptions`, an object with `categories` and `daysAbandonedWorkflow`.
With `generateAudit: { flatten: 'additionalOptions' }`, these become fields of
the node, and the node sends them in `additionalOptions`. When the object is
optional, its fields are in `Options`.

### Get pages with an offset

The generator finds the operations that get pages with `cursor` in the spec.
The public API uses `cursor` for lists, but some operations get pages with an
offset. For example, `listFolders` takes `skip` and `take`. With
`listFolders: { pagination: 'offset' }`, the node gets a `Return All` field.
When it is off, the `Limit` field sends `take`, from 1. When it is on, n8n gets
pages of 100 items, or of the `maximum` of `take` when it is smaller, and stops
after a page with fewer items. The node does not show `skip`. `Limit` is a
number field, also when the spec gives a string. The names `skip` and `take`
come from `skipParameter` and `takeParameter` in `src/n8n-node.config.ts`.

### Split a list into items

An operation with pagination returns one item for each element of `data` in the
response. Some operations return a list in `data` without pagination. For
example, `getLogStreamingDestinations` returns `{ "data": [...] }`. Without an
entry, the node returns this response as one item. With
`getLogStreamingDestinations: { splitItems: true }`, the node returns one item
for each element. The node does not return the other properties of the
response. The name `data` comes from `itemsProperty` in
`src/n8n-node.config.ts`.

When the response has its lists in other properties, give their names. For
example, `getAllRoles` returns `{ "global": [...], "project": [...] }`. With
`getAllRoles: { splitItems: ['global', 'project'] }`, the node returns one item
for each role: first the global roles, then the project roles. The items do not
have the name of their list, so each element must show it, for example with
`roleType`. The generator does not check the names against the spec, so add a
workflow test.

### Defaults

A saved workflow does not store the resource and the operation when they are
equal to the default. The order of the list does not set the default:
`defaultResource` sets the default resource, and `default: true` sets the
default operation of a resource. Each resource in the node needs one operation
with `default: true`. Without them, `generate` fails. Choose the defaults
before the first release, and do not change them after it.

### Change a field

`fields` maps a parameter name to node field properties. The generator puts
these properties over the field that it makes from the spec.

```ts
export const overrides = {
	'*': { fields: { workflowId: workflowIdLocator } },
	getWorkflow: { fields: { workflowId: { ...workflowIdLocator, description: 'Workflow to get' } } },
	stopManyExecutions: { fields: { workflowId: { type: 'string' } } },
};
```

- A field in `'*'` applies to each operation with a parameter of that name.
- A field in the entry of an operation replaces the field from `'*'`. It does
  not add to it. To change one property of the `'*'` field, spread the `'*'`
  field into the new field.
- `{ type: 'string' }` in an entry gives the field from the spec without the
  `'*'` change.
- Do not set `name` or `routing`. The generator sets them. For `required`,
  see [Show a field outside Options](#show-a-field-outside-options). For
  `displayOptions`, see
  [Show a field only for some values](#show-a-field-only-for-some-values).
- `options` replaces all the options of a dropdown. Use it to correct a name,
  for example `gRPC` for `grpc`. The generator does not rename or sort these
  options, so keep them in alphabetical order. Keep each value of the enum.
- A resource locator on a path parameter gets the request URL, so that the URL
  mode sends the ID. An operation can have one resource locator in its path.
  The list mode needs its search method in `methods.listSearch` of the node.

### Show a field outside Options

The generator puts an optional field in `Options`, so the user does not see the
field until they add it. Some optional fields must show with their default
value, for example Specify Headers with `keypair`. `topLevel` shows these fields
outside `Options`:

```ts
export const overrides = {
	createLogStreamingDestination: {
		topLevel: ['sendHeaders', 'specifyHeaders'],
		fields: { specifyHeaders: { default: 'keypair' } },
	},
};
```

- The node sends a field outside `Options` each time it shows the field, also
  with the default value. Put only fields with a useful default outside
  `Options`, or make them required. n8n checks `required` for text, dropdown,
  and date fields, but not for JSON fields. Give a JSON field a default that
  the API accepts.
- A field from `topLevel` is not required. `required: true` in `fields` makes it
  required. `required: false` in `fields` makes a required field optional, and
  the field stays outside `Options`.
- A required field is outside `Options` already. The generator gives an error
  for a required field or a missing field in `topLevel`.

### Show a field only for some values

`displayOptions.show` in `fields` adds conditions to the conditions of the
generator. For example, Specify Headers shows only when Send Headers is on, and
JSON Headers shows only for `json`:

```ts
const headerFields = {
	specifyHeaders: { displayOptions: { show: { sendHeaders: [true] } } },
	jsonHeaders: {
		required: true,
		displayOptions: { show: { sendHeaders: [true], specifyHeaders: ['json'] } },
	},
};
```

- The generator keeps its conditions for the resource, the operation, and the
  variant. When a key is in both, the condition of the generator applies.
- The node does not send a field that it does not show, and does not require
  it. So a required field with a condition is required only when it shows.
- Only a required field or a field from `topLevel` can have `displayOptions`.
  The generator gives an error for a field in `Options`. For a field in
  `Options`, the editor reads the condition from the other fields in `Options`,
  but the node reads it from the fields outside `Options`. So the editor can
  show a field that the node does not send.

### Turn off a lint rule

The node lint rules also check the texts from the spec and from `fields`. Some
texts must break a rule. For example, the `select` field of `listFolders` takes
the field names of the API, and `["id"]` returns only the ID. The text must
name `id`, because the API does not accept `ID`.
`node-param-description-miscased-id` rejects `id` in all forms, also in
backticks, so no text in the spec or in `fields` can name this field. With
`eslintDisable: ['n8n-nodes-base/node-param-description-miscased-id']`, the
generator puts `/* eslint-disable … */` at the top of the file of the resource.
The comment has the rules of all operations of the resource, one time each. The
generator never turns off a rule without an entry. Add an entry only when you
cannot correct the text in the spec or with `fields`.

## Limits

### Errors

The generator stops and shows an error when it cannot build the node. Each
error tells you what to do. The most frequent error is an operation with a
blocker:

- `no summary`: the operation has no `summary`.
- `parameter name "…"`: a required parameter has the name of a node field
  (`resource`, `operation`, `returnAll`, or `options`).
- `header parameter "…"`: the operation has a header parameter that is not in
  `headerParameters`.
- `two parameters with the name "…"`: two parameters of the operation get the
  same field name.
- `… request body`: the request body is not JSON.
- `… response`: the successful response is not JSON.
- `variant field "…"`: two variants of a body with a `discriminator` give one
  field different schemas, or make it required in one variant and optional in
  the other. A different description is allowed: the field takes the
  description of the first variant that has one.
- `variant without "…"`: a variant of a body with a `discriminator` has no
  enum value for the discriminator property.

To continue, add the operation to `exclude` with a reason, or add support to
the generator.

The generator also stops when it cannot read the spec, for example when an
operation has two tags or two operations have the same `operationId`.
`exclude` does not help here. Correct the spec.

### Breaking changes

A saved workflow stores the resource ID, the operation ID, and the field values
under the field names. It does not store a value that is equal to the default.
A change that alters one of these breaks the saved workflows.

These rules apply only to the operations in the node. You can change an
operation in `exclude` as necessary. Correct the spec of an operation before
you add it to the node.

| Change in the spec or in `overrides.ts` | Result in a saved workflow |
|------------------------------------------|----------------------------|
| Rename an `operationId` | The node cannot find the operation. |
| Rename a tag, or move an operation to another tag | The node cannot find the resource. |
| Rename a parameter | The field loses its value. |
| Change the field name of a header in `headerParameters` | The field loses its value. |
| Make a required parameter optional, or the opposite | The field moves into or out of `Options` and loses its value. |
| Add a required parameter | The new field is empty. |
| Change the type of a parameter, or remove an enum value | The saved value does not fit the field. |
| Change the `default` of a field outside `Options`, or its `minimum` when it has no `default` | A workflow that kept the default gets the new value. A field in `Options` keeps its value. |
| Add or remove the `cursor` parameter | `Return All` appears or disappears, and `limit` moves. |
| Add or remove `format: date-time` on a parameter | The field changes between a text field and a date and time field. |
| Add or remove the enum on the items of a list | The field changes between a JSON field and a multi-select field. |
| Add a body to an empty response, or the opposite | The node returns different data. |
| Add an operation to `flatten`, or remove it | The fields of the operation change. |
| Add `pagination` to an operation, or remove it | `Return All` appears or disappears, and the limit field moves. |
| Add `splitItems` to an operation, change its names, or remove it | The node returns one item for each element, other elements, or one item for the full response. |
| Add a field to `topLevel`, or remove it | The field moves into or out of `Options` and loses its value. |
| Add or change a condition in `displayOptions` of a field | The field shows for other values. When the node does not show the field, it does not send its value. |
| Add or remove the `discriminator` of a `oneOf` body | The JSON field changes to variant fields, or the opposite. |
| Change the order of the variants, so that another variant is first | A workflow that kept the default gets another variant. To keep the old default, set `fields.<discriminator>.default` in `overrides.ts`. |
| Remove a variant, or a field from a variant | The saved value does not fit, or the field loses its value. |
| Change `defaultResource`, or move `default: true` to another operation | A workflow that kept the default gets another resource or operation. |
| Add, change, or remove a field in `fields` or in `'*'` | The type, the default, or the stored format of the field can change. |
| Remove an operation from the node or from the spec | The node cannot find the operation. |

These changes are safe:

- Change a `summary`, an `x-displayName`, or a description.
- Mark an operation or a parameter as deprecated.
- Add an optional parameter (but not `limit` next to `cursor`), or an enum value.
- Add an operation to the node.
- Add a variant as the last element of `z.discriminatedUnion`, if no old variant
  gets a new required field.
- Change the name or the order of a dropdown option. A saved workflow stores
  only the value.

A change in the generator can also break the saved workflows, for example a new
rule for defaults or an update of `pluralize`.

To make a breaking change, do not change the old operation or parameter. Add a
new one, and mark the old one as deprecated. For example, `publishWorkflow`
replaces `activateWorkflow`. If you cannot keep the old one, the node needs a
new version.

### Check for breaking changes

Run `generate --check --base <file>` to find out if your changes break saved
workflows. The check compares the node with the node in `<file>`, for example
with `properties.generated.ts` on master. It fails on the changes from the
table above. The path is relative to `packages/@n8n/n8n-node-codegen`.

`<file>` imports the resource files next to it. To compare with master, save
the generated files from the commit where your branch starts from master, and
give `properties.generated.ts` to the check. Run these commands from the
repository root:

```bash
mkdir -p packages/@n8n/n8n-node-codegen/dist/base
git archive "$(git merge-base HEAD origin/master):packages/nodes-base/nodes/N8n/v2/generated" | tar -x -C packages/@n8n/n8n-node-codegen/dist/base
pnpm --filter @n8n/n8n-node-codegen generate --check --base dist/base/properties.generated.ts
```

In a pull request, the n8n node check compares the node with the base branch.
If you break saved workflows on purpose, add the `n8n-node-break-override`
label to the pull request. The check runs again and skips this comparison.
The label applies to all later commits of the pull request.

### Other limits

- The generator writes one version of the node.
- The texts of the node come from the spec: the field names come from the
  parameter names, and the operation names come from the `summary`.
- To change a text in the node, prefer a change in the spec to an entry in
  `overrides.ts`. A change in the spec also corrects the API docs, and a text
  change does not change the API. Use `summary` in `overrides.ts` only when the
  name from the spec is correct for the API but not for the node. Use `fields`
  when the node needs a different field, for example a resource locator, or a
  text that only the node needs.
- The node lint checks the texts in the generated files. If it reports a
  text, correct the text in the spec. For example, a description with one
  sentence must not end with a period, and `id` must be `ID`. If the text
  contains code, for example the field `id`, change the words around the code,
  or give the node its own text in `fields`. When the text must name the code
  and the rule rejects it in all forms, see
  [Turn off a lint rule](#turn-off-a-lint-rule).
