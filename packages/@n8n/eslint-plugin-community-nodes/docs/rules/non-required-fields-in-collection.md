# Enforce that non-required node fields live in an "Additional Options" or "Additional Fields" collection (`@n8n/community-nodes/non-required-fields-in-collection`)

⚠️ This rule _warns_ in the following configs: ✅ `recommended`, ☑️ `recommendedWithoutN8nCloudSupport`.

<!-- end auto-generated rule header -->

## UX guidelines

Keep required fields and standard controls at the top level of a node. Put
optional settings in a `collection` named `Additional Fields` or `Additional
Options`. This keeps the form short. Users open the collection to change an
optional setting. See the [correct example](#-correct) below.

Keep these standard controls visible at the top level:

- Selectors that control node behavior: `resource`, `operation`,
  `authentication`, `mode` (`options`), and trigger event selectors (`event`,
  `events`, `triggerOn` with `options` or `multiOptions` on trigger nodes).
- Pagination controls for list operations: `returnAll` (`boolean`) and `limit`
  (`number`).
- The response-format toggle: `simplify` or `simple` (`boolean`). It lets users
  choose a simplified response or the raw data. This follows the
  [Simplify responses guideline](https://docs.n8n.io/connect/create-nodes/plan-your-node/node-ui-design#simplify-responses).

Mark other required top-level inputs (such as `path`, `columns`, or `body` on a
comment action) with `required: true`. This tells n8n to show the field as
required and validate it before execution.

## Rule Details

This rule reports each field in `description.properties` that is not marked
`required: true`. These fields are exempt:

- Fields with `type: 'collection'` or `type: 'fixedCollection'`, because they
  are the containers this rule moves fields into.
- Fields with `type: 'notice'`, `'callout'`, `'hidden'`, `'curlImport'`, or
  `'credentials'`, because they hold no user parameter input.
- Fields with `isNodeSetting: true` (such as `apiVersion`), because n8n shows
  them on the node's **Settings** tab instead of the main **Parameters** tab.
- The `resource`, `operation`, and `authentication` selectors, because they
  decide which other fields n8n shows.
- The `mode` selector (`type: 'options'`), because it selects how the node
  operates.
- Trigger event selectors (`event`, `events`, and `triggerOn` with
  `type: 'options'` or `type: 'multiOptions'`) on trigger nodes, because they
  act as the trigger equivalent of `resource` and `operation`.
- The pagination controls `returnAll` (`type: 'boolean'`) and `limit`
  (`type: 'number'`), because the node UI guidelines place them at the top
  level.
- The boolean `simplify` and `simple` controls, because they select the
  response format. Other optional boolean fields still belong in a collection.

If users must fill in a top-level field, set `required: true`. The linter cannot
tell from a field name alone (such as `columns`, `value1`, or `body`) whether
the field is required or optional. Move optional fields and optional feature
toggles into a collection.

The rule checks placement only. It does not check the name of a container: a
collection named `additionalFields`, `options`, `updateFields` or `filters` is
equally valid, and the rule does not look at the fields inside a container.

A `required` value that is not a boolean literal (for example a variable) is
unknowable at lint time, so the rule makes no report for that field.

The rule checks inline property objects in `.node.ts` files. It skips spread
elements and arrays imported from other modules. It does not resolve them.

The rule has no automatic fix. Moving a field into a collection changes its
parameter path. Update the code that reads the field when you move it.

## Why a lint rule and not a type

`INodeTypeDescription.properties` is an `INodeProperties[]`, so a type could
only demand `required: true` at the top level for every node in the ecosystem
at once. That has three problems a lint rule does not have:

1. It is a breaking change to a public interface. Every community node that
   states a convention-breaking field stops compiling against the new
   `n8n-workflow` types, for a convention that is advisory.
2. Node descriptions are built by spreading arrays declared in other modules
   (`properties: [...userFields, ...userOperations]`). Those arrays are typed
   `INodeProperties[]`, which widens `required: true` to `boolean | undefined`
   and loses the information a type-level check needs.
3. A type has one severity. This convention needs `warn`, so an author reads it
   and adopts it in their own time.

## Examples

### ❌ Incorrect

```typescript
export class MyNode implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'My Service',
    name: 'myService',
    properties: [
      {
        displayName: 'Email',
        name: 'email',
        type: 'string',
        required: true,
        default: '',
      },
      {
        // Not required, but at the top level
        displayName: 'Timeout',
        name: 'timeout',
        type: 'number',
        default: 5000,
      },
    ],
  };
}
```

### ✅ Correct

```typescript
export class MyNode implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'My Service',
    name: 'myService',
    properties: [
      {
        displayName: 'Email',
        name: 'email',
        type: 'string',
        required: true,
        default: '',
      },
      {
        displayName: 'Return All',
        name: 'returnAll',
        type: 'boolean',
        default: false,
      },
      {
        displayName: 'Limit',
        name: 'limit',
        type: 'number',
        default: 50,
      },
      {
        displayName: 'Simplify',
        name: 'simplify',
        type: 'boolean',
        default: true,
      },
      {
        displayName: 'Additional Fields',
        name: 'additionalFields',
        type: 'collection',
        placeholder: 'Add Field',
        default: {},
        options: [
          {
            displayName: 'Timeout',
            name: 'timeout',
            type: 'number',
            default: 5000,
          },
        ],
      },
    ],
  };
}
```
