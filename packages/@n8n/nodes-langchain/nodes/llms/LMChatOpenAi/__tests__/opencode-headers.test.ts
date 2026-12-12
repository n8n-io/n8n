import { ChatOpenAI } from '@langchain/openai';
import { aiClientFetch, getProxyAgent } from '@n8n/ai-utilities';
import { createMockExecuteFunction } from 'n8n-nodes-base/test/nodes/Helpers';
import { type INode, type ISupplyDataFunctions } from 'n8n-workflow';

import { LmChatOpenAi } from '../LmChatOpenAi.node';

vi.mock('@langchain/openai');
vi.mock('@n8n/ai-utilities');

const mockNode: INode = {
	id: '1',
	name: 'OpenAI Chat Model',
	typeVersion: 1.3,
	type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
	position: [0, 0],
	parameters: {},
};

const setupMockContext = (
	credentials: Record<string, unknown>,
	options: Record<string, unknown> = {},
) => {
	const ctx = createMockExecuteFunction<ISupplyDataFunctions>({}, mockNode);
	ctx.getCredentials = vi.fn().mockResolvedValue(credentials);
	ctx.getNode = vi.fn().mockReturnValue(mockNode);
	ctx.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
		if (paramName === 'model.value') return 'gpt-4o';
		if (paramName === 'options') return options;
		if (paramName === 'responsesApiEnabled') return false;
		return undefined;
	});
	return ctx;
};

describe('LmChatOpenAi — OpenCode header injection', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('injects x-opencode-session and x-opencode-client for opencode.ai base URL', async () => {
		const ctx = setupMockContext(
			{ apiKey: 'test-key', url: 'https://opencode.ai/zen/go/openai/v1' },
			{},
		);

		await new LmChatOpenAi().supplyData.call(ctx, 0);

		const params = vi.mocked(ChatOpenAI).mock.calls[0][0];
		expect((params as any).configuration?.defaultHeaders).toMatchObject({
			'x-opencode-session': expect.stringMatching(/^ses_/),
			'x-opencode-client': 'n8n',
		});
	});

	it('does not inject OpenCode headers for non-opencode base URL', async () => {
		const ctx = setupMockContext({ apiKey: 'test-key', url: 'https://api.openai.com/v1' }, {});

		await new LmChatOpenAi().supplyData.call(ctx, 0);

		const params = vi.mocked(ChatOpenAI).mock.calls[0][0];
		expect((params as any).configuration?.defaultHeaders?.['x-opencode-session']).toBeUndefined();
		expect((params as any).configuration?.defaultHeaders?.['x-opencode-client']).toBeUndefined();
	});

	it('preserves user-provided x-opencode-session header', async () => {
		const ctx = setupMockContext(
			{
				apiKey: 'test-key',
				url: 'https://opencode.ai/zen/go/openai/v1',
				header: true,
				headerName: 'x-opencode-session',
				headerValue: 'my-session-id',
			},
			{},
		);

		await new LmChatOpenAi().supplyData.call(ctx, 0);

		const params = vi.mocked(ChatOpenAI).mock.calls[0][0];
		expect((params as any).configuration?.defaultHeaders?.['x-opencode-session']).toBe(
			'my-session-id',
		);
	});

	it('preserves user-provided x-opencode-client header', async () => {
		const ctx = setupMockContext(
			{
				apiKey: 'test-key',
				url: 'https://opencode.ai/zen/go/openai/v1',
				header: true,
				headerName: 'x-opencode-client',
				headerValue: 'my-client',
			},
			{},
		);

		await new LmChatOpenAi().supplyData.call(ctx, 0);

		const params = vi.mocked(ChatOpenAI).mock.calls[0][0];
		expect((params as any).configuration?.defaultHeaders?.['x-opencode-client']).toBe('my-client');
	});

	it('session ID is stable across calls with the same base URL', async () => {
		const ctx1 = setupMockContext(
			{ apiKey: 'test-key', url: 'https://opencode.ai/zen/go/openai/v1' },
			{},
		);
		const ctx2 = setupMockContext(
			{ apiKey: 'test-key', url: 'https://opencode.ai/zen/go/openai/v1' },
			{},
		);

		await new LmChatOpenAi().supplyData.call(ctx1, 0);
		await new LmChatOpenAi().supplyData.call(ctx2, 0);

		const params1 = vi.mocked(ChatOpenAI).mock.calls[0][0];
		const params2 = vi.mocked(ChatOpenAI).mock.calls[1][0];
		expect(params1.defaultHeaders?.['x-opencode-session']).toBe(
			params2.defaultHeaders?.['x-opencode-session'],
		);
	});
});
