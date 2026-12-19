import type { StoredAgentConfig } from '@n8n/api-types';
import type { OperationContext, ServiceAccount, TransactionRunner } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { ServiceAccountService } from '@/services/service-account.service';

import type { AgentServiceAccountService } from '../../agent-service-account.service';
import type { CloudBrowserAvailabilityService } from '../../cloud-browser/cloud-browser-availability.service';
import type { AgentRepository } from '../../repositories/agent.repository';
import { SystemAgentRegistrationService } from '../system-agent-registration.service';
import { SystemAgentRegistry } from '../system-agent-registry';
import type { SystemAgentProvider } from '../system-agent.types';

describe('SystemAgentRegistrationService', () => {
	function setup() {
		const registry = new SystemAgentRegistry();
		const agentRepository = mock<AgentRepository>();
		const serviceAccountService = mock<ServiceAccountService>();
		const transactionRunner = mock<TransactionRunner>();
		const agentServiceAccount = mock<AgentServiceAccountService>();
		const txCtx: OperationContext = {};
		transactionRunner.run.mockImplementation(async (_ctx, fn) => await fn(txCtx));
		serviceAccountService.create.mockResolvedValue({
			serviceAccount: mock<ServiceAccount>({ id: 'sa-1' }),
			project: mock(),
		});
		const service = new SystemAgentRegistrationService(
			registry,
			agentRepository,
			serviceAccountService,
			transactionRunner,
			agentServiceAccount,
			mock<CloudBrowserAvailabilityService>(),
		);
		const provider = {
			agentId: 'other-agent',
			name: 'Other Agent',
			visibility: 'user',
			authorizeUser: vi.fn(async () => true),
			authorize: vi.fn(async () => true),
			prepareTurn: vi.fn(),
		} satisfies SystemAgentProvider;
		return {
			service,
			registry,
			agentRepository,
			serviceAccountService,
			agentServiceAccount,
			txCtx,
			provider,
		};
	}

	const config: StoredAgentConfig = {
		name: 'Other Agent',
		model: '',
		instructions: 'Do the task.',
	};

	describe('register', () => {
		it('makes sure the instance agent row exists before it registers the provider', async () => {
			const { service, agentRepository, registry, provider } = setup();
			agentRepository.updateInstanceAgentIfExists.mockResolvedValue(true);

			await service.register(provider);

			expect(agentRepository.updateInstanceAgentIfExists).toHaveBeenCalledWith(
				'other-agent',
				'Other Agent',
				undefined,
			);
			// A provider without sub-agents seeds only its own row.
			expect(agentRepository.updateInstanceAgentIfExists).toHaveBeenCalledTimes(1);
			expect(registry.get('other-agent')).toBe(provider);
		});

		it('makes no row for a sub-agent, so an instance that never starts its job has none', async () => {
			const { service, agentRepository, registry, provider } = setup();
			agentRepository.updateInstanceAgentIfExists.mockResolvedValue(true);
			const withSubAgent = {
				...provider,
				subAgents: [{ id: 'other-agent-helper', name: 'Helper', config }],
			};

			await service.register(withSubAgent);

			expect(agentRepository.updateInstanceAgentIfExists).toHaveBeenCalledTimes(1);
			expect(registry.get('other-agent')).toBe(withSubAgent);
		});

		it('does not register a provider whose agent row cannot be seeded', async () => {
			const { service, agentRepository, registry, provider } = setup();
			agentRepository.updateInstanceAgentIfExists.mockRejectedValue(new Error('project agent'));

			await expect(service.register(provider)).rejects.toThrow('project agent');
			expect(registry.has('other-agent')).toBe(false);
		});
	});

	describe('ensureInstanceAgent', () => {
		it('only renames an agent that exists', async () => {
			const { service, agentRepository, serviceAccountService } = setup();
			agentRepository.updateInstanceAgentIfExists.mockResolvedValue(true);

			await service.ensureInstanceAgent('other-agent', 'Other Agent');

			expect(serviceAccountService.create).not.toHaveBeenCalled();
			expect(agentRepository.insertInstanceAgent).not.toHaveBeenCalled();
		});

		it('inserts a new agent with a new service account in one transaction', async () => {
			const { service, agentRepository, serviceAccountService, agentServiceAccount, txCtx } =
				setup();
			agentRepository.updateInstanceAgentIfExists.mockResolvedValue(false);
			agentRepository.insertInstanceAgent.mockResolvedValue(true);

			await service.ensureInstanceAgent('other-agent', 'Other Agent');

			expect(serviceAccountService.create).toHaveBeenCalledWith('Other Agent', txCtx);
			expect(agentRepository.insertInstanceAgent).toHaveBeenCalledWith(
				'other-agent',
				'Other Agent',
				'sa-1',
				txCtx,
				undefined,
			);
			expect(agentRepository.updateInstanceAgentIfExists).toHaveBeenCalledTimes(1);
			expect(agentServiceAccount.reportCreated).toHaveBeenCalledWith(
				{ id: 'other-agent', identityId: 'sa-1', projectId: null },
				{ kind: 'system', reason: 'startup' },
			);
		});

		it('reports why it made the account', async () => {
			const { service, agentRepository, agentServiceAccount } = setup();
			agentRepository.updateInstanceAgentIfExists.mockResolvedValue(false);
			agentRepository.insertInstanceAgent.mockResolvedValue(true);

			await service.ensureInstanceAgent('other-agent-helper', 'Helper', config, 'first-use');

			expect(agentServiceAccount.reportCreated).toHaveBeenCalledWith(
				{ id: 'other-agent-helper', identityId: 'sa-1', projectId: null },
				{ kind: 'system', reason: 'first-use' },
			);
		});

		it('rolls back, renames and reports nothing when another main inserted the agent first', async () => {
			const { service, agentRepository, agentServiceAccount } = setup();
			agentRepository.updateInstanceAgentIfExists.mockResolvedValue(false);
			agentRepository.insertInstanceAgent.mockResolvedValue(false);

			await expect(
				service.ensureInstanceAgent('other-agent', 'Other Agent'),
			).resolves.toBeUndefined();

			expect(agentRepository.updateInstanceAgentIfExists).toHaveBeenCalledTimes(2);
			expect(agentServiceAccount.reportCreated).not.toHaveBeenCalled();
		});

		it('passes the config to the update of an agent that exists', async () => {
			const { service, agentRepository } = setup();
			agentRepository.updateInstanceAgentIfExists.mockResolvedValue(true);

			await service.ensureInstanceAgent('other-agent', 'Other Agent', config);

			expect(agentRepository.updateInstanceAgentIfExists).toHaveBeenCalledWith(
				'other-agent',
				'Other Agent',
				config,
			);
			expect(agentRepository.insertInstanceAgent).not.toHaveBeenCalled();
		});

		it('inserts a new agent with its config', async () => {
			const { service, agentRepository, txCtx } = setup();
			agentRepository.updateInstanceAgentIfExists.mockResolvedValue(false);
			agentRepository.insertInstanceAgent.mockResolvedValue(true);

			await service.ensureInstanceAgent('other-agent', 'Other Agent', config);

			expect(agentRepository.insertInstanceAgent).toHaveBeenCalledWith(
				'other-agent',
				'Other Agent',
				'sa-1',
				txCtx,
				config,
			);
		});

		it('passes the config to the update when another main inserted the agent first', async () => {
			const { service, agentRepository } = setup();
			agentRepository.updateInstanceAgentIfExists.mockResolvedValue(false);
			agentRepository.insertInstanceAgent.mockResolvedValue(false);

			await service.ensureInstanceAgent('other-agent', 'Other Agent', config);

			expect(agentRepository.updateInstanceAgentIfExists).toHaveBeenCalledTimes(2);
			expect(agentRepository.updateInstanceAgentIfExists).toHaveBeenLastCalledWith(
				'other-agent',
				'Other Agent',
				config,
			);
		});

		it('throws other errors', async () => {
			const { service, agentRepository } = setup();
			agentRepository.updateInstanceAgentIfExists.mockResolvedValue(false);
			agentRepository.insertInstanceAgent.mockRejectedValue(new Error('db down'));

			await expect(service.ensureInstanceAgent('other-agent', 'Other Agent')).rejects.toThrow(
				'db down',
			);
			expect(agentRepository.updateInstanceAgentIfExists).toHaveBeenCalledTimes(1);
		});
	});
});
