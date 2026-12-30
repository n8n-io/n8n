import type { Logger } from '@n8n/backend-common';
import type { WorkflowsConfig } from '@n8n/config';
import type {
	WorkflowPublishedVersionRepository,
	WorkflowTriggerRegistrationRepository,
	WorkflowTriggerRegistrationRow,
} from '@n8n/db';
import type { InstanceSettings } from 'n8n-core';
import type { INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { WorkflowPublicationLifecycleLock } from '@/workflows/publication/workflow-publication-lifecycle-lock';

import type { AsyncTriggerRegistrar } from '../async-trigger-registrar';
import { UncoveredTriggerRegistrations } from '../uncovered-trigger-registrations';
import type { WorkflowTriggerActivator } from '../workflow-trigger-activator';

const logger = mock<Logger>({ scoped: vi.fn().mockReturnThis() });
const activator = mock<WorkflowTriggerActivator>();
const registrar = mock<AsyncTriggerRegistrar>();
const registrationRepository = mock<WorkflowTriggerRegistrationRepository>();
const publishedVersionRepository = mock<WorkflowPublishedVersionRepository>();
const lifecycleLock = mock<WorkflowPublicationLifecycleLock>();
const instanceSettings = mock<InstanceSettings>({ isLeader: true });
const workflowsConfig = mock<WorkflowsConfig>({ publicationOutboxLeaseSeconds: 120 });

const node: INode = {
	id: 'node-1',
	name: 'Trigger',
	type: 'n8n-nodes-base.testTrigger',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

const registration = (workflowId: string): WorkflowTriggerRegistrationRow => ({
	workflowId,
	nodeId: node.id,
	registrationId: `registration-${workflowId}`,
	versionId: 'version-1',
	replicaCount: 1,
});

let service: UncoveredTriggerRegistrations;

beforeEach(() => {
	vi.clearAllMocks();
	Object.assign(instanceSettings, { isLeader: true });
	registrar.handles.mockReturnValue(false);
	registrar.deregister.mockResolvedValue();
	activator.getAsyncTriggerRegistrar.mockReturnValue(registrar);
	registrationRepository.findByWorkflowIds.mockImplementation(async (workflowIds) =>
		workflowIds.map(registration),
	);
	publishedVersionRepository.findPublishedVersionContents.mockResolvedValue(new Map());
	lifecycleLock.isLocked.mockReturnValue(false);
	lifecycleLock.runExclusive.mockImplementation(async ({ fn }) => await fn());
	service = new UncoveredTriggerRegistrations(
		logger,
		activator,
		registrationRepository,
		publishedVersionRepository,
		lifecycleLock,
		instanceSettings,
		workflowsConfig,
	);
});

describe('UncoveredTriggerRegistrations', () => {
	describe('remove', () => {
		it('deletes the other registrations when one delete fails', async () => {
			registrar.deregister.mockImplementation(async (workflowId) => {
				if (workflowId === 'wf-1') throw new Error('Database unavailable');
			});

			await service.remove(['wf-1', 'wf-2']);

			expect(registrar.deregister).toHaveBeenCalledWith('wf-2', [node.id]);
		});

		it('keeps a registration that a publication made valid during the pass', async () => {
			registrar.handles.mockReturnValue(true);
			publishedVersionRepository.findPublishedVersionContents.mockResolvedValue(
				new Map([['wf-1', { nodes: [node], connections: {} }]]),
			);

			await service.remove(['wf-1']);

			expect(registrar.deregister).not.toHaveBeenCalled();
		});

		it('deletes the registration of a disabled node', async () => {
			registrar.handles.mockReturnValue(true);
			publishedVersionRepository.findPublishedVersionContents.mockResolvedValue(
				new Map([['wf-1', { nodes: [{ ...node, disabled: true }], connections: {} }]]),
			);

			await service.remove(['wf-1']);

			expect(registrar.deregister).toHaveBeenCalledWith('wf-1', [node.id]);
		});

		it('skips a locked workflow and warns once for the run', async () => {
			const error = new Error('Database unavailable');
			lifecycleLock.isLocked.mockImplementation((workflowId) => workflowId !== 'wf-3');
			registrar.deregister.mockRejectedValue(error);

			await service.remove(['wf-1', 'wf-2', 'wf-3']);

			expect(registrar.deregister.mock.calls).toEqual([['wf-3', [node.id]]]);
			expect(logger.warn.mock.calls).toEqual([
				[expect.any(String), { workflowIds: ['wf-1', 'wf-2', 'wf-3'], error }],
			]);
		});

		it('does not warn when a held lock only delays the removal', async () => {
			lifecycleLock.isLocked.mockReturnValue(true);

			await service.remove(['wf-1']);

			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('keeps the registrations when this main is no longer the leader', async () => {
			Object.assign(instanceSettings, { isLeader: false });

			await service.remove(['wf-1']);

			expect(registrar.deregister).not.toHaveBeenCalled();
		});
	});

	describe('removePending', () => {
		it('tries a failed removal again', async () => {
			registrar.deregister.mockRejectedValueOnce(new Error('Database unavailable'));
			await service.remove(['wf-1']);

			await service.removePending();

			expect(registrar.deregister.mock.calls).toEqual([
				['wf-1', [node.id]],
				['wf-1', [node.id]],
			]);
		});

		it('tries a locked workflow again', async () => {
			lifecycleLock.isLocked.mockReturnValueOnce(true);
			await service.remove(['wf-1']);

			await service.removePending();

			expect(registrar.deregister.mock.calls).toEqual([['wf-1', [node.id]]]);
		});

		it('does not try a removed workflow again', async () => {
			await service.remove(['wf-1']);

			await service.removePending();

			expect(registrar.deregister).toHaveBeenCalledTimes(1);
		});
	});
});
