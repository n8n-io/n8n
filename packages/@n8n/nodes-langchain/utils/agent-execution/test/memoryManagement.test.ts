import type { BaseChatMemory } from '@langchain/classic/memory';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { BaseMessage } from '@langchain/core/messages';
import {
	HumanMessage,
	AIMessage,
	SystemMessage,
	ToolMessage,
	mapStoredMessagesToChatMessages,
	trimMessages,
} from '@langchain/core/messages';
import type { Mock, Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';

import {
	loadMemory,
	saveToMemory,
	buildToolContext,
	extractToolCallId,
	buildMessagesFromSteps,
	cleanupOrphanedMessages,
	removeEmptyTurns,
	convertToolMessagesToText,
} from '../memoryManagement';
import type { ToolCallData } from '../types';

vi.mock('@langchain/core/messages', async () => ({
	...(await vi.importActual('@langchain/core/messages')),
	trimMessages: vi.fn(),
}));

describe('memoryManagement', () => {
	let mockMemory: Mocked<BaseChatMemory>;
	let mockModel: Mocked<BaseChatModel>;

	beforeEach(() => {
		vi.clearAllMocks();
		mockMemory = mock<BaseChatMemory>();
		mockModel = mock<BaseChatModel>();
	});

	describe('loadMemory', () => {
		it('should return undefined when no memory is provided', async () => {
			const result = await loadMemory(undefined);
			expect(result).toBeUndefined();
		});

		it('should load chat history from memory', async () => {
			const chatHistory = [new HumanMessage('Hello'), new AIMessage('Hi there!')];
			mockMemory.loadMemoryVariables.mockResolvedValue({ chat_history: chatHistory });

			const result = await loadMemory(mockMemory);

			expect(result).toEqual(chatHistory);
			expect(mockMemory.loadMemoryVariables).toHaveBeenCalledWith({});
		});

		it('should return empty array when chat_history is not present', async () => {
			mockMemory.loadMemoryVariables.mockResolvedValue({});

			const result = await loadMemory(mockMemory);

			expect(result).toEqual([]);
		});

		it('should drop a turn with an empty human message so history starts with a human message', async () => {
			// Shape from GH #39670: the provider rejects messages.0 with empty user content
			const chatHistory = [
				new HumanMessage(''),
				new AIMessage('Stale answer'),
				new HumanMessage('Price today?'),
				new AIMessage('42 EUR/MWh'),
			];
			mockMemory.loadMemoryVariables.mockResolvedValue({ chat_history: chatHistory });

			const result = await loadMemory(mockMemory);

			expect(result).toEqual(chatHistory.slice(2));
		});

		it('should drop a tool call turn with an empty final AI message and keep the other turns', async () => {
			const toolCallMessage = new AIMessage({
				content: '',
				tool_calls: [{ id: 'call-1', name: 'lookup', args: {}, type: 'tool_call' }],
			});
			const goodTurn = [
				new HumanMessage('Second'),
				new AIMessage({
					content: '',
					tool_calls: [{ id: 'call-2', name: 'lookup', args: {}, type: 'tool_call' }],
				}),
				new ToolMessage({ content: 'ok', tool_call_id: 'call-2', name: 'lookup' }),
				new AIMessage('Done'),
			];
			const chatHistory = [
				new HumanMessage('First'),
				toolCallMessage,
				new ToolMessage({ content: 'ok', tool_call_id: 'call-1', name: 'lookup' }),
				new AIMessage({ content: [] }),
				...goodTurn,
			];
			mockMemory.loadMemoryVariables.mockResolvedValue({ chat_history: chatHistory });

			const result = await loadMemory(mockMemory);

			expect(result).toEqual(goodTurn);
		});

		it('should remove orphaned ToolMessage at start of chat history', async () => {
			// Simulates memory trimming that removed the AIMessage but left the ToolMessage
			const chatHistory = [
				new ToolMessage({ content: 'Result', tool_call_id: 'orphaned-id', name: 'tool' }),
				new HumanMessage('Next question'),
				new AIMessage('Answer'),
			];
			mockMemory.loadMemoryVariables.mockResolvedValue({ chat_history: chatHistory });

			const result = await loadMemory(mockMemory);

			expect(result).toHaveLength(2);
			expect(result?.[0]).toBeInstanceOf(HumanMessage);
			expect(result?.[1]).toBeInstanceOf(AIMessage);
		});

		it('should remove orphaned AIMessage with tool_calls at start', async () => {
			// Simulates memory trimming that kept AIMessage with tool_calls but removed the ToolMessage
			const orphanedAI = new AIMessage({
				content: 'Calling tool',
				tool_calls: [{ id: 'call-123', name: 'tool', args: {}, type: 'tool_call' }],
			});
			const chatHistory = [orphanedAI, new HumanMessage('Next question'), new AIMessage('Answer')];
			mockMemory.loadMemoryVariables.mockResolvedValue({ chat_history: chatHistory });

			const result = await loadMemory(mockMemory);

			expect(result).toHaveLength(2);
			expect(result?.[0]).toBeInstanceOf(HumanMessage);
			expect(result?.[1]).toBeInstanceOf(AIMessage);
		});

		it('should remove multiple consecutive orphaned ToolMessages at start', async () => {
			const chatHistory = [
				new ToolMessage({ content: 'Result 1', tool_call_id: 'id-1', name: 'tool1' }),
				new ToolMessage({ content: 'Result 2', tool_call_id: 'id-2', name: 'tool2' }),
				new ToolMessage({ content: 'Result 3', tool_call_id: 'id-3', name: 'tool3' }),
				new HumanMessage('Next question'),
				new AIMessage('Answer'),
			];
			mockMemory.loadMemoryVariables.mockResolvedValue({ chat_history: chatHistory });

			const result = await loadMemory(mockMemory);

			expect(result).toHaveLength(2);
			expect(result?.[0]).toBeInstanceOf(HumanMessage);
			expect(result?.[1]).toBeInstanceOf(AIMessage);
		});

		it('should remove chain of ToolMessage -> AIMessage(tool_calls) at start via recursive cleanup', async () => {
			// After removing the first ToolMessage, an orphaned AIMessage with tool_calls is revealed
			// (not followed by a ToolMessage), requiring another cleanup pass
			const chatHistory = [
				new ToolMessage({ content: 'Orphan result', tool_call_id: 'id-1', name: 'tool1' }),
				new AIMessage({
					content: 'Calling another tool',
					tool_calls: [{ id: 'call-2', name: 'tool2', args: {}, type: 'tool_call' as const }],
				}),
				new HumanMessage('Question'),
				new AIMessage('Answer'),
			];
			mockMemory.loadMemoryVariables.mockResolvedValue({ chat_history: chatHistory });

			const result = await loadMemory(mockMemory);

			expect(result).toHaveLength(2);
			expect(result?.[0]).toBeInstanceOf(HumanMessage);
			expect(result?.[1]).toBeInstanceOf(AIMessage);
		});

		it('should handle orphaned AIMessage(tool_calls) followed by more orphaned ToolMessages', async () => {
			const chatHistory = [
				new AIMessage({
					content: 'Calling tool',
					tool_calls: [{ id: 'call-1', name: 'tool1', args: {}, type: 'tool_call' as const }],
				}),
				// This AIMessage has tool_calls but no following ToolMessage (next is HumanMessage)
				new AIMessage({
					content: 'Another call',
					tool_calls: [{ id: 'call-2', name: 'tool2', args: {}, type: 'tool_call' as const }],
				}),
				new HumanMessage('Question'),
				new AIMessage('Answer'),
			];
			mockMemory.loadMemoryVariables.mockResolvedValue({ chat_history: chatHistory });

			const result = await loadMemory(mockMemory);

			expect(result).toHaveLength(2);
			expect(result?.[0]).toBeInstanceOf(HumanMessage);
			expect(result?.[1]).toBeInstanceOf(AIMessage);
		});

		it('should return empty array when all messages are orphans', async () => {
			const chatHistory = [
				new ToolMessage({ content: 'Result', tool_call_id: 'id-1', name: 'tool' }),
				new AIMessage({
					content: 'Call',
					tool_calls: [{ id: 'call-1', name: 'tool', args: {}, type: 'tool_call' as const }],
				}),
			];
			mockMemory.loadMemoryVariables.mockResolvedValue({ chat_history: chatHistory });

			const result = await loadMemory(mockMemory);

			expect(result).toHaveLength(0);
		});

		it('should trim messages when maxTokens is provided', async () => {
			const chatHistory = [
				new SystemMessage('System prompt'),
				new HumanMessage('Hello'),
				new AIMessage('Hi there!'),
				new HumanMessage('How are you?'),
				new AIMessage('I am doing well!'),
			];
			const trimmedHistory = [
				new SystemMessage('System prompt'),
				new HumanMessage('How are you?'),
				new AIMessage('I am doing well!'),
			];

			mockMemory.loadMemoryVariables.mockResolvedValue({ chat_history: chatHistory });
			(trimMessages as Mock).mockResolvedValue(trimmedHistory);

			const result = await loadMemory(mockMemory, mockModel, 2000);

			expect(result).toEqual(trimmedHistory);
			expect(trimMessages).toHaveBeenCalledWith(chatHistory, {
				strategy: 'last',
				maxTokens: 2000,
				tokenCounter: mockModel,
				includeSystem: true,
				startOn: 'human',
				allowPartial: true,
			});
		});

		it('should not trim messages when maxTokens is not provided', async () => {
			const chatHistory = [new HumanMessage('Hello'), new AIMessage('Hi there!')];
			mockMemory.loadMemoryVariables.mockResolvedValue({ chat_history: chatHistory });

			const result = await loadMemory(mockMemory, mockModel);

			expect(result).toEqual(chatHistory);
			expect(trimMessages).not.toHaveBeenCalled();
		});

		it('should not trim messages when model is not provided', async () => {
			const chatHistory = [new HumanMessage('Hello'), new AIMessage('Hi there!')];
			mockMemory.loadMemoryVariables.mockResolvedValue({ chat_history: chatHistory });

			const result = await loadMemory(mockMemory, undefined, 2000);

			expect(result).toEqual(chatHistory);
			expect(trimMessages).not.toHaveBeenCalled();
		});

		it('should convert tool-call messages to plain text when convertToolCallsToText is true', async () => {
			const chatHistory = [
				new HumanMessage('What is 2+2?'),
				new AIMessage({
					content: '',
					tool_calls: [
						{ id: 'call-1', name: 'Calculator', args: { input: '2+2' }, type: 'tool_call' },
					],
				}),
				new ToolMessage({ content: '4', tool_call_id: 'call-1', name: 'Calculator' }),
				new AIMessage('The answer is 4.'),
			];
			mockMemory.loadMemoryVariables.mockResolvedValue({ chat_history: chatHistory });

			const result = await loadMemory(mockMemory, mockModel, undefined, {
				convertToolCallsToText: true,
			});

			expect(result).toHaveLength(2);
			expect(result?.[0]).toBe(chatHistory[0]);
			expect(result?.[1]).toBeInstanceOf(AIMessage);
			expect((result?.[1] as AIMessage).tool_calls).toEqual([]);
			expect(result?.[1].content).toBe(
				'[Tool call: Calculator({"input":"2+2"})]\n[Tool result (Calculator): 4]\nThe answer is 4.',
			);
			// Original messages in memory are not mutated.
			expect((chatHistory[1] as AIMessage).tool_calls).toHaveLength(1);
		});

		it('should clean up orphaned tool messages before converting to text', async () => {
			const chatHistory = [
				new ToolMessage({ content: 'Orphan', tool_call_id: 'orphan-1', name: 'Calculator' }),
				new HumanMessage('What is 2+2?'),
				new AIMessage({
					content: '',
					tool_calls: [
						{ id: 'call-1', name: 'Calculator', args: { input: '2+2' }, type: 'tool_call' },
					],
				}),
				new ToolMessage({ content: '4', tool_call_id: 'call-1', name: 'Calculator' }),
				new AIMessage('4'),
			];
			mockMemory.loadMemoryVariables.mockResolvedValue({ chat_history: chatHistory });

			const result = await loadMemory(mockMemory, mockModel, undefined, {
				convertToolCallsToText: true,
			});

			expect(result?.map((m) => m.getType())).toEqual(['human', 'ai']);
			expect(result?.[1].content).toBe(
				'[Tool call: Calculator({"input":"2+2"})]\n[Tool result (Calculator): 4]\n4',
			);
		});

		it('should enforce maxTokens against converted plain-text tool history', async () => {
			const { trimMessages: actualTrimMessages } = await vi.importActual<
				typeof import('@langchain/core/messages')
			>('@langchain/core/messages');
			(trimMessages as Mock).mockImplementation(actualTrimMessages);
			const countingModel = {
				getNumTokens: async (content: unknown) => String(content).length,
			} as unknown as BaseChatModel;

			const chatHistory = [
				new HumanMessage('Q1'),
				new AIMessage({
					content: '',
					tool_calls: [
						{
							id: 'call-1',
							name: 'Calculator',
							args: { expression: '1234567890 + 1234567890' },
							type: 'tool_call',
						},
					],
				}),
				new ToolMessage({ content: '2469135780', tool_call_id: 'call-1', name: 'Calculator' }),
				new AIMessage('Answer 1'),
				new HumanMessage('Q2'),
				new AIMessage('Answer 2'),
			];
			mockMemory.loadMemoryVariables.mockResolvedValue({ chat_history: chatHistory });

			const result = await loadMemory(mockMemory, countingModel, 40, {
				convertToolCallsToText: true,
			});

			expect(result?.map((m) => m.getType())).toEqual(['human', 'ai']);
			expect(result?.map((m) => m.content)).toEqual(['Q2', 'Answer 2']);
			const totalTokens = (result ?? []).reduce((sum, m) => sum + String(m.content).length, 0);
			expect(totalTokens).toBeLessThanOrEqual(40);
		});
	});

	describe('convertToolMessagesToText', () => {
		it('should return the original array when no tool messages exist', () => {
			const chatHistory = [new HumanMessage('Hi'), new AIMessage('Hello!')];

			expect(convertToolMessagesToText(chatHistory)).toBe(chatHistory);
		});

		it('should fold parallel and multi-round tool calls with leading text into one plain-text AI message', () => {
			const chatHistory = [
				new HumanMessage('Check weather and math'),
				new AIMessage({
					content: 'Checking both.',
					tool_calls: [
						{ id: 'c1', name: 'Weather', args: { city: 'Berlin' }, type: 'tool_call' },
						{ id: 'c2', name: 'Calculator', args: { input: '2+2' }, type: 'tool_call' },
					],
					additional_kwargs: {
						tool_calls: [
							{ id: 'c1', type: 'function', function: { name: 'Weather', arguments: '{}' } },
						],
					},
				}),
				new ToolMessage({ content: 'Sunny', tool_call_id: 'c1', name: 'Weather' }),
				new ToolMessage({ content: '4', tool_call_id: 'c2', name: 'Calculator' }),
				new AIMessage({
					content: '',
					tool_calls: [{ id: 'c3', name: 'Formatter', args: { value: 4 }, type: 'tool_call' }],
				}),
				new ToolMessage({ content: 'four', tool_call_id: 'c3', name: 'Formatter' }),
				new AIMessage('Sunny in Berlin, and four.'),
				new HumanMessage('Thanks'),
				new AIMessage('Welcome!'),
			];

			const result = convertToolMessagesToText(chatHistory);

			expect(result.map((m) => m.getType())).toEqual(['human', 'ai', 'human', 'ai']);
			expect((result[1] as AIMessage).tool_calls).toEqual([]);
			expect((result[1] as AIMessage).additional_kwargs).toEqual({});
			expect(result[1].content).toBe(
				[
					'Checking both.',
					'[Tool call: Weather({"city":"Berlin"})]',
					'[Tool call: Calculator({"input":"2+2"})]',
					'[Tool result (Weather): Sunny]',
					'[Tool result (Calculator): 4]',
					'[Tool call: Formatter({"value":4})]',
					'[Tool result (Formatter): four]',
					'Sunny in Berlin, and four.',
				].join('\n'),
			);
			expect(result[2]).toBe(chatHistory[7]);
			expect(result[3]).toBe(chatHistory[8]);
		});

		it('should convert Anthropic thinking and tool_use content blocks into plain text', () => {
			const chatHistory = [
				new HumanMessage('Calculate 5*5'),
				new AIMessage({
					content: [
						{ type: 'thinking', thinking: 'Need calculator', signature: 'sig-1' },
						{ type: 'text', text: 'Let me check.' },
						{ type: 'tool_use', id: 'call_1', name: 'Calculator', input: { input: '5*5' } },
					],
				}),
				new ToolMessage({
					content: [{ type: 'text', text: '25' }],
					tool_call_id: 'call_1',
					name: 'Calculator',
				}),
				new AIMessage('It is 25.'),
			];

			const result = convertToolMessagesToText(chatHistory);

			expect(result.map((m) => m.getType())).toEqual(['human', 'ai']);
			expect((result[1] as AIMessage).tool_calls).toEqual([]);
			expect(result[1].content).toBe(
				'Let me check.\n[Tool call: Calculator({"input":"5*5"})]\n[Tool result (Calculator): 25]\nIt is 25.',
			);
		});

		it('should convert legacy additional_kwargs tool_calls and function_call messages', () => {
			const chatHistory = [
				new HumanMessage('Run legacy tools'),
				new AIMessage({
					content: '',
					additional_kwargs: {
						tool_calls: [
							{
								id: 'c1',
								type: 'function',
								function: { name: 'LegacyTool', arguments: '{"a":1}' },
							},
						],
					},
				}),
				new ToolMessage({ content: [{ type: 'json', value: 1 }], tool_call_id: 'c1' }),
				new AIMessage({
					content: '',
					additional_kwargs: {
						function_call: { name: 'LegacyFn', arguments: '{"b":2}' },
					},
				}),
				new ToolMessage({ content: 'ok', tool_call_id: 'c2', name: 'LegacyFn' }),
			];

			const result = convertToolMessagesToText(chatHistory);

			expect(result.map((m) => m.getType())).toEqual(['human', 'ai']);
			expect((result[1] as AIMessage).additional_kwargs).toEqual({});
			expect(result[1].content).toBe(
				[
					'[Tool call: LegacyTool({"a":1})]',
					'[Tool result: [{"type":"json","value":1}]]',
					'[Tool call: LegacyFn({"b":2})]',
					'[Tool result (LegacyFn): ok]',
				].join('\n'),
			);
		});

		it('should convert Bedrock toolUse and raw HumanMessage tool_result blocks', () => {
			const chatHistory = [
				new HumanMessage('Lookup'),
				new AIMessage({
					content: [
						{ toolUse: { toolUseId: 'c1', name: 'Lookup', input: { id: 7 } } },
					] as unknown as AIMessage['content'],
				}),
				new HumanMessage({
					content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'found' }],
				}),
				new AIMessage('Found it.'),
			];

			const result = convertToolMessagesToText(chatHistory);

			expect(result.map((m) => m.getType())).toEqual(['human', 'ai']);
			expect(result[1].content).toBe(
				'[Tool call: Lookup({"id":7})]\n[Tool result: found]\nFound it.',
			);
		});

		it('should merge into a preceding plain AI message to avoid consecutive assistant messages', () => {
			const chatHistory = [
				new HumanMessage('Help'),
				new AIMessage('Starting now.'),
				new AIMessage({
					content: '',
					tool_calls: [{ id: 'c1', name: 'Helper', args: {}, type: 'tool_call' }],
				}),
				new ToolMessage({ content: 'done', tool_call_id: 'c1', name: 'Helper' }),
				new AIMessage('All finished.'),
			];

			const result = convertToolMessagesToText(chatHistory);

			expect(result.map((m) => m.getType())).toEqual(['human', 'ai']);
			expect(result[1].content).toBe(
				'Starting now.\n[Tool call: Helper({})]\n[Tool result (Helper): done]\nAll finished.',
			);
		});
	});

	describe('removeEmptyTurns', () => {
		it.each([
			['empty string', new HumanMessage('')],
			['blank string', new HumanMessage('   ')],
			['empty array', new HumanMessage({ content: [] })],
			['blank text block', new AIMessage({ content: [{ type: 'text', text: ' ' }] })],
			['null content', new AIMessage({ content: null as unknown as string })],
		])('should drop a turn with %s content', (_, emptyMessage) => {
			const kept = [new HumanMessage('Hi'), new AIMessage('Hello')];
			const turn =
				emptyMessage.getType() === 'human'
					? [emptyMessage, new AIMessage('x')]
					: [new HumanMessage('q'), emptyMessage];

			expect(removeEmptyTurns([...turn, ...kept])).toEqual(kept);
		});

		it('should keep system messages in place when their turn is dropped', () => {
			const system = new SystemMessage('Be brief');
			const kept = [new HumanMessage('Hi'), new AIMessage('Hello')];

			expect(removeEmptyTurns([new HumanMessage('q'), system, new AIMessage(''), ...kept])).toEqual(
				[system, ...kept],
			);
		});

		it('should use getType() of items that are not BaseMessage and keep items without it', () => {
			const duck = (type: string, content: string) =>
				({ getType: () => type, content }) as unknown as BaseMessage;
			const plain = { role: 'human', content: 'x' } as unknown as BaseMessage;
			const kept = [duck('human', 'Hi'), duck('ai', 'Hello'), plain];

			expect(removeEmptyTurns([new HumanMessage('q'), new AIMessage(''), ...kept])).toEqual(kept);
			expect(removeEmptyTurns([duck('human', 'q'), duck('ai', ''), ...kept])).toEqual(kept);
		});

		it('should drop a turn read from a stored row in the { type, data: { content } } shape', () => {
			// GH #39670: Postgres Chat Memory reads a row as { type, data: rest-of-row }. A row that
			// another writer stored as { type, data: { content } } gives a message with empty content.
			const rows = [
				{ type: 'human', data: { content: 'Price today?' } },
				{ type: 'ai', data: { content: '42 EUR/MWh' } },
				{ type: 'human', content: 'And tomorrow?' },
				{ type: 'ai', content: '40 EUR/MWh' },
			];
			const chatHistory = mapStoredMessagesToChatMessages(
				rows.map(({ type, ...data }) => ({ type, data }) as never),
			);
			expect(chatHistory[0].content).toEqual([]);

			expect(removeEmptyTurns(chatHistory)).toEqual(chatHistory.slice(2));
		});

		it('should keep messages with non-text or non-empty content and system messages', () => {
			const chatHistory = [
				new SystemMessage(''),
				new HumanMessage({ content: [{ type: 'image_url', image_url: { url: 'data:' } }] }),
				new AIMessage({ content: [{ type: 'text', text: 'A cat' }] }),
			];

			expect(removeEmptyTurns(chatHistory)).toBe(chatHistory);
		});
	});

	describe('cleanupOrphanedMessages', () => {
		it('should return empty array when all messages are orphans', () => {
			const chatHistory = [
				new ToolMessage({ content: 'Result', tool_call_id: 'id-1', name: 'tool' }),
				new AIMessage({
					content: 'Call',
					tool_calls: [{ id: 'call-1', name: 'tool', args: {}, type: 'tool_call' as const }],
				}),
			];

			const result = cleanupOrphanedMessages(chatHistory);

			expect(result).toHaveLength(0);
		});

		it('should remove orphaned AIMessage with tool_calls at end (missing trailing ToolMessage)', () => {
			const chatHistory = [
				new HumanMessage('Question'),
				new AIMessage('Answer'),
				new AIMessage({
					content: 'Calling tool',
					tool_calls: [{ id: 'call-1', name: 'tool', args: {}, type: 'tool_call' as const }],
				}),
			];

			const result = cleanupOrphanedMessages(chatHistory);

			expect(result).toHaveLength(2);
			expect(result[0]).toBeInstanceOf(HumanMessage);
			expect(result[1]).toBeInstanceOf(AIMessage);
		});

		it('should remove orphaned ToolMessages at end (no preceding AIMessage with tool_calls)', () => {
			const chatHistory = [
				new HumanMessage('Question'),
				new AIMessage('Answer'),
				new ToolMessage({ content: 'Result', tool_call_id: 'id-1', name: 'tool' }),
			];

			const result = cleanupOrphanedMessages(chatHistory);

			expect(result).toHaveLength(2);
			expect(result[0]).toBeInstanceOf(HumanMessage);
			expect(result[1]).toBeInstanceOf(AIMessage);
		});

		it('should preserve valid tool call pair at end', () => {
			const chatHistory = [
				new HumanMessage('Question'),
				new AIMessage('Answer'),
				new AIMessage({
					content: 'Calling tool',
					tool_calls: [{ id: 'call-1', name: 'tool', args: {}, type: 'tool_call' as const }],
				}),
				new ToolMessage({ content: 'Result', tool_call_id: 'call-1', name: 'tool' }),
			];

			const result = cleanupOrphanedMessages(chatHistory);

			expect(result).toHaveLength(4);
		});

		it('should handle trimming that splits mid-turn at end', () => {
			// Simulates slice that kept AIMessage(tool_calls) but lost its ToolMessage
			const chatHistory = [
				new HumanMessage('Hello'),
				new AIMessage('Response'),
				new HumanMessage('Use tool'),
				new AIMessage({
					content: 'Calling tool',
					tool_calls: [{ id: 'call-1', name: 'tool', args: {}, type: 'tool_call' as const }],
				}),
			];

			const result = cleanupOrphanedMessages(chatHistory);

			expect(result).toHaveLength(3);
			expect(result[0]).toBeInstanceOf(HumanMessage);
			expect(result[0].content).toBe('Hello');
			expect(result[1]).toBeInstanceOf(AIMessage);
			expect(result[2]).toBeInstanceOf(HumanMessage);
			expect(result[2].content).toBe('Use tool');
		});

		it('should handle trimming that splits mid-turn at start', () => {
			// Simulates slice that lost AIMessage but kept ToolMessage
			const chatHistory = [
				new ToolMessage({ content: 'Result', tool_call_id: 'id-1', name: 'tool' }),
				new HumanMessage('Next question'),
				new AIMessage('Answer'),
			];

			const result = cleanupOrphanedMessages(chatHistory);

			expect(result).toHaveLength(2);
			expect(result[0]).toBeInstanceOf(HumanMessage);
			expect(result[1]).toBeInstanceOf(AIMessage);
		});

		it('should preserve complete tool call sequences', () => {
			const chatHistory = [
				new HumanMessage('Hello'),
				new AIMessage({
					content: 'Calling tool',
					tool_calls: [{ id: 'call-1', name: 'tool', args: {}, type: 'tool_call' as const }],
				}),
				new ToolMessage({ content: 'Result', tool_call_id: 'call-1', name: 'tool' }),
				new AIMessage('Done'),
			];

			const result = cleanupOrphanedMessages(chatHistory);

			expect(result).toHaveLength(4);
			expect(result[0]).toBeInstanceOf(HumanMessage);
			expect(result[1]).toBeInstanceOf(AIMessage);
			expect(result[2]).toBeInstanceOf(ToolMessage);
			expect(result[3]).toBeInstanceOf(AIMessage);
		});

		it('should not mutate the original array', () => {
			const chatHistory = [
				new ToolMessage({ content: 'Result', tool_call_id: 'id-1', name: 'tool' }),
				new HumanMessage('Question'),
			];

			const originalLength = chatHistory.length;
			cleanupOrphanedMessages(chatHistory);

			expect(chatHistory).toHaveLength(originalLength);
		});

		it('should preserve parallel tool call results at end', () => {
			// Parallel tool calls: one AIMessage with multiple tool_calls, followed by multiple ToolMessages
			const aiMessage = new AIMessage({
				content: 'Calling tools',
				tool_calls: [
					{ id: 'call-1', name: 'tool1', args: {}, type: 'tool_call' as const },
					{ id: 'call-2', name: 'tool2', args: {}, type: 'tool_call' as const },
				],
			});

			const chatHistory = [
				new HumanMessage('Question'),
				aiMessage,
				new ToolMessage({ content: 'Result 1', tool_call_id: 'call-1', name: 'tool1' }),
				new ToolMessage({ content: 'Result 2', tool_call_id: 'call-2', name: 'tool2' }),
			];

			const result = cleanupOrphanedMessages(chatHistory);

			expect(result).toHaveLength(4);
			expect(result[0]).toBeInstanceOf(HumanMessage);
			expect(result[1]).toBe(aiMessage);
			expect(result[2]).toBeInstanceOf(ToolMessage);
			expect(result[3]).toBeInstanceOf(ToolMessage);
		});

		it('should remove orphaned parallel tool results when AIMessage is missing', () => {
			// Multiple ToolMessages at end but no preceding AIMessage with tool_calls
			const chatHistory = [
				new HumanMessage('Question'),
				new AIMessage('Answer'),
				new ToolMessage({ content: 'Result 1', tool_call_id: 'call-1', name: 'tool1' }),
				new ToolMessage({ content: 'Result 2', tool_call_id: 'call-2', name: 'tool2' }),
			];

			const result = cleanupOrphanedMessages(chatHistory);

			expect(result).toHaveLength(2);
			expect(result[0]).toBeInstanceOf(HumanMessage);
			expect(result[1]).toBeInstanceOf(AIMessage);
		});
	});

	describe('saveToMemory', () => {
		it('should save conversation to memory', async () => {
			const input = 'What is 2+2?';
			const output = 'The answer is 4';

			await saveToMemory(input, output, mockMemory);

			expect(mockMemory.saveContext).toHaveBeenCalledWith({ input }, { output });
		});

		it('should not save when output is empty', async () => {
			const input = 'What is 2+2?';
			const output = '';

			await saveToMemory(input, output, mockMemory);

			expect(mockMemory.saveContext).not.toHaveBeenCalled();
		});

		it('should not save when memory is not provided', async () => {
			const input = 'What is 2+2?';
			const output = 'The answer is 4';

			await saveToMemory(input, output, undefined);

			// Should not throw error
			expect(mockMemory.saveContext).not.toHaveBeenCalled();
		});

		it('should not save when both output and memory are missing', async () => {
			const input = 'What is 2+2?';

			await saveToMemory(input, '', undefined);

			expect(mockMemory.saveContext).not.toHaveBeenCalled();
		});
	});

	describe('extractToolCallId', () => {
		beforeEach(() => {
			// Mock Date.now() to return consistent values for synthetic IDs
			vi.spyOn(Date, 'now').mockReturnValue(1234567890);
			vi.spyOn(console, 'log').mockImplementation(() => {});
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		it('should extract string ID directly', () => {
			const result = extractToolCallId('call-123', 'calculator');
			expect(result).toBe('call-123');
		});

		it('should extract ID from object with id property', () => {
			const result = extractToolCallId({ id: 'call-456' }, 'search');
			expect(result).toBe('call-456');
		});

		it('should extract ID from array', () => {
			const result = extractToolCallId(['call-789'], 'weather');
			expect(result).toBe('call-789');
		});

		it('should recursively extract from nested array', () => {
			const result = extractToolCallId([['call-nested']], 'tool');
			expect(result).toBe('call-nested');
		});

		it('should extract from array of objects', () => {
			const result = extractToolCallId([{ id: 'call-array-obj' }], 'tool');
			expect(result).toBe('call-array-obj');
		});

		it('should generate synthetic ID for null', () => {
			const result = extractToolCallId(null, 'unknown');
			expect(result).toBe('synthetic_unknown_1234567890');
		});

		it('should generate synthetic ID for undefined', () => {
			const result = extractToolCallId(undefined, 'test');
			expect(result).toBe('synthetic_test_1234567890');
		});

		it('should generate synthetic ID for empty string', () => {
			const result = extractToolCallId('', 'tool');
			expect(result).toBe('synthetic_tool_1234567890');
		});

		it('should generate synthetic ID for object without id property', () => {
			const result = extractToolCallId({ other: 'value' }, 'tool');
			expect(result).toBe('synthetic_tool_1234567890');
		});

		it('should generate synthetic ID for empty array', () => {
			const result = extractToolCallId([], 'tool');
			expect(result).toBe('synthetic_tool_1234567890');
		});
	});

	describe('buildMessagesFromSteps', () => {
		beforeEach(() => {
			vi.spyOn(console, 'log').mockImplementation(() => {});
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		it('should build messages with proper AIMessage from messageLog', () => {
			const aiMessage = new AIMessage({
				content: 'Let me calculate that',
				tool_calls: [
					{
						id: 'call-123',
						name: 'calculator',
						args: { expression: '2+2' },
						type: 'tool_call',
					},
				],
			});

			const steps: ToolCallData[] = [
				{
					action: {
						tool: 'calculator',
						toolInput: { expression: '2+2' },
						log: 'Using calculator',
						messageLog: [aiMessage],
						toolCallId: 'call-123',
						type: 'tool_call',
					},
					observation: '4',
				},
			];

			const result = buildMessagesFromSteps(steps);

			expect(result).toHaveLength(2);
			expect(result[0]).toBe(aiMessage);
			expect(result[1]).toBeInstanceOf(ToolMessage);
			expect(result[1].content).toBe('4');
			expect((result[1] as ToolMessage).tool_call_id).toBe('call-123');
			expect((result[1] as ToolMessage).name).toBe('calculator');
		});

		it('should create synthetic AIMessage when messageLog is missing', () => {
			const steps: ToolCallData[] = [
				{
					action: {
						tool: 'search',
						toolInput: { query: 'test' },
						log: 'Searching',
						toolCallId: 'call-456',
						type: 'tool_call',
					},
					observation: 'Found results',
				},
			];

			const result = buildMessagesFromSteps(steps);

			expect(result).toHaveLength(2);
			expect(result[0]).toBeInstanceOf(AIMessage);
			expect(result[0].content).toContain('search');
			expect(result[0].content).toContain('test');
			expect((result[0] as AIMessage).tool_calls).toHaveLength(1);
			expect((result[0] as AIMessage).tool_calls?.[0].id).toBe('call-456');
		});

		it('should handle multiple tool calls in sequence', () => {
			const aiMessage1 = new AIMessage({
				content: 'Checking weather',
				tool_calls: [
					{ id: 'call-1', name: 'weather', args: { location: 'NYC' }, type: 'tool_call' },
				],
			});

			const aiMessage2 = new AIMessage({
				content: 'Getting time',
				tool_calls: [{ id: 'call-2', name: 'time', args: { timezone: 'EST' }, type: 'tool_call' }],
			});

			const steps: ToolCallData[] = [
				{
					action: {
						tool: 'weather',
						toolInput: { location: 'NYC' },
						log: 'Weather',
						messageLog: [aiMessage1],
						toolCallId: 'call-1',
						type: 'tool_call',
					},
					observation: 'Sunny, 72°F',
				},
				{
					action: {
						tool: 'time',
						toolInput: { timezone: 'EST' },
						log: 'Time',
						messageLog: [aiMessage2],
						toolCallId: 'call-2',
						type: 'tool_call',
					},
					observation: '14:30',
				},
			];

			const result = buildMessagesFromSteps(steps);

			expect(result).toHaveLength(4);
			expect(result[0]).toBe(aiMessage1);
			expect(result[1]).toBeInstanceOf(ToolMessage);
			expect(result[2]).toBe(aiMessage2);
			expect(result[3]).toBeInstanceOf(ToolMessage);
		});

		it('should not fabricate an AIMessage for parallel tool calls with an empty messageLog', () => {
			// Parallel Gemini calls: a single shared AIMessage (with all tool_calls and the
			// thought signature) on the first step, empty messageLog on the rest.
			const sharedAIMessage = new AIMessage({
				content: 'Calling tools: tool_a, tool_b',
				tool_calls: [
					{ id: 'call-a', name: 'tool_a', args: { input: 'test' }, type: 'tool_call' },
					{ id: 'call-b', name: 'tool_b', args: { input: 'test' }, type: 'tool_call' },
				],
				additional_kwargs: {
					signatures: ['', 'sig-a', ''],
					__gemini_function_call_thought_signatures__: { 'call-a': 'sig-a' },
				},
			});

			const steps: ToolCallData[] = [
				{
					action: {
						tool: 'tool_a',
						toolInput: { input: 'test' },
						log: 'Calling tools: tool_a, tool_b',
						messageLog: [sharedAIMessage],
						toolCallId: 'call-a',
						type: 'tool_call',
					},
					observation: 'tool_a executed',
				},
				{
					action: {
						tool: 'tool_b',
						toolInput: { input: 'test' },
						log: 'Calling tool_b',
						messageLog: [],
						toolCallId: 'call-b',
						type: 'tool_call',
					},
					observation: 'tool_b executed',
				},
			];

			const result = buildMessagesFromSteps(steps);

			// Expected: [sharedAIMessage, ToolMessage(tool_a), ToolMessage(tool_b)]
			// NOT a spurious second AIMessage for tool_b.
			expect(result).toHaveLength(3);
			expect(result[0]).toBe(sharedAIMessage);
			expect(result[1]).toBeInstanceOf(ToolMessage);
			expect((result[1] as ToolMessage).tool_call_id).toBe('call-a');
			expect((result[1] as ToolMessage).name).toBe('tool_a');
			expect(result[2]).toBeInstanceOf(ToolMessage);
			expect((result[2] as ToolMessage).tool_call_id).toBe('call-b');
			expect((result[2] as ToolMessage).name).toBe('tool_b');

			// The shared message retains its thought signatures untouched.
			expect((result[0] as AIMessage).additional_kwargs).toEqual({
				signatures: ['', 'sig-a', ''],
				__gemini_function_call_thought_signatures__: { 'call-a': 'sig-a' },
			});
		});

		it('should return empty array for empty steps', () => {
			const result = buildMessagesFromSteps([]);
			expect(result).toHaveLength(0);
		});
	});

	describe('saveToMemory with steps (message-based storage)', () => {
		let mockChatHistory: any;

		beforeEach(() => {
			vi.spyOn(console, 'log').mockImplementation(() => {});
			mockChatHistory = {
				addMessages: vi.fn().mockResolvedValue(undefined),
			};
			mockMemory.chatHistory = mockChatHistory;
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		it('should use message-based storage when steps are provided and addMessages is available', async () => {
			const aiMessage = new AIMessage({
				content: 'Let me calculate',
				tool_calls: [
					{ id: 'call-123', name: 'calculator', args: { expression: '2+2' }, type: 'tool_call' },
				],
			});

			const steps: ToolCallData[] = [
				{
					action: {
						tool: 'calculator',
						toolInput: { expression: '2+2' },
						log: 'Calc',
						messageLog: [aiMessage],
						toolCallId: 'call-123',
						type: 'tool_call',
					},
					observation: '4',
				},
			];

			await saveToMemory('Calculate 2+2', 'The answer is 4', mockMemory, steps);

			expect(mockChatHistory.addMessages).toHaveBeenCalledTimes(1);
			const savedMessages = mockChatHistory.addMessages.mock.calls[0][0];

			expect(savedMessages).toHaveLength(4);
			expect(savedMessages[0]).toBeInstanceOf(HumanMessage);
			expect(savedMessages[0].content).toBe('Calculate 2+2');
			expect(savedMessages[1]).toBe(aiMessage);
			expect(savedMessages[2]).toBeInstanceOf(ToolMessage);
			expect(savedMessages[3]).toBeInstanceOf(AIMessage);
			expect(savedMessages[3].content).toBe('The answer is 4');
		});

		it('should save parallel tool calls as a single AI tool-call message (no spurious AIMessage)', async () => {
			const sharedAIMessage = new AIMessage({
				content: 'Calling tools: tool_a, tool_b',
				tool_calls: [
					{ id: 'call-a', name: 'tool_a', args: { input: 'test' }, type: 'tool_call' },
					{ id: 'call-b', name: 'tool_b', args: { input: 'test' }, type: 'tool_call' },
				],
				additional_kwargs: {
					signatures: ['', 'sig-a', ''],
					__gemini_function_call_thought_signatures__: { 'call-a': 'sig-a' },
				},
			});

			const steps: ToolCallData[] = [
				{
					action: {
						tool: 'tool_a',
						toolInput: { input: 'test' },
						log: 'Calling tools: tool_a, tool_b',
						messageLog: [sharedAIMessage],
						toolCallId: 'call-a',
						type: 'tool_call',
					},
					observation: 'tool_a executed',
				},
				{
					action: {
						tool: 'tool_b',
						toolInput: { input: 'test' },
						log: 'Calling tool_b',
						messageLog: [],
						toolCallId: 'call-b',
						type: 'tool_call',
					},
					observation: 'tool_b executed',
				},
			];

			await saveToMemory('Hello', 'done', mockMemory, steps);

			expect(mockChatHistory.addMessages).toHaveBeenCalledTimes(1);
			const savedMessages = mockChatHistory.addMessages.mock.calls[0][0];

			// Human, sharedAIMessage, ToolMessage(tool_a), ToolMessage(tool_b), final AIMessage
			expect(savedMessages).toHaveLength(5);
			expect(savedMessages[0]).toBeInstanceOf(HumanMessage);
			expect(savedMessages[1]).toBe(sharedAIMessage);
			expect(savedMessages[2]).toBeInstanceOf(ToolMessage);
			expect(savedMessages[3]).toBeInstanceOf(ToolMessage);
			expect(savedMessages[4]).toBeInstanceOf(AIMessage);
			expect(savedMessages[4].content).toBe('done');

			// Exactly one AI tool-call message — no consecutive AIMessages.
			const aiToolCallMessages = savedMessages.filter(
				(m: AIMessage) => m instanceof AIMessage && (m.tool_calls?.length ?? 0) > 0,
			);
			expect(aiToolCallMessages).toHaveLength(1);
		});

		it('should fall back to string format when addMessages is not available', async () => {
			// Create a chat history object without addMessages method
			mockMemory.chatHistory = {} as any;

			const steps: ToolCallData[] = [
				{
					action: {
						tool: 'calculator',
						toolInput: { expression: '2+2' },
						log: 'Calc',
						toolCallId: 'call-123',
						type: 'tool_call',
					},
					observation: '4',
				},
			];

			await saveToMemory('Calculate 2+2', 'The answer is 4', mockMemory, steps);

			expect(mockMemory.saveContext).toHaveBeenCalledWith(
				{ input: 'Calculate 2+2' },
				{
					output:
						'[Used tools: Tool: calculator, Input: {"expression":"2+2"}, Result: 4] The answer is 4',
				},
			);
		});

		it('should use saveContext when steps array is empty', async () => {
			await saveToMemory('Simple question', 'Simple answer', mockMemory, []);

			expect(mockMemory.saveContext).toHaveBeenCalledWith(
				{ input: 'Simple question' },
				{ output: 'Simple answer' },
			);
			expect(mockChatHistory.addMessages).not.toHaveBeenCalled();
		});

		it('should use saveContext when steps is undefined', async () => {
			await saveToMemory('Simple question', 'Simple answer', mockMemory);

			expect(mockMemory.saveContext).toHaveBeenCalledWith(
				{ input: 'Simple question' },
				{ output: 'Simple answer' },
			);
			expect(mockChatHistory.addMessages).not.toHaveBeenCalled();
		});

		it('should save the steps of every round of the turn', async () => {
			const round = (id: string, tool: string): ToolCallData => ({
				action: {
					tool,
					toolInput: {},
					log: tool,
					messageLog: [
						new AIMessage({
							content: '',
							tool_calls: [{ id, name: tool, args: {}, type: 'tool_call' }],
						}),
					],
					toolCallId: id,
					type: 'tool_call',
				},
				observation: `${tool} result`,
			});

			await saveToMemory('Question', 'Answer', mockMemory, [
				round('call-1', 'search'),
				round('call-2', 'calculator'),
			]);

			const saved: Array<{ getType: () => string }> = mockChatHistory.addMessages.mock.calls[0][0];
			expect(saved.map((m) => m.getType())).toEqual(['human', 'ai', 'tool', 'ai', 'tool', 'ai']);
			expect(mockMemory.saveContext).not.toHaveBeenCalled();
		});
	});

	describe('buildToolContext', () => {
		it('should build tool context string from single step', () => {
			const steps: ToolCallData[] = [
				{
					action: {
						tool: 'calculator',
						toolInput: { expression: '2+2' },
						log: 'Using calculator',
						toolCallId: 'call_123',
						type: 'tool_call',
					},
					observation: '4',
				},
			];

			const result = buildToolContext(steps);

			expect(result).toBe('Tool: calculator, Input: {"expression":"2+2"}, Result: 4');
		});

		it('should build tool context string from multiple steps', () => {
			const steps: ToolCallData[] = [
				{
					action: {
						tool: 'weather',
						toolInput: { location: 'New York' },
						log: 'Getting weather',
						toolCallId: 'call_123',
						type: 'tool_call',
					},
					observation: 'Sunny, 72°F',
				},
				{
					action: {
						tool: 'time',
						toolInput: { timezone: 'EST' },
						log: 'Getting time',
						toolCallId: 'call_124',
						type: 'tool_call',
					},
					observation: '14:30',
				},
			];

			const result = buildToolContext(steps);

			expect(result).toBe(
				'Tool: weather, Input: {"location":"New York"}, Result: Sunny, 72°F; Tool: time, Input: {"timezone":"EST"}, Result: 14:30',
			);
		});

		it('should return empty string for empty steps array', () => {
			const result = buildToolContext([]);

			expect(result).toBe('');
		});

		it('should handle complex tool inputs', () => {
			const steps: ToolCallData[] = [
				{
					action: {
						tool: 'search',
						toolInput: {
							query: 'typescript testing',
							filters: { language: 'en', date: '2024' },
							limit: 10,
						},
						log: 'Searching',
						toolCallId: 'call_125',
						type: 'tool_call',
					},
					observation: 'Found 10 results',
				},
			];

			const result = buildToolContext(steps);

			expect(result).toBe(
				'Tool: search, Input: {"query":"typescript testing","filters":{"language":"en","date":"2024"},"limit":10}, Result: Found 10 results',
			);
		});
	});
});
