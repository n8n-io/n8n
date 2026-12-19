# Require .node.json codex files to use only supported fields, and to name and version the node correctly (`@n8n/community-nodes/valid-codex-file`)

⚠️ This rule _warns_ in the following configs: ✅ `recommended`, ☑️ `recommendedWithoutN8nCloudSupport`.

🔧 This rule is automatically fixable by the [`--fix` CLI option](https://eslint.org/docs/latest/user-guide/command-line-interface#--fix).

<!-- end auto-generated rule header -->

## Rule Details

Checks the `.node.json` codex file of a node against the [codex files](https://docs.n8n.io/connect/create-nodes/build-your-node/reference/codex-files) documentation and reports every problem in the file:

- a field that isn't supported
- a missing `node`, `nodeVersion`, `codexVersion` or `resources`
- a `node` or `nodeVersion` that doesn't match the node, a `codexVersion` other than `"1.0"`, or a non-object `resources`

The rule can add a missing field and correct a wrong value when it knows the right one. It reads the node from the file registered in `n8n.nodes` in `package.json`, so it only compares `node` and `nodeVersion` when it can read the node's `name` and version there. It follows spreads of `const` object literals that the node file declares once. It does not follow imported values or names that the file declares more than once, and it ignores a value that a later spread of such a value can replace. Such a spread can also set `defaultVersion`, so the rule treats the version as unknown unless `defaultVersion` comes after the spread.

## Examples

### ❌ Incorrect

```ts
// Slack.node.ts
description: INodeTypeDescription = {
	displayName: 'Slack',
	name: 'slack',
	version: [1, 2],
	// ...
};
```

```json
{
  "node": "n8n-nodes-example",
  "nodeVersion": "1.0",
  "codexVersion": "2.0",
  "color": "#ff0000"
}
```

```json
{
  "node": "n8n-nodes-example.slack",
  "nodeVersion": "2.0",
  "categories": ["Communication"]
}
```

### ✅ Correct

```json
{
  "node": "n8n-nodes-example.slack",
  "nodeVersion": "2.0",
  "codexVersion": "1.0",
  "categories": ["Communication"],
  "resources": {
    "primaryDocumentation": [{ "url": "https://github.com/example/n8n-nodes-example#readme" }]
  }
}
```
