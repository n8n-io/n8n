import type {
	IExecuteData,
	INode,
	INodeCredentials,
	IRunNodeResponse,
	ITaskStartedData,
	IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';
import { NodeConnectionTypes, createRunExecutionData } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import {
	getErrorItem,
	getGatewayCreditsFallbackCandidates,
	hasGatewayCreditsFallbackNodes,
	isCredentialFailure,
	selectFailedCandidates,
	switchToGatewayCredits,
} from '../gateway-credits-fallback';
import { DirectedGraph } from '../partial-execution-utils';
import { createNodeData } from '../partial-execution-utils/__tests__/helpers';
import { WorkflowExecute } from '../workflow-execute';
import { nodeTypes, types } from './mock-node-types';

const ownCredential = (fallback = true): INodeCredentials => ({
	openAiApi: {
		id: 'cred-1',
		name: 'My OpenAI key',
		...(fallback ? { __aiGatewayFallback: true } : {}),
	},
});

const gatewayCredential = { id: null, name: 'Gateway credits', __aiGatewayManaged: true };

const httpError = (httpCode: string, node?: INode) =>
	Object.assign(new Error('Request failed'), { httpCode, ...(node ? { node } : {}) });

function nodeWithCredentials(name: string, credentials?: INodeCredentials): INode {
	return {
		...createNodeData({ name, type: types.passThrough }),
		...(credentials ? { credentials } : {}),
	};
}

function buildWorkflow(...nodes: INode[]) {
	return new DirectedGraph()
		.addNodes(...nodes)
		.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });
}

