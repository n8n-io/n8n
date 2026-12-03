# Require .node.json codex files to use only supported fields, and to name and version the node correctly (`@n8n/community-nodes/valid-codex-file`)

⚠️ This rule _warns_ in the following configs: ✅ `recommended`, ☑️ `recommendedWithoutN8nCloudSupport`.

🔧 This rule is automatically fixable by the [`--fix` CLI option](https://eslint.org/docs/latest/user-guide/command-line-interface#--fix).

<!-- end auto-generated rule header -->

## Rule Details

Checks the `.node.json` codex file of a node and reports every problem in the file. See [codex files](https://docs.n8n.io/connect/create-nodes/build-your-node/reference/codex-files).

The rule follows how n8n pairs a node with its codex: it takes each file in `n8n.nodes` in `package.json`, reads the description of the node, and checks the codex next to it. A codex that no registered node uses is skipped.

It checks four things:

- **Supported fields:** only `node`, `nodeVersion`, `codexVersion`, `categories`, `resources` and `alias` are described by the codex files documentation. Any other top-level field is reported.
- **`codexVersion`:** when set, it must be `"1.0"`, the current version of the codex format. The rule can fix the value. A codex without `codexVersion` is not reported, since the documentation does not say it is required.
- **`node`:** the package name and the node's `name` joined by a dot, the same format n8n's built-in nodes use (`n8n-nodes-base.github`, `n8n-nodes-base.githubTrigger`). Using only the package name gives a node and its trigger the same value. The rule can fix the value.
- **`nodeVersion`:** the version of the node. That is `defaultVersion` when the description sets it, and otherwise the highest entry of `version`. The codex is written as a string with a decimal, so version `2` needs `"nodeVersion": "2.0"`, and `1.1` needs `"1.1"`. The rule can fix the value.

The checks of `node` and `nodeVersion` are skipped when the node's file is missing. The `nodeVersion` check is also skipped when the version is not a number literal in the description.

## Examples

### ❌ Incorrect

```ts
// Foo.node.ts
description: INodeTypeDescription = {
	displayName: 'Foo',
	name: 'foo',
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

### ✅ Correct

```json
{
  "node": "n8n-nodes-example.foo",
  "nodeVersion": "2.0",
  "codexVersion": "1.0"
}
```
