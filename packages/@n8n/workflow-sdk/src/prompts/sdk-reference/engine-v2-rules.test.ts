import { NODE_TYPE_DENYLIST } from '@n8n/workflow-engine-check';

import {
	getBlockedEngineV2Limits,
	getBlockedEngineV2NodeSettingRules,
	getEngineV2BuildRules,
} from './engine-v2-rules';
import { ENGINE_V2_NODE_SETTING_RULES } from '../../validation/engine-v2-support';

describe('getEngineV2BuildRules', () => {
	const rules = getEngineV2BuildRules();

	it('lists the node types that the engine check blocks', () => {
		for (const entry of NODE_TYPE_DENYLIST) {
			expect(rules).toContain(`\`${entry.type}\``);
		}
		const line = rules.split('\n').find((text) => text.includes('does not run these nodes'));
		expect(line).not.toContain('`@n8n/n8n-nodes-langchain.agent`');
	});

	it('names the AI Agent and the sub-nodes that engine v2 does not run', () => {
		const line = rules.split('\n').find((text) => text.includes('Engine v2 runs the AI Agent'));
		expect(line).toContain(
			'of version 3 or later. It runs every sub-node of the AI Agent except these',
		);
		expect(line).toContain('with every SDK helper: `@n8n/n8n-nodes-langchain.toolWorkflow`');
		expect(line).toContain('`@n8n/n8n-nodes-langchain.chatHitlTool`');
		expect(line).not.toContain('HitlTool` (`*` is any text)');
		expect(line).not.toContain('agentTool');
		expect(line).toContain('`@n8n/n8n-nodes-langchain.memoryBufferWindow`');
		expect(line).not.toContain('memoryPostgresChat');
		expect(line).not.toContain('outputParserAutofixing');
		expect(line).not.toContain('outputParserItemList');
		expect(line).not.toContain('toolVectorStore');
		expect(line).toContain('`tool()`: `@n8n/n8n-nodes-langchain.vectorStoreInMemory`');
		expect(line).toContain('an `n8n-nodes-base` node as a tool when it does not run that node');
		expect(line).toContain('such as a vector store or an AI vendor node, can be a sub-node');
	});

	it('lists the workflow-level limits that the engine check blocks', () => {
		expect(rules).toContain('community and custom nodes');
		expect(rules).toContain('the Merge mode "Choose Branch"');
		// Engine v2 supports these settings on other nodes, but not on Loop Over Items.
		expect(rules).toContain('Always Output Data (`alwaysOutputData`) on a Loop Over Items node');
		expect(rules).toContain('Execute Once (`executeOnce`) on a Loop Over Items node');
		expect(rules).toContain('Retry On Fail (`retryOnFail`) on a Loop Over Items node');
		// Engine v2 runs error workflows, so the check no longer blocks them.
		expect(rules).not.toContain('error workflows');
	});

	it('reports each blocked limit by its id', () => {
		// A limit leaves this set when engine v2 supports it, as error workflows did.
		expect([...getBlockedEngineV2Limits()].sort()).toEqual([
			'community-nodes',
			'loop-always-output-data',
			'loop-execute-once',
			'loop-retry-on-fail',
			'merge-choose-branch',
		]);
	});

	it('keeps a node setting rule only while the engine check blocks the setting', () => {
		// Every setting is blocked today. A rule leaves this list when engine v2 supports it.
		expect(Object.keys(getBlockedEngineV2NodeSettingRules()).sort()).toEqual(
			Object.keys(ENGINE_V2_NODE_SETTING_RULES).sort(),
		);
	});

	it('uses the validation text for each node setting', () => {
		for (const rule of Object.values(ENGINE_V2_NODE_SETTING_RULES)) {
			expect(rules).toContain(`${rule.setting}: ${rule.text}`);
		}
		expect(rules).toContain("`onError: 'continueRegularOutput'` is v2-safe");
	});
});
