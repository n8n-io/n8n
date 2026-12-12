import { NodeTestHarness } from '@nodes-testing/node-test-harness';
import { WorkflowExecute } from 'n8n-core/dist/execution-engine/workflow-execute';
import { NodeConnectionTypes, type EngineResponse, type WorkflowTestData } from 'n8n-workflow';
import nock from 'nock';
import path from 'node:path';

const restoreUserFolder = vi.hoisted(() => {
	const { mkdtempSync, rmSync } = process.getBuiltinModule('fs');
	const { tmpdir } = process.getBuiltinModule('os');
	const { join } = process.getBuiltinModule('path');
	const originalUserFolder = process.env.N8N_USER_FOLDER;
	const testUserFolder = mkdtempSync(join(tmpdir(), 'n8n-agent-v3-test-'));
	process.env.N8N_USER_FOLDER = testUserFolder;
	return () => {
		if (originalUserFolder === undefined) delete process.env.N8N_USER_FOLDER;
		else process.env.N8N_USER_FOLDER = originalUserFolder;
		rmSync(testUserFolder, { recursive: true, force: true });
	};
});

afterAll(restoreUserFolder);

// CI has cold-start overhead on the first test (coverage instrumentation, module loading)
vi.setConfig({
	testTimeout: 10000,
});

/**
 * Helper to create a standard OpenAI chat completion response.
 */
function chatCompletionResponse(content: string) {
	return {
		id: 'chatcmpl-test',
		object: 'chat.completion',
		created: 1700000000,
		model: 'gpt-4o-mini',
		choices: [
			{
				index: 0,
				message: { role: 'assistant', content },
				finish_reason: 'stop',
			},
		],
		usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
	};
}

/**
 * Helper to create an OpenAI chat completion response with tool calls.
 */
function toolCallResponse(toolCalls: Array<{ id: string; name: string; arguments: string }>) {
	return {
		id: 'chatcmpl-test',
		object: 'chat.completion',
		created: 1700000000,
		model: 'gpt-4o-mini',
		choices: [
			{
				index: 0,
				message: {
					role: 'assistant',
					content: null,
					tool_calls: toolCalls.map((tc) => ({
						id: tc.id,
						type: 'function',
						function: {
							name: tc.name,
							arguments: tc.arguments,
						},
					})),
				},
				finish_reason: 'tool_calls',
			},
		],
		usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
	};
}

