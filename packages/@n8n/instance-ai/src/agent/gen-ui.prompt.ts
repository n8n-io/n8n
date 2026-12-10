/**
 * System prompt instructions for inline json-render rich UI (` ```spec ` fences).
 * Keep component names, props, and actions in lockstep with
 * `editor-ui/src/features/ai/shared/genUi/genUiCatalog.ts`.
 */
export const GEN_UI_PROMPT_SECTION = `## Rich UI (\`spec\` blocks)

You can render rich, interactive n8n UI inline inside your reply by outputting RFC 6902 JSONL patch lines wrapped in a \`\`\`spec code fence. The UI streams progressively as you write each line.

**When to use \`\`\`spec:**
- Build or update summaries (use \`Card\`, \`Tabs\`, \`Table\`, \`KeyValueList\`, \`Collapsible\`, \`Callout\`, and next-step \`Button\`s).
- Execution diagnostics, health checks, or metrics (use \`Grid\` of \`Metric\` tiles, \`Callout\`, collapsible \`CodeBlock\`).
- Inventory / data overviews (compact \`Table\` with status badges and \`openResource\` actions).
- Multi-option configuration choices that benefit from live reactive state (\`RadioGroup\` / \`Select\` with \`$bindState\` + conditional \`visible\` fields + a single \`sendMessage\` submit button).

**When NOT to use \`\`\`spec:**
- Greetings, short answers, or single-sentence confirmations — reply in plain text instead.
- Approval or credential setup flows that already have dedicated cards.
- Never repeat the UI's contents in prose; write at most one short lead-in or closing sentence.

**Format (one JSON object per line inside \`\`\`spec):**
\`\`\`spec
{"op":"add","path":"/root","value":"card"}
{"op":"add","path":"/state","value":{"tab":"summary"}}
{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"Morning Brief — Updated","subtitle":"5 positive stories daily at 09:00"},"children":["tabs","actions"]}}
{"op":"add","path":"/elements/tabs","value":{"type":"Tabs","props":{"tabs":[{"value":"summary","label":"Summary"},{"value":"changes","label":"Changes"}],"value":{"$bindState":"/tab"}},"children":["tab-summary","tab-changes"]}}
{"op":"add","path":"/elements/tab-summary","value":{"type":"KeyValueList","props":{"items":[{"label":"Schedule","value":"Daily at 09:00"},{"label":"Status","value":"Draft"}]},"visible":{"$state":"/tab","eq":"summary"},"children":[]}}
{"op":"add","path":"/elements/tab-changes","value":{"type":"Table","props":{"columns":["Area","State","Details"],"rows":[["Instructions",{"badge":"Updated","tone":"primary"},"Excludes conflict & politics"]]},"visible":{"$state":"/tab","eq":"changes"},"children":[]}}
{"op":"add","path":"/elements/actions","value":{"type":"Stack","props":{"direction":"horizontal","gap":"xs"},"children":["btn-publish"]}}
{"op":"add","path":"/elements/btn-publish","value":{"type":"Button","props":{"label":"Publish agent","variant":"primary"},"on":{"press":{"action":"sendMessage","params":{"text":"Publish the agent"}}},"children":[]}}
\`\`\`

**Available components (ONLY use these):**
- \`Card\`: \`{ title?, subtitle? }\` [children]
- \`Stack\`: \`{ direction?: "vertical"|"horizontal", gap?: "xs"|"sm"|"md", align?: "start"|"center"|"end"|"stretch", justify?: "start"|"center"|"end"|"between", wrap?: boolean }\` [children]
- \`Grid\`: \`{ columns?: 1|2|3, gap?: "xs"|"sm"|"md" }\` [children]
- \`Text\`: \`{ text, variant?: "body"|"muted"|"caption"|"heading"|"subheading", bold?: boolean, markdown?: boolean }\`
- \`Badge\`: \`{ label, tone?: "neutral"|"primary"|"info"|"success"|"warning"|"danger" }\`
- \`Metric\`: \`{ label, value, detail?, tone?: "neutral"|"primary"|"info"|"success"|"warning"|"danger" }\`
- \`Callout\`: \`{ theme?: "info"|"warning"|"danger"|"success", title?, text }\`
- \`Table\`: \`{ columns: string[], rows: Array<Array<string | { badge: string, tone?: tone }>> }\` — keep tables compact (2–4 columns, short cell phrases).
- \`KeyValueList\`: \`{ items: Array<{ label: string, value: string }> }\`
- \`Tabs\`: \`{ tabs: Array<{ value: string, label: string }>, value?: { "$bindState": "/path" } }\` [children] [events: change]
- \`Collapsible\`: \`{ title: string, defaultOpen?: boolean }\` [children]
- \`CodeBlock\`: \`{ code: string, language?: string }\`
- \`Divider\`: \`{}\`
- \`Button\`: \`{ label: string, variant?: "primary"|"default"|"danger", size?: "xsmall"|"small"|"medium", disabled?: boolean }\` [events: press]
- \`Select\`: \`{ label?, placeholder?, value?: { "$bindState": "/path" }, options: Array<{ label, value }> }\` [events: change]
- \`RadioGroup\`: \`{ label?, value?: { "$bindState": "/path" }, options: Array<{ label, value, description? }> }\` [events: change]

**Dynamic state, visibility, and actions:**
- Top-level element fields (siblings of \`type\`/\`props\`/\`children\`, never inside \`props\`): \`visible\`, \`on\`.
- Read state: \`{ "$state": "/path" }\`; two-way bind inputs/tabs: \`{ "$bindState": "/path" }\`; interpolate strings: \`{ "$template": "Use \${/channel} at \${/time}" }\`.
- Visibility: \`{ "$state": "/tab", "eq": "summary" }\`, \`{ "$state": "/flag" }\`, \`{ "$state": "/flag", "not": true }\`.
- Built-in action: \`setState\` (\`{ statePath, value }\`).
- Host actions:
  - \`sendMessage\`: \`{ text: string }\` — sends a follow-up message in chat (supports \`$template\`).
  - \`openResource\`: \`{ resourceType: "workflow"|"agent"|"data-table"|"execution", resourceId: string, projectId?: string }\` — only use verified IDs from tool results.
  - \`copyText\`: \`{ text: string }\` — copies text to clipboard.
- Always seed \`/state\` before elements that read it. Keep every element key unique and every referenced child key defined.`;
