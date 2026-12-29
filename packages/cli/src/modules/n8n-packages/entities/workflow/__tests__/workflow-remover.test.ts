import type { OperationContext, User, WorkflowEntity } from '@n8n/db';
import type { SecurityContext } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import { ConflictError } from '@n8n/errors';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import type { WorkflowService } from '@/workflows/workflow.service';

import type { WorkflowPlanItem } from '../workflow-import.types';
import type { WorkflowRemovalPlan } from '../workflow-removal.types';
import { WorkflowRemover } from '../workflow-remover';
import type { ImportContext, OverwriteDeletionPolicy } from '../../../n8n-packages.types';

const user = mock<User>({ id: 'user-1' });
const context: ImportContext = {
	user,
	projectId: 'proj-1',
	folderId: null,
	publicApi: 'editor_ui',
};

type Placement = { id: string; name: string; parentFolderId: string | null; isArchived?: boolean };

function makeRemover(placements: Placement[], archivableIds = placements.map(({ id }) => id)) {
	const workflowFinderService = mock<WorkflowFinderService>();
	workflowFinderService.findOwnedWorkflowPlacementsInProject.mockResolvedValue(
		placements.map((placement) => ({ isArchived: false, ...placement })),
	);
	workflowFinderService.findOwnedWorkflowRemovalCandidates.mockImplementation(
		async (_projectId, workflowIds, options) =>
			placements
				.filter(
					({ id, isArchived }) =>
						workflowIds.includes(id) && (options?.includeArchived || !isArchived),
				)
				.map(({ id, name, parentFolderId }) => ({ id, name, parentFolderId })),
	);
	workflowFinderService.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set(archivableIds));
	const workflowService = mock<WorkflowService>();
	return {
		remover: new WorkflowRemover(workflowFinderService, workflowService),
		workflowService,
		workflowFinderService,
	};
}

// The pruner reads only the action and the target id, so these omit the PreparedWorkflow payload.
const created = (decidedId: string) =>
	({ action: 'create', decidedId }) as unknown as WorkflowPlanItem;

const updated = (existingId: string) =>
	({
		action: 'update',
		existing: mock<WorkflowEntity>({ id: existingId }),
	}) as unknown as WorkflowPlanItem;

const skipped = (existingId: string) =>
	({
		action: 'skip',
		existing: mock<WorkflowEntity>({ id: existingId }),
	}) as unknown as WorkflowPlanItem;

