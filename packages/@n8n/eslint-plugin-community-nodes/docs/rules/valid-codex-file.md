# Require .node.json codex files to use only supported fields, and to name and version the node correctly (`@n8n/community-nodes/valid-codex-file`)

⚠️ This rule _warns_ in the following configs: ✅ `recommended`, ☑️ `recommendedWithoutN8nCloudSupport`.

🔧 This rule is automatically fixable by the [`--fix` CLI option](https://eslint.org/docs/latest/user-guide/command-line-interface#--fix).

<!-- end auto-generated rule header -->

## Rule Details

Checks the `.node.json` codex file of a node and reports every problem in the file. See [codex files](https://docs.n8n.io/connect/create-nodes/build-your-node/reference/codex-files).

The supported fields and `codexVersion` are checked in every codex file. The `node` and `nodeVersion` checks follow how n8n pairs a node with its codex: they take each file in `n8n.nodes` in `package.json`, read the description of the node, and check the codex next to it. They are skipped for a codex that no registered node uses.

It checks four things:

- **Supported fields:** only `node`, `nodeVersion`, `codexVersion`, `categories`, `resources` and `alias` are described by the codex files documentation. Any other top-level field is reported.
- **`codexVersion`:** required, and it must be `"1.0"`, the current version of the codex format. The rule can add the field and fix the value.
- **`node`:** the package name and the node's `name` joined by a dot, the same format n8n's built-in nodes use (`n8n-nodes-base.github`, `n8n-nodes-base.githubTrigger`). Using only the package name gives a node and its trigger the same value. The rule can fix the value.
- **`nodeVersion`:** the node version. This should have the same value as the `version` parameter in your main node file, for example `"1.0"`. That is the `version` in the node's description, not the one in `package.json`. When the description sets `defaultVersion`, that is used instead, and when `version` is a list, its highest entry. Any value equal to that version passes, so `"2.0"`, `"2"` and `2` all pass for version 2. The rule can fix the value, and writes it as a string with a decimal, like `"2.0"` or `"1.1"`.

When the node's file is missing or its `name` cannot be read, the `node` check only requires the package name, a dot and a node name. The `nodeVersion` check is skipped when the node's file is missing or the version is not a number literal. Both read the description as it is written in the node file, so a description built from spread variables is not read.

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
  "nodeVersion": "2.0"
}
```

### ✅ Correct

```json
{
  "node": "n8n-nodes-example.slack",
  "nodeVersion": "2.0",
  "codexVersion": "1.0"
}
```
