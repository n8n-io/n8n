import type { BaseMessage } from '@langchain/core/messages';
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import type { ISupplyDataFunctions } from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';
import { describe, expect, it, vi } from 'vitest';

import type { ScriptedRound } from './scripted-chat-model';
import {
	DEFAULT_COMPLETION_TOKENS,
	DEFAULT_PROMPT_TOKENS,
	LmChatScripted,
	SCRIPTED_CHAT_MODEL_TYPE,
	ScriptedChatModel,
} from './scripted-chat-model';

/** A prompt with the input and one tool message for each result. */
const prompt = (input: string, ...toolResults: string[]): BaseMessage[] => [
	new SystemMessage('You are a helpful assistant'),
	new HumanMessage(input),
	...toolResults.flatMap((result, i) => [
		new AIMessage({
			content: '',
			tool_calls: [{ name: 'Calculator', args: {}, id: `earlier_${i}`, type: 'tool_call' }],
		}),
		new ToolMessage({ content: result, tool_call_id: `earlier_${i}` }),
	]),
];

const answer = async (rounds: ScriptedRound[], messages: BaseMessage[]) =>
	await new ScriptedChatModel({ rounds }).invoke(messages);

describe('ScriptedChatModel', () => {
	it('answers a final text round with the text', async () => {
		const reply = await answer([{ text: 'Hello!' }], prompt('Hi'));

		expect(reply.text).toBe('Hello!');
		expect(reply.tool_calls).toEqual([]);
	});

	it('moves to the next round once each tool call of a round has a tool message', async () => {
		const rounds: ScriptedRound[] = [
			{ toolCalls: [{ name: 'Calculator', args: { input: '1+1' } }] },
			{ toolCalls: [{ name: 'Calculator', args: { input: '2+2' } }] },
			{ text: 'done' },
		];

		const first = await answer(rounds, prompt('go'));
		const second = await answer(rounds, prompt('go', '2'));
		const last = await answer(rounds, prompt('go', '2', '4'));

		expect(first.tool_calls).toEqual([
			{ type: 'tool_call', name: 'Calculator', args: { input: '1+1' }, id: 'call_0_0' },
		]);
		expect(second.tool_calls).toEqual([
			{ type: 'tool_call', name: 'Calculator', args: { input: '2+2' }, id: 'call_1_0' },
		]);
		expect(last.text).toBe('done');
		expect(last.tool_calls).toEqual([]);
	});

	it('sends parallel tool calls in one answer and waits for all of their results', async () => {
		const rounds: ScriptedRound[] = [
			{
				toolCalls: [
					{ name: 'Calculator', args: { input: '1+1' } },
					{ name: 'Calculator', args: { input: '2+2' } },
				],
			},
			{ text: 'done' },
		];

		const first = await answer(rounds, prompt('go'));
		const partlyAnswered = await answer(rounds, prompt('go', '2'));
		const fullyAnswered = await answer(rounds, prompt('go', '2', '4'));

		expect(first.tool_calls?.map(({ id }) => id)).toEqual(['call_0_0', 'call_0_1']);
		expect(partlyAnswered.tool_calls).toEqual(first.tool_calls);
		expect(fullyAnswered.text).toBe('done');
	});

	it('calls a tool the agent does not have, and repeats the call while it gets no result', async () => {
		const rounds: ScriptedRound[] = [
			{ toolCalls: [{ name: 'NoSuchTool', args: { query: 'x' } }] },
			{ text: 'done' },
		];

		const first = await answer(rounds, prompt('go'));
		const again = await answer(rounds, prompt('go'));

		expect(first.tool_calls).toEqual([
			{ type: 'tool_call', name: 'NoSuchTool', args: { query: 'x' }, id: 'call_0_0' },
		]);
		expect(again.tool_calls).toEqual(first.tool_calls);
	});

	it('sends a generated, a missing, an empty and a repeated call id as scripted', async () => {
		const reply = await answer(
			[
				{
					toolCalls: [
						{ name: 'Calculator' },
						{ name: 'Calculator', id: null },
						{ name: 'Calculator', id: '' },
						{ name: 'Calculator', id: 'same' },
						{ name: 'Calculator', id: 'same' },
					],
				},
			],
			prompt('go'),
		);

		expect(reply.tool_calls?.map(({ id }) => id)).toEqual([
			'call_0_0',
			undefined,
			'',
			'same',
			'same',
		]);
		expect(reply.tool_calls?.[0].args).toEqual({});
	});

	it('expands the placeholders in the final text from the prompt', async () => {
		const reply = await answer(
			[
				{ toolCalls: [{ name: 'Calculator' }, { name: 'Calculator' }] },
				{ text: 'For "{{input}}": {{toolResults}}, last {{lastToolResult}}, kept $& as is' },
			],
			prompt('add things', '2', '4'),
		);

		expect(reply.text).toBe('For "add things": 2\n4, last 4, kept $& as is');
	});

	it('returns a text without placeholders verbatim', async () => {
		const reply = await answer([{ text: 'Plain {{unknown}} text' }], prompt('go'));

		expect(reply.text).toBe('Plain {{unknown}} text');
	});

	it('fails once every round of the script is used', async () => {
		await expect(
			answer([{ toolCalls: [{ name: 'Calculator' }] }], prompt('go', '2')),
		).rejects.toThrow('The script has no round left after its 1 rounds');
	});

	it('reports the scripted token usage on the message', async () => {
		const reply = await answer(
			[{ text: 'done', tokenUsage: { promptTokens: 7, completionTokens: 3 } }],
			prompt('go'),
		);

		expect(reply.usage_metadata).toEqual({ input_tokens: 7, output_tokens: 3, total_tokens: 10 });
	});
});

