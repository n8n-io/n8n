import { ENGINE_V2_NODE_SETTING_RULES } from '@n8n/workflow-sdk/prompts/sdk-reference';

import {
	getWorkflowBuilderCues,
	WORKFLOW_BUILDER_CUES,
} from '../context-cues/workflow-builder.cues';

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cueText(cues: ReturnType<typeof getWorkflowBuilderCues>, id: string): string | undefined {
	return cues.cues.find((cue) => cue.id === id)?.text;
}

describe('Gateway credits actions cue', () => {
	// `gatewayCreditsOnly` lists nodes from the AI Gateway config. Actions are registry
	// MCP nodes, so the Assistant must find them by the task name instead.
	it('tells the Assistant to find an action by its task name and add it as an agent tool', () => {
		const text = cueText(WORKFLOW_BUILDER_CUES, 'gateway-credits-actions');

		expect(text).toContain('search_nodes');
		expect(text).toContain('AI Agent');
		// Actions take only the managed Gateway credits credential, never none or a vendor one.
		expect(text).toContain('only the Gateway credits credential');
		expect(text).not.toContain('no credential');
	});

	// A fixed pipeline has no agent, so the cue must also match it, and must say
	// when the action beats a plain HTTP Request.
	it('applies to any workflow that reads the web, and prefers the action when a model uses the page', () => {
		const cue = WORKFLOW_BUILDER_CUES.cues.find(({ id }) => id === 'gateway-credits-actions');

		expect(cue?.appliesWhen).not.toMatch(/agent/i);
		expect(cue?.text).toContain('HTTP Request');
		expect(cue?.text).toMatch(/summarize/i);
	});

	// The agent sees the MCP tool names, not the node name, so a node named after
	// a tool only makes the canvas harder to read.
	it('keeps the task name on the node and points the prompt at the MCP tool name', () => {
		const text = cueText(WORKFLOW_BUILDER_CUES, 'gateway-credits-actions');

		expect(text).toMatch(/default name/i);
		expect(text).toContain('`read_web_page`');
	});
});

describe('tool names cue', () => {
	// Both cues apply when an action is an AI Agent tool, so they must agree on its name.
	it('exempts MCP tool nodes, which keep their default name', () => {
		const text = cueText(WORKFLOW_BUILDER_CUES, 'tool-names');

		expect(text).toMatch(/MCP tool node/);
		expect(text).toMatch(/default name/);
	});
});

describe('getWorkflowBuilderCues', () => {
	it.each([undefined, { engineV2Available: false, newWorkflowEngine: 'v1' as const }])(
		'keeps the cues without the engine-v2 module (%p)',
		(engineSetup) => {
			expect(getWorkflowBuilderCues(engineSetup)).toBe(WORKFLOW_BUILDER_CUES);
		},
	);

	it.each(['v1', 'v2'] as const)(
		'gives the engine v2 way with the module and %s as the default',
		(newWorkflowEngine) => {
			const cues = getWorkflowBuilderCues({ engineV2Available: true, newWorkflowEngine });

			// The duplicate-notifications hint belongs to the v1 advice, so it comes before v2.
			expect(cueText(cues, 'execute-once')).toMatch(
				/^On engine v1: set `executeOnce: true`.*Duplicate notifications mean it is missing\. On engine v2: /,
			);
			expect(cueText(cues, 'execute-once')).toContain(
				`On engine v2: ${ENGINE_V2_NODE_SETTING_RULES.EXECUTE_ONCE.text}`,
			);
			expect(cueText(cues, 'zero-items-end-branch')).toContain(
				`On engine v2: ${ENGINE_V2_NODE_SETTING_RULES.ALWAYS_OUTPUT_DATA.text}`,
			);
			expect(cueText(cues, 'always-output-data-empty-json')).toContain(
				`On engine v2: ${ENGINE_V2_NODE_SETTING_RULES.ALWAYS_OUTPUT_DATA.text}`,
			);
			expect(cueText(cues, 'on-error-one-handler')).toContain(
				ENGINE_V2_NODE_SETTING_RULES.CONTINUE_ERROR_OUTPUT.text,
			);
			expect(cueText(cues, 'engine-v2-retry-on-fail')).toContain(
				ENGINE_V2_NODE_SETTING_RULES.RETRY_ON_FAIL.text,
			);
		},
	);

	it('builds each engine-aware text from the v1 cue text', () => {
		const cues = getWorkflowBuilderCues({ engineV2Available: true, newWorkflowEngine: 'v2' });
		const v1 = (id: string) => cueText(WORKFLOW_BUILDER_CUES, id) ?? '';
		const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

		// An edit to a v1 cue reaches its engine-aware text, so the two cannot drift.
		expect(cueText(cues, 'on-error-one-handler')).toMatch(
			new RegExp(`^${escapeRegExp(v1('on-error-one-handler'))} On engine v2: `),
		);
		expect(cueText(cues, 'zero-items-end-branch')).toMatch(
			new RegExp(`^${escapeRegExp(v1('zero-items-end-branch'))} On engine v2: `),
		);
		for (const id of ['execute-once', 'always-output-data-empty-json']) {
			expect(cueText(cues, id)).toMatch(
				new RegExp(`^On engine v1: ${escapeRegExp(lowerFirst(v1(id)))} On engine v2: `),
			);
		}
	});

	it('keeps the ids, phases and other cues', () => {
		const cues = getWorkflowBuilderCues({ engineV2Available: true, newWorkflowEngine: 'v2' });
		const ids = cues.cues.map((cue) => cue.id);

		expect(new Set(ids).size).toBe(ids.length);
		expect(ids).toEqual([
			...WORKFLOW_BUILDER_CUES.cues.map((cue) => cue.id),
			'engine-v2-retry-on-fail',
		]);
		expect(cueText(cues, 'tool-names')).toBe(cueText(WORKFLOW_BUILDER_CUES, 'tool-names'));
		expect(cues.isActive).toBe(WORKFLOW_BUILDER_CUES.isActive);
	});

	it('keeps the v1 text for a setting that the engine check no longer blocks', async () => {
		vi.resetModules();
		vi.doMock('@n8n/workflow-sdk/prompts/sdk-reference', async (importOriginal) => {
			const actual =
				await importOriginal<typeof import('@n8n/workflow-sdk/prompts/sdk-reference')>();
			return {
				...actual,
				// Engine v2 supports everything but Execute Once.
				getBlockedEngineV2NodeSettingRules: () => ({
					EXECUTE_ONCE: actual.ENGINE_V2_NODE_SETTING_RULES.EXECUTE_ONCE,
				}),
			};
		});
		const fresh = await import('../context-cues/workflow-builder.cues.js');
		const cues = fresh.getWorkflowBuilderCues({ engineV2Available: true, newWorkflowEngine: 'v2' });

		expect(cueText(cues, 'execute-once')).toContain('On engine v2:');
		for (const id of [
			'zero-items-end-branch',
			'always-output-data-empty-json',
			'on-error-one-handler',
		]) {
			expect(cueText(cues, id)).toBe(cueText(fresh.WORKFLOW_BUILDER_CUES, id));
		}
		expect(cueText(cues, 'engine-v2-retry-on-fail')).toBeUndefined();
		vi.doUnmock('@n8n/workflow-sdk/prompts/sdk-reference');
	});
});
