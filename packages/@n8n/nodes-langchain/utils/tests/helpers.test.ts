import { DynamicTool, type Tool } from '@langchain/core/tools';
import { UserError } from '@n8n/errors';
import { StructuredToolkit } from 'n8n-core';
import { createMockExecuteFunction } from 'n8n-nodes-base/test/nodes/Helpers';
import { NodeOperationError } from 'n8n-workflow';
import type { ISupplyDataFunctions, IExecuteFunctions, INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';
import { z as z4 } from 'zod';
import { z } from 'zod/v3';

import {
	escapeSingleCurlyBrackets,
	getConnectedTools,
	getRequiredApiKey,
	mergeCustomHeaders,
	parseJsonParameter,
	unwrapNestedOutput,
	getSessionId,
} from '../helpers';
import { N8nTool } from '../N8nTool';

describe('parseJsonParameter', () => {
	it('should parse a JSON string', () => {
		expect(parseJsonParameter('{"a":1}', 'failed')).toEqual({ a: 1 });
	});

	it('should return an object value as-is', () => {
		const value = { type: 'object', properties: { a: { type: 'number' } } };
		expect(parseJsonParameter(value, 'failed')).toBe(value);
	});

	it('should return an array value as-is', () => {
		const value = ['vs_1', 'vs_2'];
		expect(parseJsonParameter(value, 'failed')).toBe(value);
	});

	it('should throw the given error message on invalid JSON', () => {
		expect(() => parseJsonParameter('not json', 'Failed to parse schema')).toThrow(
			'Failed to parse schema',
		);
	});
});

describe('escapeSingleCurlyBrackets', () => {
	it('should return undefined when input is undefined', () => {
		expect(escapeSingleCurlyBrackets(undefined)).toBeUndefined();
	});

	it('should escape single curly brackets', () => {
		expect(escapeSingleCurlyBrackets('Hello {world}')).toBe('Hello {{world}}');
		expect(escapeSingleCurlyBrackets('Test {value} here')).toBe('Test {{value}} here');
	});

	it('should not escape already double curly brackets', () => {
		expect(escapeSingleCurlyBrackets('Hello {{world}}')).toBe('Hello {{world}}');
		expect(escapeSingleCurlyBrackets('Test {{value}} here')).toBe('Test {{value}} here');
	});

	it('should handle mixed single and double curly brackets', () => {
		expect(escapeSingleCurlyBrackets('Hello {{world}} and {earth}')).toBe(
			'Hello {{world}} and {{earth}}',
		);
	});

	it('should handle empty string', () => {
		expect(escapeSingleCurlyBrackets('')).toBe('');
	});
	it('should handle string with no curly brackets', () => {
		expect(escapeSingleCurlyBrackets('Hello world')).toBe('Hello world');
	});

	it('should handle string with only opening curly bracket', () => {
		expect(escapeSingleCurlyBrackets('Hello { world')).toBe('Hello {{ world');
	});

	it('should handle string with only closing curly bracket', () => {
		expect(escapeSingleCurlyBrackets('Hello world }')).toBe('Hello world }}');
	});

	it('should handle string with multiple single curly brackets', () => {
		expect(escapeSingleCurlyBrackets('{Hello} {world}')).toBe('{{Hello}} {{world}}');
	});

	it('should handle string with alternating single and double curly brackets', () => {
		expect(escapeSingleCurlyBrackets('{a} {{b}} {c} {{d}}')).toBe('{{a}} {{b}} {{c}} {{d}}');
	});

	it('should handle string with curly brackets at the start and end', () => {
		expect(escapeSingleCurlyBrackets('{start} middle {end}')).toBe('{{start}} middle {{end}}');
	});

	it('should handle string with special characters', () => {
		expect(escapeSingleCurlyBrackets('Special {!@#$%^&*} chars')).toBe(
			'Special {{!@#$%^&*}} chars',
		);
	});

	it('should handle string with numbers in curly brackets', () => {
		expect(escapeSingleCurlyBrackets('Numbers {123} here')).toBe('Numbers {{123}} here');
	});

	it('should handle string with whitespace in curly brackets', () => {
		expect(escapeSingleCurlyBrackets('Whitespace {  } here')).toBe('Whitespace {{  }} here');
	});
	it('should handle multi-line input with single curly brackets', () => {
		const input = `
      Line 1 {test}
      Line 2 {another test}
      Line 3
    `;
		const expected = `
      Line 1 {{test}}
      Line 2 {{another test}}
      Line 3
    `;
		expect(escapeSingleCurlyBrackets(input)).toBe(expected);
	});

	it('should handle multi-line input with mixed single and double curly brackets', () => {
		const input = `
      {Line 1}
      {{Line 2}}
      Line {3} {{4}}
    `;
		const expected = `
      {{Line 1}}
      {{Line 2}}
      Line {{3}} {{4}}
    `;
		expect(escapeSingleCurlyBrackets(input)).toBe(expected);
	});

	it('should handle multi-line input with curly brackets at line starts and ends', () => {
		const input = `
      {Start of line 1
      End of line 2}
      {3} Line 3 {3}
    `;
		const expected = `
      {{Start of line 1
      End of line 2}}
      {{3}} Line 3 {{3}}
    `;
		expect(escapeSingleCurlyBrackets(input)).toBe(expected);
	});

	it('should handle multi-line input with nested curly brackets', () => {
		const input = `
      Outer {
        Inner {nested}
      }
    `;
		const expected = `
      Outer {{
        Inner {{nested}}
      }}
    `;
		expect(escapeSingleCurlyBrackets(input)).toBe(expected);
	});
	it('should handle string with triple uneven curly brackets - opening', () => {
		expect(escapeSingleCurlyBrackets('Hello {{{world}')).toBe('Hello {{{{world}}');
	});

	it('should handle string with triple uneven curly brackets - closing', () => {
		expect(escapeSingleCurlyBrackets('Hello world}}}')).toBe('Hello world}}}}');
	});

	it('should handle string with triple uneven curly brackets - mixed opening and closing', () => {
		expect(escapeSingleCurlyBrackets('{{{Hello}}} {world}}}')).toBe('{{{{Hello}}}} {{world}}}}');
	});

	it('should handle string with triple uneven curly brackets - multiple occurrences', () => {
		expect(escapeSingleCurlyBrackets('{{{a}}} {{b}}} {{{c}')).toBe('{{{{a}}}} {{b}}}} {{{{c}}');
	});

	it('should handle multi-line input with triple uneven curly brackets', () => {
		const input = `
					{{{Line 1}
					Line 2}}}
					{{{3}}} Line 3 {{{4
			`;
		const expected = `
					{{{{Line 1}}
					Line 2}}}}
					{{{{3}}}} Line 3 {{{{4
			`;
		expect(escapeSingleCurlyBrackets(input)).toBe(expected);
	});
});

describe('getConnectedTools', () => {
	let mockExecuteFunctions: IExecuteFunctions;
	let mockNode: INode;
	let mockN8nTool: N8nTool;

	beforeEach(() => {
		mockNode = {
			id: 'test-node',
			name: 'Test Node',
			type: 'test',
			typeVersion: 1,
			position: [0, 0] as [number, number],
			parameters: {},
		};

		mockExecuteFunctions = createMockExecuteFunction({}, mockNode);
		// Add getParentNodes mock for metadata functionality
		mockExecuteFunctions.getParentNodes = vi.fn().mockReturnValue([]);

		mockN8nTool = new N8nTool(mockExecuteFunctions as unknown as ISupplyDataFunctions, {
			name: 'Dummy Tool',
			description: 'A dummy tool for testing',
			func: vi.fn(),
			schema: z.object({
				foo: z.string(),
			}),
		});
	});

	it('should return empty array when no tools are connected', async () => {
		mockExecuteFunctions.getInputConnectionData = vi.fn().mockResolvedValue([]);

		const tools = await getConnectedTools(mockExecuteFunctions, true);
		expect(tools).toEqual([]);
	});

	it('should return tools without modification when enforceUniqueNames is false', async () => {
		const mockTools = [
			{ name: 'tool1', description: 'desc1' },
			{ name: 'tool1', description: 'desc2' }, // Duplicate name
		];

		mockExecuteFunctions.getInputConnectionData = vi.fn().mockResolvedValue(mockTools);

		const tools = await getConnectedTools(mockExecuteFunctions, false);
		expect(tools).toEqual(mockTools);
	});

	it('should throw error when duplicate tool names exist and enforceUniqueNames is true', async () => {
		const mockTools = [
			{ name: 'tool1', description: 'desc1' },
			{ name: 'tool1', description: 'desc2' },
		];

		mockExecuteFunctions.getInputConnectionData = vi.fn().mockResolvedValue(mockTools);

		await expect(getConnectedTools(mockExecuteFunctions, true)).rejects.toThrow(NodeOperationError);
	});

	it('keeps the schema of a tool with a zod 4 schema', async () => {
		const schema = z4.object({ foo: z4.string() });
		const mockTools = [{ name: 'tool1', description: 'desc1', schema }];

		mockExecuteFunctions.getInputConnectionData = vi.fn().mockResolvedValue(mockTools);

		const tools = await getConnectedTools(mockExecuteFunctions, true, false);
		expect((tools[0] as unknown as { schema: unknown }).schema).toBe(schema);
	});

	it('should escape curly brackets in tool descriptions when escapeCurlyBrackets is true', async () => {
		const mockTools = [{ name: 'tool1', description: 'Test {value}' }] as Tool[];

		mockExecuteFunctions.getInputConnectionData = vi.fn().mockResolvedValue(mockTools);

		const tools = await getConnectedTools(mockExecuteFunctions, true, false, true);
		expect(tools[0].description).toBe('Test {{value}}');
	});

	it('should convert N8nTool to dynamic tool when convertStructuredTool is true', async () => {
		const mockDynamicTool = new DynamicTool({
			name: 'dynamicTool',
			description: 'desc',
			func: vi.fn(),
		});
		const asDynamicToolSpy = vi.fn().mockReturnValue(mockDynamicTool);
		mockN8nTool.asDynamicTool = asDynamicToolSpy;

		mockExecuteFunctions.getInputConnectionData = vi.fn().mockResolvedValue([mockN8nTool]);

		const tools = await getConnectedTools(mockExecuteFunctions, true, true);
		expect(asDynamicToolSpy).toHaveBeenCalled();
		expect(tools[0]).toEqual(mockDynamicTool);
	});

	it('should not convert N8nTool when convertStructuredTool is false', async () => {
		mockExecuteFunctions.getInputConnectionData = vi.fn().mockResolvedValue([mockN8nTool]);

		const tools = await getConnectedTools(mockExecuteFunctions, true, false);
		expect(tools[0]).toBe(mockN8nTool);
	});

	it('should flatten tools from a toolkit', async () => {
		const mockTools = [
			{ name: 'tool1', description: 'desc1' },

			new StructuredToolkit([
				{ name: 'toolkitTool1', description: 'toolkitToolDesc1' },
				{ name: 'toolkitTool2', description: 'toolkitToolDesc2' },
			] as any),
		];

		mockExecuteFunctions.getInputConnectionData = vi.fn().mockResolvedValue(mockTools);

		const tools = await getConnectedTools(mockExecuteFunctions, false);
		expect(tools).toEqual([
			{
				name: 'tool1',
				description: 'desc1',
				metadata: { isFromToolkit: false, sourceNodeName: 'tool1' },
			},
			{
				name: 'toolkitTool1',
				description: 'toolkitToolDesc1',
				metadata: { isFromToolkit: true, sourceNodeName: 'toolkitTool1' },
			},
			{
				name: 'toolkitTool2',
				description: 'toolkitToolDesc2',
				metadata: { isFromToolkit: true, sourceNodeName: 'toolkitTool2' },
			},
		]);
	});

	it('should add metadata to all tools with source node information', async () => {
		const mockParentNodes = [{ name: 'RegularTool' }, { name: 'MCP Client Tool' }];
		const mockTools = [
			{ name: 'tool1', description: 'desc1' },
			new StructuredToolkit([
				{ name: 'toolkitTool1', description: 'toolkitToolDesc1' },
				{ name: 'toolkitTool2', description: 'toolkitToolDesc2' },
			] as any),
		];

		mockExecuteFunctions.getInputConnectionData = vi.fn().mockResolvedValue(mockTools);
		mockExecuteFunctions.getParentNodes = vi.fn().mockReturnValue(mockParentNodes);

		const tools = await getConnectedTools(mockExecuteFunctions, false);

		expect(tools).toHaveLength(3);

		// Regular tool should have metadata with isFromToolkit: false
		expect(tools[0].name).toBe('tool1');
		expect(tools[0].metadata).toEqual({
			isFromToolkit: false,
			sourceNodeName: 'RegularTool',
		});

		// Toolkit tools should have metadata with isFromToolkit: true
		expect(tools[1].name).toBe('toolkitTool1');
		expect(tools[1].metadata).toEqual({
			isFromToolkit: true,
			sourceNodeName: 'MCP Client Tool',
		});

		expect(tools[2].name).toBe('toolkitTool2');
		expect(tools[2].metadata).toEqual({
			isFromToolkit: true,
			sourceNodeName: 'MCP Client Tool',
		});
	});

	it('should preserve existing metadata when adding toolkit metadata', async () => {
		const mockParentNodes = [{ name: 'MCP Client Tool' }];
		const mockTools = [
			new StructuredToolkit([
				{ name: 'toolkitTool1', description: 'desc1', metadata: { customField: 'value' } },
			] as any),
		];

		mockExecuteFunctions.getInputConnectionData = vi.fn().mockResolvedValue(mockTools);
		mockExecuteFunctions.getParentNodes = vi.fn().mockReturnValue(mockParentNodes);

		const tools = await getConnectedTools(mockExecuteFunctions, false);

		expect(tools[0].metadata).toEqual({
			customField: 'value',
			isFromToolkit: true,
			sourceNodeName: 'MCP Client Tool',
		});
	});

	describe('toolkit detection across duplicated n8n-core copies', () => {
		class ForeignStructuredToolkit {
			constructor(readonly tools: Tool[]) {}

			getTools(): Tool[] {
				return this.tools;
			}
		}

		it('should flatten a toolkit whose class identity differs from the local StructuredToolkit', async () => {
			const gatedTool = { name: 'gmail_send', description: 'Send an email' } as Tool;

			mockExecuteFunctions.getInputConnectionData = vi
				.fn()
				.mockResolvedValue([new ForeignStructuredToolkit([gatedTool])]);
			mockExecuteFunctions.getParentNodes = vi.fn().mockReturnValue([{ name: 'Gmail HITL' }]);

			const tools = await getConnectedTools(mockExecuteFunctions, false);

			expect(tools).toHaveLength(1);
			expect(tools[0].name).toBe('gmail_send');
			expect(tools[0].metadata).toEqual({
				isFromToolkit: true,
				sourceNodeName: 'Gmail HITL',
			});
		});

		it('should keep plain tools untouched when connected alongside a foreign-identity toolkit', async () => {
			const directTool = { name: 'direct_tool', description: 'Direct tool' } as Tool;
			const gatedTool1 = { name: 'gated_tool_1', description: 'Gated tool 1' } as Tool;
			const gatedTool2 = { name: 'gated_tool_2', description: 'Gated tool 2' } as Tool;

			mockExecuteFunctions.getInputConnectionData = vi
				.fn()
				.mockResolvedValue([directTool, new ForeignStructuredToolkit([gatedTool1, gatedTool2])]);
			mockExecuteFunctions.getParentNodes = vi
				.fn()
				.mockReturnValue([{ name: 'Direct Tool' }, { name: 'Gmail HITL' }]);

			const tools = await getConnectedTools(mockExecuteFunctions, false);

			expect(tools.map((tool) => tool.name)).toEqual([
				'direct_tool',
				'gated_tool_1',
				'gated_tool_2',
			]);
			expect(tools[0].metadata).toEqual({
				isFromToolkit: false,
				sourceNodeName: 'Direct Tool',
			});
			expect(tools[1].metadata).toEqual({
				isFromToolkit: true,
				sourceNodeName: 'Gmail HITL',
			});
			expect(tools[2].metadata).toEqual({
				isFromToolkit: true,
				sourceNodeName: 'Gmail HITL',
			});
		});

		it('should fall back to the tool name when no parent node is found for a toolkit', async () => {
			const gatedTool = { name: 'gmail_send', description: 'Send an email' } as Tool;

			mockExecuteFunctions.getInputConnectionData = vi
				.fn()
				.mockResolvedValue([new ForeignStructuredToolkit([gatedTool])]);
			mockExecuteFunctions.getParentNodes = vi.fn().mockReturnValue([]);

			const tools = await getConnectedTools(mockExecuteFunctions, false);

			expect(tools).toHaveLength(1);
			expect(tools[0].metadata).toEqual({
				isFromToolkit: true,
				sourceNodeName: 'gmail_send',
			});
		});
	});

	it('should map source node names correctly when a disabled tool node is still connected', async () => {
		// getParentNodes returns ALL parents including disabled ones,
		// while getInputConnectionData filters disabled nodes out.
		// getConnectedTools must skip disabled parents to keep the index in sync.
		const mockParentNodes = [
			{ name: 'Tool Alpha', disabled: false },
			{ name: 'Tool Bravo', disabled: true },
			{ name: 'Tool Charlie', disabled: false },
		];
		const mockTools = [
			{ name: 'alpha', description: 'desc-alpha' },
			{ name: 'charlie', description: 'desc-charlie' },
		];

		mockExecuteFunctions.getInputConnectionData = vi.fn().mockResolvedValue(mockTools);
		mockExecuteFunctions.getParentNodes = vi.fn().mockReturnValue(mockParentNodes);

		const tools = await getConnectedTools(mockExecuteFunctions, false);

		expect(tools).toHaveLength(2);
		expect(tools[0].name).toBe('alpha');
		expect(tools[0].metadata).toEqual({
			isFromToolkit: false,
			sourceNodeName: 'Tool Alpha',
		});
		expect(tools[1].name).toBe('charlie');
		expect(tools[1].metadata).toEqual({
			isFromToolkit: false,
			sourceNodeName: 'Tool Charlie',
		});
	});

	describe('source node ID metadata', () => {
		it('should record the source node ID next to the source node name', async () => {
			const mockParentNodes = [
				{ id: 'a1b2c3d4-0000-0000-0000-000000000001', name: 'RegularTool' },
				{ id: 'a1b2c3d4-0000-0000-0000-000000000002', name: 'MCP Client Tool' },
			];
			const mockTools = [
				{ name: 'tool1', description: 'desc1' },
				new StructuredToolkit([
					{ name: 'toolkitTool1', description: 'toolkitToolDesc1' },
					{ name: 'toolkitTool2', description: 'toolkitToolDesc2' },
				] as any),
			];

			mockExecuteFunctions.getInputConnectionData = vi.fn().mockResolvedValue(mockTools);
			mockExecuteFunctions.getParentNodes = vi.fn().mockReturnValue(mockParentNodes);

			const tools = await getConnectedTools(mockExecuteFunctions, false);

			expect(tools[0].metadata).toEqual({
				isFromToolkit: false,
				sourceNodeName: 'RegularTool',
				sourceNodeId: 'a1b2c3d4-0000-0000-0000-000000000001',
			});
			// Every tool of a toolkit points back to the single node that produced them.
			expect(tools[1].metadata).toEqual({
				isFromToolkit: true,
				sourceNodeName: 'MCP Client Tool',
				sourceNodeId: 'a1b2c3d4-0000-0000-0000-000000000002',
			});
			expect(tools[2].metadata).toEqual({
				isFromToolkit: true,
				sourceNodeName: 'MCP Client Tool',
				sourceNodeId: 'a1b2c3d4-0000-0000-0000-000000000002',
			});
		});

		it('should keep the source node ID unchanged when the source node is renamed', async () => {
			const sourceNodeId = 'a1b2c3d4-0000-0000-0000-000000000001';
			const connectTool = async (parentNodeName: string) => {
				mockExecuteFunctions.getInputConnectionData = vi
					.fn()
					.mockResolvedValue([{ name: 'tool1', description: 'desc1' }]);
				mockExecuteFunctions.getParentNodes = vi
					.fn()
					.mockReturnValue([{ id: sourceNodeId, name: parentNodeName }]);

				const tools = await getConnectedTools(mockExecuteFunctions, false);
				return tools[0].metadata;
			};

			const before = await connectTool('Weather Tool');
			const after = await connectTool('Forecast Tool');

			expect(before?.sourceNodeName).toBe('Weather Tool');
			expect(after?.sourceNodeName).toBe('Forecast Tool');
			expect(before?.sourceNodeId).toBe(sourceNodeId);
			expect(after?.sourceNodeId).toBe(sourceNodeId);
		});

		it('should not corrupt source node ID or name when a disabled tool node is still connected', async () => {
			// getParentNodes returns ALL parents including disabled ones, while
			// getInputConnectionData filters disabled nodes out. Both metadata fields
			// must stay aligned with the tools that actually arrived.
			const mockParentNodes = [
				{ id: 'node-alpha', name: 'Tool Alpha', disabled: false },
				{ id: 'node-bravo', name: 'Tool Bravo', disabled: true },
				{ id: 'node-charlie', name: 'Tool Charlie', disabled: false },
			];
			const mockTools = [
				{ name: 'alpha', description: 'desc-alpha' },
				{ name: 'charlie', description: 'desc-charlie' },
			];

			mockExecuteFunctions.getInputConnectionData = vi.fn().mockResolvedValue(mockTools);
			mockExecuteFunctions.getParentNodes = vi.fn().mockReturnValue(mockParentNodes);

			const tools = await getConnectedTools(mockExecuteFunctions, false);

			expect(tools).toHaveLength(2);
			expect(tools[0].metadata).toEqual({
				isFromToolkit: false,
				sourceNodeName: 'Tool Alpha',
				sourceNodeId: 'node-alpha',
			});
			expect(tools[1].metadata).toEqual({
				isFromToolkit: false,
				sourceNodeName: 'Tool Charlie',
				sourceNodeId: 'node-charlie',
			});
		});

		it('should leave the source node ID unset when no parent node is found', async () => {
			mockExecuteFunctions.getInputConnectionData = vi
				.fn()
				.mockResolvedValue([{ name: 'tool1', description: 'desc1' }]);
			mockExecuteFunctions.getParentNodes = vi.fn().mockReturnValue([]);

			const tools = await getConnectedTools(mockExecuteFunctions, false);

			expect(tools[0].metadata?.sourceNodeName).toBe('tool1');
			expect(tools[0].metadata?.sourceNodeId).toBeUndefined();
		});
	});
});

describe('unwrapNestedOutput', () => {
	it('should unwrap doubly nested output', () => {
		const input = {
			output: {
				output: {
					text: 'Hello world',
					confidence: 0.95,
				},
			},
		};

		const expected = {
			output: {
				text: 'Hello world',
				confidence: 0.95,
			},
		};

		expect(unwrapNestedOutput(input)).toEqual(expected);
	});

	it('should not modify regular output object', () => {
		const input = {
			output: {
				text: 'Hello world',
				confidence: 0.95,
			},
		};

		expect(unwrapNestedOutput(input)).toEqual(input);
	});

	it('should not modify object without output property', () => {
		const input = {
			result: 'success',
			data: {
				text: 'Hello world',
			},
		};

		expect(unwrapNestedOutput(input)).toEqual(input);
	});

	it('should not modify when output is not an object', () => {
		const input = {
			output: 'Hello world',
		};

		expect(unwrapNestedOutput(input)).toEqual(input);
	});

	it('should not modify when object has multiple properties', () => {
		const input = {
			output: {
				output: {
					text: 'Hello world',
				},
			},
			meta: {
				timestamp: 123456789,
			},
		};

		expect(unwrapNestedOutput(input)).toEqual(input);
	});

	it('should not modify when inner output has multiple properties', () => {
		const input = {
			output: {
				output: {
					text: 'Hello world',
				},
				meta: {
					timestamp: 123456789,
				},
			},
		};

		expect(unwrapNestedOutput(input)).toEqual(input);
	});

	it('should handle null values properly', () => {
		const input = {
			output: null,
		};

		expect(unwrapNestedOutput(input)).toEqual(input);
	});

	it('should handle empty object values properly', () => {
		const input = {
			output: {},
		};

		expect(unwrapNestedOutput(input)).toEqual(input);
	});
});

describe('getSessionId', () => {
	let mockCtx: any;

	beforeEach(() => {
		mockCtx = {
			getNodeParameter: vi.fn(),
			evaluateExpression: vi.fn(),
			getChatTrigger: vi.fn(),
			getNode: vi.fn(),
		};
	});

	it('should retrieve sessionId from bodyData', () => {
		mockCtx.getBodyData = vi.fn();
		mockCtx.getNodeParameter.mockReturnValue('fromInput');
		mockCtx.getBodyData.mockReturnValue({ sessionId: '12345' });

		const sessionId = getSessionId(mockCtx, 0);
		expect(sessionId).toBe('12345');
	});

	it('should reject a non-primitive sessionId from bodyData', () => {
		mockCtx.getBodyData = vi.fn();
		mockCtx.getNodeParameter.mockReturnValue('fromInput');
		mockCtx.getBodyData.mockReturnValue({ sessionId: { $ne: null } });

		expect(() => getSessionId(mockCtx, 0)).toThrow(NodeOperationError);
	});

	it('should reject an array sessionId from bodyData', () => {
		mockCtx.getBodyData = vi.fn();
		mockCtx.getNodeParameter.mockReturnValue('fromInput');
		mockCtx.getBodyData.mockReturnValue({ sessionId: [{ $regex: '^a' }] });

		expect(() => getSessionId(mockCtx, 0)).toThrow(NodeOperationError);
	});

	it('should coerce a numeric sessionId from bodyData to a string', () => {
		mockCtx.getBodyData = vi.fn();
		mockCtx.getNodeParameter.mockReturnValue('fromInput');
		mockCtx.getBodyData.mockReturnValue({ sessionId: 12345 });

		const sessionId = getSessionId(mockCtx, 0);
		expect(sessionId).toBe('12345');
	});

	it('should coerce a boolean sessionId from bodyData to a string', () => {
		mockCtx.getBodyData = vi.fn();
		mockCtx.getNodeParameter.mockReturnValue('fromInput');
		mockCtx.getBodyData.mockReturnValue({ sessionId: false });

		const sessionId = getSessionId(mockCtx, 0);
		expect(sessionId).toBe('false');
	});

	it('should throw "No session ID found" for a null sessionId from bodyData', () => {
		mockCtx.getBodyData = vi.fn();
		mockCtx.getNodeParameter.mockReturnValue('fromInput');
		mockCtx.getBodyData.mockReturnValue({ sessionId: null });

		expect(() => getSessionId(mockCtx, 0)).toThrow(NodeOperationError);
	});

	it('should reject a non-primitive sessionId resolved from an expression', () => {
		mockCtx.getNodeParameter.mockReturnValue('fromInput');
		mockCtx.evaluateExpression.mockReturnValue({ $ne: null });

		expect(() => getSessionId(mockCtx, 0)).toThrow(NodeOperationError);
	});

	it('should retrieve sessionId from chat trigger', () => {
		mockCtx.getNodeParameter.mockReturnValue('fromInput');
		mockCtx.evaluateExpression.mockReturnValueOnce(undefined);
		mockCtx.getChatTrigger.mockReturnValue({ name: 'chatTrigger' });
		mockCtx.evaluateExpression.mockReturnValueOnce('67890');
		const sessionId = getSessionId(mockCtx, 0);
		expect(sessionId).toBe('67890');
	});

	it('should throw error if sessionId is not found', () => {
		mockCtx.getNodeParameter.mockReturnValue('fromInput');
		mockCtx.evaluateExpression.mockReturnValue(undefined);
		mockCtx.getChatTrigger.mockReturnValue(undefined);

		expect(() => getSessionId(mockCtx, 0)).toThrow(NodeOperationError);
	});

	it('should use custom sessionId if provided', () => {
		mockCtx.getNodeParameter.mockReturnValueOnce('custom').mockReturnValueOnce('customSessionId');

		const sessionId = getSessionId(mockCtx, 0);
		expect(sessionId).toBe('customSessionId');
	});

	it('should NOT scope sessionId when typeVersion is below the threshold for the node type', () => {
		mockCtx.getNodeParameter.mockReturnValue('fromInput');
		mockCtx.evaluateExpression.mockReturnValue('abc');
		mockCtx.getNode.mockReturnValue({
			name: 'Memory 1',
			type: '@n8n/n8n-nodes-langchain.memoryBufferWindow',
			typeVersion: 1.3,
		});

		const sessionId = getSessionId(mockCtx, 0);
		expect(sessionId).toBe('abc');
	});

	it('should scope sessionId with node name when typeVersion is at the threshold', () => {
		mockCtx.getNodeParameter.mockReturnValue('fromInput');
		mockCtx.evaluateExpression.mockReturnValue('abc');
		mockCtx.getNode.mockReturnValue({
			name: 'Memory 1',
			type: '@n8n/n8n-nodes-langchain.memoryBufferWindow',
			typeVersion: 1.4,
		});

		const sessionId = getSessionId(mockCtx, 0);
		expect(sessionId).toBe('abc__Memory_1');
	});

	it('should scope sessionId with node name when node is not among the listed ones', () => {
		mockCtx.getNodeParameter.mockReturnValue('fromInput');
		mockCtx.evaluateExpression.mockReturnValue('abc');
		mockCtx.getNode.mockReturnValue({
			name: 'Memory 1',
			type: '@n8n/n8n-nodes-langchain.memoryDevNull',
			typeVersion: 1,
		});

		const sessionId = getSessionId(mockCtx, 0);
		expect(sessionId).toBe('abc__Memory_1');
	});

	it('should produce distinct sessionIds for two nodes with the same input sessionId', () => {
		mockCtx.getNodeParameter.mockReturnValue('fromInput');
		mockCtx.evaluateExpression.mockReturnValue('abc');

		mockCtx.getNode.mockReturnValue({
			name: 'Memory 1',
			type: '@n8n/n8n-nodes-langchain.memoryBufferWindow',
			typeVersion: 1.4,
		});
		const sessionId1 = getSessionId(mockCtx, 0);

		mockCtx.getNode.mockReturnValue({
			name: 'Memory 2',
			type: '@n8n/n8n-nodes-langchain.memoryBufferWindow',
			typeVersion: 1.4,
		});
		const sessionId2 = getSessionId(mockCtx, 0);

		expect(sessionId1).toBe('abc__Memory_1');
		expect(sessionId2).toBe('abc__Memory_2');
	});

	it('should sanitize node name characters unsafe for memory backends', () => {
		mockCtx.getNodeParameter.mockReturnValue('fromInput');
		mockCtx.evaluateExpression.mockReturnValue('abc');
		mockCtx.getNode.mockReturnValue({
			name: 'Memory (main)/v2',
			type: '@n8n/n8n-nodes-langchain.memoryBufferWindow',
			typeVersion: 1.4,
		});

		const sessionId = getSessionId(mockCtx, 0);
		expect(sessionId).toBe('abc__Memory__main__v2');
		expect(sessionId).toMatch(/^[A-Za-z0-9_-]+$/);
	});

	it('should preserve safe characters (alphanumeric, underscore, hyphen) unchanged', () => {
		mockCtx.getNodeParameter.mockReturnValue('fromInput');
		mockCtx.evaluateExpression.mockReturnValue('abc');
		mockCtx.getNode.mockReturnValue({
			name: 'memory_main-v2',
			type: '@n8n/n8n-nodes-langchain.memoryBufferWindow',
			typeVersion: 1.4,
		});

		const sessionId = getSessionId(mockCtx, 0);
		expect(sessionId).toBe('abc__memory_main-v2');
	});

	it('should NOT scope when sessionIdType is customKey, even on new typeVersion', () => {
		mockCtx.getNodeParameter.mockReturnValueOnce('customKey').mockReturnValueOnce('my-key');
		mockCtx.getNode.mockReturnValue({
			name: 'Memory 1',
			type: '@n8n/n8n-nodes-langchain.memoryBufferWindow',
			typeVersion: 1.4,
		});

		const sessionId = getSessionId(mockCtx, 0);
		expect(sessionId).toBe('my-key');
	});

	it('should still throw if sessionId is missing on new typeVersion', () => {
		mockCtx.getNodeParameter.mockReturnValue('fromInput');
		mockCtx.evaluateExpression.mockReturnValue(undefined);
		mockCtx.getChatTrigger.mockReturnValue(undefined);
		mockCtx.getNode.mockReturnValue({
			name: 'Memory 1',
			type: '@n8n/n8n-nodes-langchain.memoryBufferWindow',
			typeVersion: 1.4,
		});

		expect(() => getSessionId(mockCtx, 0)).toThrow(NodeOperationError);
	});
});

describe('mergeCustomHeaders', () => {
	it('should merge custom header when credential has header enabled', () => {
		const credentials = {
			apiKey: 'test-key',
			header: true,
			headerName: 'X-Custom-Header',
			headerValue: 'custom-value',
		};
		const defaultHeaders = { 'Content-Type': 'application/json' };

		const result = mergeCustomHeaders(credentials, defaultHeaders);

		expect(result).toEqual({
			'Content-Type': 'application/json',
			'X-Custom-Header': 'custom-value',
		});
	});

	it('should return original headers when header option is disabled', () => {
		const credentials = {
			apiKey: 'test-key',
			header: false,
			headerName: 'X-Custom-Header',
			headerValue: 'custom-value',
		};
		const defaultHeaders = { 'Content-Type': 'application/json' };

		const result = mergeCustomHeaders(credentials, defaultHeaders);

		expect(result).toEqual({ 'Content-Type': 'application/json' });
	});

	it('should return original headers when headerName is empty', () => {
		const credentials = {
			apiKey: 'test-key',
			header: true,
			headerName: '',
			headerValue: 'custom-value',
		};
		const defaultHeaders = { 'Content-Type': 'application/json' };

		const result = mergeCustomHeaders(credentials, defaultHeaders);

		expect(result).toEqual({ 'Content-Type': 'application/json' });
	});

	it('should return original headers when headerName is not a string', () => {
		const credentials = {
			apiKey: 'test-key',
			header: true,
			headerName: 123,
			headerValue: 'custom-value',
		};
		const defaultHeaders = { 'Content-Type': 'application/json' };

		const result = mergeCustomHeaders(credentials, defaultHeaders);

		expect(result).toEqual({ 'Content-Type': 'application/json' });
	});

	it('should return original headers when headerValue is not a string', () => {
		const credentials = {
			apiKey: 'test-key',
			header: true,
			headerName: 'X-Custom-Header',
			headerValue: 123,
		};
		const defaultHeaders = { 'Content-Type': 'application/json' };

		const result = mergeCustomHeaders(credentials, defaultHeaders);

		expect(result).toEqual({ 'Content-Type': 'application/json' });
	});

	it('should return original headers when credential has no header properties', () => {
		const credentials = {
			apiKey: 'test-key',
		};
		const defaultHeaders = { 'Content-Type': 'application/json' };

		const result = mergeCustomHeaders(credentials, defaultHeaders);

		expect(result).toEqual({ 'Content-Type': 'application/json' });
	});

	it('should handle empty defaultHeaders', () => {
		const credentials = {
			apiKey: 'test-key',
			header: true,
			headerName: 'X-Api-Key',
			headerValue: 'my-api-key',
		};

		const result = mergeCustomHeaders(credentials, {});

		expect(result).toEqual({ 'X-Api-Key': 'my-api-key' });
	});

	it('should override existing header with same name', () => {
		const credentials = {
			apiKey: 'test-key',
			header: true,
			headerName: 'Authorization',
			headerValue: 'Bearer new-token',
		};
		const defaultHeaders = { Authorization: 'Bearer old-token' };

		const result = mergeCustomHeaders(credentials, defaultHeaders);

		expect(result).toEqual({ Authorization: 'Bearer new-token' });
	});

	it('rejects a custom header name or value that HTTP headers cannot carry', () => {
		const valueError = () =>
			mergeCustomHeaders({ header: true, headerName: 'X-Custom', headerValue: 'value\u202f' }, {});
		const nameError = () =>
			mergeCustomHeaders({ header: true, headerName: 'X-\u044f', headerValue: 'value' }, {});

		expect(valueError).toThrow(UserError);
		expect(nameError).toThrow(UserError);
		expect(valueError).toThrow(/cannot be sent in an HTTP header/);
	});
});

describe('getRequiredApiKey', () => {
	const node = mock<INode>();

	it('should return the API key', () => {
		expect(getRequiredApiKey(node, 'key')).toBe('key');
	});

	it.each([[''], ['   '], [undefined], [null], [123]])('should throw for %j', (apiKey) => {
		expect(() => getRequiredApiKey(node, apiKey)).toThrow(NodeOperationError);
	});

	it('rejects an API key that HTTP headers cannot carry', () => {
		expect(() => getRequiredApiKey(node, 'sk-test\u202f')).toThrow(NodeOperationError);
		expect(() => getRequiredApiKey(node, 'sk-test\u2060')).toThrow(
			/cannot be sent in an HTTP header/,
		);
	});
});
