import { getInlineDelegateSubAgentToolOptions } from '@n8n/agents';

import { DOMAIN_TOOL_IDS } from '../../tools/tool-ids';
import { createLazyRuntimeWorkspace } from '../../workspace/lazy-runtime-workspace';
import {
	MINING_HELPER_TOOLS,
	createMiningHelperTool,
	miningHelperBlockedTools,
	miningHelpersEnabled,
} from '../mining-helpers';

describe('mining helpers', () => {
	it('blocks every tool except the read tools', () => {
		const blocked = miningHelperBlockedTools([
			DOMAIN_TOOL_IDS.READ_NODE,
			DOMAIN_TOOL_IDS.EXECUTE_NODE,
			DOMAIN_TOOL_IDS.GET_NODE_TYPES,
			DOMAIN_TOOL_IDS.LIST_CREDENTIALS,
			DOMAIN_TOOL_IDS.BUILD_WORKFLOW,
			DOMAIN_TOOL_IDS.ASK_USER,
			DOMAIN_TOOL_IDS.SETUP_CREDENTIALS,
			'some_mcp_server__send_email',
		]);

		expect(blocked).toEqual([
			DOMAIN_TOOL_IDS.EXECUTE_NODE,
			DOMAIN_TOOL_IDS.BUILD_WORKFLOW,
			DOMAIN_TOOL_IDS.ASK_USER,
			DOMAIN_TOOL_IDS.SETUP_CREDENTIALS,
			'some_mcp_server__send_email',
		]);
	});

	it('lets helpers read only through read_node, never execute_node', () => {
		expect(MINING_HELPER_TOOLS.has(DOMAIN_TOOL_IDS.READ_NODE)).toBe(true);
		expect(MINING_HELPER_TOOLS.has(DOMAIN_TOOL_IDS.EXECUTE_NODE)).toBe(false);
	});

	it('keeps helpers on with a sandbox workspace, as on Cloud', () => {
		const run = { automationMiningEnabled: true, hasReadNode: true };

		expect(miningHelpersEnabled(run)).toBe(true);
		expect(miningHelpersEnabled({ ...run, automationMiningEnabled: false })).toBe(false);
		expect(miningHelpersEnabled({ ...run, hasReadNode: false })).toBe(false);
	});

	it('blocks every sandbox tool for helpers, without starting the sandbox', () => {
		const ensureWorkspace = vi.fn();
		const workspace = createLazyRuntimeWorkspace({ ensureWorkspace });
		const workspaceToolNames = workspace.getTools().map((tool) => tool.name);

		const tool = createMiningHelperTool(
			[DOMAIN_TOOL_IDS.READ_NODE, DOMAIN_TOOL_IDS.BUILD_WORKFLOW],
			workspaceToolNames,
		);
		const blocked = new Set(getInlineDelegateSubAgentToolOptions(tool)?.inlineSubAgentBlockedTools);

		expect(workspaceToolNames.length).toBeGreaterThan(0);
		for (const name of workspaceToolNames) expect(blocked.has(name)).toBe(true);
		expect(blocked.has(DOMAIN_TOOL_IDS.BUILD_WORKFLOW)).toBe(true);
		expect(blocked.has(DOMAIN_TOOL_IDS.READ_NODE)).toBe(false);
		expect(ensureWorkspace).not.toHaveBeenCalled();
	});
});
