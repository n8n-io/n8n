import type { INodeTypes } from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
	AGENT,
	agentV1Workflow,
	ANSWER,
	CALCULATOR,
	loadAgentNodeTypes,
	MODEL,
	runOnEngineV1,
} from './agent-fixtures';
import { DEFAULT_COMPLETION_TOKENS, DEFAULT_PROMPT_TOKENS } from './scripted-chat-model';

const restoreUserFolder = vi.hoisted(() => {
	const { mkdtempSync, rmSync } = process.getBuiltinModule('fs');
	const { tmpdir } = process.getBuiltinModule('os');
	const { join } = process.getBuiltinModule('path');
	const originalUserFolder = process.env.N8N_USER_FOLDER;
	const testUserFolder = mkdtempSync(join(tmpdir(), 'n8n-agent-acceptance-'));
	process.env.N8N_USER_FOLDER = testUserFolder;
	return () => {
		if (originalUserFolder === undefined) delete process.env.N8N_USER_FOLDER;
		else process.env.N8N_USER_FOLDER = originalUserFolder;
		rmSync(testUserFolder, { recursive: true, force: true });
	};
});

describe('AI Agent V3 with the scripted chat model on engine v1', () => {
	let nodeTypes: INodeTypes;

	beforeAll(async () => {
		nodeTypes = await loadAgentNodeTypes();
	}, 30_000);

	afterAll(restoreUserFolder);

	it('answers with the result of the real Calculator tool', async () => {
		const workflow = agentV1Workflow({
			prompt: 'What is 5 times 5?',
			rounds: [
				{ toolCalls: [{ name: CALCULATOR, args: { input: '5*5' } }] },
				{ text: '5 times 5 is {{lastToolResult}}' },
			],
		});

		const run = await runOnEngineV1(workflow, nodeTypes);
		const { runData, error } = run.data.resultData;

		expect(error).toBeUndefined();
		expect(run.status).toBe('success');

		const calculatorOutput = runData[CALCULATOR]?.[0]?.data?.[NodeConnectionTypes.AiTool];
		expect(calculatorOutput).toEqual([[expect.objectContaining({ json: { response: '25' } })]]);

		const finalAnswer = '5 times 5 is [{"response":"25"}]';
		expect(runData[AGENT]?.at(-1)?.data?.main).toEqual([
			[expect.objectContaining({ json: { output: finalAnswer } })],
		]);
		expect(runData[ANSWER]?.[0]?.data?.main).toEqual([
			[expect.objectContaining({ json: { answer: finalAnswer } })],
		]);

		const tokenUsage = (runData[MODEL] ?? []).map(
			(task) => task.data?.[NodeConnectionTypes.AiLanguageModel]?.[0]?.[0]?.json.tokenUsage,
		);
		const usage = {
			promptTokens: DEFAULT_PROMPT_TOKENS,
			completionTokens: DEFAULT_COMPLETION_TOKENS,
			totalTokens: DEFAULT_PROMPT_TOKENS + DEFAULT_COMPLETION_TOKENS,
		};
		expect(tokenUsage).toMatchObject([usage, usage]);
	});
});