describe('WorkflowRemover.plan', () => {
	it('archives a root workflow the package does not contain', async () => {
		const { remover } = makeRemover([{ id: 'stale', name: 'Stale', parentFolderId: null }]);

		const plan = await remover.plan(context, {
			workflowItems: [created('fresh')],
			packageFolderIds: [],
			folderConflictPolicy: 'overwrite',
			deletionPolicy: 'archive',
		});

		expect(plan.failures).toEqual([]);
		expect(plan.removals).toEqual([{ id: 'stale', name: 'Stale', parentFolderId: null }]);
	});

	it('retains every workflow the package accounts for, however it was matched', async () => {
		const { remover } = makeRemover([
			{ id: 'a', name: 'Created', parentFolderId: null },
			{ id: 'b', name: 'Updated', parentFolderId: null },
			{ id: 'c', name: 'Skipped', parentFolderId: null },
		]);

		const plan = await remover.plan(context, {
			workflowItems: [created('a'), updated('b'), skipped('c')],
			packageFolderIds: [],
			folderConflictPolicy: 'overwrite',
			deletionPolicy: 'archive',
		});

		expect(plan.removals).toEqual([]);
	});

	it('retains a sub-workflow dependency the package references but does not carry', async () => {
		const { remover } = makeRemover([{ id: 'sub', name: 'Sub', parentFolderId: null }]);

		const plan = await remover.plan(context, {
			workflowItems: [created('parent')],
			packageFolderIds: [],
			subWorkflowRequirementIds: ['sub'],
			folderConflictPolicy: 'overwrite',
			deletionPolicy: 'archive',
		});

		// Archiving it would leave the packaged parent unable to publish.
		expect(plan.removals).toEqual([]);
	});

	it('archives inside a package-defined folder but leaves a target-only folder alone', async () => {
		const { remover } = makeRemover([
			{ id: 'in-package-folder', name: 'Stale', parentFolderId: 'F1' },
			{ id: 'in-other-folder', name: 'Sheltered', parentFolderId: 'F2' },
		]);

		const plan = await remover.plan(context, {
			workflowItems: [],
			packageFolderIds: ['F1'],
			folderConflictPolicy: 'overwrite',
			deletionPolicy: 'archive',
		});

		expect(plan.removals.map(({ id }) => id)).toEqual(['in-package-folder']);
	});

	it('reports a failure instead of archiving what the caller may not archive', async () => {
		const { remover } = makeRemover([{ id: 'stale', name: 'Stale', parentFolderId: null }], []);

		const plan = await remover.plan(context, {
			workflowItems: [],
			packageFolderIds: [],
			folderConflictPolicy: 'overwrite',
			deletionPolicy: 'archive',
		});

		expect(plan.removals).toEqual([]);
		expect(plan.failures).toEqual([{ workflowId: 'stale', name: 'Stale', projectId: 'proj-1' }]);
	});

	it('shelters an archived workflow in a target-only folder and counts its folder as occupied', async () => {
		const { remover, workflowFinderService } = makeRemover([
			{ id: 'gone', name: 'Gone', parentFolderId: 'F-target-only', isArchived: true },
		]);

		const plan = await remover.plan(context, {
			workflowItems: [],
			packageFolderIds: [],
			folderConflictPolicy: 'overwrite',
			deletionPolicy: 'hard-delete',
		});

		// Target-only folders stay sheltered on package import, so the archived workflow stays and
		// folder reconciliation must treat its folder as occupied.
		expect(plan.removals).toEqual([]);
		expect(plan.occupiedFolderIds).toEqual(['F-target-only']);
		expect(workflowFinderService.findWorkflowIdsWithScopeForUser).not.toHaveBeenCalled();
	});

	describe('archived workflows (LIGO-1105)', () => {
		it('plans removal of archived workflows omitted from the package under hard-delete', async () => {
			const { remover, workflowFinderService } = makeRemover([
				{ id: 'archived-kept', name: 'Archived Kept', parentFolderId: null, isArchived: true },
				{ id: 'archived-root', name: 'Archived Root', parentFolderId: null, isArchived: true },
				{
					id: 'archived-in-folder',
					name: 'Archived In Folder',
					parentFolderId: 'F1',
					isArchived: true,
				},
			]);

			const plan = await remover.plan(context, {
				workflowItems: [updated('archived-kept')],
				packageFolderIds: ['F1'],
				folderConflictPolicy: 'overwrite',
				deletionPolicy: 'hard-delete',
			});

			expect(plan.failures).toEqual([]);
			expect(plan.removals).toEqual([
				{ id: 'archived-root', name: 'Archived Root', parentFolderId: null },
				{ id: 'archived-in-folder', name: 'Archived In Folder', parentFolderId: 'F1' },
			]);
			expect(plan.occupiedFolderIds).toEqual([]);
			expect(workflowFinderService.findWorkflowIdsWithScopeForUser).toHaveBeenCalledExactlyOnceWith(
				['archived-root', 'archived-in-folder'],
				user,
				['workflow:delete'],
			);
		});

		it('frees a target-only folder when git-pull hard-deletes its archived workflow', async () => {
			const { remover, workflowFinderService } = makeRemover([
				{ id: 'archived', name: 'Archived', parentFolderId: 'F-target-only', isArchived: true },
			]);

			const plan = await remover.plan(context, {
				workflowItems: [],
				packageFolderIds: [],
				folderConflictPolicy: 'overwrite',
				deletionPolicy: 'hard-delete',
				importSource: 'git-pull',
			});

			expect(plan.failures).toEqual([]);
			expect(plan.removals).toEqual([
				{ id: 'archived', name: 'Archived', parentFolderId: 'F-target-only' },
			]);
			expect(plan.occupiedFolderIds).toEqual([]);
			expect(workflowFinderService.findWorkflowIdsWithScopeForUser).toHaveBeenCalledExactlyOnceWith(
				['archived'],
				user,
				['workflow:delete'],
			);
		});

		it('reports a failure and keeps the folder occupied when the caller may not delete an archived workflow', async () => {
			const { remover } = makeRemover(
				[{ id: 'archived', name: 'Archived', parentFolderId: 'F-target-only', isArchived: true }],
				[],
			);

			const plan = await remover.plan(context, {
				workflowItems: [],
				packageFolderIds: [],
				folderConflictPolicy: 'overwrite',
				deletionPolicy: 'hard-delete',
				importSource: 'git-pull',
			});

			expect(plan.removals).toEqual([]);
			expect(plan.failures).toEqual([
				{ workflowId: 'archived', name: 'Archived', projectId: 'proj-1' },
			]);
			expect(plan.occupiedFolderIds).toEqual(['F-target-only']);
		});

		it('keeps archived workflows untouched under archive and leaves their folders occupied', async () => {
			const { remover, workflowFinderService } = makeRemover([
				{ id: 'archived-root', name: 'Archived Root', parentFolderId: null, isArchived: true },
				{
					id: 'archived-in-folder',
					name: 'Archived In Folder',
					parentFolderId: 'F-target-only',
					isArchived: true,
				},
			]);

			const plan = await remover.plan(context, {
				workflowItems: [],
				packageFolderIds: [],
				folderConflictPolicy: 'overwrite',
				deletionPolicy: 'archive',
				importSource: 'git-pull',
			});

			expect(plan.removals).toEqual([]);
			expect(plan.occupiedFolderIds).toEqual(['F-target-only']);
			expect(workflowFinderService.findWorkflowIdsWithScopeForUser).not.toHaveBeenCalled();
		});
	});

	describe('with planned moves', () => {
		const movedTo = (existingId: string, moveToFolderId: string | null) =>
			({
				action: 'update',
				existing: mock<WorkflowEntity>({ id: existingId }),
				moveToFolderId,
			}) as unknown as WorkflowPlanItem;

		it('counts the folder a workflow moves into as occupied, not the one it leaves', async () => {
			const { remover } = makeRemover([{ id: 'w', name: 'W', parentFolderId: 'T' }]);

			const plan = await remover.plan(context, {
				workflowItems: [movedTo('w', 'F')],
				packageFolderIds: ['F'],
				folderConflictPolicy: 'overwrite',
				deletionPolicy: 'archive',
				importSource: 'git-pull',
			});

			expect(plan.removals).toEqual([]);
			expect(plan.occupiedFolderIds).toEqual(['F']);
		});

		it('leaves no folder occupied when the workflow moves to the root', async () => {
			const { remover } = makeRemover([{ id: 'w', name: 'W', parentFolderId: 'T' }]);

			const plan = await remover.plan(context, {
				workflowItems: [movedTo('w', null)],
				packageFolderIds: [],
				folderConflictPolicy: 'overwrite',
				deletionPolicy: 'archive',
				importSource: 'git-pull',
			});

			expect(plan.occupiedFolderIds).toEqual([]);
		});

		it('keeps the summary of a removed workflow at its current folder', async () => {
			const { remover } = makeRemover([
				{ id: 'stale', name: 'Stale', parentFolderId: 'T' },
				{ id: 'w', name: 'W', parentFolderId: 'T' },
			]);

			const plan = await remover.plan(context, {
				workflowItems: [movedTo('w', 'F')],
				packageFolderIds: ['F'],
				folderConflictPolicy: 'overwrite',
				deletionPolicy: 'archive',
				importSource: 'git-pull',
			});

			expect(plan.removals).toEqual([{ id: 'stale', name: 'Stale', parentFolderId: 'T' }]);
			expect(plan.occupiedFolderIds).toEqual(['F']);
		});

		it('keeps a folder occupied while a workflow the caller may not remove stays in it', async () => {
			const { remover } = makeRemover(
				[
					{ id: 'stale', name: 'Stale', parentFolderId: 'T' },
					{ id: 'w', name: 'W', parentFolderId: 'T' },
				],
				['w'],
			);

			const plan = await remover.plan(context, {
				workflowItems: [movedTo('w', 'F')],
				packageFolderIds: ['F'],
				folderConflictPolicy: 'overwrite',
				deletionPolicy: 'archive',
				importSource: 'git-pull',
			});

			expect(plan.failures.map(({ workflowId }) => workflowId)).toEqual(['stale']);
			expect([...plan.occupiedFolderIds].sort()).toEqual(['F', 'T']);
		});
	});

	it('checks delete permission only once, for the candidates', async () => {
		const { remover, workflowFinderService } = makeRemover([
			{ id: 'keep', name: 'Keep', parentFolderId: null },
			{ id: 'stale', name: 'Stale', parentFolderId: null },
		]);

		await remover.plan(context, {
			workflowItems: [created('keep')],
			packageFolderIds: [],
			folderConflictPolicy: 'overwrite',
			deletionPolicy: 'archive',
		});

		expect(workflowFinderService.findWorkflowIdsWithScopeForUser).toHaveBeenCalledExactlyOnceWith(
			['stale'],
			user,
			['workflow:delete'],
		);
	});

	it.each(['merge', 'fail'] as const)('removes nothing under %s', async (folderConflictPolicy) => {
		const { remover, workflowFinderService } = makeRemover([
			{ id: 'stale', name: 'Stale', parentFolderId: null },
		]);

		const plan = await remover.plan(context, {
			folderConflictPolicy,
			deletionPolicy: 'archive',
			workflowItems: [],
			packageFolderIds: [],
		});

		expect(plan.removals).toEqual([]);
		// Reconciliation is off, so the target is never even read.
		expect(workflowFinderService.findOwnedWorkflowPlacementsInProject).not.toHaveBeenCalled();
	});

	it('removes nothing when the project is still to be created', async () => {
		const { remover, workflowFinderService } = makeRemover([
			{ id: 'stale', name: 'Stale', parentFolderId: null },
		]);

		const plan = await remover.plan(context, {
			folderConflictPolicy: 'overwrite',
			deletionPolicy: 'archive',
			workflowItems: [],
			packageFolderIds: [],
			projectPendingCreation: true,
		});

		expect(plan.removals).toEqual([]);
		expect(workflowFinderService.findOwnedWorkflowPlacementsInProject).not.toHaveBeenCalled();
	});

	it('skips the permission query entirely when nothing would be archived', async () => {
		const { remover, workflowFinderService } = makeRemover([]);

		const plan = await remover.plan(context, {
			workflowItems: [],
			packageFolderIds: [],
			folderConflictPolicy: 'overwrite',
			deletionPolicy: 'archive',
		});

		expect(plan).toEqual({
			removals: [],
			failures: [],
			conflicts: [],
			deletionPolicy: 'archive',
			occupiedFolderIds: [],
		});
		expect(workflowFinderService.findWorkflowIdsWithScopeForUser).not.toHaveBeenCalled();
	});
});