describe('gateway credits fallback helpers', () => {
	describe('isCredentialFailure', () => {
		test.each(['401', '402', '403', '429'])('returns true for HTTP %s', (code) => {
			expect(isCredentialFailure(httpError(code))).toBe(true);
		});

		test('returns true for a status in the response of the error', () => {
			expect(isCredentialFailure({ message: 42, response: { status: 401 } })).toBe(true);
		});

		test('returns true for a status in a wrapped cause', () => {
			const error = new Error('Agent failed', { cause: { status: 401, message: 'nope' } });
			expect(isCredentialFailure(error)).toBe(true);
		});

		test('returns true for a quota message without a status', () => {
			expect(isCredentialFailure(new Error('You exceeded your current quota'))).toBe(true);
			// The message of a 401 NodeApiError, the only text in an error item.
			expect(
				isCredentialFailure({ message: 'Authorization failed - please check your credentials' }),
			).toBe(true);
		});

		test.each(['400', '404', '500'])('returns false for HTTP %s', (code) => {
			expect(isCredentialFailure(httpError(code))).toBe(false);
		});

		test('returns false for other errors', () => {
			expect(isCredentialFailure(new Error('Cannot read properties of undefined'))).toBe(false);
			expect(isCredentialFailure(undefined)).toBe(false);
			expect(isCredentialFailure({ message: 42 })).toBe(false);
		});
	});

	describe('hasGatewayCreditsFallbackNodes', () => {
		test('returns true when a node has the backup on', () => {
			const workflow = buildWorkflow(
				nodeWithCredentials('A'),
				nodeWithCredentials('B', ownCredential()),
			);
			expect(hasGatewayCreditsFallbackNodes(workflow)).toBe(true);
		});

		test('returns false when no node has the backup on', () => {
			const workflow = buildWorkflow(
				nodeWithCredentials('A'),
				nodeWithCredentials('B', ownCredential(false)),
			);
			expect(hasGatewayCreditsFallbackNodes(workflow)).toBe(false);
		});
	});

	describe('getGatewayCreditsFallbackCandidates', () => {
		test('returns the node and its sub-nodes that opted in', () => {
			const agent = createNodeData({ name: 'Agent', type: types.passThrough });
			const model = nodeWithCredentials('Model', ownCredential());
			const memory = nodeWithCredentials('Memory', ownCredential(false));
			const workflow = new DirectedGraph()
				.addNodes(agent, model, memory)
				.addConnections(
					{ from: model, to: agent, type: NodeConnectionTypes.AiLanguageModel },
					{ from: memory, to: agent, type: NodeConnectionTypes.AiMemory },
				)
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });

			expect(getGatewayCreditsFallbackCandidates(workflow, agent).map((n) => n.name)).toEqual([
				'Model',
			]);
		});

		test('ignores Gateway-managed slots and slots without an id', () => {
			const node = nodeWithCredentials('node', {
				a: { ...gatewayCredential, __aiGatewayFallback: true },
				b: { id: null, name: 'unset', __aiGatewayFallback: true },
			});
			expect(getGatewayCreditsFallbackCandidates(buildWorkflow(node), node)).toEqual([]);
		});
	});

	describe('getErrorItem', () => {
		test.each([
			['an engine request', { actions: [], metadata: {} }],
			['no output', { data: undefined }],
			['an empty output', { data: [[]] }],
			['an output that is not a list', { data: [null] }],
			['an item without an error', { data: [[{ json: { ok: true } }]] }],
			['an item with error: false', { data: [[{ json: { error: false } }]] }],
		])('returns undefined for %s', (_, result) => {
			expect(getErrorItem(result)).toBeUndefined();
		});

		test('returns a text error as an object with a message', () => {
			expect(getErrorItem({ data: [[{ json: { error: 'Invalid API key' } }]] })).toEqual({
				message: 'Invalid API key',
			});
		});

		test('returns an object error as it is', () => {
			const error = { message: 'Invalid API key', httpCode: '401' };
			expect(getErrorItem({ data: [[{ json: { error } }]] })).toBe(error);
		});
	});

	describe('selectFailedCandidates', () => {
		const agent = createNodeData({ name: 'Agent', type: types.passThrough });
		const vectorStore = nodeWithCredentials('Vector Store', {
			pineconeApi: { id: 'pinecone-1', name: 'My Pinecone' },
		});
		const a = createNodeData({ name: 'A', type: types.passThrough });
		const b = createNodeData({ name: 'B', type: types.passThrough });
		const memory = createNodeData({ name: 'Memory', type: types.passThrough });

		test('picks the candidate named by the error, also under the error of the root node', () => {
			const wrapped = Object.assign(new Error('Agent failed', { cause: httpError('401', b) }), {
				node: agent,
			});
			expect(selectFailedCandidates(wrapped, agent, [a, b])).toEqual([b]);
		});

		test('picks all candidates when the error names no node', () => {
			expect(selectFailedCandidates(httpError('401'), agent, [a, b])).toEqual([a, b]);
		});

		test('picks all candidates when the error names only a root node without credentials', () => {
			// For example a rate limit of the model after its retries, wrapped by the Agent.
			const wrapped = Object.assign(new Error('Agent failed', { cause: httpError('429') }), {
				node: agent,
			});
			expect(selectFailedCandidates(wrapped, agent, [a, b])).toEqual([a, b]);
		});

		test('picks no candidate when the error names only nodes that are not candidates', () => {
			const subNodeError = new Error('Agent failed', { cause: httpError('403', memory) });
			expect(selectFailedCandidates(subNodeError, agent, [a, b])).toEqual([]);
			// A root node whose own credential fails, with opted-in embeddings.
			expect(selectFailedCandidates(httpError('401', vectorStore), vectorStore, [a, b])).toEqual(
				[],
			);
		});
	});

	const executeDataFor = (node: INode): IExecuteData => ({
		node,
		data: { main: [[{ json: {} }]] },
		source: null,
	});

	// Other executions of the workflow can share the node objects, so they must not change.
	test('switchToGatewayCredits switches copies for this execution and keeps the shared node', () => {
		const credentials = ownCredential();
		const node = nodeWithCredentials('node', credentials);
		const workflow = buildWorkflow(node);
		const executionData = executeDataFor(node);

		const restore = switchToGatewayCredits(workflow, executionData, [node]);
		expect(workflow.getNode('node')?.credentials).toEqual({ openAiApi: gatewayCredential });
		expect(executionData.node.credentials).toEqual({ openAiApi: gatewayCredential });
		expect(node.credentials).toBe(credentials);
		expect(credentials.openAiApi.id).toBe('cred-1');
		expect(buildWorkflow(node).getNode('node')?.credentials).toBe(credentials);

		restore();
		expect(workflow.getNode('node')).toBe(node);
		expect(executionData.node).toBe(node);
	});

	test('switchToGatewayCredits switches a sub-node only in the node map', () => {
		const root = nodeWithCredentials('root');
		const subNode = nodeWithCredentials('model', ownCredential());
		const workflow = buildWorkflow(root, subNode);
		const executionData = executeDataFor(root);

		const restore = switchToGatewayCredits(workflow, executionData, [subNode]);
		expect(workflow.getNode('model')?.credentials).toEqual({ openAiApi: gatewayCredential });
		expect(executionData.node).toBe(root);
		expect(subNode.credentials).toEqual(ownCredential());

		restore();
		expect(workflow.getNode('model')).toBe(subNode);
	});

	test('switchToGatewayCredits does not change a node without the backup', () => {
		const credentials = ownCredential(false);
		const node = nodeWithCredentials('node', credentials);
		const workflow = buildWorkflow(node);
		const executionData = executeDataFor(node);

		switchToGatewayCredits(workflow, executionData, [node]);

		expect(workflow.getNode('node')).toBe(node);
		expect(executionData.node).toBe(node);
	});
});

