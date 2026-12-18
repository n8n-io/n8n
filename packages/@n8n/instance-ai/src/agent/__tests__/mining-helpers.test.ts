import { DOMAIN_TOOL_IDS } from '../../tools/tool-ids';
import { MINING_HELPER_TOOLS, miningHelperBlockedTools } from '../mining-helpers';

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
});
