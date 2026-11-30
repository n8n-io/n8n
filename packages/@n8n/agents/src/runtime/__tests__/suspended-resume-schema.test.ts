/**
 * A suspended tool call keeps the resume schema of the tool at suspend time.
 * A resume checks its data against that stored schema, so a tool can change its
 * resume schema without breaking calls that suspended before the change.
 *
 * The model is scripted with `MockLanguageModelV3`, so the real `streamText`
 * tool-call parsing runs.
 */
import { convertArrayToReadableStream, MockLanguageModelV3 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { chunksOfType, collectStreamChunks } from '../../__tests__/integration/helpers';
import { Agent, Tool, type CheckpointStore, type SerializableAgentState } from '../../index';

type MockStreamResult = Awaited<ReturnType<MockLanguageModelV3['doStream']>>;
type MockStreamPart = MockStreamResult['stream'] extends ReadableStream<infer P> ? P : never;

const USAGE: Extract<MockStreamPart, { type: 'finish' }>['usage'] = {
	inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 5, text: 5, reasoning: 0 },
};

function toolCallTurn(): MockStreamResult {
	const parts: MockStreamPart[] = [
		{ type: 'stream-start', warnings: [] },
		{ type: 'tool-call', toolCallId: 'tc-1', toolName: 'setup', input: '{"id":"1"}' },
		{ type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: USAGE },
	];
	return { stream: convertArrayToReadableStream(parts) };
}

function textTurn(): MockStreamResult {
	const parts: MockStreamPart[] = [
		{ type: 'stream-start', warnings: [] },
		{ type: 'text-start', id: 'txt-1' },
		{ type: 'text-delta', id: 'txt-1', delta: 'Done.' },
		{ type: 'text-end', id: 'txt-1' },
		{ type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: USAGE },
	];
	return { stream: convertArrayToReadableStream(parts) };
}

function scriptedModel(turn: () => MockStreamResult) {
	return new MockLanguageModelV3({
		provider: 'mock',
		modelId: 'scripted',
		doStream: async () => await Promise.resolve(turn()),
	});
}

/** One store that two agents share, like two deploys on one database. */
function sharedCheckpointStore(): CheckpointStore {
	const store = new Map<string, SerializableAgentState>();
	return {
		save: async (key, state) => {
			await Promise.resolve(store.set(key, state));
		},
		load: async (key) => await Promise.resolve(store.get(key)),
		delete: async (key) => {
			await Promise.resolve(store.delete(key));
		},
	};
}

type Action = 'apply' | 'preview';

/** A tool that suspends once and records the resume data it receives. */
function setupTool(actions: [Action, ...Action[]], received: unknown[]) {
	return new Tool('setup')
		.description('Set up an item')
		.input(z.object({ id: z.string() }))
		.suspend(z.object({ message: z.string() }))
		.resume(z.object({ approved: z.boolean(), action: z.enum(actions).optional() }))
		.handler(async (_input, ctx) => {
			if (!ctx.resumeData) return await ctx.suspend({ message: 'Confirm setup' });
			received.push(ctx.resumeData);
			return { ok: true };
		})
		.build();
}

/** Suspend under one resume schema, then resume in a second agent under another. */
async function suspendThenResume(options: {
	suspendWith: [Action, ...Action[]];
	resumeWith: [Action, ...Action[]];
	resumeData: { approved: boolean; action: Action };
}) {
	const checkpoint = sharedCheckpointStore();
	const first = await new Agent('agent-a')
		.model(scriptedModel(toolCallTurn))
		.instructions('Use the tools.')
		.checkpoint(checkpoint)
		.tool(setupTool(options.suspendWith, []))
		.stream('Go');
	const pending = chunksOfType(await collectStreamChunks(first.stream), 'tool-call-suspended')[0];
	if (!pending?.runId || !pending.toolCallId) throw new Error('Expected agent A to suspend');

	const received: unknown[] = [];
	const resumed = await new Agent('agent-b')
		.model(scriptedModel(textTurn))
		.instructions('Use the tools.')
		.checkpoint(checkpoint)
		.tool(setupTool(options.resumeWith, received))
		.resume('stream', options.resumeData, {
			runId: pending.runId,
			toolCallId: pending.toolCallId,
		});
	const chunks = await collectStreamChunks(resumed.stream);
	return { errors: chunksOfType(chunks, 'error'), received };
}

describe('resume schema of a suspended tool call', () => {
	it('checks a suspended tool call against the resume schema stored when it suspended', async () => {
		const resumeData = { approved: true, action: 'preview' as const };

		const { errors, received } = await suspendThenResume({
			suspendWith: ['apply', 'preview'],
			resumeWith: ['apply'],
			resumeData,
		});

		expect(errors).toEqual([]);
		expect(received).toEqual([resumeData]);
	});

	it('rejects resume data that the stored resume schema does not allow', async () => {
		await expect(
			suspendThenResume({
				suspendWith: ['apply'],
				resumeWith: ['apply'],
				resumeData: { approved: true, action: 'preview' },
			}),
		).rejects.toThrow('Invalid resume payload');
	});
});
