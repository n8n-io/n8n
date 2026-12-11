import type { User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { CredentialsService } from '@/credentials/credentials.service';
import type { AgentConfigService } from '@/modules/agents/agent-config.service';

import { AgentOwnModelResolver } from '../checker-model-resolver';

const { resolveModelMock, createProviderMock } = vi.hoisted(() => ({
	resolveModelMock: vi.fn(),
	createProviderMock: vi.fn((..._args: unknown[]) => ({})),
}));
vi.mock('@/modules/agents/json-config/model-config', () => ({
	resolveCredentialAwareModelConfig: (...args: unknown[]) => resolveModelMock(...args),
}));
vi.mock('@/modules/agents/utils/agent-credential-provider', () => ({
	createAgentCredentialProvider: (...args: unknown[]) => createProviderMock(...args),
}));

describe('AgentOwnModelResolver', () => {
	const user = mock<User>({ id: 'user-1' });
	const ctx = { agentId: 'agent-1', projectId: 'project-1', user };
	const credentialsService = mock<CredentialsService>();
	let agentConfigService: ReturnType<typeof mock<AgentConfigService>>;

	beforeEach(() => {
		vi.clearAllMocks();
		agentConfigService = mock<AgentConfigService>();
	});

	it('uses the model and the credential of the agent', async () => {
		agentConfigService.getConfig.mockResolvedValue({
			model: 'anthropic/claude-sonnet-4-5',
			credential: 'cred-1',
		} as never);
		resolveModelMock.mockResolvedValue({ id: 'anthropic/claude-sonnet-4-5', apiKey: 'k' });

		const config = await new AgentOwnModelResolver(agentConfigService, credentialsService).resolve(
			ctx,
		);

		expect(config).toEqual({ id: 'anthropic/claude-sonnet-4-5', apiKey: 'k' });
		expect(agentConfigService.getConfig).toHaveBeenCalledWith('agent-1', 'project-1');
		expect(createProviderMock).toHaveBeenCalledWith(
			credentialsService,
			'project-1',
			user,
			'agent-1',
		);
		expect(resolveModelMock).toHaveBeenCalledWith(
			'anthropic/claude-sonnet-4-5',
			'cred-1',
			expect.anything(),
		);
	});

	it('throws when the agent has no model or no credential', async () => {
		agentConfigService.getConfig.mockResolvedValue({ model: 'anthropic/x' } as never);

		await expect(
			new AgentOwnModelResolver(agentConfigService, credentialsService).resolve(ctx),
		).rejects.toThrow('This agent has no configured model and credential to check with.');
	});
});
