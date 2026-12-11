import type { Logger } from '@n8n/backend-common';
import type {
	TransactionRunner,
	WorkflowRepository,
	WorkflowTriggerRegistrationRow,
} from '@n8n/db';
import { WorkflowTriggerRegistrationRepository } from '@n8n/db';
import type { DurableLeaseService } from '@n8n/backend-module-durable-leases';
import { mock } from 'vitest-mock-extended';

import { LeaseTriggerRegistrar } from '@/workflows/triggers/lease-trigger-registrar';
import type { LeasedTriggerPolicy } from '@/workflows/triggers/leased-trigger-policy';

import { node } from './trigger-test-utils';

const row = (
	workflowId: string,
	nodeId: string,
	registrationId = 'reg',
): WorkflowTriggerRegistrationRow => ({
	workflowId,
	nodeId,
	registrationId,
	versionId: 'v1',
	replicaCount: 1,
});

describe('LeaseTriggerRegistrar', () => {
	const ctx = { transaction: 'tx' };
	let logger: ReturnType<typeof mock<Logger>>;
	let policy: ReturnType<typeof mock<LeasedTriggerPolicy>>;
	let txRunner: ReturnType<typeof mock<TransactionRunner>>;
	let workflowRepository: ReturnType<typeof mock<WorkflowRepository>>;
	let repository: ReturnType<typeof mock<WorkflowTriggerRegistrationRepository>>;
	let leaseService: ReturnType<typeof mock<DurableLeaseService>>;
	let registrar: LeaseTriggerRegistrar;

	beforeEach(() => {
		logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);
		policy = mock<LeasedTriggerPolicy>();
		txRunner = mock<TransactionRunner>();
		txRunner.run.mockImplementation(async (_ctx, fn) => await fn(ctx as never));
		workflowRepository = mock<WorkflowRepository>();
		repository = mock<WorkflowTriggerRegistrationRepository>();
		leaseService = mock<DurableLeaseService>();
		leaseService.changed.mockResolvedValue(undefined);
		registrar = new LeaseTriggerRegistrar(
			logger,
			policy,
			txRunner,
			workflowRepository,
			repository,
			leaseService,
		);
	});

	describe('handles', () => {
		it.each([true, false])('answers what the policy answers: %s', (leased) => {
			policy.isLeased.mockReturnValue(leased);
			const target = { type: 't', typeVersion: 2 };

			expect(registrar.handles(target)).toBe(leased);
			expect(policy.isLeased).toHaveBeenCalledWith(target);
		});
	});

	describe('register', () => {
		it('stores the active version and a distinct registration id per node', async () => {
			workflowRepository.findActiveVersionIds.mockResolvedValue(new Map([['wf', 'v1']]));
			repository.upsertRegistrations.mockResolvedValue([row('wf', 'a'), row('wf', 'b')]);

			await registrar.register('wf', [node('a', 't'), node('b', 't'), node('a', 't')]);

			const [workflowId, versionId, registrations, usedCtx] =
				repository.upsertRegistrations.mock.calls[0];
			expect(workflowId).toBe('wf');
			expect(versionId).toBe('v1');
			expect(usedCtx).toBe(ctx);
			expect(registrations.map((r) => r.nodeId)).toEqual(['a', 'b']);
			expect(registrations[0].registrationId).toMatch(/^[0-9a-f-]{36}$/);
			expect(registrations[0].registrationId).not.toBe(registrations[1].registrationId);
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

		it('announces the changed keys only after the transaction resolved', async () => {
			let committed = false;
			let committedAtAnnounce: boolean | undefined;
			txRunner.run.mockImplementation(async (_ctx, fn) => {
				const result = await fn(ctx as never);
				committed = true;
				return result;
			});
			leaseService.changed.mockImplementation(async () => {
				committedAtAnnounce = committed;
			});
			workflowRepository.findActiveVersionIds.mockResolvedValue(new Map([['wf', 'v1']]));
			repository.upsertRegistrations.mockResolvedValue([row('wf', 'a'), row('wf', 'b')]);

			await registrar.register('wf', [node('a', 't'), node('b', 't')]);

			expect(leaseService.changed).toHaveBeenCalledWith('workflow-trigger', ['wf:a', 'wf:b']);
			expect(committedAtAnnounce).toBe(true);
		});

		it('rejects and does not announce when the transaction rejects', async () => {
			txRunner.run.mockRejectedValue(new Error('db down'));

			await expect(registrar.register('wf', [node('a', 't')])).rejects.toThrow('db down');

			expect(leaseService.changed).not.toHaveBeenCalled();
		});

		it('logs and resolves when the announcement rejects', async () => {
			workflowRepository.findActiveVersionIds.mockResolvedValue(new Map([['wf', 'v1']]));
			repository.upsertRegistrations.mockResolvedValue([row('wf', 'a')]);
			leaseService.changed.mockRejectedValue(new Error('lease down'));

			await expect(registrar.register('wf', [node('a', 't')])).resolves.toBeUndefined();

			expect(logger.warn).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ error: expect.objectContaining({ message: 'lease down' }) }),
			);
		});
	});

	describe('deregister', () => {
		it('announces the keys of the deleted rows', async () => {
			repository.deleteRegistrations.mockResolvedValue([row('wf', 'a')]);

			await registrar.deregister('wf', ['a', 'unknown']);

			expect(repository.deleteRegistrations).toHaveBeenCalledWith('wf', ['a', 'unknown'], ctx);
			expect(leaseService.changed).toHaveBeenCalledWith('workflow-trigger', ['wf:a']);
		});

		it('announces only after the transaction resolved', async () => {
			let committed = false;
			let committedAtAnnounce: boolean | undefined;
			txRunner.run.mockImplementation(async (_ctx, fn) => {
				const result = await fn(ctx as never);
				committed = true;
				return result;
			});
			leaseService.changed.mockImplementation(async () => {
				committedAtAnnounce = committed;
			});
			repository.deleteRegistrations.mockResolvedValue([row('wf', 'a')]);

			await registrar.deregister('wf', ['a']);

			expect(committedAtAnnounce).toBe(true);
		});

		it('resolves without announcing when no row was deleted', async () => {
			repository.deleteRegistrations.mockResolvedValue([]);

			await expect(registrar.deregister('wf', ['unknown'])).resolves.toBeUndefined();

			expect(leaseService.changed).not.toHaveBeenCalled();
		});

		it('logs and resolves when the announcement rejects', async () => {
			repository.deleteRegistrations.mockResolvedValue([row('wf', 'a')]);
			leaseService.changed.mockRejectedValue(new Error('lease down'));

			await expect(registrar.deregister('wf', ['a'])).resolves.toBeUndefined();

			expect(logger.warn).toHaveBeenCalled();
		});
	});

	describe('registeredNodeIds', () => {
		it('returns the node ids of the repository', async () => {
			repository.findNodeIds.mockResolvedValue(['a', 'b']);

			expect(await registrar.registeredNodeIds('wf')).toEqual(new Set(['a', 'b']));
		});
	});
});
