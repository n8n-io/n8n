import { TelemetryProxy } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { User } from '@n8n/db';
import {
	NODE_GROUPS_REFERENCE,
	WORKFLOW_SDK_GUIDE,
	WORKFLOW_SDK_GUIDE_SECTIONS,
} from '@n8n/workflow-sdk/prompts/sdk-reference';

import { createGetWorkflowSdkReferenceTool } from '../tools/workflow-builder/get-workflow-sdk-reference.tool';
import {
	getSdkReferenceContent,
	SDK_REFERENCE_SECTIONS,
	type SdkReferenceSection,
} from '../tools/workflow-builder/sdk-reference-content';

// v2 SDK types structuredContent as an arbitrary JSON value; narrow for assertions.
const structuredOf = (result: { structuredContent?: unknown }) =>
	result.structuredContent as Record<string, unknown> | undefined;

vi.mock('@n8n/ai-workflow-builder', () => ({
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

	type GuideSection = keyof typeof WORKFLOW_SDK_GUIDE_SECTIONS;
	const guideSections = Object.keys(WORKFLOW_SDK_GUIDE_SECTIONS) as GuideSection[];

	describe('full reference', () => {
		test.each([undefined, 'all'] as const)('serves the SDK guide for section=%s', (section) => {
			expect(getSdkReferenceContent(section)).toBe(WORKFLOW_SDK_GUIDE);
		});

		test('contains every guide section', () => {
			const content = getSdkReferenceContent('all');

			expect(guideSections).toEqual([
				'nodes',
				'wiring',
				'parameters',
				'expressions',
				'ai',
				'language',
				'rules',
				'groups',
			]);
			for (const section of guideSections) {
				expect(content).toContain(WORKFLOW_SDK_GUIDE_SECTIONS[section]);
			}
		});

		test('teaches the object call form', () => {
			const content = getSdkReferenceContent();

			expect(content).toContain(
				'node({ type, version, config: { name, parameters, ...settings } })',
			);
			expect(content).toContain(
				"type: 'n8n-nodes-base.httpRequest', version: 4.4, config: { name: 'Fetch Orders'",
			);
			expect(content).toContain(
				"export default workflow('large-order-alerts', 'Large Order Alerts')",
			);
		});

		test('keeps the zero-item rule', () => {
			expect(getSdkReferenceContent()).toContain('Zero items end a branch');
		});
	});

	describe('guide sections', () => {
		test.each(guideSections)('returns only the %s section', (section) => {
			const content = getSdkReferenceContent(section);

			expect(content).toBe(WORKFLOW_SDK_GUIDE_SECTIONS[section]);
			expect(content).toMatch(/^## /);
			// One section, not the whole guide.
			expect(content.match(/^## /gm)).toHaveLength(1);
		});
	});

	// Section keys from before the guide. A client may still send one.
	describe('legacy section aliases', () => {
		const legacySections: [SdkReferenceSection, GuideSection[]][] = [
			['patterns', ['nodes', 'wiring', 'ai', 'rules']],
			['patterns_detailed', ['nodes', 'wiring', 'ai', 'rules']],
			['functions', ['wiring', 'parameters', 'ai']],
			['import', ['wiring']],
			['guidelines', ['nodes', 'parameters']],
			['design', ['expressions', 'rules']],
		];

		test.each(legacySections)('%s returns the guide sections %j', (section, expected) => {
			const content = getSdkReferenceContent(section);

			expect(content).toBe(expected.map((key) => WORKFLOW_SDK_GUIDE_SECTIONS[key]).join('\n\n'));
			// A part of the guide, not the whole guide.
			expect(content.length).toBeLessThan(WORKFLOW_SDK_GUIDE.length);
		});

		test('patterns still returns how to declare and wire nodes', () => {
			const content = getSdkReferenceContent('patterns');

			expect(content).toContain(
				'node({ type, version, config: { name, parameters, ...settings } })',
			);
			expect(content).toContain('ifNode.onTrue(x.to(y)).onFalse(z)');
			expect(content).toContain('switchNode.onCase(0, a).onCase(1, b)');
			expect(content).toContain('Zero items end a branch');
		});

		test('functions still returns the output, error and sub-node helpers', () => {
			const content = getSdkReferenceContent('functions');

			expect(content).toContain('classifier.output(1).to(b)');
			expect(content).toContain('fetch.onError(alert)');
			expect(content).toContain('nodeJson(fetchOrders');
			expect(content).toContain('Factories: `languageModel`');
		});

		test('import still says that no import is needed', () => {
			expect(getSdkReferenceContent('import')).toContain('No imports are needed');
		});

		test('design still returns the item-count and zero-item rules', () => {
			const content = getSdkReferenceContent('design');

			expect(content).toContain('Zero items end a branch');
			expect(content).toContain('executeOnce: true');
			// Reading data after branches join, from the old design guidance.
			expect(content).toContain('after branches join');
		});
	});

	test('lists every guide section, every legacy alias and "all"', () => {
		expect(SDK_REFERENCE_SECTIONS).toEqual([
			...guideSections,
			'patterns',
			'patterns_detailed',
			'functions',
			'import',
			'guidelines',
			'design',
			'all',
		]);
		for (const section of SDK_REFERENCE_SECTIONS) {
			expect(getSdkReferenceContent(section)).not.toBe('');
		}
	});

	describe('SDK language rules in the full reference', () => {
		test('includes the language limits', () => {
			const content = getSdkReferenceContent('all');

			expect(content).toContain('## Language limits');
			expect(content).toContain('It is parsed, never run.');
			// Forbidden constructs.
			expect(content).toContain('Not allowed: `let`, `var`');
			// Global objects are unavailable.
			expect(content).toContain('globals such as `Object`, `Array`, `Math`, `Date`');
			// Where to put runtime logic.
			expect(content).toContain(
				'Anything that must happen when the workflow runs belongs in a node.',
			);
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

		expect(result.structuredContent).toEqual({
			reference: getSdkReferenceContent('patterns_detailed'),
		});
	});

	describe('tool sections', () => {
		test('tells the agent to read the full reference once', () => {
			const tool = createGetWorkflowSdkReferenceTool(user, telemetry);

			expect(tool.config.description).toContain('Call this once, with no section');
			expect(tool.config.inputSchema?.section.description).toContain(
				'Use a section only to read one part again',
			);
		});

		test.each(SDK_REFERENCE_SECTIONS)(
			'accepts section="%s" and serves its content',
			async (section) => {
				const tool = createGetWorkflowSdkReferenceTool(user, telemetry);

				expect(tool.config.inputSchema?.section.safeParse(section).success).toBe(true);

				const result = await tool.handler({ section }, {} as never);

				expect(result.structuredContent).toEqual({ reference: getSdkReferenceContent(section) });
			},
		);

		test('rejects an unknown section', () => {
			const tool = createGetWorkflowSdkReferenceTool(user, telemetry);

			expect(tool.config.inputSchema?.section.safeParse('workflow_patterns').success).toBe(false);
		});

		test('serves the full guide when the section is left out', async () => {
			const tool = createGetWorkflowSdkReferenceTool(user, telemetry);

			const result = await tool.handler({}, {} as never);

			expect(structuredOf(result)?.reference).toBe(WORKFLOW_SDK_GUIDE);
		});
	});

	describe('node groups', () => {
		describe('getSdkReferenceContent', () => {
			// The guide joins sections with blank lines, so it drops the outer whitespace only.
			test('embeds verbatim the exact shared contents with the IAI in the full reference', () => {
				expect(getSdkReferenceContent()).toContain(NODE_GROUPS_REFERENCE.trim());
			});

			test('returns only the group section for section="groups"', () => {
				const content = getSdkReferenceContent('groups');

				expect(content).toBe(NODE_GROUPS_REFERENCE.trim());
				// Just the group section — not the rest of the reference.
				expect(content).not.toContain('## Wiring');
				expect(content).not.toContain('Zero items end a branch');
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
				expect(structuredOf(result)?.reference).toContain(NODE_GROUPS_REFERENCE.trim());
			});
		});
	});
});
