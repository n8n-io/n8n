import { nodeSimulationGap } from '../non-http-node-types';

describe('nodeSimulationGap', () => {
	it.each([
		'n8n-nodes-base.slack',
		'n8n-nodes-base.gmail',
		'n8n-nodes-base.httpRequest',
		'n8n-nodes-base.set',
		'n8n-nodes-base.if',
	])('lets the first-party HTTP or data node %s run', (nodeType) => {
		expect(nodeSimulationGap(nodeType)).toBeUndefined();
	});

	it.each([
		'n8n-nodes-base.emailSend',
		'n8n-nodes-base.postgres',
		'n8n-nodes-base.ssh',
		'n8n-nodes-base.code',
		'n8n-nodes-base.function',
		'n8n-nodes-base.functionItem',
		'n8n-nodes-base.aiTransform',
		'n8n-nodes-base.executeCommand',
		'n8n-nodes-base.readWriteFile',
		'n8n-nodes-base.executeWorkflow',
		'n8n-nodes-base.wait',
		'n8n-nodes-base.form',
		'n8n-nodes-base.emailReadImap',
		'n8n-nodes-base.oracleDatabase',
		'n8n-nodes-base.dataTable',
		'n8n-nodes-base.evaluation',
		'n8n-nodes-base.messageAnAgent',
		'@n8n/n8n-nodes-langchain.lmChatOpenAi',
		'n8n-nodes-community.anything',
		'@acme/n8n-nodes-acme.acme',
	])('blocks %s', (nodeType) => {
		expect(nodeSimulationGap(nodeType)).toEqual(expect.any(String));
	});

	it.each([
		'n8n-nodes-base.postgresTool',
		'n8n-nodes-base.emailSendTool',
		'n8n-nodes-base.codeTool',
	])('blocks the tool variant %s like its node', (nodeType) => {
		expect(nodeSimulationGap(nodeType)).toEqual(expect.any(String));
	});

	it('lets the tool variant of an HTTP node run', () => {
		expect(nodeSimulationGap('n8n-nodes-base.slackTool')).toBeUndefined();
	});

	it('blocks dispatch-and-wait, which waits for an outside workflow', () => {
		expect(nodeSimulationGap('n8n-nodes-base.github', { operation: 'dispatchAndWait' })).toEqual(
			expect.any(String),
		);
	});

	it.each(['removeItemsSeenInPreviousExecutions', 'clearDeduplicationHistory'])(
		'blocks Remove Duplicates %s, which uses the history stored in n8n',
		(operation) => {
			expect(nodeSimulationGap('n8n-nodes-base.removeDuplicates', { operation })).toEqual(
				expect.any(String),
			);
		},
	);

	it.each([
		['n8n-nodes-base.removeDuplicates', "={{ 'clearDeduplicationHistory' }}"],
		['n8n-nodes-base.slack', "={{ 'sendAndWait' }}"],
	])('blocks %s when an expression sets the operation', (nodeType, operation) => {
		expect(nodeSimulationGap(nodeType, { operation })).toEqual(expect.any(String));
	});

	it('lets Remove Duplicates run on the current items only', () => {
		expect(
			nodeSimulationGap('n8n-nodes-base.removeDuplicates', {
				operation: 'removeDuplicateInputItems',
			}),
		).toBeUndefined();
	});

	it('blocks send-and-wait on an otherwise allowed node', () => {
		expect(nodeSimulationGap('n8n-nodes-base.slack', { operation: 'sendAndWait' })).toEqual(
			expect.any(String),
		);
	});
});
