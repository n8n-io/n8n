/**
 * Builder-facing SDK language reference, derived from the interpreter's tables.
 */
import {
	GROUP_DESCRIPTION_MAX_LENGTH,
	NODE_GROUPING_RULES,
	TOP_LEVEL_ITEM_CEILING,
} from 'n8n-workflow';

import {
	SDK_METHODS,
	SAFE_JSON_METHOD_NAMES,
	SAFE_STRING_METHOD_NAMES,
	SDK_INLINE_CONSTRAINTS,
	type SdkMethodGroup,
} from '../../ast-interpreter';

const GROUP_LABELS: Record<Exclude<SdkMethodGroup, 'internal'>, string> = {
	workflow: 'Workflow',
	node: 'Node',
	'control-flow': 'Control',
	connection: 'Connect',
};

const PUBLIC_METHODS = SDK_METHODS.filter((m) => m.public);

function renderRulesLines(): string {
	return [
		...Object.values(NODE_GROUPING_RULES).map((r) => `- ${r.sdkReference}`),
		'- Unique names/ids; >=1 node.',
	].join('\n');
}

function renderMethodLines(): string {
	return (Object.keys(GROUP_LABELS) as Array<keyof typeof GROUP_LABELS>)
		.map((group) => {
			const names = PUBLIC_METHODS.filter((m) => m.group === group).map((m) => `\`.${m.name}()\``);
			return names.length ? `**${GROUP_LABELS[group]}:** ${names.join(', ')}` : '';
		})
		.filter(Boolean)
		.join(' | ');
}

const SAFE_METHODS_SENTENCE =
	`Non-builder methods: ${SAFE_JSON_METHOD_NAMES.map((n) => `\`JSON.${n}\``).join(', ')}, ` +
	`string ${SAFE_STRING_METHOD_NAMES.map((n) => `\`.${n}()\``).join(', ')}, static array \`.join()\`. ` +
	'Other native methods (`.map()`, `.filter()`, `.reduce()`, `.split()`) are NOT available in builder code — ' +
	'n8n expressions (`{{ ... }}`) run full JavaScript at runtime.';

/**
 * Node-groups documentation, shared by Instance AI and MCP.
 */
export const NODE_GROUPS_REFERENCE = `## Node groups

Visual canvas frame (no execution semantics, but part of the deliverable, not decoration). Declare \`.group(name, members, description)\` (members = node names or handles; always set \`description\`, clipped past ${GROUP_DESCRIPTION_MAX_LENGTH} characters). When editing, **keep the \`.group(...)\` calls and their descriptions intact** unless changing grouping.

\`\`\`ts
export default workflow('My workflow')
  .to(n('httpRequest@4.3', 'Fetch data', { url: '...' }))
  .to(n('set@3.4', 'Transform', fields({ id: '={{ $json.id }}' })))
  .group('Ingestion', ['Fetch data', 'Transform'], 'Pulls CRM contacts and normalizes fields');
\`\`\`

Save tools drop an invalid group and report a warning. A warning never means the stage should stay ungrouped: fix what it reports and rebuild. Never re-emit the same invalid group.

Rules:
${renderRulesLines()}
`;

/**
 * Grouping judgement guidance: when and how to group.
 */
export const GROUPING_GUIDANCE = `## Grouping
Decide grouping on every build (declare groups, or conclude not warranted):
- **When:** >${TOP_LEVEL_ITEM_CEILING} top-level items (trigger + ungrouped nodes + groups) → must group (including linear pipelines). <=${TOP_LEVEL_ITEM_CEILING} serving one objective → leave ungrouped.
- **Shape:** 3-5 outcome stages ("Fetch new recordings", never "HTTP requests"), targeting <=${TOP_LEVEL_ITEM_CEILING} top-level items. Merge 1-2 node stages: merge the small stage into its neighbour. Groups organize one canvas (created collapsed); use a sub-workflow to reuse logic.
- **Boundaries:** 1 member receives outside main input, 1 sends outside main output. Fan-out: keep split+join inside, or branches outside. Sequential IFs: each IF sits in a stage; the join node is inside or the first node of the next group, never loose. Dropped group → try a smaller valid slice.
- **Titles (2-4 words, outcome-first):** No node/API/credential names; prefer one outcome over "A & B".
- **Descriptions (<=${GROUP_DESCRIPTION_MAX_LENGTH} chars, plain language):** Add to title (never repeat it or list nodes); lead with trigger/input, output, or scope. Ex: "Fetch new recordings" → "Polls Gong every 15m, downloads audio, saves raw files to Drive".`;

