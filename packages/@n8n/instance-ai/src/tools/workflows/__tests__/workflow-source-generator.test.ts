import { parseWorkflowCode, setNodeVersionResolver, type WorkflowJSON } from '@n8n/workflow-sdk';

import { generateWorkflowSource } from '../workflow-source-generator';
import { indexSourceNodes } from '../workflow-source-materializer';

const WORKFLOW: WorkflowJSON = {
	id: 'wf-order-sync',
	name: 'Order sync',
	nodes: [
		{
			id: 'trigger-id',
			name: 'Start',
			type: 'n8n-nodes-base.manualTrigger',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		},
		{
			id: 'request-id',
			name: 'Fetch Orders',
			type: 'n8n-nodes-base.httpRequest',
			// Not the latest version. The source must keep it.
			typeVersion: 4.1,
			position: [220, 0],
			parameters: { url: 'https://example.com/orders' },
			credentials: { httpHeaderAuth: { id: 'cred-1', name: 'Orders API' } },
		},
		{
			id: 'agent-id',
			name: 'Agent',
			type: '@n8n/n8n-nodes-langchain.agent',
			typeVersion: 3,
			position: [440, 0],
			parameters: { text: 'Summarize the orders' },
		},
		{
			id: 'model-id',
			name: 'Model',
			type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
			typeVersion: 1.2,
			position: [440, 200],
			parameters: {},
		},
		{
			id: 'community-id',
			name: 'Custom',
			type: 'n8n-nodes-community.thing',
			typeVersion: 2,
			position: [660, 0],
			parameters: {},
		},
	],
	connections: {
		Start: { main: [[{ node: 'Fetch Orders', type: 'main', index: 0 }]] },
		'Fetch Orders': { main: [[{ node: 'Agent', type: 'main', index: 0 }]] },
		Agent: { main: [[{ node: 'Custom', type: 'main', index: 0 }]] },
		Model: { ai_languageModel: [[{ node: 'Agent', type: 'ai_languageModel', index: 0 }]] },
	},
};

describe('generateWorkflowSource', () => {
	it('emits the compact call form with short node types', async () => {
		const source = await generateWorkflowSource(WORKFLOW);

		expect(source).toContain("trigger('manualTrigger', 'Start'");
		expect(source).toContain(
			"node('httpRequest', 'Fetch Orders', { url: 'https://example.com/orders' }",
		);
		expect(source).toContain("languageModel('langchain.lmChatOpenAi', 'Model'");
		expect(source).toContain("node('langchain.agent', 'Agent'");
		// A community node has no short type.
		expect(source).toContain("node('n8n-nodes-community.thing', 'Custom'");
		expect(source).toContain("export default workflow('wf-order-sync', 'Order sync')");
		expect(source).not.toContain('config:');
	});

	it('keeps the version and the id of each node, and leaves out positions', async () => {
		const source = await generateWorkflowSource(WORKFLOW);

		expect(source).toContain("{ version: 1, id: 'trigger-id' }");
		expect(source).toContain("version: 4.1, id: 'request-id'");
		expect(source).toContain("version: 3, id: 'agent-id'");
		expect(source).toContain("{ version: 1.2, id: 'model-id' }");
		expect(source).toContain("{ version: 2, id: 'community-id' }");
		expect(source).not.toContain('position');
	});

	it('keeps a version also when the host knows it as the latest version', async () => {
		// The generator gives codegen no `isLatestVersion`, so a known latest version stays.
		setNodeVersionResolver((nodeType) => (nodeType === 'n8n-nodes-base.httpRequest' ? 4.1 : 1));
		try {
			const source = await generateWorkflowSource(WORKFLOW);

			expect(source).toContain("{ version: 1, id: 'trigger-id' }");
			expect(source).toContain("version: 4.1, id: 'request-id'");
		} finally {
			setNodeVersionResolver(undefined);
		}
	});

	it('starts with an import of the SDK functions that the source uses', async () => {
		const source = await generateWorkflowSource(WORKFLOW);

		const [, names] = /^import \{ ([^}]+) \} from '@n8n\/workflow-sdk';\n/.exec(source) ?? [];
		expect(names?.split(', ').sort()).toEqual([
			'languageModel',
			'newCredential',
			'node',
			'trigger',
			'workflow',
		]);
	});

	it('round-trips to the same node types, versions and ids', async () => {
		const source = await generateWorkflowSource(WORKFLOW);

		// The sandbox compiles the import line. The SDK parser rejects it.
		const parsed = parseWorkflowCode(source.replace(/^import\s[^\n]*\n+/gm, ''));

		const identity = (node: WorkflowJSON['nodes'][number]) => [
			node.id,
			node.name,
			node.type,
			node.typeVersion,
		];
		expect(parsed.nodes.map(identity).sort()).toEqual(WORKFLOW.nodes.map(identity).sort());
		expect(parsed.connections).toEqual(WORKFLOW.connections);
	});

	it('gives a source in which each node declaration is found by line', async () => {
		const source = await generateWorkflowSource(WORKFLOW);
		const lines = source.split('\n');

		const index = await indexSourceNodes(WORKFLOW, source);

		expect(index.map((entry) => entry.name).sort()).toEqual(
			WORKFLOW.nodes.map((node) => node.name ?? '').sort(),
		);
		for (const entry of index) {
			expect(entry.line, entry.name).toBeGreaterThan(0);
			expect(lines[entry.line - 1], entry.name).toContain(`'${entry.name}'`);
		}
	});
});
