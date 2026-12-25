import type { ModuleRegistry } from '@n8n/backend-common';
import type { WorkflowsConfig } from '@n8n/config';
import type { Transaction, WorkflowEntity, WorkflowRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import {
	type WorkflowPublishedDataService,
	WorkflowVersionedSettingsService,
} from '@n8n/backend-services';

import { CallableWorkflowLoader } from '../callable-workflow-loader.service';
import { CallableWorkflowUnavailableError } from '../callable-workflow-unavailable.error';

const reference = { workflowId: 'workflow-1', workflowName: 'Workflow' };

function makeWorkflow(overrides: Partial<WorkflowEntity> = {}) {
	return {
		id: 'workflow-1',
		name: 'Workflow',
		isArchived: false,
		nodes: [{ id: 'draft-node' }],
		connections: {},
		pinData: { Draft: [{ json: { pinned: true } }] },
		...overrides,
	} as unknown as WorkflowEntity;
}

function makeService({ useWorkflowPublicationService = false, engineV2ModuleActive = false } = {}) {
	const workflowRepository = mock<WorkflowRepository>();
	const workflowPublishedDataService = mock<WorkflowPublishedDataService>();
	const moduleRegistry = mock<ModuleRegistry>({
		eligibleModules: engineV2ModuleActive ? ['engine-v2'] : [],
	});
	const service = new CallableWorkflowLoader(
		workflowRepository,
		{ useWorkflowPublicationService } as WorkflowsConfig,
		workflowPublishedDataService,
		new WorkflowVersionedSettingsService(moduleRegistry),
	);

	return { service, workflowRepository, workflowPublishedDataService };
}

describe('CallableWorkflowLoader', () => {
	it('loads the current draft without requiring a published version', async () => {
		const { service, workflowRepository } = makeService();
		workflowRepository.findOneByAgentToolReference.mockResolvedValue(
			makeWorkflow({ versionId: 'draft-version' }),
		);

		const workflow = await service.loadWorkflow('project-1', reference);

		expect(workflowRepository.findOneByAgentToolReference).toHaveBeenCalledWith(
			'project-1',
			reference,
			{ withActiveVersion: false },
			undefined,
		);
		expect(workflow).toMatchObject({
			versionId: 'draft-version',
			nodes: [{ id: 'draft-node' }],
		});
		expect(workflow?.pinData).toBeUndefined();
	});

	it('forwards includeCrossProjectCallable to the repository lookup', async () => {
		const { service, workflowRepository } = makeService();
		workflowRepository.findOneByAgentToolReference.mockResolvedValue(makeWorkflow());

		await service.loadWorkflow('project-1', reference, { includeCrossProjectCallable: true });

		expect(workflowRepository.findOneByAgentToolReference).toHaveBeenCalledWith(
			'project-1',
			reference,
			{ withActiveVersion: false },
			true,
		);
	});

	it.each([
		['unshared', null],
		['archived', makeWorkflow({ isArchived: true })],
	] as const)('returns null when the workflow is %s', async (_label, workflow) => {
		const { service, workflowRepository } = makeService();
		workflowRepository.findOneByAgentToolReference.mockResolvedValue(workflow);

		await expect(service.loadWorkflow('project-1', reference)).resolves.toBeNull();
	});

	it.each([
		[true, 'v1'],
		[false, 'v2'],
	])(
		'runs production with the published engine when the engine-v2 module is active: %s',
		async (engineV2ModuleActive, expectedEngine) => {
			const { service, workflowRepository } = makeService({ engineV2ModuleActive });
			workflowRepository.findOneByAgentToolReference.mockResolvedValue(
				makeWorkflow({
					settings: { engineType: 'v2' },
					activeVersion: {
						versionId: 'published-version',
						nodes: [],
						connections: {},
						settings: { engineType: 'v1' },
					},
				} as unknown as Partial<WorkflowEntity>),
			);

			const workflow = await service.loadWorkflow('project-1', reference, {
				usePublishedVersion: true,
			});

			expect(workflow?.settings?.engineType).toBe(expectedEngine);
		},
	);

	it('loads the published version content for production runs', async () => {
		const { service, workflowRepository } = makeService();
		workflowRepository.findOneByAgentToolReference.mockResolvedValue(
			makeWorkflow({
				versionId: 'draft-version',
				activeVersion: {
					versionId: 'published-version',
					nodes: [{ id: 'published-node' }],
					connections: { Published: {} },
				},
			} as unknown as Partial<WorkflowEntity>),
		);

		const workflow = await service.loadWorkflow('project-1', reference, {
			usePublishedVersion: true,
		});

		expect(workflowRepository.findOneByAgentToolReference).toHaveBeenCalledWith(
			'project-1',
			reference,
			{ withActiveVersion: true },
			undefined,
		);
		expect(workflow).toMatchObject({
			versionId: 'published-version',
			nodes: [{ id: 'published-node' }],
			connections: { Published: {} },
		});
		expect(workflow?.pinData).toBeUndefined();
	});

	it('throws when a production run references a never-published workflow', async () => {
		const { service, workflowRepository } = makeService();
		workflowRepository.findOneByAgentToolReference.mockResolvedValue(
			makeWorkflow({ activeVersion: null } as unknown as Partial<WorkflowEntity>),
		);

		const error = await service
			.loadWorkflow('project-1', reference, { usePublishedVersion: true })
			.catch((e: unknown) => e);

		expect(error).toBeInstanceOf(CallableWorkflowUnavailableError);
		expect(error).toMatchObject({
			reason: 'not_published',
			message:
				'Workflow "Workflow" is not published. Publish it so the published agent can use it.',
		});
	});

	it('reads the published version from the publication service when enabled', async () => {
		const { service, workflowRepository, workflowPublishedDataService } = makeService({
			useWorkflowPublicationService: true,
		});
		workflowRepository.findOneByAgentToolReference.mockResolvedValue(
			makeWorkflow({ versionId: 'draft-version' }),
		);
		workflowPublishedDataService.getPublishedWorkflowData.mockResolvedValue({
			workflow: makeWorkflow(),
			publishedVersion: {
				versionId: 'published-version',
				nodes: [{ id: 'published-node' }],
				connections: { Published: {} },
			},
		} as never);

		const ctx = { trx: mock<Transaction>() };
		const workflow = await service.loadWorkflow('project-1', reference, {
			usePublishedVersion: true,
			ctx,
		});

		expect(workflowPublishedDataService.getPublishedWorkflowData).toHaveBeenCalledWith(
			'workflow-1',
			ctx,
		);
		expect(workflow).toMatchObject({
			versionId: 'published-version',
			nodes: [{ id: 'published-node' }],
		});
	});
});