describe('LmChatScripted', () => {
	const supplyContext = (rounds: unknown) => {
		const context = {
			getNodeParameter: vi.fn(() => rounds),
			getNode: () => ({
				id: 'model',
				name: 'Scripted Chat Model',
				type: SCRIPTED_CHAT_MODEL_TYPE,
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			}),
			getNextRunIndex: () => 0,
			addInputData: vi.fn(() => ({ index: 0 })),
			addOutputData: vi.fn(),
			logAiEvent: vi.fn(),
			logger: { debug: vi.fn() },
		};
		return context;
	};

	const supply = async (context: ReturnType<typeof supplyContext>) => {
		const { response } = await new LmChatScripted().supplyData.call(
			context as unknown as ISupplyDataFunctions,
			0,
		);
		expect(response).toBeInstanceOf(ScriptedChatModel);
		return response as ScriptedChatModel;
	};

	const reportedTokenUsage = (context: ReturnType<typeof supplyContext>) =>
		context.addOutputData.mock.calls.map(([connectionType, , data]) => {
			expect(connectionType).toBe(NodeConnectionTypes.AiLanguageModel);
			return (data as Array<Array<{ json: { tokenUsage?: unknown } }>>)[0][0].json.tokenUsage;
		});

	it('reports the default token usage of each answer to the run data', async () => {
		const context = supplyContext([{ toolCalls: [{ name: 'Calculator' }] }, { text: 'done' }]);
		const model = await supply(context);

		await model.invoke(prompt('go'));
		await model.invoke(prompt('go', '2'));

		const usage = {
			promptTokens: DEFAULT_PROMPT_TOKENS,
			completionTokens: DEFAULT_COMPLETION_TOKENS,
			totalTokens: DEFAULT_PROMPT_TOKENS + DEFAULT_COMPLETION_TOKENS,
		};
		expect(reportedTokenUsage(context)).toMatchObject([usage, usage]);
	});

	it('reports the token usage a round overrides', async () => {
		const context = supplyContext(
			JSON.stringify([{ text: 'done', tokenUsage: { promptTokens: 120, completionTokens: 30 } }]),
		);
		const model = await supply(context);

		await model.invoke(prompt('go'));

		expect(reportedTokenUsage(context)).toMatchObject([
			{ promptTokens: 120, completionTokens: 30, totalTokens: 150 },
		]);
	});

	it.each([
		['an empty script', []],
		['a round with no tool calls', [{ toolCalls: [] }]],
		['a round with both text and tool calls', [{ text: 'a', toolCalls: [{ name: 'x' }] }]],
		['a tool call with a number id', [{ toolCalls: [{ name: 'x', id: 1 }] }]],
		['a token usage that is not a number', [{ text: 'a', tokenUsage: { promptTokens: '1' } }]],
	])('rejects %s', async (_, rounds) => {
		await expect(supply(supplyContext(rounds))).rejects.toThrow(
			'The "rounds" parameter is not a valid script',
		);
	});
});
