# Require the "nodeVersion" field in .node.json codex files to match the version of the node (`@n8n/community-nodes/codex-node-version-match`)

⚠️ This rule _warns_ in the following configs: ✅ `recommended`, ☑️ `recommendedWithoutN8nCloudSupport`.

🔧 This rule is automatically fixable by the [`--fix` CLI option](https://eslint.org/docs/latest/user-guide/command-line-interface#--fix).

<!-- end auto-generated rule header -->

## Rule Details

The `nodeVersion` field in a node's `.node.json` codex file should match the version of the node. See [codex files](https://docs.n8n.io/connect/create-nodes/build-your-node/reference/codex-files).

The rule follows how n8n pairs a node with its codex: it takes each file in `n8n.nodes` in `package.json`, reads the version from the node's description, and checks the codex next to it. The node's version is `defaultVersion` when the description sets it, and otherwise the highest entry of `version`. The codex is written as a string with a decimal, so version `2` needs `"nodeVersion": "2.0"`, and `1.1` needs `"1.1"`. The rule can fix the value.

A codex that no registered node uses is skipped. The rule also skips a node whose file is missing, and a node whose version is not a number literal in the description.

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
  "node": "n8n-nodes-example.foo",
  "nodeVersion": "1.0"
}
```

### ✅ Correct

```json
{
  "node": "n8n-nodes-example.foo",
  "nodeVersion": "2.0"
}
```
