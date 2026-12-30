import { ForbiddenError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type {
	SystemAgentStartTurn,
	SystemAgentResumeTurn,
} from '@/modules/agents/system-agents/system-agent.types';

import type {
	AssistantSandboxWorkspaceSource,
	AssistantSandboxLease,
} from '../../assistant-agent/assistant-workspace-source';
import { SELF_HEALING_BILLING_USER_ID } from '../../instance-ai-credit.service';
import type { AssistantTurnEnvironmentFactory } from '../../turn-setup/assistant-turn-environment.factory';
import { SelfHealingAgentProvider } from '../self-healing-agent.provider';
import type { SelfHealingAgentService } from '../self-healing-agent.service';
import type { SelfHealingConfigurationService } from '../self-healing-configuration.service';
import type { SelfHealingInvestigationService } from '../self-healing-investigation.service';

import type { SelfHealingRunInput, SelfHealingRunLifecycle } from '../self-healing-run';

type Turn = SystemAgentStartTurn<AssistantSandboxLease>;

describe('SelfHealingAgentProvider', () => {
	const investigations = mock<SelfHealingInvestigationService>();
	const configuration = mock<SelfHealingConfigurationService>();
	const agent = mock<SelfHealingAgentService>();
	const environment = mock<AssistantTurnEnvironmentFactory>();
	const source = mock<AssistantSandboxWorkspaceSource>();
	const provider = new SelfHealingAgentProvider(
		investigations,
		configuration,
		agent,
		environment,
		source,
		mock(),
	);
	const user = mock<Turn['user']>({ id: 'actor', disabled: false });
	const thread = mock<Turn['thread']>({
		id: 'thread',
		projectId: 'project',
		ownerId: user.id,
		agentId: provider.agentId,
		accessScope: 'user',
	});
	const turn = mock<Turn>({
		type: 'start',
		user,
		thread,
		executionId: 'execution',
		options: { investigationId: 'claim' },
		attachments: [],
		abortSignal: new AbortController().signal,
	});

	it('rejects chat, resume and starts without an owned investigation', async () => {
		await expect(provider.chatTurnOptions()).rejects.toThrow(ForbiddenError);
		await expect(
			provider.prepareTurn(mock<SystemAgentResumeTurn<AssistantSandboxLease>>({ type: 'resume' })),
		).rejects.toThrow(ForbiddenError);
		await expect(provider.prepareTurn({ ...turn, options: {} })).rejects.toThrow(ForbiddenError);
		await expect(
			provider.prepareTurn({ ...turn, thread: mock({ ...thread, ownerId: 'other' }) }),
		).rejects.toThrow(ForbiddenError);
	});

	it('uses the claim actor for credits and the self-healing identity for the proxy', async () => {
		investigations.loadClaim.mockResolvedValue({
			input: mock<SelfHealingRunInput>({ user }),
			lifecycle: mock<SelfHealingRunLifecycle>({ threadId: thread.id, runId: 'run' }),
		});
		agent.prepareHostedTurn.mockImplementation(async (_input, options) => {
			await options.assertCreditsAvailable();
			await options.createProxyRunConfig();
			return { agent: mock() };
		});
		await provider.prepareTurn(turn);
		expect(investigations.loadClaim).toHaveBeenCalledWith({
			investigationId: 'claim',
			userId: 'actor',
			threadId: 'thread',
			projectId: 'project',
		});
		expect(environment.assertAssistantCreditsAvailable).toHaveBeenCalledWith(user);
		expect(environment.createProxyRunConfig).toHaveBeenCalledWith({
			id: SELF_HEALING_BILLING_USER_ID,
		});
	});

	it('allows admitted work when new investigations are disabled', async () => {
		configuration.isEnabled.mockResolvedValue(false);
		expect(await provider.authorizeUser(user)).toBe(true);
		expect(await provider.authorizeUser(mock({ disabled: true }))).toBe(false);
	});

	it('releases the one-use workspace without waiting for sandbox destruction', async () => {
		source.destroy.mockReturnValueOnce(new Promise<void>(() => {}));
		await provider.workspace.release?.(
			{ threadId: thread.id, agentId: provider.agentId, projectId: thread.projectId, user },
			mock(),
			{ status: 'completed' },
		);
		expect(source.destroy).toHaveBeenCalledWith({
			agentId: 'self-healing',
			threadId: 'thread',
			userId: 'actor',
		});
	});
});
