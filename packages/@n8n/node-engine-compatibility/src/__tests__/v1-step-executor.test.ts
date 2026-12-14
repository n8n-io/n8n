import type {
	Continuation,
	JsonObject,
	JsonValue,
	StepExecutionResult,
	StepJournalAppender,
	StepInputSources,
	StepSlots,
	WorkflowGraph,
} from '@n8n/engine';
import { mintApprovalCallback, stepErrorDetails } from '@n8n/engine';
import {
	parseHitlCallbackReference,
	prepareUrlForSigning,
	UnrecognizedNodeTypeError,
} from 'n8n-core';
import type {
	EngineRequest,
	IConnections,
	IDataObject,
	INodeType,
	IWorkflowExecuteAdditionalData,
	NodeConnectionType,
} from 'n8n-workflow';
import {
	CHAT_NODE_TYPE,
	Expression,
	ExpressionError,
	LoggerProxy,
	NodeOperationError,
	WAIT_FOR_SUB_EXECUTION,
	WAIT_INDEFINITELY,
} from 'n8n-workflow';
import { UnexpectedError, UserError } from '@n8n/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	EngineRequestNotSupportedError,
	InvalidWaitDateError,
	MalformedStepConfigError,
	UnknownActionTargetError,
	UnsupportedNodeTypeError,
	UnsupportedStepTypeError,
	UnsupportedSubWorkflowCallerError,
	VmExpressionEngineRequiredError,
} from '../errors';
import { EXECUTE_WORKFLOW_TYPE } from '../constants';
import type { SubWorkflowResolver, V1StepExecutorDeps } from '../types';
import { V1StepExecutor } from '../v1-step-executor';

/** Items as a node sees and passes them on: each linked to its position in the input. */
function linked(slots: StepSlots): StepSlots {
	return slots.map((items) =>
		Array.isArray(items)
			? items.map((item, index) => ({ ...(item as object), pairedItem: { item: index } }))
			: items,
	);
}
import { V1WorkflowConverter } from '../v1-workflow-converter';
import { realNodeTypes, splitOutNode } from './acceptance-fixtures';
import {
	items,
	noSubWorkflows,
	ReturnsEngineRequest,
	stepRequest,
	SuppliesMessage,
	testAdditionalDataFactory,
	testNodeTypes,
	testStepExecutor,
	v1Workflow,
} from './fixtures';

const converter = new V1WorkflowConverter();

beforeEach(() => {
	ReturnsEngineRequest.result = undefined;
	ReturnsEngineRequest.received = [];
});

// The converter drops nodes the trigger cannot reach.
const manualTriggerTo = (name: string): IConnections => ({
	Manual: { main: [[{ node: name, type: 'main', index: 0 }]] },
});

