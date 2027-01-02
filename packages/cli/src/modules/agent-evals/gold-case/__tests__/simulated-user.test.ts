import type { Logger } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import type { AgentUserProxy } from '@n8n/instance-ai/simulated-user';
import { mock } from 'vitest-mock-extended';

import type { CheckerModelResolver } from '../../session-goal/checker-model-resolver';
import { createGoldCaseUser } from '../simulated-user';

const { createAgentUserProxyMock } = vi.hoisted(() => ({ createAgentUserProxyMock: vi.fn() }));
vi.mock('@n8n/instance-ai/simulated-user', () => ({
	createAgentUserProxy: (...args: unknown[]) => createAgentUserProxyMock(...args),
}));

describe('createGoldCaseUser', () => {
	const ctx = { agentId: 'agent-1', projectId: 'project-1', user: mock<User>({ id: 'user-1' }) };
	const logger = mock<Logger>();
	const proxy: AgentUserProxy = { nextMessage: vi.fn() };
	const resolver = { resolve: vi.fn() } satisfies CheckerModelResolver;

	beforeEach(() => {
		vi.clearAllMocks();
		createAgentUserProxyMock.mockReturnValue(proxy);
		resolver.resolve.mockResolvedValue({ id: 'anthropic/claude-sonnet-4-5', apiKey: 'key' });
	});

	it('resolves the model once and passes it to the simulated user as the resolved model', async () => {
		const user = await createGoldCaseUser({ resolver, logger }, ctx);

		expect(user).toBe(proxy);
		expect(resolver.resolve).toHaveBeenCalledTimes(1);
		expect(resolver.resolve).toHaveBeenCalledWith(ctx);
		expect(createAgentUserProxyMock).toHaveBeenCalledWith(
			expect.objectContaining({
				resolvedModel: { id: 'anthropic/claude-sonnet-4-5', apiKey: 'key' },
			}),
		);
	});

	it('gives the simulated user a logger that logs the warning with the agent id only', async () => {
		await createGoldCaseUser({ resolver, logger }, ctx);
		const { logger: simulatedUserLogger } = createAgentUserProxyMock.mock.calls[0][0] as {
			logger: { warn(message: string): void };
		};

		simulatedUserLogger.warn('the simulated user model call failed: overloaded');

		expect(logger.warn).toHaveBeenCalledWith(
			'[GoldCaseUser] the simulated user model call failed: overloaded',
			{ agentId: 'agent-1' },
		);
	});

	it('lets the error of the resolver propagate', async () => {
		resolver.resolve.mockRejectedValue(new Error('no credential'));

		await expect(createGoldCaseUser({ resolver, logger }, ctx)).rejects.toThrow('no credential');
		expect(createAgentUserProxyMock).not.toHaveBeenCalled();
	});
});