/** Render the compact language reference, node-groups section included. */
export function buildSdkLanguageReference(): string {
	return `# Workflow SDK language reference

Restricted TypeScript subset parsed by an AST interpreter into a static workflow graph.

## Compact API
- \`n(spec, name?, params?, opts?)\` — any trigger, action, control-flow, or AI subnode.
  - \`spec\`: \`'httpRequest@4.3/GET'\`, \`'webhook@2.1/POST'\`, \`'slack@2.3/message:post'\` (sets \`resource\`+\`operation\`), \`'ai:agent@3.1'\` (\`@n8n/n8n-nodes-langchain.\`), or full \`'pkg.node@ver'\`.
  - \`opts\`: \`{ creds: { key: 'Name' | ['Name', 'id'] }, model, tools, memory, outputParser, id, onError, executeOnce, retryOnFail, maxTries, alwaysOutputData, notes, output }\`.
- \`workflow(name, { settings }?)\` / \`workflow(id, name, { settings }?)\` — put all settings inside \`settings\` (\`timezone\` for Schedule Trigger, \`errorWorkflow\`, \`executionTimeout\`, \`executionOrder\`, \`saveDataErrorExecution\`, \`saveDataSuccessExecution\`, \`saveManualExecutions\`, \`callerPolicy\`, \`callerIds\`).
- \`fields(map, includeOther?)\` (Set v3.x), \`when(left, op, right?)\` / \`when([[l,op,r],...], 'and'|'or')\` (IF/Filter v2.x), \`cases([[key,l,op,r?],...], { fallback: true })\` (Switch v3.x), \`rl(mode, val)\`, \`ph('hint')\`, \`ref(node, 'path')\`, \`fromAi(key, desc, type?, def?)\`.
- Expressions: plain \`'={{ $json.field }}'\` / \`'=Text {{ $json.x }}'\` strings.
- Methods: ${renderMethodLines()}. ${SAFE_METHODS_SENTENCE}

${NODE_GROUPS_REFERENCE}

## Constraints & Runtime Logic
- Forbidden: functions/arrows (write \`fromAi()\` directly, never \`($) => $.fromAi()\`), classes, \`new\`, loops, \`try\`/\`catch\`/\`throw\`, \`++\`/\`--\`, \`async\`/\`await\`, named exports, runtime globals (\`eval\`, \`Function\`, \`require\`, \`process\`, \`fetch\`, \`console\`, \`Object\`, \`Array\`, \`Math\`, \`Date\`, \`RegExp\`, \`Promise\`, \`Map\`, \`Set\` — use literals, \`$now\`/\`$today\`, or expressions/Code nodes). ${SDK_INLINE_CONSTRAINTS.join(' ')}
- Native nodes first: **Edit Fields (Set)**, **Filter**, **IF**, **Switch**, **Sort**, **Remove Duplicates**, **Aggregate**, **Summarize**, **Split Out**, **Limit**, **Merge**. Expressions run full JS (\`'={{ [$json.title, $json.category].filter(Boolean).join(" ") }}'\`). Use a **Code node** only for multi-pass algorithms, fence-stripping, try/catch around upstream access, or >=three or more native nodes. Keep state between runs in a Data Table or Remove Duplicates (manual runs do not save \`$getWorkflowStaticData\`).`;
}

export const SDK_LANGUAGE_REFERENCE = buildSdkLanguageReference();
