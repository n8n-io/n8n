import { AIMessageChunk } from '@langchain/core/messages';
import { tool } from '@langchain/core/tools';
import { FakeStreamingChatModel } from '@langchain/core/utils/testing';
import type { IExecuteFunctions, INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod';

import { AgentV2 } from '../../V2/AgentV2.node';

it('keeps an empty observation when the next call uses the same tool', async () => {
	const calls = ['first', 'second'].map((id) => ({
		id,
		name: 'lookup',
		args: { key: id },
		type: 'tool_call' as const,
	}));
	const model = new FakeStreamingChatModel({
		chunks: [new AIMessageChunk({ content: '', tool_calls: calls })],
	});
	const lookup = tool(async ({ key }) => (key === 'first' ? '' : 'found'), {
		name: 'lookup',
		description: 'Look up a key',
		schema: z.object({ key: z.string() }),
	});
	const ctx = mock<IExecuteFunctions>({ logger: mock<IExecuteFunctions['logger']>() });
	ctx.getNode.mockReturnValue(mock<INode>({ name: 'Agent', typeVersion: 2.2, parameters: {} }));
	ctx.getWorkflow.mockReturnValue({ name: 'Test', active: false });
	ctx.getInputData.mockReturnValue([{ json: {} }]);
	ctx.getParentNodes.mockReturnValue([]);
	ctx.isStreaming.mockReturnValue(true);
	ctx.getNodeParameter.mockImplementation((key, _index, fallback) => {
		if (key === 'text') return 'Look up both keys';
		if (key === 'options') return { returnIntermediateSteps: true, maxIterations: 1 };
		return fallback;
	});
	ctx.getInputConnectionData.mockImplementation(async (type) => {
		if (type === 'ai_languageModel') return model;
		if (type === 'ai_tool') return [lookup];
		return undefined;
	});

	const [[{ json }]] = await AgentV2.prototype.execute.call(ctx);
	expect(json.intermediateSteps).toMatchObject([
		{ action: { toolCallId: 'first' }, observation: '' },
		{ action: { toolCallId: 'second' }, observation: 'found' },
	]);
});
