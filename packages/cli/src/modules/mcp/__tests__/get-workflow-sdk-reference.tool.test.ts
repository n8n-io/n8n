import { TelemetryProxy } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { User } from '@n8n/db';
import {
	NODE_GROUPS_REFERENCE,
	WORKFLOW_PATTERNS_DETAILED,
	WORKFLOW_SDK_PATTERNS,
} from '@n8n/workflow-sdk/prompts/sdk-reference';

import { createGetWorkflowSdkReferenceTool } from '../tools/workflow-builder/get-workflow-sdk-reference.tool';
import {
	getSdkReferenceContent,
	type SdkReferenceSection,
} from '../tools/workflow-builder/sdk-reference-content';

// v2 SDK types structuredContent as an arbitrary JSON value; narrow for assertions.
const structuredOf = (result: { structuredContent?: unknown }) =>
	result.structuredContent as Record<string, unknown> | undefined;

vi.mock('@n8n/ai-workflow-builder', () => ({
	SDK_IMPORT_STATEMENT: "import { workflow } from '@n8n/workflow-sdk';",
	MCP_GET_SDK_REFERENCE_TOOL: {
		toolName: 'get_workflow_sdk_reference',
		displayTitle: 'Get SDK Reference',
	},
}));

describe('get-workflow-sdk-reference MCP tool', () => {
	const user = Object.assign(new User(), { id: 'user-1' });
	let telemetry: TelemetryProxy;

	beforeEach(() => {
		vi.clearAllMocks();
		telemetry = mockInstance(TelemetryProxy, { track: vi.fn() });
	});

	test('returns canonical workflow SDK patterns', () => {
		const content = getSdkReferenceContent('patterns');

		expect(content).toContain(WORKFLOW_SDK_PATTERNS);
		expect(content).toContain('<zero_item_safety>');
		expect(content).toContain('Every IF/Filter `conditions` parameter MUST include');
	});

	test('returns detailed workflow SDK patterns', () => {
		const content = getSdkReferenceContent('patterns_detailed');

		expect(content).toContain(WORKFLOW_PATTERNS_DETAILED);
		expect(content).toContain('output: [{}]');
	});

	test.each<[SdkReferenceSection | undefined]>([['all'], [undefined]])(
		'includes canonical workflow patterns and omits detailed patterns in full reference (section=%s)',
		(section) => {
			const content = getSdkReferenceContent(section);

			expect(content).toContain('## Workflow Patterns');
			expect(content).toContain('<zero_item_safety>');
			expect(content).not.toContain('## Workflow Patterns Detailed');
			expect(content).not.toContain(WORKFLOW_PATTERNS_DETAILED);
		},
	);

	describe('SDK language rules in the full reference', () => {
		test('includes the language reference', () => {
			const content = getSdkReferenceContent('all');

			expect(content).toContain('restricted subset of TypeScript');
			expect(content).toContain('## Forbidden constructs');
			expect(content).toContain('## Global objects are unavailable');
			expect(content).toContain('## Where to put runtime logic');
		});

		test('embeds the groups docs exactly once', () => {
			expect(getSdkReferenceContent().split('## Node groups')).toHaveLength(2);
		});
	});

	test('accepts patterns_detailed as a tool section', async () => {
		const tool = createGetWorkflowSdkReferenceTool(user, telemetry);
		const sectionSchema = tool.config.inputSchema?.section;

		expect(tool.config.description).toContain('Required reference');
		expect(tool.config.description).toContain('BEFORE writing workflow code');
		expect(tool.config.inputSchema?.section.description).toContain(
			'Omit this for the full reference',
		);
		expect(sectionSchema?.safeParse('patterns_detailed').success).toBe(true);

		const result = await tool.handler({ section: 'patterns_detailed' }, {} as never);

		expect(structuredOf(result)?.reference).toContain('## Workflow Patterns Detailed');
		expect(structuredOf(result)?.reference).toContain(WORKFLOW_PATTERNS_DETAILED);
	});

	describe('node groups', () => {
		describe('getSdkReferenceContent', () => {
			test('embeds verbatim the exact shared contents with the IAI in the full reference', () => {
				expect(getSdkReferenceContent()).toContain(NODE_GROUPS_REFERENCE);
			});

			test('returns only the group section for section="groups"', () => {
				const content = getSdkReferenceContent('groups');

				expect(content).toContain(NODE_GROUPS_REFERENCE);
				// Just the group section — not the rest of the reference.
				expect(content).not.toContain('## Workflow Patterns');
				expect(content).not.toContain('<zero_item_safety>');
			});
		});

		describe('createGetWorkflowSdkReferenceTool', () => {
			test('the tool accepts section="groups"', () => {
				const tool = createGetWorkflowSdkReferenceTool(user, telemetry);

				expect(tool.config.inputSchema?.section.safeParse('groups').success).toBe(true);
			});

			test('the tool handler serves the groups reference', async () => {
				const tool = createGetWorkflowSdkReferenceTool(user, telemetry);

				const result = await tool.handler({ section: 'groups' }, {} as never);
				expect(structuredOf(result)?.reference).toContain(NODE_GROUPS_REFERENCE);
			});
		});
	});
});