describe('WorkflowRemover.planExplicitDeletes', () => {
	it.each(['create', 'update', 'skip'] as const)(
		'reports a conflict for a selected %s target',
		async (action) => {
			const item =
				action === 'create'
					? mock<Extract<WorkflowPlanItem, { action: 'create' }>>({
							action,
							decidedId: 'target',
							sourceWorkflowId: 'source',
						})
					: mock<Extract<WorkflowPlanItem, { action: 'update' | 'skip' }>>({
							action,
							existing: mock<WorkflowEntity>({ id: 'target' }),
							sourceWorkflowId: 'source',
						});
			const { remover, workflowFinderService } = makeRemover([]);

			const plan = await remover.plan(context, {
				workflowItems: [item],
				packageFolderIds: [],
				folderConflictPolicy: 'merge',
				deletionPolicy: 'archive',
				explicitDeleteIds: ['target', 'target'],
			});

			expect(plan.conflicts).toEqual([
				{ sourceWorkflowId: 'source', workflowId: 'target', projectId: 'proj-1' },
			]);
			expect(plan.removals).toEqual([]);
			expect(workflowFinderService.findOwnedWorkflowRemovalCandidates).not.toHaveBeenCalled();
		},
	);

	it('allows an explicit delete of a referenced workflow that is not selected', async () => {
		const { remover } = makeRemover([{ id: 'sub', name: 'Sub', parentFolderId: null }]);

		const plan = await remover.plan(context, {
			workflowItems: [created('parent')],
			subWorkflowRequirementIds: ['sub'],
			packageFolderIds: [],
			folderConflictPolicy: 'merge',
			deletionPolicy: 'archive',
			explicitDeleteIds: ['sub'],
		});

		expect(plan.removals).toEqual([{ id: 'sub', name: 'Sub', parentFolderId: null }]);
		expect(plan.conflicts).toEqual([]);
	});

	it('removes an explicitly named workflow even under merge', async () => {
		const { remover, workflowFinderService } = makeRemover([
			{ id: 'target', name: 'Target', parentFolderId: 'F1' },
			{ id: 'bystander', name: 'Bystander', parentFolderId: null },
		]);

		const plan = await remover.plan(context, {
			workflowItems: [],
			packageFolderIds: [],
			folderConflictPolicy: 'merge',
			deletionPolicy: 'archive',
			explicitDeleteIds: ['target', 'target'],
		});

		expect(plan.removals).toEqual([{ id: 'target', name: 'Target', parentFolderId: 'F1' }]);
		expect(plan.failures).toEqual([]);
		expect(plan.occupiedFolderIds).toEqual([]);
		expect(
			workflowFinderService.findOwnedWorkflowRemovalCandidates,
		).toHaveBeenCalledExactlyOnceWith('proj-1', ['target'], { includeArchived: false });
		expect(workflowFinderService.findOwnedWorkflowPlacementsInProject).not.toHaveBeenCalled();
		expect(workflowFinderService.findWorkflowIdsWithScopeForUser).toHaveBeenCalledExactlyOnceWith(
			['target'],
			user,
			['workflow:delete'],
		);
	});

	it('under overwrite, deletes only the explicit target and never reconciles siblings', async () => {
		const { remover, workflowFinderService } = makeRemover([
			{ id: 'target', name: 'Target', parentFolderId: null },
			{ id: 'stale', name: 'Stale', parentFolderId: null },
		]);

		const plan = await remover.plan(context, {
			workflowItems: [],
			packageFolderIds: [],
			folderConflictPolicy: 'overwrite',
			deletionPolicy: 'archive',
			explicitDeleteIds: ['target'],
		});

		// Only the named target goes; the stale sibling the package omits is left untouched.
		expect(plan.removals).toEqual([{ id: 'target', name: 'Target', parentFolderId: null }]);
		expect(plan.failures).toEqual([]);
		// Reconcile-by-absence never runs even under overwrite: placements are not read, and the
		// permission query sees only the explicit id — not the stale sibling.
		expect(workflowFinderService.findOwnedWorkflowPlacementsInProject).not.toHaveBeenCalled();
		expect(
			workflowFinderService.findOwnedWorkflowRemovalCandidates,
		).toHaveBeenCalledExactlyOnceWith('proj-1', ['target'], { includeArchived: false });
		expect(workflowFinderService.findWorkflowIdsWithScopeForUser).toHaveBeenCalledExactlyOnceWith(
			['target'],
			user,
			['workflow:delete'],
		);
	});

	it('reports a failure for a named workflow the caller may not delete', async () => {
		const { remover } = makeRemover([{ id: 'target', name: 'Target', parentFolderId: null }], []);

		const plan = await remover.plan(context, {
			workflowItems: [],
			packageFolderIds: [],
			folderConflictPolicy: 'merge',
			deletionPolicy: 'archive',
			explicitDeleteIds: ['target'],
		});

		expect(plan.removals).toEqual([]);
		expect(plan.failures).toEqual([{ workflowId: 'target', name: 'Target', projectId: 'proj-1' }]);
	});

	it('treats an absent id as a no-op, skipping the permission query', async () => {
		const { remover, workflowFinderService } = makeRemover([
			{ id: 'present', name: 'Present', parentFolderId: null },
		]);

		const plan = await remover.plan(context, {
			workflowItems: [],
			packageFolderIds: [],
			folderConflictPolicy: 'merge',
			deletionPolicy: 'archive',
			explicitDeleteIds: ['absent'],
		});

		expect(plan.removals).toEqual([]);
		expect(plan.failures).toEqual([]);
		expect(workflowFinderService.findWorkflowIdsWithScopeForUser).not.toHaveBeenCalled();
	});

	it('treats an already-archived id as a no-op', async () => {
		const { remover, workflowFinderService } = makeRemover([
			{ id: 'gone', name: 'Gone', parentFolderId: null, isArchived: true },
		]);

		const plan = await remover.plan(context, {
			workflowItems: [],
			packageFolderIds: [],
			folderConflictPolicy: 'merge',
			deletionPolicy: 'archive',
			explicitDeleteIds: ['gone'],
		});

		expect(plan.removals).toEqual([]);
		expect(plan.failures).toEqual([]);
		expect(workflowFinderService.findWorkflowIdsWithScopeForUser).not.toHaveBeenCalled();
	});

	it('removes an already-archived id under hard-delete', async () => {
		const { remover, workflowFinderService } = makeRemover([
			{ id: 'archived', name: 'Archived', parentFolderId: null, isArchived: true },
		]);

		const plan = await remover.plan(context, {
			workflowItems: [],
			packageFolderIds: [],
			folderConflictPolicy: 'merge',
			deletionPolicy: 'hard-delete',
			explicitDeleteIds: ['archived'],
		});

		expect(plan.removals).toEqual([{ id: 'archived', name: 'Archived', parentFolderId: null }]);
		expect(plan.failures).toEqual([]);
		expect(
			workflowFinderService.findOwnedWorkflowRemovalCandidates,
		).toHaveBeenCalledExactlyOnceWith('proj-1', ['archived'], { includeArchived: true });
		expect(workflowFinderService.findWorkflowIdsWithScopeForUser).toHaveBeenCalledExactlyOnceWith(
			['archived'],
			user,
			['workflow:delete'],
		);
	});
});

