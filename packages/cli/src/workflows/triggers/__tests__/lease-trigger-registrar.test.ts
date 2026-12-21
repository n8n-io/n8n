import type {
	OperationContext,
	Transaction,
	TransactionRunner,
	WorkflowRepository,
	WorkflowTriggerRegistrationRepository,
} from '@n8n/db';
import type { DurableLeaseService } from '@n8n/backend-module-durable-leases';
import { UnknownLeaseKindError } from '@n8n/leases';
import { mock } from 'vitest-mock-extended';

import { LeaseTriggerRegistrar } from '@/workflows/triggers/lease-trigger-registrar';
import type { LeasedTriggerPolicy } from '@/workflows/triggers/leased-trigger-policy';

import { createRegistrationRow, logger, node } from './trigger-test-utils';

describe('LeaseTriggerRegistrar', () => {
	const ctx: OperationContext = { trx: mock<Transaction>() };
	let policy: ReturnType<typeof mock<LeasedTriggerPolicy>>;
	let txRunner: ReturnType<typeof mock<TransactionRunner>>;
	let workflowRepository: ReturnType<typeof mock<WorkflowRepository>>;
	let repository: ReturnType<typeof mock<WorkflowTriggerRegistrationRepository>>;
	let leaseService: ReturnType<typeof mock<DurableLeaseService>>;
	let registrar: LeaseTriggerRegistrar;
	let committed: boolean;
	let committedAtAnnounce: boolean | undefined;

	beforeEach(() => {
		vi.clearAllMocks();
		policy = mock<LeasedTriggerPolicy>();
		txRunner = mock<TransactionRunner>();
		committed = false;
		committedAtAnnounce = undefined;
		txRunner.run.mockImplementation(async (_ctx, fn) => {
			const result = await fn(ctx);
			committed = true;
			return result;
		});
		workflowRepository = mock<WorkflowRepository>();
		repository = mock<WorkflowTriggerRegistrationRepository>();
		leaseService = mock<DurableLeaseService>();
		leaseService.changed.mockImplementation(async () => {
			committedAtAnnounce = committed;
		});
		registrar = new LeaseTriggerRegistrar(
			policy,
			txRunner,
			workflowRepository,
			repository,
			leaseService,
			logger,
		);
	});

	describe('register', () => {
		it('stores the published version and a distinct registration id per node, then announces them', async () => {
			workflowRepository.lockPublishedNodeIds.mockResolvedValue({
				versionId: 'v1',
				nodeIds: new Set(['a', 'b']),
			});
			repository.upsertRegistrations.mockResolvedValue([
				createRegistrationRow('wf', 'a'),
				createRegistrationRow('wf', 'b'),
			]);

			await registrar.register('wf', [node('a', 't'), node('b', 't'), node('a', 't')]);

			const [workflowId, versionId, registrations, usedCtx] =
				repository.upsertRegistrations.mock.calls[0];
			expect(workflowId).toBe('wf');
			expect(versionId).toBe('v1');
			expect(usedCtx).toBe(ctx);
			expect(registrations.map((r) => r.nodeId)).toEqual(['a', 'b']);
			expect(registrations[0].registrationId).toMatch(/^[0-9a-f-]{36}$/);
			expect(registrations[0].registrationId).not.toBe(registrations[1].registrationId);
			expect(leaseService.changed).toHaveBeenCalledWith('workflow-trigger', [
				{ workflowId: 'wf', nodeId: 'a' },
				{ workflowId: 'wf', nodeId: 'b' },
			]);
			expect(committedAtAnnounce).toBe(true);
		});

		it('writes nothing for an unpublished workflow', async () => {
			workflowRepository.lockPublishedNodeIds.mockResolvedValue(undefined);

			await expect(registrar.register('wf', [node('a', 't')])).resolves.toBeUndefined();

			expect(repository.upsertRegistrations).not.toHaveBeenCalled();
			expect(leaseService.changed).not.toHaveBeenCalled();
		});

		it('rejects with the announcement error', async () => {
			workflowRepository.lockPublishedNodeIds.mockResolvedValue({
				versionId: 'v1',
				nodeIds: new Set(['a']),
			});
			repository.upsertRegistrations.mockResolvedValue([createRegistrationRow('wf', 'a')]);
			const error = new Error('lease down');
			leaseService.changed.mockRejectedValue(error);

			await expect(registrar.register('wf', [node('a', 't')])).rejects.toBe(error);
		});

		it('keeps the rows and warns when the lease kind is not registered', async () => {
			workflowRepository.lockPublishedNodeIds.mockResolvedValue({
				versionId: 'v1',
				nodeIds: new Set(['a']),
			});
			repository.upsertRegistrations.mockResolvedValue([createRegistrationRow('wf', 'a')]);
			leaseService.changed.mockRejectedValue(new UnknownLeaseKindError('workflow-trigger'));

			await expect(registrar.register('wf', [node('a', 't')])).resolves.toBeUndefined();

			expect(committed).toBe(true);
			expect(logger.warn).toHaveBeenCalledWith('Workflow trigger lease kind is not registered', {
				workflowId: 'wf',
				nodeIds: ['a'],
			});
		});

		it('rejects and does not announce when the transaction rejects', async () => {
			txRunner.run.mockRejectedValue(new Error('db down'));

			await expect(registrar.register('wf', [node('a', 't')])).rejects.toThrow('db down');

			expect(leaseService.changed).not.toHaveBeenCalled();
		});
	});

	describe('deregister', () => {
		it('announces every requested node once, even when its row is already gone', async () => {
			repository.deleteRegistrations.mockResolvedValue([]);

			await expect(registrar.deregister('wf', ['a', 'b', 'a'])).resolves.toBeUndefined();

			expect(repository.deleteRegistrations).toHaveBeenCalledWith('wf', ['a', 'b', 'a'], ctx);
			expect(leaseService.changed).toHaveBeenCalledWith('workflow-trigger', [
				{ workflowId: 'wf', nodeId: 'a' },
				{ workflowId: 'wf', nodeId: 'b' },
			]);
			expect(committedAtAnnounce).toBe(true);
		});

		it('rejects with the announcement error', async () => {
			repository.deleteRegistrations.mockResolvedValue([createRegistrationRow('wf', 'a')]);
			const error = new Error('lease down');
			leaseService.changed.mockRejectedValue(error);

			await expect(registrar.deregister('wf', ['a'])).rejects.toBe(error);
		});

		it('deletes the rows and warns when the lease kind is not registered', async () => {
			repository.deleteRegistrations.mockResolvedValue([createRegistrationRow('wf', 'a')]);
			leaseService.changed.mockRejectedValue(new UnknownLeaseKindError('workflow-trigger'));

			await expect(registrar.deregister('wf', ['a'])).resolves.toBeUndefined();

			expect(committed).toBe(true);
			expect(logger.warn).toHaveBeenCalledWith('Workflow trigger lease kind is not registered', {
				workflowId: 'wf',
				nodeIds: ['a'],
			});
		});

		it('opens no transaction and announces nothing for no nodes', async () => {
			await registrar.deregister('wf', []);

			expect(txRunner.run).not.toHaveBeenCalled();
			expect(leaseService.changed).not.toHaveBeenCalled();
		});
	});
});
