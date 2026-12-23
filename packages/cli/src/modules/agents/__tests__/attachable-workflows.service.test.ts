import type { User, WorkflowEntity, WorkflowRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { AttachableWorkflowsService } from '../attachable-workflows.service';

function wf(overrides: Partial<WorkflowEntity>): WorkflowEntity {
	return {
		id: 'wf-1',
		name: 'Workflow',
		activeVersionId: null,
		nodes: [],
		updatedAt: new Date('2026-01-01T00:00:00.000Z'),
		...overrides,
	} as WorkflowEntity;
}

const executeWorkflowTrigger = {
	type: 'n8n-nodes-base.executeWorkflowTrigger',
} as WorkflowEntity['nodes'][number];
const manualTrigger = { type: 'n8n-nodes-base.manualTrigger' } as WorkflowEntity['nodes'][number];
const noTrigger = { type: 'n8n-nodes-base.set' } as WorkflowEntity['nodes'][number];

function setup() {
	const workflowFinderService = mock<WorkflowFinderService>();
	const workflowRepository = mock<WorkflowRepository>();
	workflowRepository.findManyCallableByAnyProject.mockResolvedValue([]);
	const service = new AttachableWorkflowsService(workflowFinderService, workflowRepository);
	const user = mock<User>({ id: 'user-1' });
	return { service, workflowFinderService, workflowRepository, user };
}

describe('AttachableWorkflowsService', () => {
	it('scopes the lookup to the caller and workflow:read', async () => {
		const { service, workflowFinderService, user } = setup();
		workflowFinderService.findWorkflowsForUser.mockResolvedValue({ workflows: [], count: 0 });

		await service.list(user, 'project-9', 'billing');

		expect(workflowFinderService.findWorkflowsForUser).toHaveBeenCalledWith(
			user,
			['workflow:read'],
			{ filters: { projectId: 'project-9' } },
		);
	});

	it('returns only workflows with the execute-workflow trigger and stable ids', async () => {
		const { service, workflowFinderService, user } = setup();
		workflowFinderService.findWorkflowsForUser.mockResolvedValue({
			workflows: [
				wf({
					id: 'a',
					name: 'Has trigger',
					activeVersionId: 'v-a',
					nodes: [noTrigger, executeWorkflowTrigger],
				}),
				wf({ id: 'b', name: 'No trigger', nodes: [noTrigger] }),
				wf({ id: 'c', name: 'Manual only', nodes: [manualTrigger] }),
			],
			count: 3,
		});

		const result = await service.list(user, 'project-1');

		expect(result).toEqual([
			{ id: 'a', name: 'Has trigger', published: true, triggerType: 'executeWorkflow' },
		]);
	});

	it('dedupes workflows that surface via multiple share paths', async () => {
		const { service, workflowFinderService, user } = setup();
		workflowFinderService.findWorkflowsForUser.mockResolvedValue({
			workflows: [
				wf({ id: 'dup', name: 'Dup', nodes: [executeWorkflowTrigger] }),
				wf({ id: 'dup', name: 'Dup', nodes: [executeWorkflowTrigger] }),
			],
			count: 2,
		});

		const result = await service.list(user, 'project-1');

		expect(result).toHaveLength(1);
	});

	it('filters workflows by search term', async () => {
		const { service, workflowFinderService, user } = setup();
		workflowFinderService.findWorkflowsForUser.mockResolvedValue({
			workflows: [
				wf({ id: 'a', name: 'Billing follow-up', nodes: [executeWorkflowTrigger] }),
				wf({ id: 'b', name: 'Sales outreach', nodes: [executeWorkflowTrigger] }),
			],
			count: 2,
		});

		const result = await service.list(user, 'project-1', 'billing');

		expect(result).toEqual([
			{ id: 'a', name: 'Billing follow-up', published: false, triggerType: 'executeWorkflow' },
		]);
	});

	it('returns at most 10 most recently updated workflows when search term is omitted', async () => {
		const { service, workflowFinderService, user } = setup();
		const workflows = Array.from({ length: 60 }, (_, index) =>
			wf({
				id: `wf-${index}`,
				name: `Workflow ${index}`,
				nodes: [executeWorkflowTrigger],
				updatedAt: new Date(Date.UTC(2026, 0, index + 1)),
			}),
		);
		workflowFinderService.findWorkflowsForUser.mockResolvedValue({
			workflows,
			count: workflows.length,
		});

		const result = await service.list(user, 'project-1');

		expect(result).toHaveLength(10);
		expect(result[0]).toEqual({
			id: 'wf-59',
			name: 'Workflow 59',
			published: false,
			triggerType: 'executeWorkflow',
		});
		expect(result.at(-1)).toEqual({
			id: 'wf-50',
			name: 'Workflow 50',
			published: false,
			triggerType: 'executeWorkflow',
		});
	});

	it('returns nothing when the user cannot read any workflow', async () => {
		const { service, workflowFinderService, user } = setup();
		workflowFinderService.findWorkflowsForUser.mockResolvedValue({ workflows: [], count: 0 });

		expect(await service.list(user, 'project-1')).toEqual([]);
	});

	it('caps the result at 10 most recently updated workflows', async () => {
		const { service, workflowFinderService, user } = setup();
		const workflows = Array.from({ length: 150 }, (_, i) =>
			wf({
				id: `wf-${i}`,
				name: `Workflow ${i}`,
				nodes: [executeWorkflowTrigger],
				updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
			}),
		);
		workflowFinderService.findWorkflowsForUser.mockResolvedValue({
			workflows,
			count: workflows.length,
		});

		const result = await service.list(user, 'project-1');

		expect(result).toHaveLength(10);
		// Sorted by updatedAt desc: the newest (highest index) comes first and
		// the older workflows fall off the end.
		expect(result[0].name).toBe('Workflow 149');
		expect(result[9].name).toBe('Workflow 140');
	});

	it('applies the cap after trigger filtering, not before', async () => {
		const { service, workflowFinderService, user } = setup();
		const workflows = Array.from({ length: 15 }, (_, i) =>
			wf({
				id: `wf-${i}`,
				name: `Workflow ${i}`,
				nodes: i >= 10 ? [noTrigger] : [executeWorkflowTrigger],
				updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
			}),
		);
		workflowFinderService.findWorkflowsForUser.mockResolvedValue({
			workflows,
			count: workflows.length,
		});

		const result = await service.list(user, 'project-1');

		// A cap applied before filtering would waste slots on the newest
		// no-trigger entries and return fewer than 10.
		expect(result).toHaveLength(10);
		expect(result.every((w) => w.triggerType === 'executeWorkflow')).toBe(true);
		expect(result[0].name).toBe('Workflow 9');
	});

	it('includes workflows from other projects whose caller policy is "any"', async () => {
		const { service, workflowFinderService, workflowRepository, user } = setup();
		workflowFinderService.findWorkflowsForUser.mockResolvedValue({ workflows: [], count: 0 });
		workflowRepository.findManyCallableByAnyProject.mockResolvedValue([
			wf({ id: 'foreign', name: 'Foreign callable', nodes: [executeWorkflowTrigger] }),
		]);

		const result = await service.list(user, 'project-1');

		expect(result).toEqual([
			{
				id: 'foreign',
				name: 'Foreign callable',
				published: false,
				triggerType: 'executeWorkflow',
			},
		]);
	});

	it('dedupes workflows that are readable and callable from any project', async () => {
		const { service, workflowFinderService, workflowRepository, user } = setup();
		workflowFinderService.findWorkflowsForUser.mockResolvedValue({
			workflows: [wf({ id: 'dup', name: 'Dup', nodes: [executeWorkflowTrigger] })],
			count: 1,
		});
		workflowRepository.findManyCallableByAnyProject.mockResolvedValue([
			wf({ id: 'dup', name: 'Dup', nodes: [executeWorkflowTrigger] }),
		]);

		const result = await service.list(user, 'project-1');

		expect(result).toHaveLength(1);
	});

	it('applies search, trigger filter, and cap to the merged list', async () => {
		const { service, workflowFinderService, workflowRepository, user } = setup();
		workflowFinderService.findWorkflowsForUser.mockResolvedValue({
			workflows: [
				wf({
					id: 'local',
					name: 'Billing local',
					nodes: [executeWorkflowTrigger],
					updatedAt: new Date('2026-01-02T00:00:00.000Z'),
				}),
			],
			count: 1,
		});
		workflowRepository.findManyCallableByAnyProject.mockResolvedValue([
			wf({
				id: 'foreign-newer',
				name: 'Billing foreign',
				nodes: [executeWorkflowTrigger],
				updatedAt: new Date('2026-01-03T00:00:00.000Z'),
			}),
			wf({ id: 'foreign-no-trigger', name: 'Billing other', nodes: [noTrigger] }),
			wf({ id: 'foreign-other-name', name: 'Sales foreign', nodes: [executeWorkflowTrigger] }),
		]);

		const result = await service.list(user, 'project-1', 'billing');

		expect(result.map((w) => w.id)).toEqual(['foreign-newer', 'local']);
	});

	describe('listCallableFromOtherProjects', () => {
		it('returns picker-shaped rows with the owning project', async () => {
			const { service, workflowRepository } = setup();
			workflowRepository.findManyCallableByAnyProject.mockResolvedValue([
				wf({
					id: 'foreign',
					name: 'Foreign callable',
					description: 'Does foreign things',
					isArchived: false,
					activeVersionId: 'v-1',
					nodes: [executeWorkflowTrigger],
					connections: { Start: { main: [[]] } },
					shared: [
						{
							role: 'workflow:owner',
							projectId: 'project-2',
							project: { id: 'project-2', name: 'Other project' },
						},
					] as never,
				}),
			]);

			const result = await service.listCallableFromOtherProjects('project-1');

			expect(result).toEqual([
				{
					id: 'foreign',
					name: 'Foreign callable',
					description: 'Does foreign things',
					isArchived: false,
					activeVersionId: 'v-1',
					nodes: [executeWorkflowTrigger],
					connections: { Start: { main: [[]] } },
					updatedAt: new Date('2026-01-01T00:00:00.000Z'),
					homeProject: { id: 'project-2', name: 'Other project' },
				},
			]);
		});

		it('excludes workflows owned by the given project', async () => {
			const { service, workflowRepository } = setup();
			workflowRepository.findManyCallableByAnyProject.mockResolvedValue([
				wf({
					id: 'own',
					name: 'Own callable',
					shared: [
						{
							role: 'workflow:owner',
							projectId: 'project-1',
							project: { id: 'project-1', name: 'This project' },
						},
					] as never,
				}),
				wf({
					id: 'foreign',
					name: 'Foreign callable',
					shared: [
						{
							role: 'workflow:owner',
							projectId: 'project-2',
							project: { id: 'project-2', name: 'Other project' },
						},
					] as never,
				}),
			]);

			const result = await service.listCallableFromOtherProjects('project-1');

			expect(result.map((workflow) => workflow.id)).toEqual(['foreign']);
		});
	});
});