describe('WorkflowRemover.apply', () => {
	const planWith = (deletionPolicy: OverwriteDeletionPolicy): WorkflowRemovalPlan => ({
		removals: [{ id: 'stale', name: 'Stale', parentFolderId: 'F1' }],
		failures: [],
		conflicts: [],
		deletionPolicy,
		occupiedFolderIds: [],
	});
	const ctx: OperationContext = { security: mock<SecurityContext>({ subIdentityId: 'login-1' }) };
	const contextWithLogin: ImportContext = { ...context, ctx };
	const summaryOf = (deletion: 'archived' | 'deleted') => [
		{ workflowId: 'stale', name: 'Stale', projectId: 'proj-1', parentFolderId: 'F1', deletion },
	];

	it('archives without deleting under archive', async () => {
		const { remover, workflowService } = makeRemover([]);

		const summaries = await remover.apply(contextWithLogin, planWith('archive'));

		expect(workflowService.archive).toHaveBeenCalledExactlyOnceWith(
			user,
			'stale',
			{ skipArchived: true, publicApi: 'editor_ui' },
			ctx,
		);
		expect(workflowService.delete).not.toHaveBeenCalled();
		expect(summaries).toEqual(summaryOf('archived'));
	});

	it('archives then deletes under hard-delete', async () => {
		const { remover, workflowService } = makeRemover([]);

		const summaries = await remover.apply(contextWithLogin, planWith('hard-delete'));

		// Archive first: it is the step that unpublishes, and `delete` refuses a published workflow.
		expect(workflowService.archive).toHaveBeenCalledExactlyOnceWith(
			user,
			'stale',
			{ skipArchived: true, publicApi: 'editor_ui' },
			ctx,
		);
		expect(workflowService.delete).toHaveBeenCalledExactlyOnceWith(
			user,
			'stale',
			false,
			{ publicApi: 'editor_ui' },
			ctx,
		);
		expect(summaries).toEqual(summaryOf('deleted'));
	});

	it('reports archived when the row cannot be dropped yet under hard-delete', async () => {
		const { remover, workflowService } = makeRemover([]);
		workflowService.delete.mockRejectedValue(new ConflictError('still unpublishing'));

		const summaries = await remover.apply(context, planWith('hard-delete'));

		expect(summaries).toEqual(summaryOf('archived'));
	});

	it('propagates an unexpected delete failure rather than reporting a removal', async () => {
		const { remover, workflowService } = makeRemover([]);
		workflowService.delete.mockRejectedValue(new Error('boom'));

		await expect(remover.apply(context, planWith('hard-delete'))).rejects.toThrow('boom');
	});

	it('writes nothing when the plan is empty', async () => {
		const { remover, workflowService } = makeRemover([]);

		const summaries = await remover.apply(context, {
			removals: [],
			failures: [],
			conflicts: [],
			deletionPolicy: 'hard-delete',
			occupiedFolderIds: [],
		});

		expect(summaries).toEqual([]);
		expect(workflowService.archive).not.toHaveBeenCalled();
		expect(workflowService.delete).not.toHaveBeenCalled();
	});
});
