/**
 * SDK reference content for MCP workflow builder tools.
 *
 * Imports the raw prompt constants from `@n8n/workflow-sdk` and assembles
 * compact, deduplicated SDK reference documentation served both as an MCP
 * resource and via `get_workflow_sdk_reference`.
 */

import {
	EXPRESSION_REFERENCE,
	WORKFLOW_SDK_PATTERNS,
	WORKFLOW_PATTERNS_DETAILED,
	ADDITIONAL_FUNCTIONS,
	WORKFLOW_RULES,
	NODE_GROUPS_REFERENCE,
	SDK_LANGUAGE_REFERENCE,
} from '@n8n/workflow-sdk/prompts/sdk-reference';

const COMPACT_SDK_IMPORT =
	"import { workflow, n, fields, when, cases, rl, ph, ref, fromAi } from '@n8n/workflow-sdk';";

const CODING_GUIDELINES = `Rules:
- Use exact parameter names/structures from \`get_node_types\` and follow \`@builderHint\` annotations.
- Give every node a descriptive name ("Fetch Weather", not "HTTP Request").
- Use \`creds: { slackApi: 'Slack Bot' }\` (or \`['Name', 'id']\` for existing IDs).
- Write expressions as plain \`'={{ ... }}'\` strings with all \`$json\`/\`$()\` inside \`{{ }}\`.
- Put \`ph('hint')\` directly as the parameter value (never inside \`'={{ }}'\`; for resource locators put it in \`value\`).
- Do not add code comments (ignored on save); use \`sticky(...)\` if user-facing notes are needed.`;

const DESIGN_GUIDANCE = `Design guidance:
- Prefer dedicated integration nodes over HTTP Request when search shows one.
- Normalize webhook payloads immediately with a Set node using optional chaining and tolerant defaults (data may arrive under \`$json.body\` or top-level \`$json\`, and optional fields may be omitted), e.g. \`fields({ name: '={{ $json.body?.name ?? $json.name ?? "there" }}', email: '={{ $json.body?.email ?? $json.email ?? "" }}', message: '={{ $json.body?.message ?? $json.message ?? "" }}' })\`.
- Fan out independent side effects (email, Slack, storage, webhook reply) in parallel from normalized data rather than chaining them; set \`onError: 'continueRegularOutput'\` when one failure must not block siblings.
- At convergence after IF/Switch/Merge, use optional chaining or \`ref('AlwaysRunsNode', 'field')\`.`;

/**
 * Section keys for filtered SDK reference content
 */
export type SdkReferenceSection =
	| 'patterns'
	| 'patterns_detailed'
	| 'expressions'
	| 'functions'
	| 'rules'
	| 'import'
	| 'guidelines'
	| 'design'
	| 'groups'
	| 'all';

const SDK_IMPORT_SECTION = `## SDK Import\n\n\`\`\`ts\n${COMPACT_SDK_IMPORT}\n\`\`\``;

const WORKFLOW_PATTERNS_SECTION = `## Workflow Patterns\n\n${WORKFLOW_SDK_PATTERNS}`;

const WORKFLOW_PATTERNS_DETAILED_SECTION = `## Workflow Patterns Detailed\n\n${WORKFLOW_PATTERNS_DETAILED}`;

const CODING_GUIDELINES_SECTION = `## Coding Guidelines\n\n${CODING_GUIDELINES}`;

const DESIGN_GUIDANCE_SECTION = `## Design Guidance\n\n${DESIGN_GUIDANCE}`;

// NODE_GROUPS_REFERENCE already carries its own `## Node groups` heading and is
// shared verbatim with Instance AI, so it is served as-is (no extra wrapper).
const GROUPS_SECTION = NODE_GROUPS_REFERENCE;

const SECTIONS: Record<Exclude<SdkReferenceSection, 'all'>, string> = {
	import: SDK_IMPORT_SECTION,
	patterns: WORKFLOW_PATTERNS_SECTION,
	patterns_detailed: WORKFLOW_PATTERNS_DETAILED_SECTION,
	expressions: EXPRESSION_REFERENCE,
	functions: ADDITIONAL_FUNCTIONS,
	rules: WORKFLOW_RULES,
	guidelines: CODING_GUIDELINES_SECTION,
	design: DESIGN_GUIDANCE_SECTION,
	groups: GROUPS_SECTION,
};

/**
 * Get the full SDK reference content or a filtered section.
 *
 * `'all'` omits the duplicate `patterns_detailed` section (still accessible via
 * `section: 'patterns_detailed'`) so MCP clients pay only once for patterns.
 */
export function getSdkReferenceContent(section?: SdkReferenceSection): string {
	if (section && section !== 'all' && section in SECTIONS) {
		return SECTIONS[section];
	}

	return [
		'# n8n Workflow SDK Reference',
		'',
		SECTIONS.import,
		'',
		SDK_LANGUAGE_REFERENCE,
		'',
		SECTIONS.patterns,
		'',
		SECTIONS.expressions,
		'',
		SECTIONS.functions,
		'',
		SECTIONS.rules,
		'',
		SECTIONS.guidelines,
		'',
		SECTIONS.design,
	].join('\n');
}
