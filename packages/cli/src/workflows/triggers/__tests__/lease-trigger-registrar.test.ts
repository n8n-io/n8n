import type { Logger } from '@n8n/backend-common';
import type { OperationContext, Transaction, TransactionRunner, WorkflowRepository } from '@n8n/db';
import { WorkflowTriggerRegistrationRepository } from '@n8n/db';
import { UnexpectedError } from '@n8n/errors';
import type { DurableLeaseService } from '@n8n/backend-module-durable-leases';
import { mock } from 'vitest-mock-extended';

import { LeaseTriggerRegistrar } from '@/workflows/triggers/lease-trigger-registrar';
import type { LeasedTriggerPolicy } from '@/workflows/triggers/leased-trigger-policy';

import { createRegistrationRow, node } from './trigger-test-utils';

describe('LeaseTriggerRegistrar', () => {
	const ctx: OperationContext = { trx: mock<Transaction>() };
	let logger: ReturnType<typeof mock<Logger>>;
	let policy: ReturnType<typeof mock<LeasedTriggerPolicy>>;
	let txRunner: ReturnType<typeof mock<TransactionRunner>>;
	let workflowRepository: ReturnType<typeof mock<WorkflowRepository>>;
	let repository: ReturnType<typeof mock<WorkflowTriggerRegistrationRepository>>;
	let leaseService: ReturnType<typeof mock<DurableLeaseService>>;
	let registrar: LeaseTriggerRegistrar;
	let committed: boolean;
	let committedAtAnnounce: boolean | undefined;

	beforeEach(() => {
		logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);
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
			logger,
			policy,
			txRunner,
			workflowRepository,
			repository,
			leaseService,
		);
	});

	describe('register', () => {
		it('stores the active version and a distinct registration id per node, then announces them', async () => {
			workflowRepository.findActiveVersionIds.mockResolvedValue(new Map([['wf', 'v1']]));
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

		it.each([undefined, null])(
			'writes nothing for an unpublished workflow (%s)',
			async (versionId) => {
				workflowRepository.findActiveVersionIds.mockResolvedValue(
					new Map(versionId === null ? [['wf', null]] : []),
				);

				await expect(registrar.register('wf', [node('a', 't')])).resolves.toBeUndefined();

				expect(repository.upsertRegistrations).not.toHaveBeenCalled();
				expect(leaseService.changed).not.toHaveBeenCalled();
			},
		);

		it('logs and resolves when the announcement rejects', async () => {
			workflowRepository.findActiveVersionIds.mockResolvedValue(new Map([['wf', 'v1']]));
			repository.upsertRegistrations.mockResolvedValue([createRegistrationRow('wf', 'a')]);
			leaseService.changed.mockRejectedValue(new Error('lease down'));

			await expect(registrar.register('wf', [node('a', 't')])).resolves.toBeUndefined();

			expect(logger.warn).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ error: expect.objectContaining({ message: 'lease down' }) }),
			);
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

		it('rejects with an unexpected error when the announcement rejects', async () => {
			repository.deleteRegistrations.mockResolvedValue([createRegistrationRow('wf', 'a')]);
			leaseService.changed.mockRejectedValue(new Error('lease down'));

			const error = await registrar.deregister('wf', ['a']).catch((e: unknown) => e);

			expect(error).toBeInstanceOf(UnexpectedError);
			expect((error as Error).cause).toEqual(new Error('lease down'));
		});

		it('opens no transaction and announces nothing for no nodes', async () => {
			await registrar.deregister('wf', []);

			expect(txRunner.run).not.toHaveBeenCalled();
			expect(leaseService.changed).not.toHaveBeenCalled();
		});
	});
});
