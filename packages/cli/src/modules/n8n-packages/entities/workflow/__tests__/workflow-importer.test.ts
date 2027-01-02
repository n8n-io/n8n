import { WorkflowEntity, type OperationContext, type Project, type User } from '@n8n/db';
import type { SecurityContext } from '@n8n/permissions';
import { jsonParse, type INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type {
	WorkflowCreateBatchContext,
	WorkflowCreationService,
} from '@/workflows/workflow-creation.service';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import type { ProjectService } from '@/services/project.service.ee';
import type { WorkflowService } from '@/workflows/workflow.service';

import type { PackageImportBindings } from '../../../n8n-packages.types';
import type { WorkflowImportMatchService } from '../workflow-import-match.service';
import type {
	WorkflowImportContext,
	WorkflowImportPlan,
	WorkflowPlanItem,
} from '../workflow-import.types';
import { WorkflowImporter } from '../workflow-importer';

const makeWorkflow = (id: string): WorkflowEntity =>
	Object.assign(new WorkflowEntity(), {
		id,
		name: id,
		nodes: [],
		connections: {},
		isArchived: false,
	});

const bindings: PackageImportBindings = {
	agents: new Map(),
	credentials: new Map(),
	workflows: new Map(),
};

const user = mock<User>({ id: 'user-1' });
const ctx: OperationContext = { security: mock<SecurityContext>({ subIdentityId: 'login-1' }) };
const context = {
	user,
	ctx,
	projectId: 'project-1',
	folderId: 'fallback-folder',
	droppedTagIds: new Set<string>(),
	publicApi: false,
} as WorkflowImportContext;

// The user's project role allows every workflow write unless a test says otherwise.
const projectService = mock<ProjectService>();
projectService.getProjectWithScope.mockResolvedValue(mock<Project>());
const allowWrites = (finder = mock<WorkflowFinderService>()) => {
	finder.findWorkflowIdsWithScopeForUser.mockImplementation(async (ids) => new Set(ids));
	return finder;
};

describe('WorkflowImporter.apply', () => {
	it('bounds the input bytes for each insert and keeps the original order', async () => {
		const creation = mock<WorkflowCreationService>();
		creation.prepareBatchContext.mockResolvedValue(mock<WorkflowCreateBatchContext>());
		creation.createWorkflowsFromImport.mockImplementation(async (_, entries) =>
			entries.map(({ workflow }) => workflow),
		);
		const importer = new WorkflowImporter(
			mock<WorkflowImportMatchService>(),
			creation,
			mock<WorkflowService>(),
			mock<WorkflowFinderService>(),
			projectService,
		);
		const items = ['a', 'b', 'c', 'd', 'e'].map((id) => ({
			action: 'create' as const,
			decidedId: id,
			entity: makeWorkflow(id),
			sourceWorkflowId: id,
			sourceBytes: 4 * 1024 * 1024,
			parentFolderId: null,
			sourcePublished: false,
			sourceArchived: false,
			publishingAction: 'noop' as const,
		}));

		const { outcomes } = await importer.apply(
			context,
			{ ...mock<WorkflowImportPlan>(), items },
			bindings,
		);

		expect(
			creation.createWorkflowsFromImport.mock.calls.map(([, entries]) => entries.length),
		).toEqual([4, 1]);
		expect(outcomes.map(({ workflow }) => workflow.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
	});

	it('prepares one batch context and passes it only to created workflows', async () => {
		const prepareBatchContext = vi.fn<WorkflowCreationService['prepareBatchContext']>();
		const createWorkflowsFromImport = vi.fn<WorkflowCreationService['createWorkflowsFromImport']>();
		const updateWorkflow = vi.fn<WorkflowService['update']>();
		const workflowCreationService = mock<WorkflowCreationService>({
			prepareBatchContext,
			createWorkflowsFromImport,
		});
		const workflowService = mock<WorkflowService>({ update: updateWorkflow });
		const importer = new WorkflowImporter(
			mock<WorkflowImportMatchService>(),
			workflowCreationService,
			workflowService,
			mock<WorkflowFinderService>(),
			projectService,
		);
		const batchContext = mock<WorkflowCreateBatchContext>();
		const createEntity = makeWorkflow('source-create');
		const updateEntity = makeWorkflow('source-update');
		const existingUpdate = makeWorkflow('existing-update');
		const existingSkip = makeWorkflow('existing-skip');
		const created = makeWorkflow('created');
		const updated = makeWorkflow('updated');
		const items = [
			{
				action: 'create',
				sourceWorkflowId: 'source-create',
				entity: createEntity,
				decidedId: 'created-id',
				parentFolderId: 'folder-1',
				sourcePublished: false,
				sourceArchived: false,
				publishingAction: 'noop',
			},
			{
				action: 'update',
				archiveTransition: null,
				sourceWorkflowId: 'source-update',
				entity: updateEntity,
				existing: existingUpdate,
				parentFolderId: null,
				sourcePublished: false,
				sourceArchived: false,
				publishingAction: 'noop',
			},
			{
				action: 'skip',
				sourceWorkflowId: 'source-skip',
				entity: makeWorkflow('source-skip'),
				existing: existingSkip,
				parentFolderId: null,
				sourcePublished: false,
				sourceArchived: false,
				publishingAction: 'noop',
			},
		] satisfies WorkflowPlanItem[];
		const plan: WorkflowImportPlan = {
			items,
			conflicts: [],
			lineageConflicts: [],
			idConflicts: [],
			folderConflicts: [],
			archiveForbidden: [],
			writeForbidden: [],
		};
		prepareBatchContext.mockResolvedValue(batchContext);
		createWorkflowsFromImport.mockResolvedValue([created]);
		updateWorkflow.mockResolvedValue(updated);

		const { outcomes } = await importer.apply(context, plan, bindings);
		expect(outcomes.map(({ status, workflow }) => [status, workflow.id])).toEqual([
			['created', 'created'],
			['updated', 'updated'],
			['skipped', 'existing-skip'],
		]);

		expect(prepareBatchContext).toHaveBeenCalledExactlyOnceWith(
			user,
			'project-1',
			['folder-1'],
			[createEntity],
			bindings.credentials,
			// The import leaves no credential unresolved.
			undefined,
		);
		expect(createWorkflowsFromImport).toHaveBeenCalledWith(
			user,
			[
				expect.objectContaining({
					sourceWorkflowId: 'source-create',
					parentFolderId: 'folder-1',
					workflow: expect.objectContaining({ id: 'created-id' }),
				}),
			],
			batchContext,
			false,
			ctx,
		);
		expect(updateWorkflow).toHaveBeenCalledWith(
			user,
			expect.any(WorkflowEntity),
			'existing-update',
			{
				publicApi: false,
				source: 'import',
				allowArchivedUpdate: false,
				allowUnresolvedErrorWorkflow: true,
			},
			ctx,
		);
	});

	it('does not prepare a batch context when no workflows are created', async () => {
		const prepareBatchContext = vi.fn<WorkflowCreationService['prepareBatchContext']>();
		const updateWorkflow = vi.fn<WorkflowService['update']>();
		const workflowCreationService = mock<WorkflowCreationService>({ prepareBatchContext });
		const workflowService = mock<WorkflowService>({ update: updateWorkflow });
		const importer = new WorkflowImporter(
			mock<WorkflowImportMatchService>(),
			workflowCreationService,
			workflowService,
			mock<WorkflowFinderService>(),
			projectService,
		);
		const existing = makeWorkflow('existing');
		const plan: WorkflowImportPlan = {
			items: [
				{
					action: 'update',
					archiveTransition: null,
					sourceWorkflowId: 'source',
					entity: makeWorkflow('source'),
					existing,
					parentFolderId: null,
					sourcePublished: false,
					sourceArchived: false,
					publishingAction: 'noop',
				},
			] satisfies WorkflowPlanItem[],
			conflicts: [],
			lineageConflicts: [],
			idConflicts: [],
			folderConflicts: [],
			archiveForbidden: [],
			writeForbidden: [],
		};
		updateWorkflow.mockResolvedValue(existing);

		await importer.apply(context, plan, bindings);

		expect(prepareBatchContext).not.toHaveBeenCalled();
	});

	it('gives the credentials that the import leaves unresolved to each workflow write, and keeps their references', async () => {
		const prepareBatchContext = vi.fn<WorkflowCreationService['prepareBatchContext']>();
		const createWorkflowsFromImport = vi.fn<WorkflowCreationService['createWorkflowsFromImport']>();
		const updateWorkflow = vi.fn<WorkflowService['update']>();
		const importer = new WorkflowImporter(
			mock<WorkflowImportMatchService>(),
			mock<WorkflowCreationService>({ prepareBatchContext, createWorkflowsFromImport }),
			mock<WorkflowService>({ update: updateWorkflow }),
			mock<WorkflowFinderService>(),
			projectService,
		);
		const usesCredentials = (id: string) => {
			const workflow = makeWorkflow(id);
			workflow.nodes = [
				{
					id: 'http',
					name: 'HTTP',
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
					// A package workflow holds a credential reference without its name.
					credentials: {
						httpHeaderAuth: { id: 'unresolved' },
						httpBasicAuth: { id: 'matched' },
					} as unknown as INode['credentials'],
				},
			];
			return workflow;
		};
		const existing = makeWorkflow('existing');
		const item = {
			parentFolderId: null,
			sourcePublished: false,
			sourceArchived: false,
			publishingAction: 'noop',
		} as const;
		const plan: WorkflowImportPlan = {
			items: [
				{
					...item,
					action: 'create',
					sourceWorkflowId: 'source-create',
					entity: usesCredentials('source-create'),
					decidedId: 'source-create',
				},
				{
					...item,
					action: 'update',
					archiveTransition: null,
					sourceWorkflowId: 'source-update',
					entity: usesCredentials('source-update'),
					existing,
				},
			] satisfies WorkflowPlanItem[],
			conflicts: [],
			lineageConflicts: [],
			idConflicts: [],
			folderConflicts: [],
			archiveForbidden: [],
			writeForbidden: [],
		};
		const unresolvedCredentials = new Map([['unresolved', 'Name on the source']]);
		const unresolvedCredentialIds = new Set(['unresolved']);
		prepareBatchContext.mockResolvedValue(mock<WorkflowCreateBatchContext>());
		const credentials = new Map([['matched', 'target']]);
		createWorkflowsFromImport.mockResolvedValue([makeWorkflow('created')]);
		updateWorkflow.mockResolvedValue(existing);

		await importer.apply({ ...context, unresolvedCredentials }, plan, {
			...bindings,
			credentials,
		});

		expect(prepareBatchContext).toHaveBeenCalledExactlyOnceWith(
			user,
			'project-1',
			['fallback-folder'],
			[plan.items[0].entity],
			credentials,
			unresolvedCredentialIds,
		);
		expect(updateWorkflow.mock.calls[0][3]).toMatchObject({
			allowMissingCredentialIds: unresolvedCredentialIds,
		});
		for (const { entity } of plan.items) {
			expect(entity.nodes[0].credentials).toEqual({
				httpHeaderAuth: { id: 'unresolved' },
				httpBasicAuth: { id: 'matched' },
			});
		}
		for (const written of [
			createWorkflowsFromImport.mock.calls[0][1][0].workflow,
			updateWorkflow.mock.calls[0][1],
		]) {
			// The reference keeps its id and takes the name of its requirement row.
			expect(written.nodes[0].credentials).toEqual({
				httpHeaderAuth: { id: 'unresolved', name: 'Name on the source' },
				httpBasicAuth: { id: 'target' },
			});
		}
	});

	it('rebinds inline credentials and workflow selectors without changing the plan', async () => {
		const prepareBatchContext = vi.fn<WorkflowCreationService['prepareBatchContext']>();
		const createWorkflowsFromImport = vi.fn<WorkflowCreationService['createWorkflowsFromImport']>();
		const workflowCreationService = mock<WorkflowCreationService>({
			prepareBatchContext,
			createWorkflowsFromImport,
		});
		const importer = new WorkflowImporter(
			mock<WorkflowImportMatchService>(),
			workflowCreationService,
			mock<WorkflowService>(),
			mock<WorkflowFinderService>(),
			projectService,
		);
		const source = makeWorkflow('source');
		const deepestWorkflow = JSON.stringify({
			nodes: [
				{
					credentials: {
						httpHeaderAuth: { id: 'source-credential', name: 'Inline credential' },
					},
				},
			],
			connections: {},
		});
		source.nodes = [
			{
				id: 'outer',
				name: 'Outer',
				type: 'n8n-nodes-base.executeWorkflow',
				typeVersion: 1,
				position: [0, 0],
				parameters: {
					source: 'parameter',
					workflowJson: JSON.stringify({
						nodes: [
							{
								type: 'n8n-nodes-base.executeWorkflow',
								parameters: { source: 'parameter', workflowJson: deepestWorkflow },
							},
						],
						connections: {},
					}),
				},
			},
		];
		source.nodes.push({
			id: 'selector',
			name: 'Selector',
			type: 'n8n-nodes-base.executeWorkflow',
			typeVersion: 1,
			position: [100, 0],
			parameters: { workflowId: { __rl: true, mode: 'id', value: 'source' } },
		});
		const originalNodes = structuredClone(source.nodes);
		const plan: WorkflowImportPlan = {
			items: [
				{
					action: 'create',
					sourceWorkflowId: 'source',
					entity: source,
					decidedId: 'created',
					parentFolderId: null,
					sourcePublished: false,
					sourceArchived: false,
					publishingAction: 'noop',
				},
			],
			conflicts: [],
			lineageConflicts: [],
			idConflicts: [],
			folderConflicts: [],
			archiveForbidden: [],
			writeForbidden: [],
		};
		const batchContext = mock<WorkflowCreateBatchContext>();
		prepareBatchContext.mockResolvedValue(batchContext);
		createWorkflowsFromImport.mockResolvedValue([makeWorkflow('created')]);

		await importer.apply(context, plan, {
			agents: new Map(),
			credentials: new Map([['source-credential', 'target-credential']]),
			workflows: new Map(),
		});

		const persisted = createWorkflowsFromImport.mock.calls[0][1][0].workflow;
		expect(persisted.nodes[1].parameters.workflowId).toMatchObject({ value: 'created' });
		expect(source.nodes).toEqual(originalNodes);
		const outerWorkflow = jsonParse<{
			nodes: Array<{ parameters: { workflowJson: string } }>;
		}>(persisted.nodes[0].parameters.workflowJson as string);
		const innerWorkflow = jsonParse<{
			nodes: Array<{ credentials: { httpHeaderAuth: { id: string } } }>;
		}>(outerWorkflow.nodes[0].parameters.workflowJson);
		expect(innerWorkflow.nodes[0].credentials.httpHeaderAuth.id).toBe('target-credential');
	});

	it('updates content when the package and target workflows are archived', async () => {
		const update = vi.fn<WorkflowService['update']>();
		const archive = vi.fn<WorkflowService['archive']>();
		const unarchive = vi.fn<WorkflowService['unarchive']>();
		const workflowService = mock<WorkflowService>({ update, archive, unarchive });
		const importer = new WorkflowImporter(
			mock<WorkflowImportMatchService>(),
			mock<WorkflowCreationService>(),
			workflowService,
			mock<WorkflowFinderService>(),
			projectService,
		);
		const existing = Object.assign(makeWorkflow('existing'), { isArchived: true });
		const entity = Object.assign(makeWorkflow('source'), { isArchived: true, name: 'New name' });
		const updated = Object.assign(makeWorkflow('existing'), {
			isArchived: true,
			name: 'New name',
		});
		const plan: WorkflowImportPlan = {
			items: [
				{
					action: 'update',
					archiveTransition: null,
					sourceWorkflowId: 'source',
					entity,
					existing,
					parentFolderId: null,
					sourcePublished: false,
					sourceArchived: true,
					publishingAction: 'noop',
				},
			],
			conflicts: [],
			lineageConflicts: [],
			idConflicts: [],
			folderConflicts: [],
			archiveForbidden: [],
			writeForbidden: [],
		};
		update.mockResolvedValue(updated);

		const result = await importer.apply(context, plan, bindings);

		expect(update).toHaveBeenCalledWith(
			user,
			expect.any(WorkflowEntity),
			'existing',
			{
				publicApi: false,
				source: 'import',
				allowArchivedUpdate: true,
				allowUnresolvedErrorWorkflow: true,
			},
			ctx,
		);
		expect(archive).not.toHaveBeenCalled();
		expect(unarchive).not.toHaveBeenCalled();
		expect(result.outcomes[0]?.workflow).toBe(updated);
	});

	it.each([
		{ transition: 'archive', options: { skipArchived: true, publicApi: 'editor_ui' } },
		{ transition: 'unarchive', options: { publicApi: 'editor_ui' } },
	] as const)(
		'runs $transition only after the content update succeeds',
		async ({ transition, options }) => {
			const update = vi.fn<WorkflowService['update']>();
			const transitionArchive = vi.fn<WorkflowService['archive']>();
			const workflowService = mock<WorkflowService>({ update, [transition]: transitionArchive });
			const importer = new WorkflowImporter(
				mock<WorkflowImportMatchService>(),
				mock<WorkflowCreationService>(),
				workflowService,
				mock<WorkflowFinderService>(),
				projectService,
			);
			const archive = transition === 'archive';
			const existing = Object.assign(makeWorkflow('existing'), { isArchived: !archive });
			const transitioned = Object.assign(makeWorkflow('existing'), { isArchived: archive });
			const plan: WorkflowImportPlan = {
				items: [
					{
						action: 'update',
						archiveTransition: transition,
						sourceWorkflowId: 'source',
						entity: Object.assign(makeWorkflow('source'), { isArchived: archive }),
						existing,
						parentFolderId: null,
						sourcePublished: false,
						sourceArchived: archive,
						publishingAction: 'noop',
					},
				],
				conflicts: [],
				lineageConflicts: [],
				idConflicts: [],
				folderConflicts: [],
				archiveForbidden: [],
				writeForbidden: [],
			};
			update.mockResolvedValue(existing);
			transitionArchive.mockResolvedValue(transitioned);

			const result = await importer.apply({ ...context, publicApi: 'editor_ui' }, plan, bindings);

			expect(update.mock.invocationCallOrder[0]).toBeLessThan(
				transitionArchive.mock.invocationCallOrder[0],
			);
			expect(transitionArchive).toHaveBeenCalledWith(user, 'existing', options, ctx);
			expect(result.outcomes[0]?.workflow).toBe(transitioned);
		},
	);

	it('does not unarchive when the content update fails', async () => {
		const update = vi.fn<WorkflowService['update']>();
		const unarchive = vi.fn<WorkflowService['unarchive']>();
		const workflowService = mock<WorkflowService>({ update, unarchive });
		const importer = new WorkflowImporter(
			mock<WorkflowImportMatchService>(),
			mock<WorkflowCreationService>(),
			workflowService,
			mock<WorkflowFinderService>(),
			projectService,
		);
		const existing = Object.assign(makeWorkflow('existing'), { isArchived: true });
		const plan: WorkflowImportPlan = {
			items: [
				{
					action: 'update',
					archiveTransition: 'unarchive',
					sourceWorkflowId: 'source',
					entity: Object.assign(makeWorkflow('source'), { isArchived: false }),
					existing,
					parentFolderId: null,
					sourcePublished: false,
					sourceArchived: false,
					publishingAction: 'noop',
				},
			],
			conflicts: [],
			lineageConflicts: [],
			idConflicts: [],
			folderConflicts: [],
			archiveForbidden: [],
			writeForbidden: [],
		};
		update.mockRejectedValue(new Error('Update failed'));

		await expect(importer.apply(context, plan, bindings)).rejects.toThrow('Update failed');
		expect(unarchive).not.toHaveBeenCalled();
	});
});

describe('WorkflowImporter.plan', () => {
	it('plans a content update when both workflows are archived', async () => {
		const matchService = mock<WorkflowImportMatchService>();
		const finder = allowWrites();
		const importer = new WorkflowImporter(
			matchService,
			mock<WorkflowCreationService>(),
			mock<WorkflowService>(),
			finder,
			projectService,
		);
		const existing = Object.assign(makeWorkflow('existing'), { isArchived: true });
		const entity = Object.assign(makeWorkflow('source'), { isArchived: true });
		matchService.findBySourceWorkflowIds.mockResolvedValue({
			matches: new Map([['source', existing]]),
			lineageConflicts: [],
		});
		matchService.findOwningProjectsByWorkflowId.mockResolvedValue(new Map());

		const plan = await importer.plan(
			context,
			[
				{
					sourceWorkflowId: 'source',
					entity,
					parentFolderId: null,
					sourcePublished: false,
					sourceArchived: true,
				},
			],
			{
				conflictPolicy: 'new-version',
				idPolicy: 'source',
				publishingPolicy: 'preserve-published-state',
				missingNodeTypeMode: 'fail',
			},
			{ checkRootPlacement: false },
		);

		expect(plan.items[0]).toMatchObject({ action: 'update', archiveTransition: null });
		expect(finder.findWorkflowIdsWithScopeForUser).not.toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			['workflow:delete'],
		);
	});

	it('reports an archive transition when the user cannot delete the workflow', async () => {
		const matchService = mock<WorkflowImportMatchService>();
		const finder = mock<WorkflowFinderService>();
		const importer = new WorkflowImporter(
			matchService,
			mock<WorkflowCreationService>(),
			mock<WorkflowService>(),
			finder,
			projectService,
		);
		const existing = Object.assign(makeWorkflow('existing'), { isArchived: false });
		const entity = Object.assign(makeWorkflow('source'), { isArchived: true });
		matchService.findBySourceWorkflowIds.mockResolvedValue({
			matches: new Map([['source', existing]]),
			lineageConflicts: [],
		});
		matchService.findOwningProjectsByWorkflowId.mockResolvedValue(new Map());
		finder.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set());

		const plan = await importer.plan(
			context,
			[
				{
					sourceWorkflowId: 'source',
					entity,
					parentFolderId: null,
					sourcePublished: false,
					sourceArchived: true,
				},
			],
			{
				conflictPolicy: 'new-version',
				idPolicy: 'source',
				publishingPolicy: 'preserve-published-state',
				missingNodeTypeMode: 'fail',
			},
			{ checkRootPlacement: false },
		);

		expect(plan.archiveForbidden).toEqual([
			{
				sourceWorkflowId: 'source',
				existingWorkflowId: 'existing',
				name: 'existing',
				projectId: 'project-1',
				transition: 'archive',
			},
		]);
	});

	it('reports each workflow create and update that the project role does not allow', async () => {
		const matchService = mock<WorkflowImportMatchService>();
		const finder = mock<WorkflowFinderService>();
		// The role can update one of the two matched workflows, for example through a share.
		finder.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set(['editable']));
		const denyingProjectService = mock<ProjectService>();
		denyingProjectService.getProjectWithScope.mockResolvedValue(null);
		const importer = new WorkflowImporter(
			matchService,
			mock<WorkflowCreationService>(),
			mock<WorkflowService>(),
			finder,
			denyingProjectService,
		);
		matchService.findBySourceWorkflowIds.mockResolvedValue({
			matches: new Map([
				['changed', makeWorkflow('existing')],
				['shared', makeWorkflow('editable')],
			]),
			lineageConflicts: [],
		});
		matchService.findOwningProjectsByWorkflowId.mockResolvedValue(new Map());
		const prepared = (sourceWorkflowId: string) => ({
			sourceWorkflowId,
			entity: makeWorkflow(sourceWorkflowId),
			parentFolderId: null,
			sourcePublished: false,
			sourceArchived: false,
		});

		const plan = await importer.plan(
			context,
			[prepared('new'), prepared('changed'), prepared('shared')],
			{
				conflictPolicy: 'new-version',
				idPolicy: 'source',
				publishingPolicy: 'preserve-published-state',
				missingNodeTypeMode: 'fail',
			},
			{ checkRootPlacement: false },
		);

		expect(plan.writeForbidden).toEqual([
			{ sourceWorkflowId: 'new', name: 'new', projectId: 'project-1', action: 'create' },
			{
				sourceWorkflowId: 'changed',
				existingWorkflowId: 'existing',
				name: 'existing',
				projectId: 'project-1',
				action: 'update',
			},
		]);
		expect(finder.findWorkflowIdsWithScopeForUser).toHaveBeenCalledWith(
			['existing', 'editable'],
			user,
			['workflow:update'],
		);
	});

	describe('placement of a matched workflow', () => {
		const options = {
			conflictPolicy: 'new-version',
			idPolicy: 'source',
			publishingPolicy: 'preserve-published-state',
			missingNodeTypeMode: 'fail',
		} as const;

		/** The existing workflow sits in `old-folder`. The package puts it in `new-folder`, or at the root. */
		const planMovedWorkflow = async (
			layoutConflictPolicy?: 'fail' | 'follow-package',
			{ toRoot = false } = {},
		) => {
			const matchService = mock<WorkflowImportMatchService>();
			const importer = new WorkflowImporter(
				matchService,
				mock<WorkflowCreationService>(),
				mock<WorkflowService>(),
				allowWrites(),
				projectService,
			);
			const existing = Object.assign(makeWorkflow('existing'), {
				parentFolder: { id: 'old-folder' },
			});
			matchService.findBySourceWorkflowIds.mockResolvedValue({
				matches: new Map([['source', existing]]),
				lineageConflicts: [],
			});
			matchService.findOwningProjectsByWorkflowId.mockResolvedValue(new Map());

			return await importer.plan(
				toRoot ? { ...context, folderId: null } : context,
				[
					{
						sourceWorkflowId: 'source',
						entity: makeWorkflow('source'),
						parentFolderId: toRoot ? null : 'new-folder',
						sourcePublished: false,
						sourceArchived: false,
					},
				],
				options,
				{ checkRootPlacement: toRoot, layoutConflictPolicy },
			);
		};

		it('reports a folder conflict by default', async () => {
			const plan = await planMovedWorkflow();

			expect(plan.folderConflicts).toEqual([
				expect.objectContaining({
					existingParentFolderId: 'old-folder',
					targetFolderId: 'new-folder',
				}),
			]);
			expect(plan.items[0]).not.toHaveProperty('moveToFolderId');
		});

		it('plans a move to the project root as null', async () => {
			const plan = await planMovedWorkflow('follow-package', { toRoot: true });

			expect(plan.folderConflicts).toEqual([]);
			expect(plan.items[0]).toMatchObject({ action: 'update', moveToFolderId: null });
		});

		it('plans a move under follow-package placement', async () => {
			const plan = await planMovedWorkflow('follow-package');

			expect(plan.folderConflicts).toEqual([]);
			expect(plan.items[0]).toMatchObject({ action: 'update', moveToFolderId: 'new-folder' });
		});
	});
});