describe('Agent V3 Integration', () => {
	const baseUrl = 'https://api.openai.com';
	const credentials = {
		openAiApi: {
			apiKey: 'test-api-key',
			url: `${baseUrl}/v1`,
		},
	};

	const testHarness = new NodeTestHarness({
		additionalPackagePaths: [path.dirname(require.resolve('n8n-nodes-base'))],
	});

	describe.each([3, 3.1])('Tool availability in Agent V%s model requests', (version) => {
		afterEach(() => nock.cleanAll());
		for (const available of [true, false]) {
			describe(`Available = ${available}`, () => {
				const workflowData = testHarness.readWorkflowJSON('workflows/agent-v3-with-tool.json');
				const agent = workflowData.nodes.find(({ name }) => name === 'AI Agent')!;
				agent.typeVersion = version;
				agent.parameters.toolAvailability = {
					rules: [{ sourceNodeId: 'calculator-id', available }],
				};
				workflowData.nodes.push({
					id: 'think-id',
					name: 'Think',
					type: '@n8n/n8n-nodes-langchain.toolThink',
					typeVersion: 1,
					position: [500, 200],
					parameters: {},
				});
				workflowData.connections.Think = {
					ai_tool: [[{ node: 'AI Agent', type: NodeConnectionTypes.AiTool, index: 0 }]],
				};
				const requests: Array<{ tools?: Array<{ function: { name: string } }> }> = [];
				beforeEach(() => {
					requests.length = 0;
				});
				testHarness.setupTest(
					{
						description: 'sends only available tools in the model request',
						input: { workflowData },
						output: { nodeData: { 'AI Agent': [[{ json: { output: 'Done' } }]] } },
						nock: {
							baseUrl,
							mocks: [
								{
									method: 'post',
									path: '/v1/chat/completions',
									statusCode: 200,
									requestBody: (body: (typeof requests)[number]) => {
										requests.push(body);
										return true;
									},
									responseBody: chatCompletionResponse('Done'),
								},
							],
						},
					},
					{
						credentials,
						customAssertions: () => {
							expect(requests).toHaveLength(1);
							expect(requests[0].tools?.map(({ function: fn }) => fn.name).sort()).toEqual(
								available ? ['Calculator', 'thinking_tool'] : ['thinking_tool'],
							);
						},
					},
				);
			});
		}

		describe.each([false, true])(
			'Per-item expression with force tool call = %s',
			(forceToolCall) => {
				const workflowData = testHarness.readWorkflowJSON('workflows/agent-v3-with-tool.json');
				const agent = workflowData.nodes.find(({ name }) => name === 'AI Agent')!;
				agent.typeVersion = version;
				agent.parameters.text = '={{ "Availability " + $json.allowTool }}';
				agent.parameters.options = { forceToolCallOnFirstIteration: forceToolCall };
				agent.parameters.toolAvailability = {
					rules: [{ sourceNodeId: 'calculator-id', available: '={{ $json.allowTool }}' }],
				};
				workflowData.nodes.push({
					id: 'split-id',
					name: 'Split Out',
					type: 'n8n-nodes-base.splitOut',
					typeVersion: 1,
					position: [100, 0],
					parameters: { fieldToSplitOut: 'items', options: {} },
				});
				workflowData.connections["When clicking 'Execute workflow'"] = {
					main: [[{ node: 'Split Out', type: NodeConnectionTypes.Main, index: 0 }]],
				};
				workflowData.connections['Split Out'] = {
					main: [[{ node: 'AI Agent', type: NodeConnectionTypes.Main, index: 0 }]],
				};
				const requests: Array<{
					messages: Array<{ role: string; content: string }>;
					tools?: Array<{ function: { name: string } }>;
					tool_choice?: string;
				}> = [];
				beforeEach(() => {
					requests.length = 0;
				});
				testHarness.setupTest(
					{
						description:
							'builds a separate model tool list for each input item and completes with no tools',
						input: { workflowData },
						trigger: {
							mode: 'trigger',
							input: { json: { items: [{ allowTool: true }, { allowTool: false }] } },
						},
						output: {
							nodeData: {
								'AI Agent': [[{ json: { output: 'Done' } }, { json: { output: 'Done' } }]],
							},
						},
						nock: {
							baseUrl,
							mocks: [0, 1].map(() => ({
								method: 'post',
								path: '/v1/chat/completions',
								statusCode: 200,
								requestBody: (body: (typeof requests)[number]) => {
									requests.push(body);
									return true;
								},
								responseBody: chatCompletionResponse('Done'),
							})),
						},
					},
					{
						credentials,
						customAssertions: () => {
							expect(requests).toHaveLength(2);
							for (const available of [true, false]) {
								const request = requests.find(({ messages }) =>
									messages.some(
										({ role, content }) =>
											role === 'user' && content === `Availability ${available}`,
									),
								);
								expect(request).toBeDefined();
								expect(request?.tools?.map(({ function: fn }) => fn.name) ?? []).toEqual(
									available ? ['Calculator'] : [],
								);
								expect(request?.tool_choice).toBe(
									available && forceToolCall ? 'required' : undefined,
								);
							}
						},
					},
				);
			},
		);

		describe('All tools unavailable with forced calls and a fallback model', () => {
			const workflowData = testHarness.readWorkflowJSON('workflows/agent-v3-fallback-model.json');
			const agent = workflowData.nodes.find(({ name }) => name === 'AI Agent')!;
			agent.typeVersion = version;
			agent.parameters.options = { forceToolCallOnFirstIteration: true };
			agent.parameters.toolAvailability = {
				rules: [{ sourceNodeId: 'calculator-id', available: false }],
			};
			const calculator = testHarness
				.readWorkflowJSON('workflows/agent-v3-with-tool.json')
				.nodes.find(({ id }) => id === 'calculator-id')!;
			workflowData.nodes.push(calculator);
			workflowData.connections[calculator.name] = {
				ai_tool: [[{ node: agent.name, type: NodeConnectionTypes.AiTool, index: 0 }]],
			};
			const requests: Array<{ model: string; tools?: unknown[]; tool_choice?: string }> = [];
			beforeEach(() => {
				requests.length = 0;
			});
			testHarness.setupTest(
				{
					description: 'completes without requiring tools from either model',
					input: { workflowData },
					output: { nodeData: { 'AI Agent': [[{ json: { output: 'Done' } }]] } },
					nock: {
						baseUrl,
						mocks: [
							{
								method: 'post',
								path: '/v1/chat/completions',
								statusCode: 400,
								requestBody: (body: (typeof requests)[number]) => {
									requests.push(body);
									return true;
								},
								responseBody: { error: { message: 'Bad request', type: 'invalid_request_error' } },
							},
							{
								method: 'post',
								path: '/v1/chat/completions',
								statusCode: 200,
								requestBody: (body: (typeof requests)[number]) => {
									requests.push(body);
									return true;
								},
								responseBody: chatCompletionResponse('Done'),
							},
						],
					},
				},
				{
					credentials,
					customAssertions: () => {
						expect(requests.map(({ model }) => model)).toEqual(['gpt-4o', 'gpt-4o-mini']);
						for (const request of requests) {
							expect(request.tools ?? []).toEqual([]);
							expect(request.tool_choice).toBeUndefined();
						}
					},
				},
			);
		});

		describe('Chat memory with earlier tool calls when all tools become unavailable', () => {
			const workflowData = testHarness.readWorkflowJSON('workflows/agent-v3-memory.json');
			const sessionKey = `tool-availability-memory-v${version}`;
			const firstAgent = workflowData.nodes.find(({ name }) => name === 'AI Agent')!;
			firstAgent.typeVersion = version;
			firstAgent.parameters.text = 'What is 5*5?';
			firstAgent.parameters.toolAvailability = {
				rules: [{ sourceNodeId: 'calculator-id', available: true }],
			};
			const firstMemory = workflowData.nodes.find(({ name }) => name === 'Simple Memory')!;
			firstMemory.parameters.sessionKey = sessionKey;
			const firstModel = workflowData.nodes.find(({ name }) => name === 'OpenAI Chat Model')!;
			const calculator = testHarness
				.readWorkflowJSON('workflows/agent-v3-with-tool.json')
				.nodes.find(({ id }) => id === 'calculator-id')!;
			workflowData.nodes.push(
				calculator,
				{
					...firstAgent,
					id: 'agent-turn-2-id',
					name: 'AI Agent Turn 2',
					position: [640, 0],
					parameters: {
						promptType: 'define',
						text: 'Thanks, summarize without tools',
						toolAvailability: {
							rules: [{ sourceNodeId: 'calculator-turn-2-id', available: false }],
						},
					},
				},
				{
					...firstModel,
					id: 'model-turn-2-id',
					name: 'OpenAI Chat Model Turn 2',
					position: [640, 200],
				},
				{
					...firstMemory,
					id: 'memory-turn-2-id',
					name: 'Simple Memory Turn 2',
					position: [820, 200],
				},
				{
					...calculator,
					id: 'calculator-turn-2-id',
					name: 'Calculator Turn 2',
					position: [1000, 200],
				},
			);
			workflowData.connections[calculator.name] = {
				ai_tool: [[{ node: firstAgent.name, type: NodeConnectionTypes.AiTool, index: 0 }]],
			};
			workflowData.connections[firstAgent.name] = {
				main: [[{ node: 'AI Agent Turn 2', type: NodeConnectionTypes.Main, index: 0 }]],
			};
			workflowData.connections['OpenAI Chat Model Turn 2'] = {
				ai_languageModel: [
					[{ node: 'AI Agent Turn 2', type: NodeConnectionTypes.AiLanguageModel, index: 0 }],
				],
			};
			workflowData.connections['Simple Memory Turn 2'] = {
				ai_memory: [[{ node: 'AI Agent Turn 2', type: NodeConnectionTypes.AiMemory, index: 0 }]],
			};
			workflowData.connections['Calculator Turn 2'] = {
				ai_tool: [[{ node: 'AI Agent Turn 2', type: NodeConnectionTypes.AiTool, index: 0 }]],
			};
			const requests: Array<{
				messages: Array<{ role: string; content?: unknown; tool_calls?: unknown[] }>;
				tools?: Array<{ function: { name: string } }>;
			}> = [];
			beforeEach(() => {
				requests.length = 0;
			});
			testHarness.setupTest(
				{
					description:
						'converts prior tool-call memory to plain text when the next turn filters out all tools',
					input: { workflowData },
					output: {
						nodeData: {
							'AI Agent': [[{ json: { output: '5 times 5 equals 25.' } }]],
							'AI Agent Turn 2': [[{ json: { output: 'The earlier result was 25.' } }]],
						},
					},
					nock: {
						baseUrl,
						mocks: [
							{
								method: 'post',
								path: '/v1/chat/completions',
								statusCode: 200,
								requestBody: (body: (typeof requests)[number]) => {
									requests.push(body);
									return true;
								},
								responseBody: toolCallResponse([
									{
										id: 'call_1',
										name: 'Calculator',
										arguments: JSON.stringify({ input: '5*5' }),
									},
								]),
							},
							{
								method: 'post',
								path: '/v1/chat/completions',
								statusCode: 200,
								requestBody: (body: (typeof requests)[number]) => {
									requests.push(body);
									return true;
								},
								responseBody: chatCompletionResponse('5 times 5 equals 25.'),
							},
							{
								method: 'post',
								path: '/v1/chat/completions',
								statusCode: 200,
								requestBody: (body: (typeof requests)[number]) => {
									requests.push(body);
									return true;
								},
								responseBody: chatCompletionResponse('The earlier result was 25.'),
							},
						],
					},
				},
				{
					credentials,
					customAssertions: () => {
						expect(requests).toHaveLength(3);
						expect(requests[0].tools?.map(({ function: fn }) => fn.name)).toEqual(['Calculator']);
						expect(requests[1].tools?.map(({ function: fn }) => fn.name)).toEqual(['Calculator']);
						const secondTurnRequest = requests[2];
						expect(secondTurnRequest.tools ?? []).toEqual([]);
						const nonSystemMessages = secondTurnRequest.messages.filter(
							({ role }) => role !== 'system',
						);
						expect(nonSystemMessages.map(({ role }) => role)).toEqual([
							'user',
							'assistant',
							'user',
						]);
						expect(
							secondTurnRequest.messages.some(
								(m) =>
									m.role === 'tool' || (Array.isArray(m.tool_calls) && m.tool_calls.length > 0),
							),
						).toBe(false);
						expect(nonSystemMessages[1].content).toBe(
							'[Tool call: Calculator({"input":"5*5"})]\n[Tool result (Calculator): [{"response":"25"}]]\n5 times 5 equals 25.',
						);
					},
				},
			);
		});
	});

	describe('Basic Completion', () => {
		const testData: WorkflowTestData = {
			description: 'should return basic completion from Agent V3',
			input: {
				workflowData: testHarness.readWorkflowJSON('workflows/agent-v3-basic.json'),
			},
			output: {
				nodeData: {
					'AI Agent': [
						[
							{
								json: {
									output: 'Hi there!',
								},
							},
						],
					],
				},
			},
			nock: {
				baseUrl,
				mocks: [
					{
						method: 'post',
						path: '/v1/chat/completions',
						statusCode: 200,
						responseBody: chatCompletionResponse('Hi there!'),
					},
				],
			},
		};

		testHarness.setupTest(testData, { credentials });
	});

	for (const { maxIterations, maxTries } of [
		{ maxIterations: 1, maxTries: 2 },
		{ maxIterations: undefined, maxTries: 5 },
	]) {
		describe.each(['continueErrorOutput', 'stopWorkflow'] as const)(
			`Iteration limit ${maxIterations ?? 'default'}, onError=%s`,
			(onError) => {
				const iterationLimit = maxIterations ?? 10;
				const errorMessage = `Max iterations (${iterationLimit}) reached. The agent could not complete the task within the allowed number of iterations.`;
				const workflow = testHarness.readWorkflowJSON('workflows/agent-v3-with-tool.json');
				const agent = workflow.nodes.find((node) => node.name === 'AI Agent')!;
				agent.typeVersion = 3;
				agent.retryOnFail = true;
				agent.maxTries = maxTries;
				agent.waitBetweenTries = 1;
				agent.onError = onError;
				agent.parameters.options = maxIterations === undefined ? {} : { maxIterations };
				workflow.settings = { ...workflow.settings, executionOrder: 'v1' };
				delete workflow.pinData;
				workflow.nodes.push({
					id: 'error-output',
					name: 'Error Output',
					type: 'n8n-nodes-base.noOp',
					typeVersion: 1,
					position: [440, 0],
					parameters: {},
				});
				workflow.connections['AI Agent'] = {
					main: [[], [{ node: 'Error Output', type: NodeConnectionTypes.Main, index: 0 }]],
				};

				const modelRequests: unknown[] = [];
				const agentResponses: Array<EngineResponse | undefined> = [];
				let toolRuns = 0;
				const runNode = WorkflowExecute.prototype.runNode;
				beforeEach(() => {
					modelRequests.length = 0;
					agentResponses.length = 0;
					toolRuns = 0;
					nock(baseUrl)
						.persist()
						.post('/v1/chat/completions')
						.reply(200, (_uri, body) => {
							modelRequests.push(body);
							const callIndex = modelRequests.length;
							// Stop a context reset from starting an unbounded tool loop in the test.
							if (callIndex > iterationLimit) return chatCompletionResponse('Unexpected restart');
							return toolCallResponse([
								{
									id: `call_${callIndex}`,
									name: 'Calculator',
									arguments: JSON.stringify({ input: `${callIndex}*${callIndex}` }),
								},
							]);
						});
					vi.spyOn(WorkflowExecute.prototype, 'runNode').mockImplementation(async function (
						this: WorkflowExecute,
						...args
					) {
						if (args[1].node.name === 'AI Agent') agentResponses.push(args[7]);
						if (args[1].node.name === 'Calculator') toolRuns++;
						return await runNode.apply(this, args);
					});
				});
				afterEach(() => {
					vi.restoreAllMocks();
					nock.cleanAll();
				});

				testHarness.setupTest(
					{
						description: 'keeps tool history and stops at the iteration limit with retries enabled',
						input: { workflowData: workflow },
						output:
							onError === 'stopWorkflow'
								? { nodeData: {}, error: errorMessage }
								: {
										nodeData: {
											'AI Agent': [[]],
											'Error Output': [[{ json: { error: errorMessage } }]],
										},
									},
					},
					{
						credentials,
						customAssertions: () => {
							expect(modelRequests).toHaveLength(iterationLimit);
							expect(toolRuns).toBe(iterationLimit);
							expect(agentResponses).toHaveLength(iterationLimit + maxTries);
							for (const [index, body] of modelRequests.entries()) {
								for (let previousCall = 1; previousCall <= index; previousCall++) {
									expect(body).toMatchObject({
										messages: expect.arrayContaining([
											expect.objectContaining({
												role: 'tool',
												tool_call_id: `call_${previousCall}`,
												content: JSON.stringify([
													{ response: String(previousCall * previousCall) },
												]),
											}),
										]),
									});
								}
							}
							for (const response of agentResponses.slice(iterationLimit)) {
								expect(response?.metadata).toMatchObject({
									iterationCount: iterationLimit,
									previousRequests: Array.from({ length: iterationLimit - 1 }, (_, index) => ({
										action: { toolCallId: `call_${index + 1}` },
									})),
								});
								expect(response?.actionResponses[0]?.action.id).toBe(`call_${iterationLimit}`);
								if (onError === 'continueErrorOutput') {
									expect(response?.actionResponses).toHaveLength(1);
								}
							}
						},
					},
				);
			},
		);
	}

	describe('Tool Calling Flow', () => {
		const testData: WorkflowTestData = {
			description: 'should execute tool call and return final answer',
			input: {
				workflowData: testHarness.readWorkflowJSON('workflows/agent-v3-with-tool.json'),
			},
			output: {
				nodeData: {
					'AI Agent': [
						[
							{
								json: {
									output: '5 times 5 equals 25.',
								},
							},
						],
					],
				},
			},
			nock: {
				baseUrl,
				mocks: [
					{
						method: 'post',
						path: '/v1/chat/completions',
						statusCode: 200,
						responseBody: toolCallResponse([
							{
								id: 'call_1',
								name: 'Calculator',
								arguments: JSON.stringify({ input: '5*5' }),
							},
						]),
					},
					{
						method: 'post',
						path: '/v1/chat/completions',
						statusCode: 200,
						responseBody: chatCompletionResponse('5 times 5 equals 25.'),
					},
				],
			},
		};

		testHarness.setupTest(testData, { credentials });
	});

	describe('Custom System Message', () => {
		const testData: WorkflowTestData = {
			description: 'should pass system message to model',
			input: {
				workflowData: testHarness.readWorkflowJSON('workflows/agent-v3-system-message.json'),
			},
			output: {
				nodeData: {
					'AI Agent': [
						[
							{
								json: {
									output: 'Ahoy there, matey!',
								},
							},
						],
					],
				},
			},
			nock: {
				baseUrl,
				mocks: [
					{
						method: 'post',
						path: '/v1/chat/completions',
						statusCode: 200,
						responseBody: chatCompletionResponse('Ahoy there, matey!'),
					},
				],
			},
		};

		testHarness.setupTest(testData, { credentials });
	});

	describe('Auto Prompt Type', () => {
		const testData: WorkflowTestData = {
			description: 'should read prompt from chatInput field when promptType is auto',
			input: {
				workflowData: testHarness.readWorkflowJSON('workflows/agent-v3-auto-prompt.json'),
			},
			output: {
				nodeData: {
					'AI Agent': [
						[
							{
								json: {
									output: 'Hi from auto!',
								},
							},
						],
					],
				},
			},
			trigger: {
				mode: 'trigger',
				input: { json: { chatInput: 'Hello!' } },
			},
			nock: {
				baseUrl,
				mocks: [
					{
						method: 'post',
						path: '/v1/chat/completions',
						statusCode: 200,
						responseBody: chatCompletionResponse('Hi from auto!'),
					},
				],
			},
		};

		testHarness.setupTest(testData, { credentials });
	});

	describe('Fallback Model', () => {
		const testData: WorkflowTestData = {
			description: 'should use fallback model when primary fails',
			input: {
				workflowData: testHarness.readWorkflowJSON('workflows/agent-v3-fallback-model.json'),
			},
			output: {
				nodeData: {
					'AI Agent': [
						[
							{
								json: {
									output: 'Hello from fallback!',
								},
							},
						],
					],
				},
			},
			nock: {
				baseUrl,
				mocks: [
					{
						method: 'post',
						path: '/v1/chat/completions',
						statusCode: 400,
						responseBody: {
							error: {
								message: 'Bad request',
								type: 'invalid_request_error',
								code: null,
							},
						},
					},
					{
						method: 'post',
						path: '/v1/chat/completions',
						statusCode: 200,
						responseBody: chatCompletionResponse('Hello from fallback!'),
					},
				],
			},
		};

		testHarness.setupTest(testData, { credentials });
	});

	describe('Output Parser', () => {
		const testData: WorkflowTestData = {
			description: 'should parse structured output via format_final_json_response tool',
			input: {
				workflowData: testHarness.readWorkflowJSON('workflows/agent-v3-output-parser.json'),
			},
			output: {
				nodeData: {
					'AI Agent': [
						[
							{
								json: {
									output: {
										state: 'California',
										cities: ['Los Angeles', 'San Francisco'],
									},
								},
							},
						],
					],
				},
			},
			nock: {
				baseUrl,
				mocks: [
					{
						method: 'post',
						path: '/v1/chat/completions',
						statusCode: 200,
						responseBody: toolCallResponse([
							{
								id: 'call_1',
								name: 'format_final_json_response',
								arguments: JSON.stringify({
									output: {
										state: 'California',
										cities: ['Los Angeles', 'San Francisco'],
									},
								}),
							},
						]),
					},
				],
			},
		};

		testHarness.setupTest(testData, { credentials });
	});

	describe('Intermediate Steps', () => {
		const testData: WorkflowTestData = {
			description: 'should include intermediate steps when returnIntermediateSteps is enabled',
			input: {
				workflowData: testHarness.readWorkflowJSON('workflows/agent-v3-intermediate-steps.json'),
			},
			output: {
				nodeData: {
					'AI Agent': [
						[
							{
								json: {
									output: '5 times 5 equals 25.',
									intermediateSteps: expect.arrayContaining([
										expect.objectContaining({
											action: expect.objectContaining({
												tool: 'Calculator',
												toolCallId: 'call_1',
											}),
											observation: expect.any(String),
										}),
									]),
								},
							},
						],
					],
				},
			},
			nock: {
				baseUrl,
				mocks: [
					{
						method: 'post',
						path: '/v1/chat/completions',
						statusCode: 200,
						responseBody: toolCallResponse([
							{
								id: 'call_1',
								name: 'Calculator',
								arguments: JSON.stringify({ input: '5*5' }),
							},
						]),
					},
					{
						method: 'post',
						path: '/v1/chat/completions',
						statusCode: 200,
						responseBody: chatCompletionResponse('5 times 5 equals 25.'),
					},
				],
			},
		};

		testHarness.setupTest(testData, { credentials });
	});

	describe('Continue-on-Fail', () => {
		const testData: WorkflowTestData = {
			description: 'should return error in output when continueOnFail is enabled',
			input: {
				workflowData: testHarness.readWorkflowJSON('workflows/agent-v3-continue-on-fail.json'),
			},
			output: {
				nodeData: {
					'AI Agent': [
						[
							{
								json: {
									error: expect.any(String),
								},
							},
						],
					],
				},
			},
			nock: {
				baseUrl,
				mocks: [
					{
						method: 'post',
						path: '/v1/chat/completions',
						statusCode: 400,
						responseBody: {
							error: {
								message: 'Bad request',
								type: 'invalid_request_error',
								code: null,
							},
						},
					},
				],
			},
		};

		testHarness.setupTest(testData, { credentials });
	});

	describe('Memory Integration', () => {
		const testData: WorkflowTestData = {
			description: 'should complete successfully with buffer window memory connected',
			input: {
				workflowData: testHarness.readWorkflowJSON('workflows/agent-v3-memory.json'),
			},
			output: {
				nodeData: {
					'AI Agent': [
						[
							{
								json: {
									output: 'I remember everything!',
								},
							},
						],
					],
				},
			},
			nock: {
				baseUrl,
				mocks: [
					{
						method: 'post',
						path: '/v1/chat/completions',
						statusCode: 200,
						responseBody: chatCompletionResponse('I remember everything!'),
					},
				],
			},
		};

		testHarness.setupTest(testData, { credentials });
	});

	describe('Binary Image Passthrough', () => {
		const testData: WorkflowTestData = {
			description: 'should complete successfully with binary image data in input',
			input: {
				workflowData: testHarness.readWorkflowJSON('workflows/agent-v3-binary-images.json'),
			},
			output: {
				nodeData: {
					'AI Agent': [
						[
							{
								json: {
									output: 'I see a cat in the image.',
								},
							},
						],
					],
				},
			},
			trigger: {
				mode: 'trigger',
				input: {
					json: { chatInput: 'What is in this image?' },
					binary: {
						image: {
							mimeType: 'image/png',
							data: Buffer.from('fake-png-data').toString('base64'),
							fileName: 'test.png',
						},
					},
				},
			},
			nock: {
				baseUrl,
				mocks: [
					{
						method: 'post',
						path: '/v1/chat/completions',
						statusCode: 200,
						responseBody: chatCompletionResponse('I see a cat in the image.'),
					},
				],
			},
		};

		testHarness.setupTest(testData, { credentials });
	});
});
