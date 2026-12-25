import { AIMessage } from '@langchain/core/messages';
import fc from 'fast-check';
import type { EngineResponse, IDataObject } from 'n8n-workflow';
import { BINARY_MODE_COMBINED, NodeConnectionTypes } from 'n8n-workflow';

import { buildSteps } from '../buildSteps';
import type { RequestResponseMetadata, ToolCallData } from '../types';

describe('buildSteps', () => {
	const itemIndex = 0;

	describe('Basic functionality', () => {
		it('should return empty array when response is undefined', () => {
			const result = buildSteps(undefined, itemIndex);

			expect(result).toEqual([]);
		});

		it('should build steps from engine response', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator',
							input: {
								id: 'call_123',
								input: '2+2',
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: '4' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			expect(result[0]).toMatchObject({
				action: {
					tool: 'Calculator',
					toolInput: { input: '2+2' },
					toolCallId: 'call_123',
					type: 'tool_call',
				},
				observation: JSON.stringify([{ result: '4' }]),
			});
		});

		it('reads stored image references only from combined binary results for the current item', () => {
			const stored = {
				id: 'filesystem-v2:fixture',
				mimeType: ' Image/JPG; charset=utf-8 ',
				data: '',
			};
			const unrelated = { ...stored, id: 'filesystem-v2:other-item' };
			const json = {
				_files: {
					stored,
					bitmap: { ...stored, id: 'filesystem-v2:bmp', mimeType: 'image/bmp' },
					svg: { ...stored, id: 'filesystem-v2:svg', mimeType: 'image/svg+xml' },
					text: { ...stored, id: 'filesystem-v2:text', mimeType: 'text/plain' },
					invalid: { ...stored, id: 'filesystem-v2:invalid', mimeType: 42 },
					inline: { mimeType: 'image/png', data: 'YWJj' },
				},
			};
			const toolResult = (index: number, item: IDataObject) => ({
				action: {
					actionType: 'ExecutionNodeAction' as const,
					nodeName: 'Image',
					input: {},
					type: NodeConnectionTypes.AiTool,
					id: `call_${index}`,
					metadata: { itemIndex: index },
				},
				data: {
					data: { ai_tool: [[{ json: item }]] },
					executionTime: 0,
					startTime: 0,
					executionIndex: 0,
					source: [],
				},
			});
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [toolResult(0, json), toolResult(1, { _files: { unrelated } })],
				metadata: {},
			};

			const [step] = buildSteps(response, 0, { binaryMode: BINARY_MODE_COMBINED });
			expect(step.toolImages).toEqual([{ ...stored, mimeType: 'image/jpeg' }]);
			expect(step.observation).toBe(JSON.stringify([json]));
			expect(buildSteps(response, 0, {})[0].toolImages).toBeUndefined();
		});

		it('should handle multiple tool responses', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator',
							input: {
								id: 'call_123',
								input: '2+2',
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: '4' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Search',
							input: {
								id: 'call_124',
								input: 'TypeScript',
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_124',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { results: ['result1', 'result2'] } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(2);
			expect(result[0].action.tool).toBe('Calculator');
			expect(result[1].action.tool).toBe('Search');
		});

		it('should use input.tool as the tool name for toolkit tools (e.g., MCP Client)', () => {
			// When an MCP Client node (a toolkit) exposes sub-tools, createEngineRequests stores
			// the actual MCP tool name (e.g., "list_tickets") in input.tool.
			// buildSteps must use this name — not nodeNameToToolName("MCP Client") = "MCP_Client" —
			// so the LLM sees the correct tool name in the scratchpad and does not loop.
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'MCP Client',
							input: {
								id: 'call_123',
								tool: 'list_tickets', // actual MCP tool name set by createEngineRequests
								query: 'open tickets',
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { tickets: [] } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			expect(result[0].action.tool).toBe('list_tickets');
			// The messageLog AIMessage must also carry the correct name so the LLM history is accurate
			expect(result[0].action.messageLog?.[0]?.tool_calls?.[0]?.name).toBe('list_tickets');
		});

		it('should filter out responses for different item indexes', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator',
							input: {
								id: 'call_123',
								input: '2+2',
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: '4' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Search',
							input: {
								id: 'call_124',
								input: 'TypeScript',
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_124',
							metadata: {
								itemIndex: 1, // Different item index
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { results: ['result1', 'result2'] } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, 0);

			expect(result).toHaveLength(1);
			expect(result[0].action.tool).toBe('Calculator');
		});

		it('should handle responses with minimal toolInput', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator',
							input: {
								id: 'call_123',
								// Missing input property - will result in empty toolInput
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: '4' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			// Even with minimal input, a step is created with empty toolInput
			expect(result).toHaveLength(1);
			expect(result[0].action.toolInput).toEqual({});
		});

		describe('Previous requests handling', () => {
			it('should include previous requests from metadata', () => {
				const previousRequests = [
					{
						action: {
							tool: 'previous_tool',
							toolInput: { input: 'previous' },
							log: 'Previous log',
							toolCallId: 'call_prev',
							type: 'tool_call',
						},
						observation: 'previous result',
					},
				];

				const response: EngineResponse<RequestResponseMetadata> = {
					actionResponses: [
						{
							action: {
								actionType: 'ExecutionNodeAction',
								nodeName: 'Calculator',
								input: {
									id: 'call_123',
									input: { expression: '2+2' },
								},
								type: NodeConnectionTypes.AiTool,
								id: 'call_123',
								metadata: {
									itemIndex: 0,
								},
							},
							data: {
								data: {
									ai_tool: [[{ json: { result: '4' } }]],
								},
								executionTime: 0,
								startTime: 0,
								executionIndex: 0,
								source: [],
							},
						},
					],
					metadata: {
						previousRequests,
					},
				};

				const result = buildSteps(response, itemIndex);

				expect(result).toHaveLength(2);
				expect(result[0]).toEqual(previousRequests[0]);
				expect(result[1].action.tool).toBe('Calculator');
			});

			it('should not duplicate steps that already exist in previousRequests', () => {
				const previousRequests = [
					{
						action: {
							tool: 'calculator',
							toolInput: { expression: '2+2' },
							log: 'Previous log',
							toolCallId: 'call_123',
							type: 'tool_call',
						},
						observation: '4',
					},
				];

				const response: EngineResponse<RequestResponseMetadata> = {
					actionResponses: [
						{
							action: {
								actionType: 'ExecutionNodeAction',
								nodeName: 'Calculator',
								input: {
									id: 'call_123', // Same ID as in previousRequests
									input: { expression: '2+2' },
								},
								type: NodeConnectionTypes.AiTool,
								id: 'call_123',
								metadata: {
									itemIndex: 0,
								},
							},
							data: {
								data: {
									ai_tool: [[{ json: { result: '4' } }]],
								},
								executionTime: 0,
								startTime: 0,
								executionIndex: 0,
								source: [],
							},
						},
					],
					metadata: {
						previousRequests,
					},
				};

				const result = buildSteps(response, itemIndex);

				expect(result).toHaveLength(1);
				expect(result[0]).toEqual(previousRequests[0]);
			});

			it("should not leak another item's previous requests into this item's steps", () => {
				const otherItemStep = {
					action: {
						tool: 'other_item_tool',
						toolInput: { input: 'belongs to item 0' },
						log: 'Other item log',
						toolCallId: 'call_other_item',
						type: 'tool_call',
					},
					observation: 'other item result',
					itemIndex: 0,
				};
				const thisItemStep = {
					action: {
						tool: 'this_item_tool',
						toolInput: { input: 'belongs to item 1' },
						log: 'This item log',
						toolCallId: 'call_this_item',
						type: 'tool_call',
					},
					observation: 'this item result',
					itemIndex: 1,
				};

				const response: EngineResponse<RequestResponseMetadata> = {
					actionResponses: [],
					metadata: {
						previousRequests: [otherItemStep, thisItemStep],
					},
				};

				const result = buildSteps(response, 1);

				expect(result).toEqual([thisItemStep]);
			});

			it('should preserve untagged previous requests persisted before upgrade (itemIndex === undefined)', () => {
				const untaggedStep = {
					action: {
						tool: 'pre_upgrade_tool',
						toolInput: { input: 'persisted prior to upgrade' },
						log: 'Pre-upgrade log',
						toolCallId: 'call_pre_upgrade',
						type: 'tool_call',
					},
					observation: 'pre-upgrade result',
				};

				const response: EngineResponse<RequestResponseMetadata> = {
					actionResponses: [],
					metadata: {
						previousRequests: [untaggedStep],
					},
				};

				const result = buildSteps(response, 0);

				expect(result).toEqual([untaggedStep]);
			});
		});

		describe('Synthetic AI message creation', () => {
			it('should create synthetic AI message with tool calls', () => {
				const response: EngineResponse<RequestResponseMetadata> = {
					actionResponses: [
						{
							action: {
								actionType: 'ExecutionNodeAction',
								nodeName: 'Calculator Node',
								input: {
									id: 'call_123',
									input: { expression: '2+2' },
								},
								type: NodeConnectionTypes.AiTool,
								id: 'call_123',
								metadata: {
									itemIndex: 0,
								},
							},
							data: {
								data: {
									ai_tool: [[{ json: { result: '4' } }]],
								},
								executionTime: 0,
								startTime: 0,
								executionIndex: 0,
								source: [],
							},
						},
					],
					metadata: {},
				};

				const result = buildSteps(response, itemIndex);

				expect(result).toHaveLength(1);
				expect(result[0].action.messageLog).toBeDefined();
				expect(result[0].action.messageLog).toHaveLength(1);

				const message = result[0].action.messageLog![0];
				expect(message.content).toEqual([]);
				expect(result[0].action.log).toBe('Calling Calculator Node');
				expect(message).toHaveProperty('tool_calls');
				expect(message.tool_calls).toHaveLength(1);
				expect(message.tool_calls?.[0]).toMatchObject({
					id: 'call_123',
					name: 'Calculator_Node',
					type: 'tool_call',
				});
			});

			it('should preserve a tool argument named id in reconstructed history', () => {
				// AI-2805: The resource ID and the tool-call ID are separate values.
				const response: EngineResponse<RequestResponseMetadata> = {
					actionResponses: [
						{
							action: {
								actionType: 'ExecutionNodeAction',
								nodeName: 'Linear MCP Client',
								input: { id: 'DEVP-1168' },
								type: NodeConnectionTypes.AiTool,
								id: 'call_TQdiKfJlpe8peHxrG1ilND2N',
								metadata: {
									itemIndex: 0,
								},
							},
							data: {
								data: {
									ai_tool: [[{ json: { identifier: 'DEVP-1168' } }]],
								},
								executionTime: 0,
								startTime: 0,
								executionIndex: 0,
								source: [],
							},
						},
					],
					metadata: {},
				};

				const result = buildSteps(response, itemIndex);

				expect(result[0].action.messageLog?.[0]?.tool_calls?.[0]).toMatchObject({
					id: 'call_TQdiKfJlpe8peHxrG1ilND2N',
					args: { id: 'DEVP-1168' },
				});
			});

			it('should keep user ID arguments separate from engine action IDs', () => {
				const reservedFields = new Set(['id', 'log', 'type', 'tool', 'toolCallId']);
				const toolArgumentsArbitrary = fc.dictionary(
					fc.string({ minLength: 1, maxLength: 20 }).filter((key) => !reservedFields.has(key)),
					fc.jsonValue(),
					{ maxKeys: 8 },
				);

				fc.assert(
					fc.property(
						toolArgumentsArbitrary,
						fc.uniqueArray(fc.string({ minLength: 1 }), { minLength: 3, maxLength: 3 }),
						(toolArguments, [userId, actionId, changedActionId]) => {
							const input = { ...toolArguments, id: userId };
							const createResponse = (id: string): EngineResponse<RequestResponseMetadata> => ({
								actionResponses: [
									{
										action: {
											actionType: 'ExecutionNodeAction',
											nodeName: 'Tool',
											input,
											type: NodeConnectionTypes.AiTool,
											id,
											metadata: { itemIndex },
										},
										data: {
											data: { ai_tool: [[{ json: {} }]] },
											executionTime: 0,
											startTime: 0,
											executionIndex: 0,
											source: [],
										},
									},
								],
								metadata: {},
							});

							const [step] = buildSteps(createResponse(actionId), itemIndex);
							const [changedIdStep] = buildSteps(createResponse(changedActionId), itemIndex);
							const toolCall = step.action.messageLog?.[0]?.tool_calls?.[0];
							const changedIdToolCall = changedIdStep.action.messageLog?.[0]?.tool_calls?.[0];

							expect(toolCall?.args).toEqual(input);
							expect(toolCall?.id).toBe(actionId);
							expect(step.action.toolCallId).toBe(actionId);
							expect(changedIdToolCall?.id).toBe(changedActionId);
							expect(changedIdStep.action.toolCallId).toBe(changedActionId);
							expect(changedIdToolCall?.args).toEqual(toolCall?.args);
						},
					),
				);
			});

			it('should use custom log if provided', () => {
				const response: EngineResponse<RequestResponseMetadata> = {
					actionResponses: [
						{
							action: {
								actionType: 'ExecutionNodeAction',
								nodeName: 'Calculator',
								input: {
									id: 'call_123',
									input: { expression: '2+2' },
									log: 'Custom log message',
								},
								type: NodeConnectionTypes.AiTool,
								id: 'call_123',
								metadata: {
									itemIndex: 0,
								},
							},
							data: {
								data: {
									ai_tool: [[{ json: { result: '4' } }]],
								},
								executionTime: 0,
								startTime: 0,
								executionIndex: 0,
								source: [],
							},
						},
					],
					metadata: {},
				};

				const result = buildSteps(response, itemIndex);

				expect(result).toHaveLength(1);
				expect(result[0].action.log).toBe('Custom log message');
			});

			it('should use custom type if provided', () => {
				const response: EngineResponse<RequestResponseMetadata> = {
					actionResponses: [
						{
							action: {
								actionType: 'ExecutionNodeAction',
								nodeName: 'Calculator',
								input: {
									id: 'call_123',
									input: { expression: '2+2' },
									type: 'custom_type',
								},
								type: NodeConnectionTypes.AiTool,
								id: 'call_123',
								metadata: {
									itemIndex: 0,
								},
							},
							data: {
								data: {
									ai_tool: [[{ json: { result: '4' } }]],
								},
								executionTime: 0,
								startTime: 0,
								executionIndex: 0,
								source: [],
							},
						},
					],
					metadata: {},
				};

				const result = buildSteps(response, itemIndex);

				expect(result).toHaveLength(1);
				expect(result[0].action.type).toBe('custom_type');
			});
		});
	});

	describe('Error handling', () => {
		it('should handle tool responses with error data structure', () => {
			// When a tool fails, the data structure contains error information
			// instead of the normal ai_tool data structure
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Call n8n Workflow Tool',
							input: {
								id: 'call_123',
								input: { test: {} },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							// Error data structure - no ai_tool property
							error: {
								message: 'Workflow execution failed',
								name: 'NodeOperationError',
							} as any, // Cast to satisfy ExecutionError type
							executionStatus: 'error',
							executionTime: 100,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			// Should still produce a step with error information in the observation
			expect(result).toHaveLength(1);
			expect(result[0].observation).toContain('error');
			expect(result[0].observation).not.toBe('""');
		});

		it('should handle tool responses with executionError passed directly', () => {
			// This simulates when WorkflowToolService passes ExecutionError directly
			// to addOutputData instead of wrapping it in the expected format
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Call n8n Workflow Tool',
							input: {
								id: 'call_456',
								input: { query: 'test' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_456',
							metadata: {
								itemIndex: 0,
							},
						},
						// When error is passed, data might have different structure
						data: {
							data: {
								// ai_tool might be missing or empty when there's an error
							},
							error: {
								message: 'Sub-workflow execution failed',
								name: 'NodeOperationError',
							} as any, // Cast to satisfy ExecutionError type
							executionStatus: 'error',
							executionTime: 50,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			// Should handle missing ai_tool gracefully and include error info
			expect(result).toHaveLength(1);
			// The observation should contain meaningful error information, not just empty string
			expect(result[0].observation).not.toBe('""');
		});

		it('should preserve error information when building observation from error response', () => {
			const errorMessage = 'Received tool input did not match expected schema';
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Call n8n Workflow Tool',
							input: {
								id: 'call_789',
								input: { test: 'invalid' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_789',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							data: {},
							error: {
								message: errorMessage,
								name: 'ToolInputParsingException',
							} as any, // Cast to satisfy ExecutionError type
							executionStatus: 'error',
							executionTime: 10,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			// The observation should include the error message so the agent knows what went wrong
			expect(result[0].observation).toContain(errorMessage);
		});

		it('should handle error responses with ai_tool containing error wrapper', () => {
			// When WorkflowToolService correctly wraps error in INodeExecutionData format
			const errorMessage = 'Workflow execution failed';
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Call n8n Workflow Tool',
							input: {
								id: 'call_error',
								input: { test: {} },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_error',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { error: `There was an error: "${errorMessage}"` } }]],
							},
							executionStatus: 'error',
							executionTime: 100,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			// This test passes when error is properly wrapped - validates the expected format
			expect(result[0].observation).toContain(errorMessage);
		});
	});

	describe('Observation formatting', () => {
		it('should stringify tool result data correctly', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator',
							input: {
								id: 'call_123',
								input: { expression: '2+2' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							data: {
								ai_tool: [
									[
										{ json: { result: '4', status: 'success' } },
										{ json: { metadata: { timestamp: 123456789 } } },
									],
								],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			expect(result[0].observation).toBe(
				JSON.stringify([
					{ result: '4', status: 'success' },
					{ metadata: { timestamp: 123456789 } },
				]),
			);
		});

		it('should handle empty ai_tool data', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator',
							input: {
								id: 'call_123',
								input: { expression: '2+2' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							data: {
								ai_tool: [],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			expect(result[0].observation).toBe('""');
		});
	});

	describe('Anthropic thinking blocks reconstruction', () => {
		it('should reconstruct AIMessage with thinking content blocks', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator',
							input: {
								id: 'call_123',
								input: { expression: '2+2' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
								anthropic: {
									thinkingContent: 'I need to calculate 2+2 using the calculator tool.',
									thinkingType: 'thinking',
									thinkingSignature: 'test_signature_123',
								},
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: '4' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			expect(result[0].action.messageLog).toBeDefined();
			expect(result[0].action.messageLog).toHaveLength(1);

			const message = result[0].action.messageLog![0];
			const content = message.content;
			expect(Array.isArray(content)).toBe(true);
			expect(content).toHaveLength(2);
			// First block should be thinking
			expect(content[0]).toEqual({
				type: 'thinking',
				thinking: 'I need to calculate 2+2 using the calculator tool.',
				signature: 'test_signature_123',
			});
			// Second block should be tool_use
			expect(content[1]).toMatchObject({
				type: 'tool_use',
				id: 'call_123',
				name: 'Calculator',
			});
		});

		it('should reconstruct thinking blocks with empty thinking text', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator',
							input: { expression: '2+2' },
							type: NodeConnectionTypes.AiTool,
							id: 'call_omitted_1',
							metadata: {
								itemIndex: 0,
								anthropic: {
									thinkingContent: '',
									thinkingType: 'thinking',
									thinkingSignature: 'encrypted_signature_abc',
								},
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: '4' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result[0].action.messageLog?.[0].content).toEqual([
				{
					type: 'thinking',
					thinking: '',
					signature: 'encrypted_signature_abc',
				},
				{
					type: 'tool_use',
					id: 'call_omitted_1',
					name: 'Calculator',
					input: { expression: '2+2' },
				},
			]);
		});

		it('should reconstruct AIMessage with redacted_thinking content blocks', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Search',
							input: {
								id: 'call_456',
								input: { query: 'sensitive search' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_456',
							metadata: {
								itemIndex: 0,
								anthropic: {
									thinkingContent: 'This thinking was redacted by safety systems.',
									thinkingType: 'redacted_thinking',
								},
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { results: [] } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			expect(result[0].action.messageLog).toBeDefined();
			expect(result[0].action.messageLog).toHaveLength(1);

			const message = result[0].action.messageLog![0];
			const content = message.content;
			expect(Array.isArray(content)).toBe(true);
			expect(content).toHaveLength(2);
			// First block should be redacted_thinking
			expect(content[0]).toEqual({
				type: 'redacted_thinking',
				data: 'This thinking was redacted by safety systems.',
			});
			// Second block should be tool_use
			expect(content[1]).toMatchObject({
				type: 'tool_use',
				id: 'call_456',
				name: 'Search',
			});
		});

		it('should use empty content and tool_calls when no thinking blocks are present', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator',
							input: {
								id: 'call_123',
								input: { expression: '2+2' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
								// No thinking blocks
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: '4' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			expect(result[0].action.messageLog).toBeDefined();
			expect(result[0].action.messageLog).toHaveLength(1);

			const message = result[0].action.messageLog![0];
			expect(message.content).toEqual([]);
			expect(message).toHaveProperty('tool_calls');
			expect(message.tool_calls?.[0].name).toBe('Calculator');
		});

		it('should handle thinking content without thinkingType', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator',
							input: {
								id: 'call_123',
								input: { expression: '2+2' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
								anthropic: {
									thinkingContent: 'Some thinking content',
									// Missing thinkingType
								},
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: '4' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			const message = result[0].action.messageLog![0];
			// Should fall back to default tool_calls format when thinkingType is missing
			expect(message.content).toEqual([]);
			expect(message.tool_calls?.[0].name).toBe('Calculator');
		});

		it('should work alongside Gemini thought_signature', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator',
							input: {
								id: 'call_123',
								input: { expression: '2+2' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
								google: {
									thoughtSignature: 'Gemini thought signature',
								},
								anthropic: {
									thinkingContent: 'Anthropic thinking content',
									thinkingType: 'thinking',
									thinkingSignature: 'anthropic_sig_456',
								},
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: '4' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			const message = result[0].action.messageLog![0];
			// Should use Anthropic thinking blocks in content
			const content = message.content;
			expect(Array.isArray(content)).toBe(true);
			expect(content).toHaveLength(2);
			// First block should be thinking
			expect(content[0]).toEqual({
				type: 'thinking',
				thinking: 'Anthropic thinking content',
				signature: 'anthropic_sig_456',
			});
			// Second block should be tool_use
			expect(content[1]).toMatchObject({
				type: 'tool_use',
				id: 'call_123',
				name: 'Calculator',
			});
			// When thinking blocks are present, tool_calls is not used (everything is in content array)
			// Note: Anthropic thinking and Gemini thought_signature are mutually exclusive
		});
	});

	describe('DeepSeek reasoning_content reconstruction', () => {
		it('should reconstruct AIMessage with reasoning_content in additional_kwargs', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator',
							input: {
								id: 'call_123',
								input: { expression: '2+2' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
								deepseek: {
									reasoningContent: 'The user wants me to add 2+2, I should call the calculator.',
								},
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: '4' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			const message = result[0].action.messageLog![0];
			expect(message.additional_kwargs?.reasoning_content).toBe(
				'The user wants me to add 2+2, I should call the calculator.',
			);
			// Unlike Anthropic thinking, DeepSeek keeps tool_calls (content stays a plain array)
			expect(message.tool_calls).toHaveLength(1);
			expect(message.tool_calls?.[0]).toMatchObject({
				id: 'call_123',
				name: 'Calculator',
				type: 'tool_call',
			});
		});

		it('should not set additional_kwargs when reasoning_content is absent', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator',
							input: {
								id: 'call_123',
								input: { expression: '2+2' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: '4' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			const message = result[0].action.messageLog![0];
			expect(message.additional_kwargs?.reasoning_content).toBeUndefined();
		});
	});

	describe('Tool name resolution', () => {
		it('should preserve the canonical tool name from action metadata', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Ingredient Glossary Lookup1',
							input: {
								id: 'call_123',
								query: 'tomato',
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
								toolName: 'Ingredient_Glossary_Lookup',
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: 'tomato' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result[0].action.tool).toBe('Ingredient_Glossary_Lookup');
			expect(result[0].action.messageLog?.[0]?.tool_calls?.[0]?.name).toBe(
				'Ingredient_Glossary_Lookup',
			);
		});

		it('should use HITL toolName when HITL metadata is present', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'HITL Node',
							input: {
								id: 'call_123',
								input: { query: 'test' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
								hitl: {
									toolName: 'custom_search_tool',
									gatedToolNodeName: 'Search API',
									originalInput: { query: 'test' },
								},
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { results: ['result1'] } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			// Should use the toolName from HITL metadata
			expect(result[0].action.tool).toBe('custom_search_tool');
		});

		it('should convert nodeName to toolName when HITL metadata is not present', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator Node',
							input: {
								id: 'call_123',
								input: { expression: '2+2' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: '4' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			// Should convert node name using nodeNameToToolName
			expect(result[0].action.tool).toBe('Calculator_Node');
		});

		it('should use converted nodeName in message content when HITL metadata is absent', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'My Custom Node',
							input: {
								id: 'call_123',
								input: { data: 'test' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: 'success' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			const message = result[0].action.messageLog![0];
			expect(message.content).toEqual([]);
			expect(message.tool_calls?.[0].name).toBe('My_Custom_Node');
		});

		it('should handle HITL toolName in Anthropic thinking blocks', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'HITL Node',
							input: {
								id: 'call_123',
								input: { query: 'test' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
								hitl: {
									toolName: 'hitl_tool',
									gatedToolNodeName: 'Gated Tool',
									originalInput: { query: 'test' },
								},
								anthropic: {
									thinkingContent: 'I will use the HITL tool',
									thinkingType: 'thinking',
									thinkingSignature: 'sig_123',
								},
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: 'approved' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			const message = result[0].action.messageLog![0];
			const content = message.content;
			// Content should be an array with thinking and tool_use blocks
			expect(Array.isArray(content)).toBe(true);
			expect(content).toHaveLength(2);
			// Tool use block should use the HITL toolName
			expect(content[1]).toMatchObject({
				type: 'tool_use',
				id: 'call_123',
				name: 'hitl_tool',
			});
		});

		it('should mark a step that still carries HITL metadata as denied', () => {
			const hitlAction = {
				actionType: 'ExecutionNodeAction' as const,
				nodeName: 'HITL Node',
				input: { id: 'call_123', input: { query: 'test' } },
				type: NodeConnectionTypes.AiTool,
				id: 'call_123',
				metadata: {
					itemIndex: 0,
					hitl: {
						toolName: 'hitl_tool',
						gatedToolNodeName: 'Gated Tool',
						originalInput: { query: 'test' },
					},
				},
			};
			const plainAction = {
				actionType: 'ExecutionNodeAction' as const,
				nodeName: 'Calculator',
				input: { id: 'call_456', input: '1+1' },
				type: NodeConnectionTypes.AiTool,
				id: 'call_456',
				metadata: { itemIndex: 0 },
			};
			const data = {
				data: { ai_tool: [[{ json: { output: 'done' } }]] },
				executionTime: 0,
				startTime: 0,
				executionIndex: 0,
				source: [],
			};
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{ action: hitlAction, data },
					{ action: plainAction, data },
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(2);
			expect(result[0].action.hitlDenied).toBe(true);
			expect(result[1].action).not.toHaveProperty('hitlDenied');
		});

		it('should mark a step whose tool run failed as errored', () => {
			const action = (id: string, nodeName: string) => ({
				actionType: 'ExecutionNodeAction' as const,
				nodeName,
				input: { id, input: { query: 'test' } },
				type: NodeConnectionTypes.AiTool,
				id,
				metadata: { itemIndex: 0 },
			});
			const base = { executionTime: 0, startTime: 0, executionIndex: 0, source: [] };
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: action('call_123', 'Genie'),
						data: {
							...base,
							data: {},
							error: { message: 'Space not found', name: 'NodeOperationError' } as any,
						},
					},
					{
						action: action('call_456', 'Calculator'),
						data: { ...base, data: { ai_tool: [[{ json: { output: '2' } }]] } },
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(2);
			expect(result[0].action.errored).toBe(true);
			expect(result[0].observation).toContain('Space not found');
			expect(result[1].action).not.toHaveProperty('errored');
		});
	});

	describe('Tool input extraction', () => {
		it('should extract toolInput as object with string input property', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator',
							input: {
								id: 'call_123',
								input: '5*343',
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { response: '1715' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			// toolInput is always an object for type consistency with LangChain ToolCall
			expect(result[0].action.toolInput).toEqual({ input: '5*343' });
		});

		it('should extract toolInput with multiple arguments (new format)', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'save_result',
							input: {
								id: 'call_456',
								result: 1715,
								equation: '5*343',
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_456',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { equation: '5*343', result: 1715 } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			expect(result[0].action.toolInput).toEqual({
				result: 1715,
				equation: '5*343',
			});
			// Should not include id, which is metadata
			expect(result[0].action.toolInput).not.toHaveProperty('id');
		});

		it('should exclude metadata fields (id, log, type) from toolInput', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'custom_tool',
							input: {
								id: 'call_789',
								log: 'Custom log message',
								type: 'tool_call',
								arg1: 'value1',
								arg2: 'value2',
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_789',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { success: true } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			expect(result[0].action.toolInput).toEqual({
				arg1: 'value1',
				arg2: 'value2',
			});
			// Metadata fields should be excluded from toolInput
			expect(result[0].action.toolInput).not.toHaveProperty('id');
			expect(result[0].action.toolInput).not.toHaveProperty('log');
			expect(result[0].action.toolInput).not.toHaveProperty('type');
		});

		it('should handle tools with non-string input property as full object', () => {
			// When input property exists but is not a string (e.g., object), extract all properties
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'hybrid_tool',
							input: {
								id: 'call_mixed',
								input: { expression: '2+2' },
								extra: 'should be included',
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_mixed',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: 4 } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			// Should extract all properties except metadata (id, log, type)
			expect(result[0].action.toolInput).toEqual({
				input: { expression: '2+2' },
				extra: 'should be included',
			});
			expect(result[0].action.toolInput).not.toHaveProperty('id');
		});
	});

	describe('Gemini thought_signature in additional_kwargs', () => {
		it('should include thought_signature in AIMessage additional_kwargs', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator',
							input: {
								id: 'call_123',
								input: { expression: '2+2' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
								google: {
									thoughtSignature: 'gemini_thought_sig_abc123',
								},
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: '4' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			const message = result[0].action.messageLog![0];
			// Verify additional_kwargs contains the thought signature
			expect(message.additional_kwargs).toBeDefined();
			expect(message.additional_kwargs.__gemini_function_call_thought_signatures__).toEqual({
				call_123: 'gemini_thought_sig_abc123',
			});
			// Content is empty, so the function call is the only Gemini request part; the
			// signatures array must align with the parts or google-common drops it entirely
			expect(message.content).toEqual([]);
			expect(message.additional_kwargs.signatures).toEqual(['gemini_thought_sig_abc123']);
		});

		it('should group parallel tool calls into shared AIMessage with Gemini signature', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator',
							input: {
								id: 'call_1',
								input: { expression: '2+2' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_1',
							metadata: {
								itemIndex: 0,
								google: {
									thoughtSignature: 'shared_gemini_sig',
								},
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: '4' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Weather',
							input: {
								id: 'call_2',
								input: { location: 'NYC' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_2',
							metadata: {
								itemIndex: 0,
								google: {
									thoughtSignature: 'shared_gemini_sig',
								},
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { temp: '72F' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(2);

			// First step should have the shared AIMessage with ALL tool calls
			const firstMessage = result[0].action.messageLog![0];
			expect(firstMessage).toBeDefined();
			expect(firstMessage.tool_calls).toHaveLength(2);
			expect(firstMessage.tool_calls![0].name).toBe('Calculator');
			expect(firstMessage.tool_calls![1].name).toBe('Weather');

			// Signature should only be on the first tool call in the map
			const sigMap = firstMessage.additional_kwargs
				.__gemini_function_call_thought_signatures__ as Record<string, string>;
			expect(sigMap).toEqual({ call_1: 'shared_gemini_sig' });

			// The model wrote no text, so no text part precedes the function calls
			expect(firstMessage.content).toEqual([]);
			const sigArray = firstMessage.additional_kwargs.signatures as string[];
			expect(sigArray).toEqual(['shared_gemini_sig', '']);

			// Second step should have EMPTY messageLog (no duplicate AIMessage)
			expect(result[1].action.messageLog).toEqual([]);

			// Both steps should have correct observations
			expect(result[0].observation).toBe(JSON.stringify([{ result: '4' }]));
			expect(result[1].observation).toBe(JSON.stringify([{ temp: '72F' }]));
		});

		it('should NOT group parallel tool calls without Gemini signature', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator',
							input: {
								id: 'call_1',
								input: { expression: '2+2' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_1',
							metadata: { itemIndex: 0 },
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: '4' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Weather',
							input: {
								id: 'call_2',
								input: { location: 'NYC' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_2',
							metadata: { itemIndex: 0 },
						},
						data: {
							data: {
								ai_tool: [[{ json: { temp: '72F' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(2);

			// Without Gemini signature, each step should have its own AIMessage
			expect(result[0].action.messageLog).toHaveLength(1);
			expect(result[0].action.messageLog![0].tool_calls).toHaveLength(1);
			expect(result[1].action.messageLog).toHaveLength(1);
			expect(result[1].action.messageLog![0].tool_calls).toHaveLength(1);
		});

		it('should not include additional_kwargs when no thought_signature present', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Calculator',
							input: {
								id: 'call_123',
								input: { expression: '2+2' },
							},
							type: NodeConnectionTypes.AiTool,
							id: 'call_123',
							metadata: {
								itemIndex: 0,
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: '4' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			const message = result[0].action.messageLog![0];
			// Should not have __gemini_function_call_thought_signatures__ when no signature
			expect(
				message.additional_kwargs?.__gemini_function_call_thought_signatures__,
			).toBeUndefined();
		});
	});

	describe('Anthropic parallel tool calls with a shared thinking block', () => {
		const buildToolResponse = (
			nodeName: string,
			id: string,
			input: IDataObject,
			anthropic: RequestResponseMetadata['anthropic'] | undefined,
			result: IDataObject,
		): NonNullable<EngineResponse<RequestResponseMetadata>['actionResponses']>[number] => ({
			action: {
				actionType: 'ExecutionNodeAction',
				nodeName,
				input,
				type: NodeConnectionTypes.AiTool,
				id,
				metadata: {
					itemIndex: 0,
					...(anthropic && { anthropic }),
				},
			},
			data: {
				data: {
					ai_tool: [[{ json: result }]],
				},
				executionTime: 0,
				startTime: 0,
				executionIndex: 0,
				source: [],
			},
		});

		it('should group parallel tool calls that share one thinking block', () => {
			// createEngineRequests copies one thinking block onto every tool call of the turn.
			const sharedThinking = {
				thinkingContent: '',
				thinkingType: 'thinking' as const,
				thinkingSignature: 'turn_signature_abc',
			};
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					buildToolResponse('Calculator', 'call_1', { expression: '2+2' }, sharedThinking, {
						result: '4',
					}),
					buildToolResponse('Weather', 'call_2', { location: 'NYC' }, sharedThinking, {
						temp: '72F',
					}),
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(2);

			expect(result[0].action.messageLog).toHaveLength(1);
			const sharedMessage = result[0].action.messageLog![0];
			expect(sharedMessage.content).toEqual([
				{ type: 'thinking', thinking: '', signature: 'turn_signature_abc' },
				{ type: 'tool_use', id: 'call_1', name: 'Calculator', input: { expression: '2+2' } },
				{ type: 'tool_use', id: 'call_2', name: 'Weather', input: { location: 'NYC' } },
			]);
			// Array content is the Anthropic payload. tool_calls stays empty.
			expect(sharedMessage.tool_calls).toEqual([]);

			expect(result[1].action.messageLog).toEqual([]);

			expect(result[0].action.toolCallId).toBe('call_1');
			expect(result[1].action.toolCallId).toBe('call_2');
			expect(result[0].observation).toBe(JSON.stringify([{ result: '4' }]));
			expect(result[1].observation).toBe(JSON.stringify([{ temp: '72F' }]));
		});

		it('should group parallel tool calls that share one redacted_thinking block', () => {
			const sharedThinking = {
				thinkingContent: 'redacted_payload',
				thinkingType: 'redacted_thinking' as const,
			};
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					buildToolResponse('Calculator', 'call_1', { expression: '2+2' }, sharedThinking, {
						result: '4',
					}),
					buildToolResponse('Weather', 'call_2', { location: 'NYC' }, sharedThinking, {
						temp: '72F',
					}),
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(2);
			expect(result[0].action.messageLog![0].content).toEqual([
				{ type: 'redacted_thinking', data: 'redacted_payload' },
				{ type: 'tool_use', id: 'call_1', name: 'Calculator', input: { expression: '2+2' } },
				{ type: 'tool_use', id: 'call_2', name: 'Weather', input: { location: 'NYC' } },
			]);
			expect(result[1].action.messageLog).toEqual([]);
		});

		it('should not group parallel tool calls whose thinking signatures differ', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					buildToolResponse(
						'Calculator',
						'call_1',
						{ expression: '2+2' },
						{ thinkingContent: '', thinkingType: 'thinking', thinkingSignature: 'sig_1' },
						{ result: '4' },
					),
					buildToolResponse(
						'Weather',
						'call_2',
						{ location: 'NYC' },
						{ thinkingContent: '', thinkingType: 'thinking', thinkingSignature: 'sig_2' },
						{ temp: '72F' },
					),
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(2);
			expect(result[0].action.messageLog).toHaveLength(1);
			expect(result[0].action.messageLog![0].content).toEqual([
				{ type: 'thinking', thinking: '', signature: 'sig_1' },
				{ type: 'tool_use', id: 'call_1', name: 'Calculator', input: { expression: '2+2' } },
			]);
			expect(result[1].action.messageLog).toHaveLength(1);
			expect(result[1].action.messageLog![0].content).toEqual([
				{ type: 'thinking', thinking: '', signature: 'sig_2' },
				{ type: 'tool_use', id: 'call_2', name: 'Weather', input: { location: 'NYC' } },
			]);
		});

		it('should not group when only some parallel tool calls carry a thinking block', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					buildToolResponse(
						'Calculator',
						'call_1',
						{ expression: '2+2' },
						{ thinkingContent: '', thinkingType: 'thinking', thinkingSignature: 'sig_1' },
						{ result: '4' },
					),
					buildToolResponse('Weather', 'call_2', { location: 'NYC' }, undefined, { temp: '72F' }),
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(2);
			expect(result[0].action.messageLog![0].content).toHaveLength(2);
			expect(result[1].action.messageLog).toHaveLength(1);
			expect(result[1].action.messageLog![0].content).toEqual([]);
			expect(result[1].action.messageLog![0].tool_calls).toHaveLength(1);
		});

		it('should keep a single tool call with a thinking block as an individual AIMessage', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					buildToolResponse(
						'Calculator',
						'call_1',
						{ expression: '2+2' },
						{ thinkingContent: '', thinkingType: 'thinking', thinkingSignature: 'sig_1' },
						{ result: '4' },
					),
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			expect(result[0].action.messageLog![0].content).toEqual([
				{ type: 'thinking', thinking: '', signature: 'sig_1' },
				{ type: 'tool_use', id: 'call_1', name: 'Calculator', input: { expression: '2+2' } },
			]);
		});

		it('should deduplicate repeated action responses with the same toolCallId in a batch', () => {
			const sharedThinking = {
				thinkingContent: '',
				thinkingType: 'thinking' as const,
				thinkingSignature: 'turn_signature_retry',
			};
			const duplicatedResponse = buildToolResponse(
				'Calculator',
				'call_dup_1',
				{ expression: '2+2' },
				sharedThinking,
				{ result: '4' },
			);
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [duplicatedResponse, duplicatedResponse],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(1);
			expect(result[0].action.toolCallId).toBe('call_dup_1');
			expect(result[0].action.messageLog).toHaveLength(1);
			expect(result[0].action.messageLog![0].content).toEqual([
				{ type: 'thinking', thinking: '', signature: 'turn_signature_retry' },
				{ type: 'tool_use', id: 'call_dup_1', name: 'Calculator', input: { expression: '2+2' } },
			]);
		});

		it('should keep parallel tool calls that share the placeholder "unknown" or empty toolCallId', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					buildToolResponse('Calculator', 'unknown', { expression: '1+1' }, {}, { result: '2' }),
					buildToolResponse('Calculator', 'unknown', { expression: '2+2' }, {}, { result: '4' }),
					buildToolResponse('Calculator', '', { expression: '3+3' }, {}, { result: '6' }),
					buildToolResponse('Calculator', '', { expression: '4+4' }, {}, { result: '8' }),
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result).toHaveLength(4);
			expect(result.map((s) => s.observation)).toEqual([
				'[{"result":"2"}]',
				'[{"result":"4"}]',
				'[{"result":"6"}]',
				'[{"result":"8"}]',
			]);
		});
	});

	describe('Anthropic thinking block tool arguments', () => {
		it('should replay the tool call arguments in the tool_use block', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'Research Agent',
							input: { topic: 'solar panels', depth: 2 },
							type: NodeConnectionTypes.AiTool,
							id: 'call_args_1',
							metadata: {
								itemIndex: 0,
								anthropic: {
									thinkingContent: 'I should research the topic.',
									thinkingType: 'thinking',
									thinkingSignature: 'sig_args',
								},
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { result: 'done' } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			const message = result[0].action.messageLog![0];
			expect(message.content[1]).toEqual({
				type: 'tool_use',
				id: 'call_args_1',
				name: 'Research_Agent',
				input: { topic: 'solar panels', depth: 2 },
			});
		});

		it('should omit the toolkit routing field from the replayed tool arguments', () => {
			const response: EngineResponse<RequestResponseMetadata> = {
				actionResponses: [
					{
						action: {
							actionType: 'ExecutionNodeAction',
							nodeName: 'MCP Client',
							input: { query: 'open tickets', tool: 'list_tickets' },
							type: NodeConnectionTypes.AiTool,
							id: 'call_mcp_1',
							metadata: {
								itemIndex: 0,
								anthropic: {
									thinkingContent: '',
									thinkingType: 'thinking',
									thinkingSignature: 'sig_mcp',
								},
							},
						},
						data: {
							data: {
								ai_tool: [[{ json: { tickets: [] } }]],
							},
							executionTime: 0,
							startTime: 0,
							executionIndex: 0,
							source: [],
						},
					},
				],
				metadata: {},
			};

			const result = buildSteps(response, itemIndex);

			expect(result[0].action.tool).toBe('list_tickets');
			expect(result[0].action.messageLog![0].content[1]).toEqual({
				type: 'tool_use',
				id: 'call_mcp_1',
				name: 'list_tickets',
				input: { query: 'open tickets' },
			});
		});
	});

	describe('Previous requests stored as JSON between rounds', () => {
		type ActionResponse = NonNullable<
			EngineResponse<RequestResponseMetadata>['actionResponses']
		>[number];

		const buildToolResponse = (
			nodeName: string,
			id: string,
			input: IDataObject,
			metadata: Partial<RequestResponseMetadata> = {},
		): ActionResponse => ({
			action: {
				actionType: 'ExecutionNodeAction',
				nodeName,
				input,
				type: NodeConnectionTypes.AiTool,
				id,
				metadata: { itemIndex: 0, ...metadata },
			},
			data: {
				data: { ai_tool: [[{ json: { result: 'ok' } }]] },
				executionTime: 0,
				startTime: 0,
				executionIndex: 0,
				source: [],
			},
		});

		/** Runs one round, then stores its steps as JSON the way engine v2 does. */
		const runRoundTrip = (firstRound: ActionResponse[]) => {
			const firstSteps = buildSteps({ actionResponses: firstRound, metadata: {} }, itemIndex);
			// eslint-disable-next-line n8n-local-rules/no-json-parse-json-stringify -- the test needs the exact JSON form that the round row stores
			const storedSteps = JSON.parse(JSON.stringify(firstSteps)) as ToolCallData[];
			const nextSteps = buildSteps(
				{
					actionResponses: [buildToolResponse('Next Tool', 'call_next', { query: 'next' })],
					metadata: { previousRequests: storedSteps },
				},
				itemIndex,
			);
			return { firstSteps, storedSteps, nextSteps };
		};

		it('should revive serialized AIMessages with their tool calls', () => {
			const { firstSteps, storedSteps, nextSteps } = runRoundTrip([
				buildToolResponse(
					'Calculator',
					'call_1',
					{ expression: '2+2' },
					{ modelText: 'Let me add.' },
				),
				buildToolResponse('Weather', 'call_2', { location: 'NYC' }),
			]);

			// JSON leaves plain objects in the stored payload
			expect(storedSteps[0].action.messageLog![0]).not.toBeInstanceOf(AIMessage);

			expect(nextSteps).toHaveLength(3);
			for (const index of [0, 1]) {
				const revived = nextSteps[index].action.messageLog![0];
				const original = firstSteps[index].action.messageLog![0];
				expect(revived).toBeInstanceOf(AIMessage);
				expect(revived.content).toEqual(original.content);
				expect(revived.tool_calls).toEqual(original.tool_calls);
				expect(revived.toDict()).toEqual(original.toDict());
			}
			expect(nextSteps[0].action.messageLog![0].content).toBe('Let me add.');
			expect(nextSteps[1].action.messageLog![0].tool_calls).toEqual([
				{ id: 'call_2', name: 'Weather', args: { location: 'NYC' }, type: 'tool_call' },
			]);
			expect(nextSteps[2].action.toolCallId).toBe('call_next');
		});

		it('should revive Anthropic thinking and redacted_thinking content blocks', () => {
			const { firstSteps, nextSteps } = runRoundTrip([
				buildToolResponse(
					'Calculator',
					'call_1',
					{ expression: '2+2' },
					{
						anthropic: {
							thinkingContent: 'I should add.',
							thinkingType: 'thinking',
							thinkingSignature: 'sig_1',
						},
					},
				),
				buildToolResponse(
					'Weather',
					'call_2',
					{ location: 'NYC' },
					{ anthropic: { thinkingContent: 'redacted_payload', thinkingType: 'redacted_thinking' } },
				),
			]);

			const thinkingMessage = nextSteps[0].action.messageLog![0];
			expect(thinkingMessage).toBeInstanceOf(AIMessage);
			expect(thinkingMessage.content).toEqual([
				{ type: 'thinking', thinking: 'I should add.', signature: 'sig_1' },
				{ type: 'tool_use', id: 'call_1', name: 'Calculator', input: { expression: '2+2' } },
			]);

			const redactedMessage = nextSteps[1].action.messageLog![0];
			expect(redactedMessage).toBeInstanceOf(AIMessage);
			expect(redactedMessage.content).toEqual([
				{ type: 'redacted_thinking', data: 'redacted_payload' },
				{ type: 'tool_use', id: 'call_2', name: 'Weather', input: { location: 'NYC' } },
			]);
			expect(redactedMessage.toDict()).toEqual(firstSteps[1].action.messageLog![0].toDict());
		});

		it('should revive a shared Anthropic message for parallel tool calls', () => {
			const anthropic = {
				thinkingContent: '',
				thinkingType: 'thinking' as const,
				thinkingSignature: 'turn_signature',
			};
			const { firstSteps, nextSteps } = runRoundTrip([
				buildToolResponse('Calculator', 'call_1', { expression: '2+2' }, { anthropic }),
				buildToolResponse('Weather', 'call_2', { location: 'NYC' }, { anthropic }),
			]);

			expect(nextSteps[0].action.messageLog![0]).toBeInstanceOf(AIMessage);
			expect(nextSteps[0].action.messageLog![0].toDict()).toEqual(
				firstSteps[0].action.messageLog![0].toDict(),
			);
			expect(nextSteps[1].action.messageLog).toEqual([]);
		});

		it('should keep Gemini thought signatures in additional_kwargs', () => {
			const google = { thoughtSignature: 'gemini_sig' };
			const { firstSteps, nextSteps } = runRoundTrip([
				buildToolResponse('Calculator', 'call_1', { expression: '2+2' }, { google }),
				buildToolResponse('Weather', 'call_2', { location: 'NYC' }, { google }),
			]);

			const revived = nextSteps[0].action.messageLog![0];
			expect(revived).toBeInstanceOf(AIMessage);
			expect(revived.additional_kwargs).toEqual(
				firstSteps[0].action.messageLog![0].additional_kwargs,
			);
			expect(revived.additional_kwargs.__gemini_function_call_thought_signatures__).toEqual({
				call_1: 'gemini_sig',
			});
			expect(revived.additional_kwargs.signatures).toEqual(['gemini_sig', '']);
			expect(revived.tool_calls).toHaveLength(2);
		});

		it('should keep DeepSeek reasoning_content in additional_kwargs', () => {
			const { nextSteps } = runRoundTrip([
				buildToolResponse(
					'Calculator',
					'call_1',
					{ expression: '2+2' },
					{ deepseek: { reasoningContent: 'Add the numbers.' } },
				),
			]);

			const revived = nextSteps[0].action.messageLog![0];
			expect(revived).toBeInstanceOf(AIMessage);
			expect(revived.additional_kwargs.reasoning_content).toBe('Add the numbers.');
			expect(revived.tool_calls).toHaveLength(1);
		});

		it('should return live AIMessages unchanged', () => {
			const firstSteps = buildSteps(
				{
					actionResponses: [buildToolResponse('Calculator', 'call_1', { expression: '2+2' })],
					metadata: {},
				},
				itemIndex,
			);

			const nextSteps = buildSteps(
				{ actionResponses: [], metadata: { previousRequests: firstSteps } },
				itemIndex,
			);

			expect(nextSteps[0].action.messageLog![0]).toBe(firstSteps[0].action.messageLog![0]);
		});

		it('should pass unrecognized messageLog entries through unchanged', () => {
			const mockMessage = { content: 'mock', tool_calls: [] };
			const serializedHumanMessage = {
				lc: 1,
				type: 'constructor',
				id: ['langchain_core', 'messages', 'HumanMessage'],
				kwargs: { content: 'hello' },
			};
			const serializedAIMessage = {
				lc: 1,
				type: 'constructor',
				id: ['langchain_core', 'messages', 'AIMessage'],
				kwargs: { content: 'hi', tool_calls: [] },
			};
			// Each entry breaks exactly one part of the serialized AIMessage shape
			const nearMisses = [
				{ ...serializedAIMessage, lc: 2 },
				{ ...serializedAIMessage, type: 'not_implemented' },
				{ ...serializedAIMessage, id: ['langchain_core', 'messages', 'AIMessage', 'extra'] },
				{ ...serializedAIMessage, id: ['other_lib', 'messages', 'AIMessage'] },
			];
			const previousRequests = [
				{
					action: {
						tool: 'previous_tool',
						toolInput: {},
						log: 'Previous log',
						messageLog: [
							mockMessage,
							serializedHumanMessage,
							null,
							...nearMisses,
						] as unknown as AIMessage[],
						toolCallId: 'call_prev',
						type: 'tool_call',
					},
					observation: 'previous result',
				},
			];

			const result = buildSteps({ actionResponses: [], metadata: { previousRequests } }, itemIndex);

			expect(result[0].action.messageLog![0]).toBe(mockMessage);
			expect(result[0].action.messageLog![1]).toBe(serializedHumanMessage);
			expect(result[0].action.messageLog![2]).toBeNull();
			nearMisses.forEach((nearMiss, index) => {
				expect(result[0].action.messageLog![3 + index]).toBe(nearMiss);
			});
		});

		it('should not mutate the stored payload', () => {
			const { storedSteps } = runRoundTrip([
				buildToolResponse('Calculator', 'call_1', { expression: '2+2' }),
			]);

			expect(storedSteps[0].action.messageLog![0]).not.toBeInstanceOf(AIMessage);
			expect(storedSteps[0].action.messageLog![0]).toMatchObject({ lc: 1, type: 'constructor' });
		});
	});
});
