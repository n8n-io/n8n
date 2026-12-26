/**
 * A model can call a tool with input that does not match the tool schema. The
 * model gets a tool error that names the wrong keys and the allowed keys, and
 * can then call the tool again with correct input.
 *
 * The model is scripted with `MockLanguageModelV3`, so the real `streamText`
 * input validation runs.
 */
import { convertArrayToReadableStream, MockLanguageModelV3 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { z } from 'zod/v3';

import { chunksOfType, collectStreamChunks } from './helpers';
import { Agent, Tool } from '../../index';

type LanguageModelV3CallOptions = Parameters<MockLanguageModelV3['doStream']>[0];
type MockStreamResult = Awaited<ReturnType<MockLanguageModelV3['doStream']>>;
type MockStreamPart = MockStreamResult['stream'] extends ReadableStream<infer P> ? P : never;

const USAGE: Extract<MockStreamPart, { type: 'finish' }>['usage'] = {
	inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 5, text: 5, reasoning: 0 },
};

function makeToolCallTurn(
	toolCallId: string,
	toolName: string,
	args: Record<string, unknown>,
): MockStreamResult {
	const parts: MockStreamPart[] = [
		{ type: 'stream-start', warnings: [] },
		{ type: 'tool-call', toolCallId, toolName, input: JSON.stringify(args) },
		{ type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: USAGE },
	];
	return { stream: convertArrayToReadableStream(parts) };
}

function makeTextTurn(text: string): MockStreamResult {
	const parts: MockStreamPart[] = [
		{ type: 'stream-start', warnings: [] },
		{ type: 'text-start', id: 'txt-1' },
		{ type: 'text-delta', id: 'txt-1', delta: text },
		{ type: 'text-end', id: 'txt-1' },
		{ type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: USAGE },
	];
	return { stream: convertArrayToReadableStream(parts) };
}

/** The tool results that the model got in its prompt for one call. */
function toolResultsInPrompt(options: LanguageModelV3CallOptions) {
	return options.prompt
		.filter((message) => message.role === 'tool')
		.flatMap((message) => message.content)
		.filter((part) => part.type === 'tool-result');
}

describe('tool calls with invalid input', () => {
	it('returns a correctable tool error to the model and runs the retry', async () => {
		const turns = [
			makeToolCallTurn('tc-1', 'search_text', { pattern: 'adoption', head_limit: 20, C: 3 }),
			makeToolCallTurn('tc-2', 'search_text', {
				pattern: 'adoption',
				head_limit: 20,
				context_lines: 3,
			}),
			makeTextTurn('Found it.'),
		];
		const prompts: LanguageModelV3CallOptions[] = [];
		const model = new MockLanguageModelV3({
			provider: 'mock',
			modelId: 'scripted',
			doStream: async (options) => {
				prompts.push(options);
				return turns[prompts.length - 1];
			},
		});

		const inputs: unknown[] = [];
		const agent = new Agent('invalid-tool-input-agent')
			.model(model)
			.instructions('Use the tools.')
			.tool(
				new Tool('search_text')
					.description('Search text')
					.input(
						z
							.object({
								pattern: z.string(),
								head_limit: z.number().optional(),
								context_lines: z.number().optional(),
							})
							.strict(),
					)
					.handler(async (input) => {
						inputs.push(input);
						return { matches: 1 };
					}),
			);

		const result = await agent.stream('Search for adoption');
		const chunks = await collectStreamChunks(result.stream);

		expect(inputs).toEqual([{ pattern: 'adoption', head_limit: 20, context_lines: 3 }]);

		const [rejected] = toolResultsInPrompt(prompts[1]);
		expect(rejected).toMatchObject({ toolCallId: 'tc-1', output: { type: 'error-text' } });
		const errorText = rejected.output.type === 'error-text' ? rejected.output.value : '';
		expect(errorText).toBe(
			'Invalid input for tool search_text: unknown key `C`. ' +
				'Allowed keys: `pattern`, `head_limit`, `context_lines`. ' +
				'Use only the keys in the search_text schema, with their exact names, and call the tool again.',
		);

		expect(toolResultsInPrompt(prompts[2]).map((part) => part.output.type)).toEqual([
			'error-text',
			'json',
		]);
		expect(chunksOfType(chunks, 'error')).toEqual([]);
		expect(chunksOfType(chunks, 'finish').at(-1)?.finishReason).toBe('stop');
	});
});
