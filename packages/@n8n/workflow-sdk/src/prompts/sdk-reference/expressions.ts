/**
 * Expression context reference — variables and item-flow rules for n8n expressions.
 */
export const EXPRESSION_REFERENCE = `## Expressions (\`'={{ ... }}'\` strings)

Write expressions as plain strings starting with \`=\`: \`'={{ $json.name }}'\`, \`'=Hello {{ $json.name }}'\`, \`'=Total: {{ $json.items.length }} ({{ $now.toFormat("yyyy-MM-dd") }})'\`.

Variables inside \`{{ }}\`:
- \`$json\` — current item JSON from the **immediate predecessor only**
- \`$('NodeName').item.json\` or \`ref('NodeName', 'field.path')\` — paired item from an earlier node
- \`$input.item\`, \`$input.first()\`, \`$input.all()\` — immediate predecessor items
- \`$binary\` — current item binary data
- \`$now\`, \`$today\` — Luxon DateTime (\`$now.toISO()\`, \`$today.plus({ days: 1 })\`)
- \`$itemIndex\`, \`$runIndex\`, \`$execution.id\`, \`$execution.mode\`, \`$workflow.id\`, \`$workflow.name\`

Critical rules:
- Always keep \`$()\` and \`$json\` **inside** \`{{ }}\` (never concatenate JS \`$('Node')\` outside quotes): \`'={{ $("Source").all().map(i => i.json.name) }}'\`.
- **Never use \`.first()\` for per-item data** in multi-item flows (it reuses item 0 for every item). Use \`$('Node').item.json.field\` or \`ref(node, 'field')\`. Reserve \`.first()\` for single global config rows.
- **\`$json\` is unsafe** in AI subnodes (memory \`sessionKey\`, tools, models), after multi-branch fan-in/Merge, after payload-replacing write nodes, or for further-upstream fields — use \`ref(sourceNode, 'path')\` or \`'={{ $("Node").item.json.path }}'\`.`;
