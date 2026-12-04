# Require a community node package to register only one regular node, next to its trigger and AI nodes (`@n8n/community-nodes/single-regular-node`)

⚠️ This rule _warns_ in the ✅ `recommended` config.

<!-- end auto-generated rule header -->

## Rule Details

A community node package that n8n verifies can have only one regular node. An accompanying trigger node, and AI nodes, are fine. When a service has several surfaces, offer each one as a `resource` of the single node instead of a node of its own. See the [verification guidelines](https://docs.n8n.io/integrations/creating-nodes/build/reference/verification-guidelines/#node-types).

The rule counts the files in `n8n.nodes` in `package.json`, in a source checkout and in a published package. A node is not a regular node when:

- Its file is named like `SlackTrigger.node.ts`.
- Its description is in the `trigger` group, has `webhooks`, or sets `polling: true`.
- Its node class, the one with the `description`, implements `trigger()` or `poll()`, or has `webhookMethods`. A helper class in the same file does not count.
- Its file imports `@n8n/ai-node-sdk`, or in a compiled file calls `require('@n8n/ai-node-sdk')`. A mention in a comment or a string does not count.
- Its description has an empty `inputs` array and an `outputs` entry that is not `main`, which is how AI sub-nodes are declared.

A registered file that is missing, or that has no node description the rule can read, is not counted.

## Examples

### ❌ Incorrect

```json
{
  "n8n": {
    "nodes": ["dist/nodes/Contacts/Contacts.node.js", "dist/nodes/Companies/Companies.node.js"]
  }
}
```

### ✅ Correct

```json
{
  "n8n": {
    "nodes": ["dist/nodes/Acme/Acme.node.js", "dist/nodes/AcmeTrigger/AcmeTrigger.node.js"]
  }
}
```
