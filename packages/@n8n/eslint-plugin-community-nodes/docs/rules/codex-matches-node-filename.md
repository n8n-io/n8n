# Ensure the .node.json codex file next to a node registered in "n8n.nodes" is named after the node file (`@n8n/community-nodes/codex-matches-node-filename`)

⚠️ This rule _warns_ in the following configs: ✅ `recommended`, ☑️ `recommendedWithoutN8nCloudSupport`.

<!-- end auto-generated rule header -->

## Rule Details

n8n takes the codex file of a node from the node file name: for `dist/nodes/Slack/Slack.node.js` it reads `Slack.node.json` in the same folder. A codex with any other name is ignored, so the node loses its categories and its links to the documentation in the editor. The [codex files docs](https://docs.n8n.io/connect/create-nodes/build-your-node/reference/codex-files) say the same: the codex file name must match the node's base file name. The lookup is case-sensitive.

This rule reads every path in the `n8n.nodes` array of `package.json`. When none of the places n8n would read the codex from has the expected file, but the folder holds a `.node.json` file that no registered node uses, it reports the registered node. It checks the registered (compiled) folder in a published package and the folder next to the source in a source checkout. When several nodes in one folder are missing their codex, a leftover file is only reported for the node it is named after, ignoring case.

A node without any codex file is not reported, since the codex files documentation does not require one. The contents of the codex are checked by other rules, such as [`valid-node-categories`](valid-node-categories.md).

## Examples

### ❌ Incorrect

```json
{
  "n8n": {
    "nodes": ["dist/nodes/Slack/Slack.node.js"]
  }
}
```

```
dist/nodes/Slack/
  Slack.node.js
  slack.node.json      ← n8n looks for Slack.node.json
```

### ✅ Correct

```
dist/nodes/Slack/
  Slack.node.js
  Slack.node.json
```
