# Disallow fields in .node.json codex files that the codex files documentation does not describe (`@n8n/community-nodes/codex-allowed-fields`)

⚠️ This rule _warns_ in the following configs: ✅ `recommended`, ☑️ `recommendedWithoutN8nCloudSupport`.

<!-- end auto-generated rule header -->

## Rule Details

A node's `.node.json` codex file describes the node for n8n's node search and documentation links. The [codex files documentation](https://docs.n8n.io/connect/create-nodes/build-your-node/reference/codex-files) lists the supported top-level fields: `node`, `nodeVersion`, `codexVersion`, `categories`, `resources` and `alias`. Any other field is not documented, which usually means a misspelled name or a field from an outdated template.

The rule reports every other top-level field. Fields inside `resources` and the other supported fields are not checked.

## Examples

### ❌ Incorrect

```json
{
  "node": "n8n-nodes-luma.luma",
  "nodeVersion": "1.0",
  "codexVersion": "1.0",
  "subcategories": {}
}
```

### ✅ Correct

```json
{
  "node": "n8n-nodes-luma.luma",
  "nodeVersion": "1.0",
  "codexVersion": "1.0",
  "categories": ["Productivity"],
  "resources": {
    "primaryDocumentation": [{ "url": "https://example.com/docs" }]
  }
}
```