const graphWith = (type: string, parameters = {}): WorkflowGraph =>
	converter.convert(
		v1Workflow(
			[
				{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
				{ id: 'n', name: 'Subject', type, parameters },
			],
			manualTriggerTo('Subject'),
		),
	);

/** The outputs of a result, for a test that feeds one step's output into the next. */
function outputsOf(result: StepExecutionResult): StepSlots {
	if (result.wait || result.subExecution || result.actions) {
		throw new Error('the step declared no outputs, but the test expects outputs');
	}
	return result.outputs;
}

/** What the response channel returns once it has carried a response. */
const sent = () => ({ ok: true as const, result: undefined });

/** An emitter that builds each chunk, so a test can read what the node streamed. */
const recordingEmitter = () => {
	const chunks: JsonValue[] = [];
	const respond = {
		send: vi.fn(sent),
		chunk: vi.fn((build: () => JsonValue) => {
			chunks.push(build());
			return sent();
		}),
	};
	return { chunks, respond };
};

describe('V1StepExecutor', () => {
	it('rejects legacy expression engine', async () => {
		vi.spyOn(Expression, 'getActiveImplementation').mockReturnValue('legacy');
		try {
			const graph = graphWith('test.echoParam', { message: 'hi' });
			const execution = testStepExecutor(graph).execute(stepRequest(graph, 'n', items({})));
			await expect(execution).rejects.toThrow(VmExpressionEngineRequiredError);
		} finally {
			vi.restoreAllMocks();
		}
	});

	it('accepts the quickjs expression engine', async () => {
		vi.spyOn(Expression, 'getActiveImplementation').mockReturnValue('quickjs');
		try {
			const graph = graphWith('test.echoParam', { message: 'hi' });
			const result = await testStepExecutor(graph).execute(stepRequest(graph, 'n', items({})));
			expect(result.outputs).toEqual([[{ json: { message: 'hi' } }]]);
		} finally {
			vi.restoreAllMocks();
		}
	});

	it('signs the resume URLs with the token the host mints for the execution', async () => {
		const graph = graphWith('test.echoParam', {
			message: '={{ $execution.resumeUrl }} {{ $execution.resumeFormUrl }}',
		});
		const resumeToken = vi.fn(() => 'minted');
		const executor = new V1StepExecutor({
			resolveSubWorkflow: noSubWorkflows,
			nodeTypes: testNodeTypes,
			resumeToken,
			additionalDataFactory: testAdditionalDataFactory,
			loadStepData: async () => await Promise.resolve({ graph, outputsByNode: {} }),
		});
		const request = stepRequest(graph, 'n', items({}));
		const { executionId } = request.context;

		const result = await executor.execute(request);

		expect(resumeToken).toHaveBeenCalledExactlyOnceWith({ executionId });
		expect(result.outputs).toEqual([
			[
				{
					json: {
						message: `http://localhost:5678/webhook-waiting/${executionId}?signature=minted http://localhost:5678/form-waiting/${executionId}?signature=minted`,
					},
				},
			],
		]);
	});

	it('builds the additional data from the execution context of the step', async () => {
		const graph = graphWith('test.echoParam', { message: 'hi' });
		const additionalDataFactory = vi.fn(testAdditionalDataFactory);
		const executor = new V1StepExecutor({
			resolveSubWorkflow: noSubWorkflows,
			nodeTypes: testNodeTypes,
			additionalDataFactory,
			loadStepData: async () => await Promise.resolve({ graph, outputsByNode: {} }),
		});
		const request = stepRequest(graph, 'n', items({}));
		request.context = {
			...request.context,
			mode: 'production',
			callerContext: { hostMode: 'webhook', userId: 'user-1', projectId: 'project-1' },
		};

		await executor.execute(request);

		expect(additionalDataFactory).toHaveBeenCalledExactlyOnceWith({
			executionId: 'exec-1',
			workflowId: 'wf-1',
			mode: 'webhook',
			userId: 'user-1',
			projectId: 'project-1',
		});
	});

	it('resolves `getNodeParameter` per item', async () => {
		const graph = graphWith('test.echoParam', { message: 'hi' });
		const result = await testStepExecutor(graph).execute(
			stepRequest(graph, 'n', items({ a: 1 }, { a: 2 })),
		);
		expect(result.outputs).toEqual([[{ json: { message: 'hi' } }, { json: { message: 'hi' } }]]);
		// eslint-disable-next-line n8n-local-rules/no-json-parse-json-stringify
		expect(JSON.parse(JSON.stringify(result.outputs))).toEqual(result.outputs);
	});

	it('guarantees one item for empty input', async () => {
		const graph = graphWith('test.echoParam', { message: 'solo' });
		const result = await testStepExecutor(graph).execute(stepRequest(graph, 'n', []));
		expect(result.outputs).toEqual([[{ json: { message: 'solo' } }]]);
	});

	it('keeps an empty first input empty when another input has items', async () => {
		// ┌────────┐  ┌───────────┐  ┌───────────┐ i0 ┌───────┐
		// │ Manual ├─►│ SplitOut1 ├┬►│ SplitOut2 ├───►│       │
		// └────────┘  └───────────┘│ └───────────┘    │ Merge │
		//                          └─────────────────►│       │
		//                                          i1 └───────┘
		const graph = converter.convert(
			v1Workflow(
				[
					{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
					splitOutNode('s1', 'SplitOut1', 'list'),
					splitOutNode('s2', 'SplitOut2', 'n'),
					{
						id: 'm',
						name: 'Merge',
						type: 'n8n-nodes-base.merge',
						typeVersion: 3,
						parameters: {},
					},
				],
				{
					Manual: { main: [[{ node: 'SplitOut1', type: 'main', index: 0 }]] },
					SplitOut1: {
						main: [
							[
								{ node: 'SplitOut2', type: 'main', index: 0 },
								{ node: 'Merge', type: 'main', index: 1 },
							],
						],
					},
					SplitOut2: { main: [[{ node: 'Merge', type: 'main', index: 0 }]] },
				},
			),
		);
		const executor = new V1StepExecutor({
			resolveSubWorkflow: noSubWorkflows,
			nodeTypes: realNodeTypes,
			additionalDataFactory: testAdditionalDataFactory,
			loadStepData: async () => await Promise.resolve({ graph, outputsByNode: {} }),
		});

		// SplitOut2 made no items, so the engine marks its edge into Merge dead.
		const result = await executor.execute(stepRequest(graph, 'm', [null, ...items({ list: 0 })]));

		expect(result.outputs).toEqual([[expect.objectContaining({ json: { list: 0 } })]]);
	});

	describe('Execute Once', () => {
		const input = items({ a: 1 }, { a: 2 }, { a: 3 });

		const executeOnceGraph = (
			type: string,
			parameters = {},
			settings: { onError?: 'continueRegularOutput' } = {},
		): WorkflowGraph =>
			converter.convert(
				v1Workflow(
					[
						{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
						{ id: 'n', name: 'Subject', type, parameters, executeOnce: true, ...settings },
					],
					manualTriggerTo('Subject'),
				),
			);

		it('runs the node on the first input item, with every item in expressions', async () => {
			const graph = executeOnceGraph('test.echoParam', {
				message: '={{ $json.a }} of {{ $input.all().length }}',
			});

			const result = await testStepExecutor(graph).execute(stepRequest(graph, 'n', input));

			// As in v1, expressions still see every input item.
			expect(result.outputs).toEqual([[{ json: { message: '1 of 3' } }]]);
		});

		// v1 passes every input item through on these two paths.
		it('passes only the first item through when the node fails and continues', async () => {
			const graph = executeOnceGraph('test.alwaysFails', {}, { onError: 'continueRegularOutput' });

			const result = await testStepExecutor(graph).execute(stepRequest(graph, 'n', input));

			expect(result.outputs).toEqual([[{ json: { a: 1 }, pairedItem: { item: 0 } }]]);
		});

		it('emits only the first item at the deadline of a timed wait', async () => {
			const graph = executeOnceGraph('test.waitsUntil', { waitTill: '2026-10-01T12:00:00.000Z' });

			const result = await testStepExecutor(graph).execute(stepRequest(graph, 'n', input));

			expect(result.wait).toMatchObject({
				outputsAtDeadline: [[{ json: { a: 1 }, pairedItem: { item: 0 } }]],
			});
		});
	});

	it('rejects non-v1-node steps', async () => {
		const graph = graphWith('n8n-nodes-base.noOp');
		const triggerStep = stepRequest(graph, 't', []);
		const execution = testStepExecutor(graph).execute(triggerStep);
		await expect(execution).rejects.toThrow(UnsupportedStepTypeError);
	});

	it.each([
		['missing', undefined],
		['null', null],
		['a string', 'nonsense'],
		['missing nodeType', { typeVersion: 1, parameters: {}, continueOnFail: false }],
		[
			'non-record parameters',
			{ nodeType: 'x', typeVersion: 1, parameters: 'bad', continueOnFail: false },
		],
	])('rejects a v1-node step whose config is %s', async (_, config) => {
		const graph = graphWith('n8n-nodes-base.noOp');
		const request = stepRequest(graph, 'n', []);
		request.node = { ...request.node, config };
		const execution = testStepExecutor(graph).execute(request);
		await expect(execution).rejects.toThrow(MalformedStepConfigError);
	});

	it('rejects unknown node types', async () => {
		const graph = graphWith('test.doesNotExist');
		const execution = testStepExecutor(graph).execute(stepRequest(graph, 'n', []));
		await expect(execution).rejects.toThrow(UnrecognizedNodeTypeError);
	});

	it('rejects node types without an execute method', async () => {
		const graph = graphWith('test.noExecute');
		const execution = testStepExecutor(graph).execute(stepRequest(graph, 'n', []));
		await expect(execution).rejects.toThrow(UnsupportedNodeTypeError);
	});

	it('propagates node errors per the IStepExecutor failure contract', async () => {
		const graph = graphWith('test.alwaysFails');
		const request = stepRequest(graph, 'n', []);
		request.context.responseExpectation = { kind: 'stream' };
		const { chunks, respond } = recordingEmitter();
		request.respond = respond;
		const execution = testStepExecutor(graph).execute(request);
		await expect(execution).rejects.toThrow('boom from node');
		// Only a description goes to the caller. A plain error has none, so the
		// caller gets a generic text instead of its message.
		expect(chunks).toContainEqual({
			type: 'error',
			content: 'Node execution failed',
			metadata: {
				nodeId: 'n',
				nodeName: 'Subject',
				runIndex: 0,
				itemIndex: 0,
				timestamp: expect.any(Number),
			},
		});
	});

	it('hands the structured part of a node error to the engine', async () => {
		const graph = graphWith('test.failsWithDescription');
		const request = stepRequest(graph, 'n', []);

		const error: unknown = await testStepExecutor(graph)
			.execute(request)
			.catch((e: unknown) => e);

		expect(error).toBeInstanceOf(NodeOperationError);
		expect(stepErrorDetails(error as Error)).toMatchObject({
			description: 'The service rejected the request',
		});
	});

	it("streams the node error's description but not its message", async () => {
		const graph = graphWith('test.failsWithDescription');
		const request = stepRequest(graph, 'n', []);
		request.context.responseExpectation = { kind: 'stream' };
		const { chunks, respond } = recordingEmitter();
		request.respond = respond;

		await expect(testStepExecutor(graph).execute(request)).rejects.toThrow('key=secret');

		expect(chunks).toEqual([
			expect.objectContaining({ type: 'error', content: 'The service rejected the request' }),
		]);
		expect(JSON.stringify(chunks)).not.toContain('secret');
	});

	it('keeps the node error when its error chunk cannot be sent', async () => {
		const graph = graphWith('test.alwaysFails');
		const request = stepRequest(graph, 'n', []);
		request.context.responseExpectation = { kind: 'stream' };
		request.respond = {
			send: vi.fn(sent),
			chunk: vi.fn(() => ({ ok: false as const, error: new Error('Chunk failed') })),
		};

		await expect(testStepExecutor(graph).execute(request)).rejects.toThrow('boom from node');
		expect(request.respond.chunk).toHaveBeenCalledOnce();
	});

	it('does not publish an error chunk for a non-streaming run', async () => {
		const graph = graphWith('test.alwaysFails');
		const request = stepRequest(graph, 'n', []);
		request.respond = { send: vi.fn(sent), chunk: vi.fn(sent) };

		await expect(testStepExecutor(graph).execute(request)).rejects.toThrow('boom from node');

		expect(request.respond.chunk).not.toHaveBeenCalled();
	});

	it('invokes new-style Node subclasses with the context as argument', async () => {
		const graph = graphWith('test.newStyleEcho');
		const result = await testStepExecutor(graph).execute(stepRequest(graph, 'n', items({ a: 1 })));
		expect(result.outputs).toEqual([[{ json: { a: 1, newStyle: true } }]]);
	});

	it('passes input through when the node throws and continueOnFail is set', async () => {
		const workflow = v1Workflow(
			[
				{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
				{ id: 'n', name: 'Fails', type: 'test.alwaysFails' },
			],
			manualTriggerTo('Fails'),
		);
		(workflow.nodes[1] as { continueOnFail?: boolean }).continueOnFail = true;
		const graph = converter.convert(workflow);
		const request = stepRequest(graph, 'n', items({ keep: 'me' }));
		request.context.responseExpectation = { kind: 'stream' };
		const { chunks, respond } = recordingEmitter();
		request.respond = respond;

		const result = await testStepExecutor(graph).execute(request);
		expect(result.outputs).toEqual([[{ json: { keep: 'me' }, pairedItem: { item: 0 } }]]);
		expect(chunks).toContainEqual(expect.objectContaining({ type: 'error' }));
		expect(JSON.stringify(chunks)).not.toContain('boom from node');
	});

	describe('Always Output Data', () => {
		const graphReturningNothing = (alwaysOutputData?: boolean) =>
			converter.convert(
				v1Workflow(
					[
						{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
						{ id: 'n', name: 'Subject', type: 'test.returnsNothing', alwaysOutputData },
					],
					manualTriggerTo('Subject'),
				),
			);

		it('emits one empty item linked to every input item when the node returns nothing', async () => {
			const graph = graphReturningNothing(true);
			const result = await testStepExecutor(graph).execute(
				stepRequest(graph, 'n', items({ a: 1 }, { a: 2 })),
			);
			expect(result.outputs).toEqual([
				[
					{
						json: {},
						pairedItem: [
							{ item: 0, input: 0 },
							{ item: 1, input: 0 },
						],
					},
				],
			]);
		});

		it('emits one empty item with no links when the node had no input', async () => {
			const graph = graphReturningNothing(true);
			const result = await testStepExecutor(graph).execute(stepRequest(graph, 'n', items()));
			expect(result.outputs).toEqual([[{ json: {}, pairedItem: [] }]]);
		});

		it('leaves the output of a node that returned items alone', async () => {
			const graph = converter.convert(
				v1Workflow(
					[
						{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
						{ id: 'n', name: 'Subject', type: 'test.echoParam', alwaysOutputData: true },
					],
					manualTriggerTo('Subject'),
				),
			);
			const result = await testStepExecutor(graph).execute(stepRequest(graph, 'n', items({})));
			expect(result.outputs).toEqual([[{ json: { message: '' } }]]);
		});

		const graphWithTwoOutputs = (type: string) =>
			converter.convert(
				v1Workflow(
					[
						{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
						{ id: 'n', name: 'Subject', type, alwaysOutputData: true },
					],
					manualTriggerTo('Subject'),
				),
			);

		it('leaves an empty first output alone when another output has items', async () => {
			const graph = graphWithTwoOutputs('test.secondOutputOnly');
			const result = await testStepExecutor(graph).execute(
				stepRequest(graph, 'n', items({ a: 1 })),
			);
			expect(result.outputs).toEqual([null, [{ json: { a: 1 }, pairedItem: { item: 0 } }]]);
		});

		it('emits one empty item on the first output when every output is empty', async () => {
			const graph = graphWithTwoOutputs('test.twoEmptyOutputs');
			const result = await testStepExecutor(graph).execute(
				stepRequest(graph, 'n', items({ a: 1 })),
			);
			expect(result.outputs).toEqual([[{ json: {}, pairedItem: [{ item: 0, input: 0 }] }], null]);
		});

		it('emits one empty item when only an undeclared slot has items', async () => {
			const graph = graphWithTwoOutputs('test.returnsUndeclaredSlot');
			const result = await testStepExecutor(graph).execute(
				stepRequest(graph, 'n', items({ a: 1 })),
			);
			expect(result.outputs?.[0]).toEqual([{ json: {}, pairedItem: [{ item: 0, input: 0 }] }]);
		});

		it('leaves the empty output alone when the setting is off', async () => {
			const graph = graphReturningNothing();
			const result = await testStepExecutor(graph).execute(
				stepRequest(graph, 'n', items({ a: 1 })),
			);
			expect(result.outputs).toEqual([null]);
		});
	});

	it('propagates cleanup errors when the node succeeded', async () => {
		const graph = graphWith('test.succeedsWithFailingCleanup');
		const execution = testStepExecutor(graph).execute(stepRequest(graph, 'n', items({ a: 1 })));
		await expect(execution).rejects.toThrow('cleanup boom');
	});

	it('preserves the node error over cleanup errors when both fail', async () => {
		const graph = graphWith('test.failsWithFailingCleanup');
		const execution = testStepExecutor(graph).execute(stepRequest(graph, 'n', items({ a: 1 })));
		await expect(execution).rejects.toThrow('boom from node');
	});

	it('throws on an EngineRequest from a node without sub-nodes', async () => {
		const graph = graphWith('test.returnsEngineRequest');
		const execution = testStepExecutor(graph).execute(stepRequest(graph, 'n', items({ a: 1 })));
		await expect(execution).rejects.toThrow(EngineRequestNotSupportedError);
	});

	it('does not let continueOnFail swallow the EngineRequest rejection of a node without sub-nodes', async () => {
		const workflow = v1Workflow(
			[
				{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
				{ id: 'n', name: 'Agent', type: 'test.returnsEngineRequest' },
			],
			manualTriggerTo('Agent'),
		);
		(workflow.nodes[1] as { continueOnFail?: boolean }).continueOnFail = true;
		const graph = converter.convert(workflow);

		const execution = testStepExecutor(graph).execute(stepRequest(graph, 'n', items({ a: 1 })));
		await expect(execution).rejects.toThrow(EngineRequestNotSupportedError);
	});

	it('routes multi-output results to their output slots', async () => {
		const graph = converter.convert(
			v1Workflow(
				[
					{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
					{ id: 'n', name: 'Splitter', type: 'test.twoOutputs' },
					{ id: 'a', name: 'A', type: 'n8n-nodes-base.noOp' },
					{ id: 'b', name: 'B', type: 'n8n-nodes-base.noOp' },
				],
				{
					Manual: { main: [[{ node: 'Splitter', type: 'main', index: 0 }]] },
					Splitter: {
						main: [
							[{ node: 'A', type: 'main', index: 0 }],
							[{ node: 'B', type: 'main', index: 0 }],
						],
					},
				},
			),
		);

		const result = await testStepExecutor(graph).execute(stepRequest(graph, 'n', items({ a: 1 })));
		expect(result.outputs).toEqual([
			[{ json: { a: 1 }, pairedItem: { item: 0 } }],
			[{ json: { a: 1, second: true } }],
		]);
	});

	it('rejects batch steps until the engine iterates loops natively', async () => {
		const graph = converter.convert(
			v1Workflow(
				[
					{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
					{ id: 'loop', name: 'Loop', type: 'n8n-nodes-base.splitInBatches', typeVersion: 3 },
					{ id: 'body', name: 'Body', type: 'n8n-nodes-base.noOp' },
				],
				{
					Manual: { main: [[{ node: 'Loop', type: 'main', index: 0 }]] },
					Loop: { main: [[], [{ node: 'Body', type: 'main', index: 0 }]] },
					Body: { main: [[{ node: 'Loop', type: 'main', index: 0 }]] },
				},
			),
		);

		const execution = testStepExecutor(graph).execute(stepRequest(graph, 'loop', items({ a: 1 })));
		await expect(execution).rejects.toThrow(UnsupportedStepTypeError);
	});

	describe('expressions', () => {
		const expressionWorkflow = (bParameters: IDataObject) =>
			converter.convert(
				v1Workflow(
					[
						{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
						{ id: 'a', name: 'A', type: 'test.echoParam', parameters: { message: 'from-A' } },
						{ id: 'b', name: 'B', type: 'test.echoParam', parameters: bParameters },
					],
					{
						Manual: { main: [[{ node: 'A', type: 'main', index: 0 }]] },
						A: { main: [[{ node: 'B', type: 'main', index: 0 }]] },
					},
				),
			);

		it('resolves $json per item against the step inputs', async () => {
			const graph = graphWith('test.echoParam', { message: '={{ $json.a }}' });
			const result = await testStepExecutor(graph).execute(
				stepRequest(graph, 'n', items({ a: 1 }, { a: 2 })),
			);
			expect(result.outputs).toEqual([[{ json: { message: 1 } }, { json: { message: 2 } }]]);
		});

		it('resolves $(...) against a completed step output, convert to execute', async () => {
			const graph = expressionWorkflow({ message: "={{ $('A').first().json.message }}" });

			const aResult = await testStepExecutor(graph).execute(stepRequest(graph, 'a', items({})));
			const aOutputs = outputsOf(aResult);
			const bResult = await testStepExecutor(graph, { a: aOutputs }).execute(
				stepRequest(graph, 'b', aOutputs),
			);

			expect(bResult.outputs).toEqual([[{ json: { message: 'from-A' } }]]);
		});

		it('resolves $prevNode from the input provenance in the graph', async () => {
			const graph = expressionWorkflow({ message: '={{ $prevNode.name }}' });
			const result = await testStepExecutor(graph).execute(stepRequest(graph, 'b', items({})));
			expect(result.outputs).toEqual([[{ json: { message: 'A' } }]]);
		});

		describe('a slot fed by two edges', () => {
			// Manual fans out to A and B, which both feed N's only input.
			const convergingWorkflow = (nType: string, nParameters: IDataObject = {}) =>
				converter.convert(
					v1Workflow(
						[
							{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
							{ id: 'a', name: 'A', type: 'test.echoParam' },
							{ id: 'b', name: 'B', type: 'test.echoParam' },
							{ id: 'n', name: 'N', type: nType, parameters: nParameters },
						],
						{
							Manual: {
								main: [
									[
										{ node: 'A', type: 'main', index: 0 },
										{ node: 'B', type: 'main', index: 0 },
									],
								],
							},
							A: { main: [[{ node: 'N', type: 'main', index: 0 }]] },
							B: { main: [[{ node: 'N', type: 'main', index: 0 }]] },
						},
					),
				);
			// A's item links to the trigger's first item, B's to its second.
			const outputsByNodeId: Record<string, StepSlots> = {
				t: items({ seed: 1 }, { seed: 2 }),
				a: [[{ json: { message: 'from-A' }, pairedItem: { item: 0 } }]],
				b: [[{ json: { message: 'from-B' }, pairedItem: { item: 1 } }]],
			};
			const inputs: StepSlots = [
				[{ json: { message: 'from-A' } }, { json: { message: 'from-B' } }],
			];
			const inputSources: StepInputSources = [
				[
					{ nodeId: 'a', outputIndex: 0, iteration: 0, offset: 0, itemCount: 1 },
					{ nodeId: 'b', outputIndex: 0, iteration: 0, offset: 0, itemCount: 1 },
				],
			];

			it('resolves $(...).item through the edge that fed each item', async () => {
				const graph = convergingWorkflow('test.echoParam', {
					message: "={{ $('Manual').item.json.seed }}",
				});

				const result = await testStepExecutor(graph, outputsByNodeId).execute(
					stepRequest(graph, 'n', inputs, inputSources),
				);

				expect(result.outputs).toEqual([[{ json: { message: 1 } }, { json: { message: 2 } }]]);
			});

			it('resolves $(...).item through a later edge when the first edge is dead', async () => {
				const graph = convergingWorkflow('test.echoParam', {
					message: "={{ $('Manual').item.json.seed }}",
				});
				const { a: _deadEdge, ...onlyB } = outputsByNodeId;

				const result = await testStepExecutor(graph, onlyB).execute(
					stepRequest(graph, 'n', [[{ json: { message: 'from-B' } }]], [[inputSources[0][1]]]),
				);

				expect(result.outputs).toEqual([[{ json: { message: 2 } }]]);
			});

			describe('$prevNode', () => {
				// B's connections come first, but A comes first in node order.
				const edgesListedBFirst = converter.convert(
					v1Workflow(
						[
							{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
							{ id: 'a', name: 'A', type: 'test.echoParam' },
							{ id: 'b', name: 'B', type: 'test.echoParam' },
							{
								id: 'n',
								name: 'N',
								type: 'test.echoParam',
								parameters: { message: '={{ $prevNode.name }}' },
							},
						],
						{
							Manual: {
								main: [
									[
										{ node: 'B', type: 'main', index: 0 },
										{ node: 'A', type: 'main', index: 0 },
									],
								],
							},
							B: { main: [[{ node: 'N', type: 'main', index: 0 }]] },
							A: { main: [[{ node: 'N', type: 'main', index: 0 }]] },
						},
					),
				);

				it('names the first source in node order, not in edge order', async () => {
					const result = await testStepExecutor(edgesListedBFirst, outputsByNodeId).execute(
						stepRequest(edgesListedBFirst, 'n', inputs, inputSources),
					);

					expect(result.outputs).toEqual([
						[{ json: { message: 'A' } }, { json: { message: 'A' } }],
					]);
				});

				it('names the first live source when the first edge is dead', async () => {
					const { a: _deadEdge, ...onlyB } = outputsByNodeId;

					const result = await testStepExecutor(edgesListedBFirst, onlyB).execute(
						stepRequest(
							edgesListedBFirst,
							'n',
							[[{ json: { message: 'from-B' } }]],
							[[inputSources[0][1]]],
						),
					);

					expect(result.outputs).toEqual([[{ json: { message: 'B' } }]]);
				});
			});

			it('links output items from every edge to their own source', async () => {
				const graph = convergingWorkflow('test.linksToInput');

				const result = await testStepExecutor(graph, outputsByNodeId).execute(
					stepRequest(graph, 'n', inputs, inputSources),
				);

				expect(result.outputs).toEqual([
					[
						{
							json: { message: 'from-A' },
							pairedItem: {
								item: 0,
								sourceOverwrite: { previousNode: 'A', previousNodeOutput: 0, previousNodeRun: 0 },
							},
						},
						{
							json: { message: 'from-B' },
							pairedItem: {
								item: 0,
								sourceOverwrite: { previousNode: 'B', previousNodeOutput: 0, previousNodeRun: 0 },
							},
						},
					],
				]);
			});
		});

		it('rejects a reference to an unexecuted node', async () => {
			const graph = expressionWorkflow({ message: "={{ $('A').first().json.message }}" });
			const execution = testStepExecutor(graph).execute(stepRequest(graph, 'b', items({})));
			await expect(execution).rejects.toThrow("Node 'A' hasn't been executed");
		});

		it('rejects a reference to a node absent from the graph', async () => {
			const graph = graphWith('test.echoParam', { message: "={{ $('Ghost').first().json.x }}" });
			const execution = testStepExecutor(graph).execute(stepRequest(graph, 'n', items({})));
			await expect(execution).rejects.toThrow(ExpressionError);
		});

		it('resolves a sibling reference even when its node type is not installed', async () => {
			const graph = converter.convert(
				v1Workflow(
					[
						{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
						{ id: 'a', name: 'A', type: 'community.notInstalled' },
						{
							id: 'b',
							name: 'B',
							type: 'test.echoParam',
							parameters: { message: "={{ $('A').first().json.tag }}" },
						},
					],
					{
						Manual: { main: [[{ node: 'A', type: 'main', index: 0 }]] },
						A: { main: [[{ node: 'B', type: 'main', index: 0 }]] },
					},
				),
			);

			const result = await testStepExecutor(graph, { a: items({ tag: 'ran-before' }) }).execute(
				stepRequest(graph, 'b', items({})),
			);
			expect(result.outputs).toEqual([[{ json: { message: 'ran-before' } }]]);
		});
	});

	describe('a node that puts the execution to wait', () => {
		const input = items({ keep: 'me' });

		// The flag defaults to true, as it does in core. The deadline emits the
		// node's input, which is what v1 passes through on a timed resume.
		it.each([
			['omitted', { resumeBinding: 'execution' }],
			['true', { resumeBinding: 'execution' }],
			['false', {}],
		])(
			'declares a deadline wait with acceptsResumeRequest %s',
			async (acceptsResumeRequest, binding) => {
				const graph = graphWith('test.waitsUntil', {
					waitTill: '2026-10-01T12:00:00.000Z',
					acceptsResumeRequest,
				});
				const result = await testStepExecutor(graph).execute(stepRequest(graph, 'n', input));
				expect(result).toEqual({
					wait: {
						resumeAt: '2026-10-01T12:00:00.000Z',
						outputsAtDeadline: linked(input),
						...binding,
					},
				});
			},
		);

		it('fails the step when the node asks to wait until a value that is not a date', async () => {
			const graph = graphWith('test.waitsUntil', { waitTill: 'not a date' });
			const execution = testStepExecutor(graph).execute(stepRequest(graph, 'n', input));
			await expect(execution).rejects.toThrow(InvalidWaitDateError);
			await expect(execution).rejects.toThrow(
				'Node "Subject" asked to wait until a date that is not valid',
			);
		});

		// The v1 hook sets the status in the host's `ActiveExecutions`. A data-plane
		// run is not registered there, so the call throws.
		it('does not call the host execution status hook', async () => {
			const graph = graphWith('test.waitsUntil', { waitTill: '2026-10-01T12:00:00.000Z' });
			const setExecutionStatus = vi.fn();
			const executor = new V1StepExecutor({
				resolveSubWorkflow: noSubWorkflows,
				nodeTypes: testNodeTypes,
				additionalDataFactory: async (context) => ({
					...(await testAdditionalDataFactory(context)),
					setExecutionStatus,
				}),
				loadStepData: async () => await Promise.resolve({ graph, outputsByNode: {} }),
			});

			const result = await executor.execute(stepRequest(graph, 'n', input));

			expect(result.wait).toBeDefined();
			expect(setExecutionStatus).not.toHaveBeenCalled();
		});

		// Core sleeps in the process for a deadline-only wait under 65 s. A sleep
		// returns no declaration, so `result.wait` proves that the step suspended.
		it('suspends a short time wait of the Wait node instead of sleeping', async () => {
			const graph = graphWith('n8n-nodes-base.wait', {
				resume: 'timeInterval',
				amount: 2,
				unit: 'seconds',
			});
			const before = Date.now();
			const result = await testStepExecutor(graph).execute(stepRequest(graph, 'n', input));
			const after = Date.now();

			expect(result.wait).toMatchObject({ outputsAtDeadline: input });
			expect(result.wait).not.toHaveProperty('resumeBinding');
			const resumeAt = Date.parse(result.wait!.resumeAt!);
			expect(resumeAt).toBeGreaterThanOrEqual(before + 2000);
			expect(resumeAt).toBeLessThanOrEqual(after + 2000);
		});

		it('declares a wait with no deadline', async () => {
			const graph = graphWith('test.waitsUntil', { waitTill: WAIT_INDEFINITELY.toISOString() });
			const result = await testStepExecutor(graph).execute(stepRequest(graph, 'n', input));
			expect(result).toEqual({ wait: { resumeBinding: 'execution' } });
		});

		it('fails the step when a wait with no deadline refuses resume requests', async () => {
			const graph = graphWith('test.waitsUntil', {
				waitTill: WAIT_INDEFINITELY.toISOString(),
				acceptsResumeRequest: 'false',
			});
			const execution = testStepExecutor(graph).execute(stepRequest(graph, 'n', input));
			await expect(execution).rejects.toThrow(
				'Node "Subject" waits with no time limit and does not accept a resume request, so nothing can end the wait',
			);
			await expect(execution).rejects.toBeInstanceOf(UserError);
		});

		it('runs a send-and-wait step', async () => {
			const graph = graphWith('test.echoParam', { operation: 'sendAndWait' });
			const echo = testNodeTypes.getByNameAndVersion('test.echoParam');
			const execute = vi.spyOn(echo, 'execute');

			await testStepExecutor(graph).execute(stepRequest(graph, 'n', input));

			expect(execute).toHaveBeenCalledOnce();
		});

		it('fails a Chat node step before the node sends its message', async () => {
			const graph = graphWith(CHAT_NODE_TYPE, { operation: 'send' });
			const echo = testNodeTypes.getByNameAndVersion('test.echoParam');
			const execute = vi.spyOn(echo, 'execute');
			const executor = new V1StepExecutor({
				resolveSubWorkflow: noSubWorkflows,
				nodeTypes: { ...testNodeTypes, getByNameAndVersion: () => echo },
				additionalDataFactory: testAdditionalDataFactory,
				loadStepData: async () => await Promise.resolve({ graph, outputsByNode: {} }),
			});

			const execution = executor.execute(stepRequest(graph, 'n', input));

			await expect(execution).rejects.toThrow(
				'Node "Subject" sends a message and waits, and engine v2 cannot end that wait yet.',
			);
			expect(execute).not.toHaveBeenCalled();
		});

		it('fails the step for the WAIT_FOR_SUB_EXECUTION sentinel', async () => {
			const graph = graphWith('test.waitsUntil', {
				waitTill: WAIT_FOR_SUB_EXECUTION.toISOString(),
			});
			const execution = testStepExecutor(graph).execute(stepRequest(graph, 'n', input));
			await expect(execution).rejects.toThrow(
				'Node "Subject" waits for a sub-workflow that is itself waiting, and engine v2 cannot end that wait yet.',
			);
		});
	});

	describe('a node that asks for a reply', () => {
		const input = items({});

		// A step id that differs from the node id, so a URL that names the step shows it.
		const replyStep = (graph: WorkflowGraph, nodeId = 'n') => {
			const request = stepRequest(graph, nodeId, input);
			return { ...request, context: { ...request.context, stepId: 'step-1' } };
		};

		const replyExecutor = (
			graph: WorkflowGraph,
			minters: Pick<V1StepExecutorDeps, 'stepBoundResumeToken' | 'approvalCallback'>,
		) =>
			new V1StepExecutor({
				nodeTypes: testNodeTypes,
				additionalDataFactory: testAdditionalDataFactory,
				loadStepData: async () => await Promise.resolve({ graph, outputsByNode: {} }),
				resolveSubWorkflow: noSubWorkflows,
				...minters,
			});

		it('builds a reply link that names the step and carries the token the host mints', async () => {
			const graph = graphWith('test.asksForReply', { reply: 'link' });
			const stepBoundResumeToken = vi.fn(() => 'minted');

			const result = await replyExecutor(graph, { stepBoundResumeToken }).execute(replyStep(graph));

			expect(stepBoundResumeToken).toHaveBeenCalledExactlyOnceWith({
				stepId: 'step-1',
				binding: '/webhook-waiting/step-1/n?approved=true',
			});
			expect(result.outputs).toEqual([
				[
					{
						json: {
							reference:
								'http://localhost:5678/webhook-waiting/step-1/n?approved=true&signature=minted',
						},
					},
				],
			]);
		});

		// The engine compares the binding with the path and query of the request literally.
		it('binds the token to the path and query of the URL it returns', async () => {
			const graph = converter.convert(
				v1Workflow(
					[
						{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
						{
							id: 'a b/c',
							name: 'Subject',
							type: 'test.asksForReply',
							parameters: { reply: 'encodedLink' },
						},
					],
					manualTriggerTo('Subject'),
				),
			);
			const stepBoundResumeToken = vi.fn(() => 'minted');

			const result = await replyExecutor(graph, { stepBoundResumeToken }).execute(
				replyStep(graph, 'a b/c'),
			);

			const [[item]] = outputsOf(result) as unknown as Array<
				Array<{ json: { reference: string } }>
			>;
			const url = new URL(item.json.reference);
			expect(url.pathname).toBe('/webhook-waiting/step-1/a%20b%2Fc');
			expect(url.searchParams.get('note')).toBe('a b&c');
			expect(url.searchParams.getAll('signature')).toEqual(['minted']);
			expect(stepBoundResumeToken).toHaveBeenCalledExactlyOnceWith({
				stepId: 'step-1',
				binding: prepareUrlForSigning(url),
			});
		});

		it('builds the button references with the callbacks the host mints for the step', async () => {
			const graph = graphWith('test.asksForReply', { reply: 'button' });
			const approvalCallback = vi.fn(({ decision }: { decision: string }) => `minted-${decision}`);

			const result = await replyExecutor(graph, { approvalCallback }).execute(replyStep(graph));

			expect(approvalCallback.mock.calls).toEqual([
				[{ stepId: 'step-1', decision: 'a' }],
				[{ stepId: 'step-1', decision: 'd' }],
			]);
			expect(result.outputs).toEqual([[{ json: { reference: ['minted-a', 'minted-d'] } }]]);
		});

		it.each([
			['link', 'no deadline', WAIT_INDEFINITELY.toISOString()],
			['link', 'a deadline', '2026-10-01T12:00:00.000Z'],
			['bareLink', 'no deadline', WAIT_INDEFINITELY.toISOString()],
			['button', 'no deadline', WAIT_INDEFINITELY.toISOString()],
			['button', 'a deadline', '2026-10-01T12:00:00.000Z'],
		])('declares a step-bound wait after it builds a %s, with %s', async (reply, _, waitTill) => {
			const graph = graphWith('test.asksForReply', { reply, waitTill });
			const executor = replyExecutor(graph, {
				stepBoundResumeToken: () => 'minted',
				approvalCallback: () => 'minted',
			});

			const result = await executor.execute(replyStep(graph));

			expect(result.wait).toMatchObject({ resumeBinding: 'step' });
		});

		it.each(['link', 'button'])(
			'fails the step when the host mints nothing for a %s',
			async (reply) => {
				const graph = graphWith('test.asksForReply', { reply });

				const execution = replyExecutor(graph, {}).execute(replyStep(graph));

				await expect(execution).rejects.toThrow(
					'Node "Subject" needs a signed resume URL or approval callback, but engine v2 has no resume secret to sign it',
				);
				await expect(execution).rejects.toBeInstanceOf(UserError);
			},
		);
	});

	it('honors onError=continueRegularOutput as passthrough', async () => {
		const workflow = v1Workflow(
			[
				{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
				{ id: 'n', name: 'Fails', type: 'test.alwaysFails' },
			],
			manualTriggerTo('Fails'),
		);
		(workflow.nodes[1] as { onError?: string }).onError = 'continueRegularOutput';
		const graph = converter.convert(workflow);

		const result = await testStepExecutor(graph).execute(
			stepRequest(graph, 'n', items({ keep: 'me' })),
		);
		expect(result.outputs).toEqual([[{ json: { keep: 'me' }, pairedItem: { item: 0 } }]]);
	});
});

describe('sub-workflows', () => {
	const subWorkflowGraph: WorkflowGraph = {
		nodes: [
			{ id: 'ct', name: 'When Executed by Another Workflow', type: 'trigger' },
			{ id: 'x', name: 'X', type: 'v1-node' },
		],
		edges: [{ from: 'ct', to: 'x', outputIndex: 0, inputIndex: 0 }],
	};
	const resolved = {
		workflowId: 'sub-workflow',
		graph: subWorkflowGraph,
		workflow: { id: 'sub-workflow', name: 'Sub-workflow' },
		triggerOutputs: [[{ json: { a: 1 } }]],
		resolveErrorWorkflowOnFailure: true,
	};
	const input = items({ a: 1 }, { a: 2 });
	const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

	/**
	 * Runs `fixture` as the Execute Sub-workflow node: the graph names the real
	 * node type, which is the one the shim serves, and the type lookup answers
	 * with the fixture's behaviour.
	 */
	function executorWith(
		fixture: string,
		{
			parameters = {},
			resolveSubWorkflow = vi.fn().mockResolvedValue(resolved),
		}: { parameters?: Record<string, unknown>; resolveSubWorkflow?: SubWorkflowResolver } = {},
	) {
		const graph = graphWith(EXECUTE_WORKFLOW_TYPE, parameters);
		const executor = new V1StepExecutor({
			nodeTypes: {
				...testNodeTypes,
				getByNameAndVersion: (type, version) =>
					testNodeTypes.getByNameAndVersion(
						type === EXECUTE_WORKFLOW_TYPE ? fixture : type,
						version,
					),
			},
			additionalDataFactory: testAdditionalDataFactory,
			loadStepData: async () => await Promise.resolve({ graph, outputsByNode: {} }),
			resolveSubWorkflow,
		});
		return { graph, executor, resolveSubWorkflow };
	}

	it('turns an awaited executeWorkflow call into a sub-execution, resolved through the host', async () => {
		const { graph, executor, resolveSubWorkflow } = executorWith('test.runsSubWorkflow');

		const result = await executor.execute(stepRequest(graph, 'n', input));

		expect(result.subExecution).toMatchObject(resolved);
		expect(result.subExecution?.executionId).toMatch(UUID_V7);
		expect(resolveSubWorkflow).toHaveBeenCalledExactlyOnceWith({
			workflowId: 'sub-workflow',
			// The same id the sub-execution then runs under.
			executionId: result.subExecution?.executionId,
			parent: {
				executionId: 'exec-1',
				workflowId: 'wf-1',
				mode: 'manual',
				node: { id: 'n', name: 'Subject', type: EXECUTE_WORKFLOW_TYPE, typeVersion: 1 },
			},
			context: { userId: undefined, projectId: undefined },
			items: [
				{ json: { a: 1 }, pairedItem: { item: 0 } },
				{ json: { a: 2 }, pairedItem: { item: 1 } },
			],
		});
	});

	it.each([true, false])(
		'passes resolveErrorWorkflowOnFailure %s from the host into the declaration',
		async (resolveErrorWorkflowOnFailure) => {
			const { graph, executor } = executorWith('test.runsSubWorkflow', {
				resolveSubWorkflow: vi
					.fn()
					.mockResolvedValue({ ...resolved, resolveErrorWorkflowOnFailure }),
			});

			const result = await executor.execute(stepRequest(graph, 'n', input));

			// Read through the engine's declaration type, so a renamed field fails to compile.
			expect(result.subExecution?.resolveErrorWorkflowOnFailure).toBe(
				resolveErrorWorkflowOnFailure,
			);
		},
	);

	it('starts a fire-and-forget call as a detached sub-execution and keeps the node outputs', async () => {
		const { graph, executor } = executorWith('test.firesSubWorkflow');

		const result = await executor.execute(stepRequest(graph, 'n', input));

		expect(result.subExecution).toMatchObject({ ...resolved, awaited: false });
		expect(result.outputs).toBeUndefined();
		// The node reports the sub-execution id, as it does on v1, with no data.
		expect(result.subExecution?.awaited === false && result.subExecution.outputs).toEqual([
			[{ json: { subExecutionId: result.subExecution?.executionId, data: [null] } }],
		]);
	});

	it('answers executeWorkflow from the sub-execution result on a sub-execution resume, asking the host for nothing', async () => {
		const { graph, executor, resolveSubWorkflow } = executorWith('test.echoesSubWorkflow');
		const resume = {
			kind: 'subExecution' as const,
			executionId: 'sub-1',
			status: 'completed' as const,
			result: [
				{ nodeId: 'x', iteration: 0, outputs: [[{ json: { from: 'x' } }]] },
				{
					nodeId: 'y',
					iteration: 0,
					outputs: [[{ json: { from: 'y' } }], [{ json: { second: true } }]],
				},
			],
		};

		const result = await executor.execute({ ...stepRequest(graph, 'n', input), resume });

		// Terminal outputs concatenate per slot, in the order the sub-execution reported them.
		expect(result.outputs).toEqual([
			[{ json: { from: 'x' } }, { json: { from: 'y' } }],
			[{ json: { second: true } }],
		]);
		expect(resolveSubWorkflow).not.toHaveBeenCalled();
	});

	it('keeps only the last pass of each terminal node when the caller asks for the last run only', async () => {
		const { graph, executor } = executorWith('test.echoesSubWorkflow', {
			parameters: { returnLastRunOnly: true },
		});
		const resume = {
			kind: 'subExecution' as const,
			executionId: 'sub-1',
			status: 'completed' as const,
			result: [
				{ nodeId: 'x', iteration: 0, outputs: [[{ json: { pass: 0 } }]] },
				{ nodeId: 'x', iteration: 1, outputs: [[{ json: { pass: 1 } }]] },
			],
		};

		const result = await executor.execute({ ...stepRequest(graph, 'n', input), resume });

		expect(result.outputs).toEqual([[{ json: { pass: 1 } }]]);
	});

	it('fails the node with the sub-execution error on a failed sub-execution resume', async () => {
		const { graph, executor } = executorWith('test.echoesSubWorkflow');
		const resume = {
			kind: 'subExecution' as const,
			executionId: 'sub-1',
			status: 'failed' as const,
			error: { name: 'TypeError', message: 'sub-execution boom' },
		};

		const execution = executor.execute({ ...stepRequest(graph, 'n', input), resume });

		await expect(execution).rejects.toThrow('sub-execution boom');
	});

	it('refuses an inline sub-workflow and asks the host for nothing', async () => {
		const { graph, executor, resolveSubWorkflow } = executorWith('test.runsInlineSubWorkflow');

		await expect(executor.execute(stepRequest(graph, 'n', input))).rejects.toThrow(
			'Engine v2 runs sub-workflows from the database only',
		);
		expect(resolveSubWorkflow).not.toHaveBeenCalled();
	});

	it('refuses a second call in one run, so "once for each item" fails before any sub-execution starts', async () => {
		const { graph, executor, resolveSubWorkflow } = executorWith('test.runsSubWorkflowPerItem');

		await expect(executor.execute(stepRequest(graph, 'n', input))).rejects.toThrow(
			'Engine v2 runs one sub-workflow for each run of a node',
		);
		expect(resolveSubWorkflow).toHaveBeenCalledTimes(1);
	});

	it('refuses the call from any node but the Execute Sub-workflow node, asking the host for nothing', async () => {
		const graph = graphWith('test.runsSubWorkflow');
		const resolveSubWorkflow = vi.fn().mockResolvedValue(resolved);
		const executor = new V1StepExecutor({
			nodeTypes: testNodeTypes,
			additionalDataFactory: testAdditionalDataFactory,
			loadStepData: async () => await Promise.resolve({ graph, outputsByNode: {} }),
			resolveSubWorkflow,
		});

		await expect(executor.execute(stepRequest(graph, 'n', input))).rejects.toThrow(
			'from the Execute Sub-workflow node only',
		);
		expect(resolveSubWorkflow).not.toHaveBeenCalled();
	});

	it('starts no sub-execution for a run the node failed, even with continueOnFail', async () => {
		const { graph, executor, resolveSubWorkflow } = executorWith('test.callsSubWorkflowThenFails');
		const subject = graph.nodes.find((node) => node.id === 'n');
		expect(subject).toBeDefined();
		(subject!.config as { continueOnFail?: boolean }).continueOnFail = true;

		const result = await executor.execute(stepRequest(graph, 'n', input));

		// The node's own outcome stands: its input passes through, and no sub-execution is owed.
		expect(result.subExecution).toBeUndefined();
		expect(result.outputs).toEqual(linked(input));
		expect(resolveSubWorkflow).toHaveBeenCalledTimes(1);
	});
});

describe('the v1 execution mode a node sees', () => {
	const graph = graphWith('test.echoParam');

	/** Runs `Subject` and reports the mode its context exposed. */
	const modeSeenBy = async (hostMode: string): Promise<string> => {
		let seen = '';
		const reportsMode = {
			description: testNodeTypes.getByName('test.echoParam').description,
			async execute(this: { getMode: () => string }) {
				seen = this.getMode();
				return await Promise.resolve([]);
			},
		} as unknown as INodeType;

		const executor = new V1StepExecutor({
			resolveSubWorkflow: noSubWorkflows,
			nodeTypes: { ...testNodeTypes, getByNameAndVersion: () => reportsMode },
			additionalDataFactory: async (): Promise<IWorkflowExecuteAdditionalData> =>
				await testAdditionalDataFactory({
					executionId: 'exec-1',
					workflowId: 'wf-1',
					mode: 'manual',
				}),
			loadStepData: async () => await Promise.resolve({ graph, outputsByNode: {} }),
		});

		const request = stepRequest(graph, 'n', items({ a: 1 }));
		await executor.execute({
			...request,
			context: { ...request.context, callerContext: { hostMode } },
		});

		return seen;
	};

	// The coarse engine mode would report a production run as 'trigger', and
	// `isStreaming()` accepts only a few v1 modes, so a webhook run could not stream.
	it.each(['webhook', 'trigger', 'manual'])('is the host mode %s', async (hostMode) => {
		await expect(modeSeenBy(hostMode)).resolves.toBe(hostMode);
	});
});

describe('approval callback layout', () => {
	it('is parsed by core as the engine mints it', () => {
		// The two packages cannot import each other, so each holds the layout.
		const stepId = '01926a4e-7f5c-7000-8000-000000000001';

		const parsed = parseHitlCallbackReference(mintApprovalCallback('secret', stepId, 'd'));

		expect(parsed).toMatchObject({ kind: 'step', stepId, decision: 'd' });
	});
});

describe('sub-nodes', () => {
	afterEach(() => {
		SuppliesMessage.onSupply = undefined;
		SuppliesMessage.onRecordInput = undefined;
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	const credentials = { testApi: { id: 'cred-1', name: 'Test account' } };

	const subNodeWorkflow = ({
		rootParameters = {},
		modelType = 'test.suppliesMessage',
		innerType = 'test.suppliesMessage',
		withModel = true,
	}: {
		rootParameters?: IDataObject;
		modelType?: string;
		innerType?: string;
		withModel?: boolean;
	} = {}) =>
		converter.convert(
			v1Workflow(
				[
					{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
					{ id: 'root', name: 'Root', type: 'test.readsSubNode', parameters: rootParameters },
					...(withModel
						? [
								{
									id: 'model',
									name: 'Model',
									type: modelType,
									parameters: { message: "={{ $json.x }} {{ $('Manual').item.json.y }}" },
									credentials,
								},
								{
									id: 'inner',
									name: 'Inner',
									type: innerType,
									parameters: { message: 'from-inner' },
								},
							]
						: []),
				],
				{
					...manualTriggerTo('Root'),
					...(withModel
						? {
								Model: {
									ai_languageModel: [[{ node: 'Root', type: 'ai_languageModel', index: 0 }]],
								},
								Inner: {
									ai_languageModel: [[{ node: 'Model', type: 'ai_languageModel', index: 0 }]],
								},
							}
						: {}),
				},
			),
		);

	const runStep = async (
		graph: WorkflowGraph,
		{
			nodeId = 'root',
			credentialsHelper,
			manualOutputs = items({ x: 'from-json', y: 'from-manual' }),
			appendToJournal = async () => {},
		}: {
			nodeId?: string;
			credentialsHelper?: Partial<IWorkflowExecuteAdditionalData['credentialsHelper']>;
			manualOutputs?: ReturnType<typeof items>;
			appendToJournal?: StepJournalAppender;
		} = {},
	) => {
		const executor = new V1StepExecutor({
			resolveSubWorkflow: noSubWorkflows,
			nodeTypes: testNodeTypes,
			additionalDataFactory: async (context) => ({
				...(await testAdditionalDataFactory(context)),
				credentialsHelper: credentialsHelper as IWorkflowExecuteAdditionalData['credentialsHelper'],
			}),
			loadStepData: async () =>
				await Promise.resolve({
					graph,
					outputsByNode: { t: { 0: manualOutputs } },
				}),
		});
		return await executor.execute({
			...stepRequest(graph, nodeId, manualOutputs),
			appendToJournal,
		});
	};

	const getDecrypted = () => vi.fn(async () => await Promise.resolve({ apiKey: 'decrypted' }));
	const credentialsHelper = (decrypt = getDecrypted()) => ({
		getDecrypted: decrypt,
		isCredentialUsableByNode: () => true,
	});

	it('gives the root node what its sub-node supplies, and what that sub-node reads from its own sub-node', async () => {
		const result = await runStep(subNodeWorkflow(), { credentialsHelper: credentialsHelper() });

		expect(result.outputs).toEqual([
			[
				{
					json: {
						response: {
							message: 'from-json from-manual',
							credential: { apiKey: 'decrypted' },
							nested: { message: 'from-inner' },
						},
					},
				},
			],
		]);
	});

	it('resolves a sub-node parameter for each item from $json and from an earlier node with $(...).item', async () => {
		const result = await runStep(subNodeWorkflow(), {
			credentialsHelper: credentialsHelper(),
			manualOutputs: items({ x: 'json-0', y: 'manual-0' }, { x: 'json-1', y: 'manual-1' }),
		});

		expect(result.outputs).toEqual([
			[
				{ json: { response: expect.objectContaining({ message: 'json-0 manual-0' }) } },
				{ json: { response: expect.objectContaining({ message: 'json-1 manual-1' }) } },
			],
		]);
	});

	it('decrypts the credential of a sub-node from its tree config, with the sub-node as the consuming node', async () => {
		const decrypt = getDecrypted();

		const result = await runStep(subNodeWorkflow(), {
			credentialsHelper: credentialsHelper(decrypt),
		});

		expect(decrypt).toHaveBeenCalledExactlyOnceWith(
			expect.anything(),
			credentials.testApi,
			'testApi',
			expect.anything(),
			expect.anything(),
			false,
			expect.objectContaining({ node: expect.objectContaining({ id: 'model', name: 'Model' }) }),
			undefined,
		);
		expect(result.outputs).toEqual([
			[{ json: { response: expect.objectContaining({ credential: { apiKey: 'decrypted' } }) } }],
		]);
	});

	it("fails with v1's error when the root node asks for a sub-node type it has no input for", async () => {
		const graph = subNodeWorkflow({ rootParameters: { connectionType: 'ai_memory' } });

		const execution = runStep(graph);

		await expect(execution).rejects.toThrow(UserError);
		await expect(execution).rejects.toThrow('Node does not have input of type');
	});

	it("fails with v1's error when a required sub-node input has no sub-node", async () => {
		const execution = runStep(subNodeWorkflow({ withModel: false }));

		// n8n-core loads the CommonJS build of n8n-workflow and this test the ESM build, so `instanceof` cannot match.
		await expect(execution).rejects.toMatchObject({
			name: 'NodeOperationError',
			message: 'A Model sub-node must be connected and enabled',
		});
	});

	it.each([
		['a sub-node', { modelType: 'test.missingModel' }, 'test.missingModel'],
		['a nested sub-node', { innerType: 'test.missingInner' }, 'test.missingInner'],
	])(
		'fails with UnrecognizedNodeTypeError naming the type of %s when it is not installed',
		async (_label, options, missingType) => {
			const execution = runStep(subNodeWorkflow(options));

			await expect(execution).rejects.toThrow(UnrecognizedNodeTypeError);
			await expect(execution).rejects.toThrow(missingType);
		},
	);

	it('calls the close function that a sub-node returns once', async () => {
		const close = vi.fn(async () => {});
		SuppliesMessage.onSupply = (node) => (node.name === 'Model' ? close : undefined);

		await runStep(subNodeWorkflow(), { credentialsHelper: credentialsHelper() });

		expect(close).toHaveBeenCalledOnce();
	});

	it("fails the step with v1's sub-node error when a sub-node throws", async () => {
		SuppliesMessage.onSupply = () => {
			throw new Error('model down');
		};

		const execution = runStep(subNodeWorkflow());

		await expect(execution).rejects.toMatchObject({
			name: 'NodeOperationError',
			message: 'Error in sub-node Model',
			description: 'model down',
		});
	});

	describe('a tool with a model of its own', () => {
		const toolWorkflow = (rootParameters: IDataObject = {}) =>
			converter.convert(
				v1Workflow(
					[
						{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
						{ id: 'root', name: 'Root', type: 'test.readsSubNode', parameters: rootParameters },
						{ id: 'tool', name: 'Tool', type: 'test.readsSubNode' },
						{
							id: 'toolModel',
							name: 'ToolModel',
							type: 'test.suppliesMessage',
							parameters: { message: 'from-tool-model' },
						},
						{
							id: 'rootModel',
							name: 'RootModel',
							type: 'test.suppliesMessage',
							parameters: { message: 'from-root-model' },
						},
					],
					{
						...manualTriggerTo('Root'),
						Tool: { ai_tool: [[{ node: 'Root', type: 'ai_tool', index: 0 }]] },
						ToolModel: {
							ai_languageModel: [[{ node: 'Tool', type: 'ai_languageModel', index: 0 }]],
						},
						RootModel: {
							ai_languageModel: [[{ node: 'Root', type: 'ai_languageModel', index: 0 }]],
						},
					},
				),
			);

		it('gives the tool step what its own model supplies', async () => {
			const result = await runStep(toolWorkflow(), { nodeId: 'tool' });

			expect(result.outputs).toEqual([[{ json: { response: { message: 'from-tool-model' } } }]]);
		});

		it('gives the root step what the tool supplies from its own model', async () => {
			const result = await runStep(toolWorkflow({ connectionType: 'ai_tool' }));

			expect(result.outputs).toEqual([[{ json: { response: [{ message: 'from-tool-model' }] } }]]);
		});
	});

	describe('journal', () => {
		type RecordingSubNode = {
			name: string;
			parent: string;
			connectionType: NodeConnectionType;
			recordRun?: 'success' | 'error' | 'running' | '';
		};

		const recordingWorkflow = (
			rootConnectionType: string,
			subNodes: RecordingSubNode[],
			rootParameters: IDataObject = {},
		) =>
			converter.convert(
				v1Workflow(
					[
						{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
						{
							id: 'root',
							name: 'Root',
							type: 'test.readsSubNode',
							parameters: { connectionType: rootConnectionType, ...rootParameters },
						},
						...subNodes.map(({ name, connectionType, recordRun = 'success' }) => ({
							id: name,
							name,
							type: 'test.suppliesMessage',
							parameters: { message: name, connectionType, recordRun },
						})),
					],
					{
						...manualTriggerTo('Root'),
						...Object.fromEntries(
							subNodes.map(({ name, parent, connectionType }) => [
								name,
								{ [connectionType]: [[{ node: parent, type: connectionType, index: 0 }]] },
							]),
						),
					},
				),
			);

		const modelUnderRoot: RecordingSubNode = {
			name: 'Model',
			parent: 'Root',
			connectionType: 'ai_languageModel',
		};

		const entry = (node: string, parentNode = 'Root', connectionType = 'ai_languageModel') => ({
			type: 'sub-node-run',
			node,
			parentNode,
			connectionType,
			startTime: expect.any(Number),
			executionTime: expect.any(Number),
		});

		const succeeded = (node: string, parentNode?: string, connectionType?: string) => ({
			...entry(node, parentNode, connectionType),
			status: 'success',
			output: [[{ json: { message: node, sentAt: '1970-01-01T00:00:00.000Z' } }]],
		});

		const twoItems = items({ x: 'a', y: 'a' }, { x: 'b', y: 'b' });

		it('appends one entry per model and memory call in call order in one append, with the output in its JSON form and without the input', async () => {
			const appendToJournal = vi.fn(async () => {});
			const graph = recordingWorkflow('ai_languageModel', [
				modelUnderRoot,
				{ name: 'Memory', parent: 'Model', connectionType: 'ai_memory' },
			]);

			await runStep(graph, { manualOutputs: twoItems, appendToJournal });

			expect(appendToJournal).toHaveBeenCalledExactlyOnceWith([
				succeeded('Memory', 'Model', 'ai_memory'),
				succeeded('Model'),
				succeeded('Memory', 'Model', 'ai_memory'),
				succeeded('Model'),
			]);
		});

		it('appends the start time and the execution time that v1 recorded for a call', async () => {
			vi.useFakeTimers({ toFake: ['Date'], now: 1_000 });
			SuppliesMessage.onRecordInput = () => vi.setSystemTime(1_250);
			const appendToJournal = vi.fn(async () => {});

			await runStep(recordingWorkflow('ai_languageModel', [modelUnderRoot]), { appendToJournal });

			expect(appendToJournal).toHaveBeenCalledExactlyOnceWith([
				{ ...succeeded('Model'), startTime: 1_000, executionTime: 250 },
			]);
		});

		it.each([
			['no sub-node recorded a call', ''],
			['the only call recorded its input and no outcome', 'running'],
		] as const)('does not append to the journal when %s', async (_label, recordRun) => {
			const appendToJournal = vi.fn(async () => {});
			const graph = recordingWorkflow('ai_languageModel', [{ ...modelUnderRoot, recordRun }]);

			await runStep(graph, { appendToJournal });

			expect(appendToJournal).not.toHaveBeenCalled();
		});

		it.each(['ai_tool', 'ai_outputParser'] as const)(
			'appends no entry for the call of an %s sub-node and one for the call of the model under it',
			async (connectionType) => {
				const appendToJournal = vi.fn(async () => {});
				const graph = recordingWorkflow(connectionType, [
					{ name: 'Outer', parent: 'Root', connectionType },
					{ name: 'InnerModel', parent: 'Outer', connectionType: 'ai_languageModel' },
				]);

				await runStep(graph, { appendToJournal });

				expect(appendToJournal).toHaveBeenCalledExactlyOnceWith([succeeded('InnerModel', 'Outer')]);
			},
		);

		it("writes status 'error' and no output for a call whose output is an error", async () => {
			const appendToJournal = vi.fn(async () => {});
			const graph = recordingWorkflow('ai_languageModel', [
				{ ...modelUnderRoot, recordRun: 'error' },
			]);

			await runStep(graph, { appendToJournal });

			expect(appendToJournal).toHaveBeenCalledExactlyOnceWith([
				{
					...entry('Model'),
					status: 'error',
					error: {
						name: 'NodeOperationError',
						message: 'model down',
						details: expect.objectContaining({ description: 'quota exceeded' }),
					},
				},
			]);
		});

		it.each([
			['resolves', async () => {}],
			['rejects', async () => await Promise.reject(new Error('journal down'))],
		])(
			"rejects with the node's error and appends the entries of the call before and of the failed call when a sub-node fails the node and the append %s",
			async (_label, append) => {
				let supplies = 0;
				SuppliesMessage.onSupply = () => {
					supplies++;
					if (supplies === 2) throw new Error('model down');
					return undefined;
				};
				const appendToJournal = vi.fn(append);
				const graph = recordingWorkflow('ai_languageModel', [modelUnderRoot]);

				const execution = runStep(graph, { manualOutputs: twoItems, appendToJournal });

				await expect(execution).rejects.toMatchObject({ message: 'Error in sub-node Model' });
				expect(appendToJournal).toHaveBeenCalledExactlyOnceWith([
					succeeded('Model'),
					{
						...entry('Model'),
						status: 'error',
						error: expect.objectContaining({ message: 'model down' }),
					},
				]);
			},
		);

		it('resolves with the step result, appends only once and logs a warning when the node succeeds and the append rejects', async () => {
			const warn = vi.spyOn(LoggerProxy, 'warn').mockImplementation(() => {});
			const journalError = new Error('journal down');
			const appendToJournal = vi.fn(async () => await Promise.reject(journalError));
			const graph = recordingWorkflow('ai_languageModel', [modelUnderRoot]);

			const result = await runStep(graph, { appendToJournal });

			expect(result.outputs).toEqual([[{ json: { response: { message: 'Model' } } }]]);
			expect(appendToJournal).toHaveBeenCalledOnce();
			expect(warn).toHaveBeenCalledExactlyOnceWith(
				'Failed to write the sub-node runs of a step to the journal',
				expect.objectContaining({ nodeName: 'Root', error: journalError }),
			);
		});

		it("rejects with InvalidWaitDateError and appends the sub-node's entry when the node asks to wait until a value that is not a date", async () => {
			const appendToJournal = vi.fn(async () => {});
			const graph = recordingWorkflow('ai_languageModel', [modelUnderRoot], {
				waitTill: 'not a date',
			});

			const execution = runStep(graph, { appendToJournal });

			await expect(execution).rejects.toThrow(InvalidWaitDateError);
			expect(appendToJournal).toHaveBeenCalledExactlyOnceWith([succeeded('Model')]);
		});
	});
});

describe('actions of a node with tools', () => {
	/** Serializes as a LangChain message does: its JSON form differs from its fields. */
	class Message {
		constructor(readonly text: string) {}

		toJSON() {
			return { kwargs: { text: this.text } };
		}
	}

	const toolCall = (id: string, nodeName: string, input: JsonObject, metadata: JsonObject) => ({
		actionType: 'ExecutionNodeAction' as const,
		nodeName,
		input,
		type: 'ai_tool' as const,
		id,
		metadata,
	});

	const taskData = (executionStatus: 'success' | 'error', json: JsonObject) => ({
		startTime: 0,
		executionTime: 0,
		executionIndex: 0,
		source: [],
		executionStatus,
		data: { ai_tool: [[{ json }]] },
	});

	const agentGraph = (agentType = 'test.returnsEngineRequest', toolType = 'test.alwaysFails') =>
		converter.convert(
			v1Workflow(
				[
					{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger' },
					{ id: 'agent', name: 'Agent', type: agentType },
					{ id: 'model', name: 'Model', type: 'test.suppliesMessage' },
					{ id: 'approval', name: 'Approval', type: 'test.readsSubNode' },
					{ id: 'tool', name: 'Tool', type: toolType },
				],
				{
					...manualTriggerTo('Agent'),
					Model: { ai_languageModel: [[{ node: 'Agent', type: 'ai_languageModel', index: 0 }]] },
					Approval: { ai_tool: [[{ node: 'Agent', type: 'ai_tool', index: 0 }]] },
					Tool: { ai_tool: [[{ node: 'Approval', type: 'ai_tool', index: 0 }]] },
				},
			),
		);

	const runAgent = async (continuation?: Continuation, agentType?: string) => {
		const graph = agentGraph(agentType);
		const inputs = items(
			{ x: 'item-0', shared: 'from-item' },
			{ x: 'item-1', shared: 'from-item' },
		);
		const request = stepRequest(graph, 'agent', inputs);
		request.continuation = continuation;
		return await testStepExecutor(graph, { t: inputs }).execute(request);
	};

	const completed = (metadata: JsonObject, json: JsonObject) => ({
		nodeId: 'tool',
		inputs: { kind: 'raw' as const, value: [] },
		metadata,
		outcome: { status: 'completed' as const, outputs: [[{ json }]] },
	});

	it('declares one action for each tool call, with the target id from the tree, the agent item merged with the arguments, and the request metadata as payload', async () => {
		ReturnsEngineRequest.result = {
			actions: [
				toolCall(
					'call-1',
					'Tool',
					{ query: 'a', shared: 'from-arguments' },
					{ itemIndex: 1, parentNodeName: 'Approval' },
				),
				toolCall('call-2', 'Approval', { query: 'b' }, {}),
			],
			metadata: { history: [new Message('hi')], dropped: undefined },
		};

		const result = await runAgent();

		expect(result).toStrictEqual({
			actions: {
				actions: [
					{
						nodeId: 'tool',
						inputs: {
							kind: 'raw',
							value: [
								[
									{
										json: {
											x: 'item-1',
											shared: 'from-arguments',
											query: 'a',
											toolCallId: 'call-1',
										},
									},
								],
							],
						},
						metadata: toolCall(
							'call-1',
							'Tool',
							{ query: 'a', shared: 'from-arguments' },
							{ itemIndex: 1, parentNodeName: 'Approval' },
						),
					},
					{
						nodeId: 'approval',
						inputs: {
							kind: 'raw',
							value: [
								[{ json: { x: 'item-0', shared: 'from-item', query: 'b', toolCallId: 'call-2' } }],
							],
						},
						metadata: toolCall('call-2', 'Approval', { query: 'b' }, {}),
					},
				],
				payload: { history: [{ kwargs: { text: 'hi' } }] },
			},
		});
		expect(ReturnsEngineRequest.received).toEqual([{ argument: undefined, onContext: undefined }]);
	});

	it.each([
		['a node that is not in its tree', 'Elsewhere'],
		['a sub-node that is not a tool', 'Model'],
	])('fails the step when a tool call names %s', async (_label, nodeName) => {
		ReturnsEngineRequest.result = { actions: [toolCall('call-1', nodeName, {}, {})], metadata: {} };

		const error: unknown = await runAgent().catch((e: unknown) => e);

		expect(error).toBeInstanceOf(UnknownActionTargetError);
		expect(error).toBeInstanceOf(UnexpectedError);
		expect((error as Error).message).toBe(
			`Node "Agent" asked to run "${nodeName}", but "${nodeName}" is not a tool of "Agent".`,
		);
	});

	it('refuses a malformed engine request from a node with tools', async () => {
		ReturnsEngineRequest.result = {
			actions: [{ nodeName: 'Tool' }],
			metadata: {},
		} as unknown as EngineRequest;

		const error: unknown = await runAgent().catch((e: unknown) => e);

		expect(error).toBeInstanceOf(EngineRequestNotSupportedError);
		expect((error as Error).message).toBe(
			'Node type "test.returnsEngineRequest" returned a result that engine v2 cannot use. Only a node with tools can ask the engine to run other nodes, and each request must be a valid tool call.',
		);
	});

	it.each([
		['its metadata', { turn: 1 }, { turn: 1 }],
		['an empty object for missing metadata', undefined, {}],
	])(
		'declares a round without actions and with %s as payload when the node asks for no actions',
		async (_label, metadata, payload) => {
			ReturnsEngineRequest.result = { actions: [], metadata } as EngineRequest;

			const result = await runAgent();

			expect(result).toStrictEqual({ actions: { actions: [], payload } });
		},
	);

	it('passes the node a response built from the last of two rounds, as argument and on the context', async () => {
		ReturnsEngineRequest.result = [[{ json: { done: true } }]];
		const approvalCall = toolCall('call-2', 'Approval', { query: 'b' }, { itemIndex: 0 });
		const toolCallOfRound2 = toolCall('call-3', 'Tool', { query: 'c' }, { itemIndex: 1 });

		await runAgent([
			{
				payload: { turn: 1 },
				actions: [completed(toolCall('call-1', 'Tool', { query: 'a' }, {}), { result: 'a' })],
			},
			{
				payload: { turn: 2 },
				actions: [
					completed(approvalCall, { result: 'b' }),
					completed(toolCallOfRound2, { result: 'c' }),
				],
			},
		]);

		const response = {
			actionResponses: [
				{ action: approvalCall, data: taskData('success', { result: 'b' }) },
				{ action: toolCallOfRound2, data: taskData('success', { result: 'c' }) },
			],
			metadata: { turn: 2 },
		};
		expect(ReturnsEngineRequest.received).toEqual([{ argument: response, onContext: response }]);
	});

	it('passes the response as argument to a node that is a plain INodeType', async () => {
		ReturnsEngineRequest.result = [[{ json: { done: true } }]];
		const call = toolCall('call-1', 'Tool', {}, {});

		await runAgent(
			[{ payload: { turn: 1 }, actions: [completed(call, { result: 'a' })] }],
			'test.returnsEngineRequestPlain',
		);

		const response = {
			actionResponses: [{ action: call, data: taskData('success', { result: 'a' }) }],
			metadata: { turn: 1 },
		};
		expect(ReturnsEngineRequest.received).toEqual([{ argument: response, onContext: response }]);
	});

	it('gives the node back, in round 2, the actions it asked for in round 1', async () => {
		const call = {
			...toolCall('call-1', 'Tool', { query: 'a' }, {}),
			metadata: { itemIndex: 0, hitl: undefined, toolName: 'x' },
		};
		ReturnsEngineRequest.result = { actions: [call], metadata: { history: ['round 1'] } };
		const round1 = await runAgent();
		if (!round1.actions) throw new Error('round 1 declared no actions');

		ReturnsEngineRequest.result = [[{ json: { done: true } }]];
		await runAgent([
			{
				payload: round1.actions.payload,
				actions: round1.actions.actions.map((action) => ({
					...action,
					outcome: { status: 'completed' as const, outputs: [[{ json: { result: 'a' } }]] },
				})),
			},
		]);

		const { argument } = ReturnsEngineRequest.received[1];
		expect(argument?.actionResponses.map(({ action }) => action)).toStrictEqual([
			{ ...call, metadata: { itemIndex: 0, toolName: 'x' } },
		]);
		expect(argument?.metadata).toStrictEqual({ history: ['round 1'] });
	});

	it('passes the node no response for an empty continuation', async () => {
		ReturnsEngineRequest.result = [[{ json: { done: true } }]];

		await runAgent([]);

		expect(ReturnsEngineRequest.received).toEqual([{ argument: undefined, onContext: undefined }]);
	});

	it('passes the node an empty response when the last round had no actions', async () => {
		ReturnsEngineRequest.result = [[{ json: { done: true } }]];

		await runAgent([
			{
				payload: { turn: 1 },
				actions: [completed(toolCall('call-1', 'Tool', {}, {}), { result: 'a' })],
			},
			{ payload: { turn: 2 }, actions: [] },
		]);

		const response = { actionResponses: [], metadata: { turn: 2 } };
		expect(ReturnsEngineRequest.received).toEqual([{ argument: response, onContext: response }]);
	});

	it('passes the node the error of a failed action as an error item, with the name and details of the step error', async () => {
		ReturnsEngineRequest.result = [[{ json: { done: true } }]];
		const call = toolCall('call-1', 'Tool', {}, {});

		await runAgent([
			{
				payload: {},
				actions: [
					{
						nodeId: 'tool',
						inputs: { kind: 'raw', value: [] },
						metadata: call,
						outcome: {
							status: 'failed',
							error: {
								name: 'NodeApiError',
								message: 'The service refused',
								details: { description: 'Rate limited', context: { code: 429 } },
							},
						},
					},
				],
			},
		]);

		const [{ argument }] = ReturnsEngineRequest.received;
		expect(argument).toEqual({
			actionResponses: [
				{
					action: call,
					data: {
						...taskData('error', { error: 'The service refused' }),
						error: expect.objectContaining({
							name: 'NodeApiError',
							message: 'The service refused',
							description: 'Rate limited',
							context: { code: 429 },
						}),
					},
				},
			],
			metadata: {},
		});
	});

	it.each([
		{ label: 'an error', toolType: 'test.alwaysFails', error: 'boom from node' },
		{
			label: 'a refusal of the shim',
			toolType: 'test.runsSubWorkflow',
			error: UnsupportedSubWorkflowCallerError,
		},
	])(
		'fails a tool step when its node throws $label, so its agent gets a failed action',
		async ({ toolType, error }) => {
			const graph = agentGraph(undefined, toolType);
			const request = stepRequest(graph, 'tool', items({ query: 'a' }));

			const execution = testStepExecutor(graph).execute(request);

			await expect(execution).rejects.toThrow(error);
		},
	);
});