describe('WorkflowExecute with the gateway credits fallback', () => {
	const additionalData = mock<IWorkflowExecuteAdditionalData>({
		hooks: { runHook: vi.fn().mockResolvedValue(undefined) },
		restartExecutionId: undefined,
		encryptedRunnerIdentity: undefined,
	});

	function setup(credentials: INodeCredentials) {
		const node = nodeWithCredentials('node', credentials);
		const workflow = buildWorkflow(node);
		const executionData = createRunExecutionData({
			startData: { startNodes: [{ name: node.name, sourceData: null }] },
			executionData: {
				nodeExecutionStack: [{ data: { main: [[{ json: {} }]] }, node, source: null }],
			},
		});
		const workflowExecute = new WorkflowExecute(additionalData, 'trigger', executionData);
		const seenCredentials: Array<INodeCredentials | undefined> = [];
		const runNode = vi.spyOn(workflowExecute, 'runNode');
		return { node, workflow, workflowExecute, seenCredentials, runNode };
	}

	test('runs the node again on Gateway credits after a credential error', async () => {
		const { node, workflow, workflowExecute, seenCredentials, runNode } = setup(ownCredential());
		runNode
			.mockImplementationOnce(async ({ nodes }) => {
				seenCredentials.push(nodes.node.credentials);
				throw httpError('401');
			})
			.mockImplementationOnce(async ({ nodes }, executionData) => {
				seenCredentials.push(nodes.node.credentials, executionData.node.credentials);
				// Another execution that shares the node object still sees the own credential.
				seenCredentials.push(node.credentials);
				return { data: [[{ json: { ok: true } }]] } satisfies IRunNodeResponse;
			});

		const result = await workflowExecute.processRunExecutionData(workflow);

		expect(runNode).toHaveBeenCalledTimes(2);
		expect(seenCredentials).toEqual([
			ownCredential(),
			{ openAiApi: gatewayCredential },
			{ openAiApi: gatewayCredential },
			ownCredential(),
		]);
		const [taskData] = result.data.resultData.runData.node;
		expect(taskData.executionStatus).toBe('success');
		expect(taskData.data?.main).toEqual([[expect.objectContaining({ json: { ok: true } })]]);
		expect(taskData.hints).toEqual([
			expect.objectContaining({ type: 'warning', location: 'outputPane' }),
		]);
		expect(taskData.metadata?.gatewayCreditsFallback).toEqual({ nodes: ['node'] });
		expect(node.credentials).toEqual(ownCredential());
	});

	test('does not run again for errors that are not credential errors', async () => {
		const { workflow, workflowExecute, runNode } = setup(ownCredential());
		runNode.mockRejectedValueOnce(httpError('500'));

		const result = await workflowExecute.processRunExecutionData(workflow);

		expect(runNode).toHaveBeenCalledTimes(1);
		expect(result.data.resultData.error?.message).toBe('Request failed');
		expect(
			result.data.resultData.runData.node?.[0]?.metadata?.gatewayCreditsFallback,
		).toBeUndefined();
	});

	test('runs a node without the backup once, in a workflow where another node has it', async () => {
		const plain = createNodeData({ name: 'Plain', type: types.passThrough });
		const withBackup = nodeWithCredentials('With backup', ownCredential());
		const workflow = buildWorkflow(plain, withBackup);
		const workflowExecute = new WorkflowExecute(
			additionalData,
			'trigger',
			createRunExecutionData({
				startData: { startNodes: [{ name: plain.name, sourceData: null }] },
				executionData: {
					nodeExecutionStack: [{ data: { main: [[{ json: {} }]] }, node: plain, source: null }],
				},
			}),
		);
		const runNode = vi.spyOn(workflowExecute, 'runNode').mockRejectedValueOnce(httpError('401'));

		const result = await workflowExecute.processRunExecutionData(workflow);

		expect(runNode).toHaveBeenCalledTimes(1);
		expect(result.data.resultData.error?.message).toBe('Request failed');
		expect(plain.credentials).toBeUndefined();
	});

	test('does not run again when the backup is off', async () => {
		const { workflow, workflowExecute, runNode } = setup(ownCredential(false));
		runNode.mockRejectedValueOnce(httpError('401'));

		await workflowExecute.processRunExecutionData(workflow);

		expect(runNode).toHaveBeenCalledTimes(1);
	});

	function setupAgent() {
		const agent = createNodeData({ name: 'Agent', type: types.passThrough });
		const model = nodeWithCredentials('Model', ownCredential());
		const memory = nodeWithCredentials('Memory', {
			postgres: { id: 'pg-1', name: 'My database' },
		});
		const workflow = new DirectedGraph()
			.addNodes(agent, model, memory)
			.addConnections(
				{ from: model, to: agent, type: NodeConnectionTypes.AiLanguageModel },
				{ from: memory, to: agent, type: NodeConnectionTypes.AiMemory },
			)
			.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });
		const executionData = createRunExecutionData({
			startData: { startNodes: [{ name: agent.name, sourceData: null }] },
			executionData: {
				nodeExecutionStack: [{ data: { main: [[{ json: {} }]] }, node: agent, source: null }],
			},
		});
		const workflowExecute = new WorkflowExecute(additionalData, 'trigger', executionData);
		const runNode = vi.spyOn(workflowExecute, 'runNode');
		return { agent, model, memory, workflow, workflowExecute, runNode };
	}

	test('switches only the chat model when the chat model of an Agent fails', async () => {
		const { model, workflow, workflowExecute, runNode } = setupAgent();
		const seenModelCredentials: Array<INodeCredentials | undefined> = [];
		runNode
			.mockImplementationOnce(async () => {
				seenModelCredentials.push(workflow.getNode('Model')?.credentials);
				throw new Error('Agent failed', { cause: httpError('401', model) });
			})
			.mockImplementationOnce(async () => {
				seenModelCredentials.push(workflow.getNode('Model')?.credentials);
				return { data: [[{ json: { ok: true } }]] } satisfies IRunNodeResponse;
			});

		const result = await workflowExecute.processRunExecutionData(workflow);

		expect(runNode).toHaveBeenCalledTimes(2);
		expect(seenModelCredentials).toEqual([ownCredential(), { openAiApi: gatewayCredential }]);
		const [taskData] = result.data.resultData.runData.Agent;
		expect(taskData.metadata?.gatewayCreditsFallback).toEqual({ nodes: ['Model'] });
		expect(workflow.getNode('Memory')?.credentials).toEqual({
			postgres: { id: 'pg-1', name: 'My database' },
		});
	});

	test('switches the chat model when the Agent wraps a rate limit that names no sub-node', async () => {
		const { agent, workflow, workflowExecute, runNode } = setupAgent();
		const seenModelCredentials: Array<INodeCredentials | undefined> = [];
		runNode
			.mockImplementationOnce(async () => {
				seenModelCredentials.push(workflow.getNode('Model')?.credentials);
				throw Object.assign(new Error('Agent failed', { cause: httpError('429') }), {
					node: agent,
				});
			})
			.mockImplementationOnce(async () => {
				seenModelCredentials.push(workflow.getNode('Model')?.credentials);
				return { data: [[{ json: { ok: true } }]] } satisfies IRunNodeResponse;
			});

		const result = await workflowExecute.processRunExecutionData(workflow);

		expect(seenModelCredentials).toEqual([ownCredential(), { openAiApi: gatewayCredential }]);
		expect(result.data.resultData.runData.Agent[0].metadata?.gatewayCreditsFallback).toEqual({
			nodes: ['Model'],
		});
	});

	test('does not run again when another sub-node of the Agent has a credential error', async () => {
		const { memory, workflow, workflowExecute, runNode } = setupAgent();
		runNode.mockRejectedValueOnce(
			new Error('Agent failed', {
				cause: Object.assign(new Error('password authentication failed'), { node: memory }),
			}),
		);

		const result = await workflowExecute.processRunExecutionData(workflow);

		expect(runNode).toHaveBeenCalledTimes(1);
		expect(result.data.resultData.error?.message).toBe('Agent failed');
	});

	test('keeps the hint on a later run of a node that already switched', async () => {
		const { node, workflow, workflowExecute, runNode } = setup(ownCredential());
		const executeData: IExecuteData = { data: { main: [[{ json: {} }]] }, node, source: null };
		const runWithBackup = async (taskStartedData: ITaskStartedData) =>
			// @ts-expect-error Private method: the engine calls it again after an Agent ran its tools.
			await workflowExecute.runNodeWithGatewayCreditsFallback(
				workflow,
				executeData,
				0,
				taskStartedData,
			);
		runNode
			.mockRejectedValueOnce(httpError('401'))
			.mockResolvedValue({ data: [[{ json: { ok: true } }]] } satisfies IRunNodeResponse);

		const firstRun: ITaskStartedData = { startTime: 0, executionIndex: 0, source: [] };
		await runWithBackup(firstRun);
		const laterRun: ITaskStartedData = { startTime: 0, executionIndex: 0, source: [] };
		await runWithBackup(laterRun);
		// The same task data can come back after the tools ran. It keeps one backup hint.
		await runWithBackup(laterRun);

		expect(laterRun.hints).toEqual([
			expect.objectContaining({ type: 'warning', location: 'outputPane' }),
		]);
		expect(executeData).toEqual(
			expect.objectContaining({
				metadata: { gatewayCreditsFallback: { nodes: ['node'] } },
			}),
		);
	});

	describe('when the node continues on fail and returns the error as an item', () => {
		const errorItem = (message: string) =>
			({ data: [[{ json: { error: message } }]] }) satisfies IRunNodeResponse;

		test('runs the node again on Gateway credits after a credential error', async () => {
			const { workflow, workflowExecute, seenCredentials, runNode } = setup(ownCredential());
			runNode
				.mockImplementationOnce(async ({ nodes }) => {
					seenCredentials.push(nodes.node.credentials);
					return errorItem('401 Incorrect API key provided');
				})
				.mockImplementationOnce(async ({ nodes }) => {
					seenCredentials.push(nodes.node.credentials);
					return { data: [[{ json: { ok: true } }]] } satisfies IRunNodeResponse;
				});

			const result = await workflowExecute.processRunExecutionData(workflow);

			expect(seenCredentials).toEqual([ownCredential(), { openAiApi: gatewayCredential }]);
			const [taskData] = result.data.resultData.runData.node;
			expect(taskData.data?.main).toEqual([[expect.objectContaining({ json: { ok: true } })]]);
			expect(taskData.metadata?.gatewayCreditsFallback).toEqual({ nodes: ['node'] });
		});

		test('keeps the first error item when the backup run returns an error item too', async () => {
			const { workflow, workflowExecute, runNode } = setup(ownCredential());
			runNode
				.mockResolvedValueOnce(errorItem('401 Incorrect API key provided'))
				.mockResolvedValueOnce(errorItem('Gateway credits are not enabled on this instance.'));

			const result = await workflowExecute.processRunExecutionData(workflow);

			expect(runNode).toHaveBeenCalledTimes(2);
			const [taskData] = result.data.resultData.runData.node;
			expect(taskData.data?.main).toEqual([
				[expect.objectContaining({ json: { error: '401 Incorrect API key provided' } })],
			]);
			expect(taskData.metadata?.gatewayCreditsFallback).toBeUndefined();
		});

		test('does not run again for an error item that is not a credential error', async () => {
			const { workflow, workflowExecute, runNode } = setup(ownCredential());
			runNode.mockResolvedValueOnce(errorItem('The prompt is too long'));

			await workflowExecute.processRunExecutionData(workflow);

			expect(runNode).toHaveBeenCalledTimes(1);
		});
	});

	test('runs the backup only once when the node retries on fail', async () => {
		const { node, workflow, workflowExecute, runNode } = setup(ownCredential());
		Object.assign(node, { retryOnFail: true, maxTries: 3, waitBetweenTries: 0 });
		runNode.mockRejectedValue(httpError('401'));

		await workflowExecute.processRunExecutionData(workflow);

		// Try 1: own key and backup. Tries 2 and 3: own key only.
		expect(runNode).toHaveBeenCalledTimes(4);
	});

	// A node can throw a value that is not an Error, so the backup must handle both.
	test.each([
		['an Error', new Error('Gateway credits are not enabled on this instance.')],
		['a value that is not an Error', 'Gateway credits are not enabled on this instance.'],
	])('reports the original error when the backup run fails with %s', async (_, backupError) => {
		const { node, workflow, workflowExecute, runNode } = setup(ownCredential());
		runNode
			.mockRejectedValueOnce(Object.assign(httpError('401'), { message: 'Invalid API key' }))
			.mockRejectedValueOnce(backupError);

		const result = await workflowExecute.processRunExecutionData(workflow);

		expect(runNode).toHaveBeenCalledTimes(2);
		expect(result.data.resultData.error?.message).toBe('Invalid API key');
		expect(node.credentials).toEqual(ownCredential());
	});
});
