import type { CredentialsFinderService } from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import type {
	CredentialsRepository,
	Project,
	SharedWorkflowRepository,
	User,
	WorkflowEntity,
	WorkflowRepository,
} from '@n8n/db';
import type { Scope } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import type { CredentialsService } from '@/credentials/credentials.service';
import type { PackageImportPlan } from '@/modules/n8n-packages/engine/project-package-importer';
import type {
	InventoryWorkflow,
	PackageDirectoryInventory,
} from '@/modules/n8n-packages/io/directory/package-directory-inventory-reader';
import type { BlockingIssue } from '@/modules/n8n-packages/n8n-packages.types';
import type { PackageRequirements } from '@/modules/n8n-packages';
import type { ProjectService } from '@/services/project.service.ee';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { ApplyDependencyCheckService } from '../apply-dependency-check.service';
import type { CredentialReference, WorkflowReference } from '../package-references';

const userWith = (...scopes: Scope[]) =>
	({ role: { slug: 'custom', scopes: scopes.map((slug) => ({ slug })) } }) as User;

const workflowRow = (id: string, row: Partial<WorkflowEntity> = {}) =>
	({ id, isArchived: false, settings: undefined, ...row }) as WorkflowEntity;

const project = (id: string, type: Project['type'] = 'team') => ({ id, type }) as Project;

const reference = (id: string): WorkflowReference => ({ id, workflows: [] });

describe('ApplyDependencyCheckService', () => {
	const workflowRepository = mock<WorkflowRepository>();
	const sharedWorkflowRepository = mock<SharedWorkflowRepository>();
	const projectService = mock<ProjectService>();
	const credentialsService = mock<CredentialsService>();
	const credentialsRepository = mock<CredentialsRepository>();
	const credentialsFinder = mock<CredentialsFinderService>();
	const workflowFinder = mock<WorkflowFinderService>();
	const service = new ApplyDependencyCheckService(
		workflowRepository,
		sharedWorkflowRepository,
		projectService,
		credentialsService,
		credentialsRepository,
		credentialsFinder,
		workflowFinder,
		mock<GlobalConfig>({ workflows: { callerPolicyDefaultOption: 'none' } }),
	);

	/**
	 * The package holds the projects `alpha`, `beta` and `gamma`. Beta holds `on-branch` and the
	 * credential `beta-key`. By default, the plan does not find `beta-key` and creates no project.
	 */
	const facts = async ({
		user = userWith(),
		references = [],
		removedIds = [],
		missingCredentialIds = ['beta-key'],
		wholeInstance = false,
		selectionOpen = false,
		issues = [],
		createdProjectIds = [],
		credentialReferences = [],
		requirements = {},
	}: {
		user?: User;
		references?: WorkflowReference[];
		removedIds?: string[];
		missingCredentialIds?: string[];
		wholeInstance?: boolean;
		selectionOpen?: boolean;
		issues?: BlockingIssue[];
		createdProjectIds?: string[];
		credentialReferences?: CredentialReference[];
		/** The requirement rows of the derived manifest. */
		requirements?: PackageRequirements;
	}) =>
		await service.facts({
			plan: {
				request: { user },
				manifest: { requirements },
				projectPlan: {
					items: createdProjectIds.map((sourceProjectId) => ({
						action: 'create',
						sourceProjectId,
					})),
				},
				scopes: [{ plan: { removalPlan: { removals: removedIds.map((id) => ({ id })) } } }],
				issues: [
					{ type: 'workflow-conflict', sourceWorkflowId: 'applied' },
					...missingCredentialIds.map((sourceId) => ({ type: 'credential-unresolved', sourceId })),
					...issues,
				],
			} as unknown as PackageImportPlan,
			inventory: {
				projects: [{ id: 'alpha' }, { id: 'beta' }, { id: 'gamma' }],
				workflows: [
					{ id: 'applied', projectId: 'alpha' },
					{ id: 'on-branch', projectId: 'beta' },
				],
				credentials: [
					{ projectId: 'beta', credential: { id: 'beta-key' } },
					{ projectId: 'gamma', credential: { id: 'gamma-key' } },
					{ projectId: null, credential: { id: 'top-level-key' } },
				],
			} as unknown as PackageDirectoryInventory,
			applied: [{ id: 'applied', name: 'Applied', projectId: 'alpha' }] as InventoryWorkflow[],
			references,
			credentialReferences,
			wholeInstance,
			selectionOpen,
		});

	beforeEach(() => {
		vi.resetAllMocks();
		workflowRepository.findByIds.mockResolvedValue([]);
		sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(new Map());
		projectService.getProjectIdsWithScope.mockResolvedValue([]);
		credentialsService.findUsageScopes.mockResolvedValue(new Map());
		credentialsRepository.findNamesByIds.mockResolvedValue([]);
		credentialsFinder.findCredentialIdsWithScopeForUser.mockImplementation(
			async (ids) => new Set(ids),
		);
		workflowFinder.findWorkflowIdsWithScopeForUser.mockImplementation(async (ids) => new Set(ids));
	});

	it('reads the names on this instance of the referenced workflows that the user can read', async () => {
		workflowRepository.findByIds.mockResolvedValue([
			{ id: 'readable', name: 'Helper', isArchived: false },
			{ id: 'hidden', name: 'Secret helper', isArchived: false },
		] as WorkflowEntity[]);
		workflowFinder.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set(['readable']));
		const references = ['readable', 'hidden'].map((id) => ({ id, workflows: [] }));

		const result = await facts({ references });

		expect(workflowFinder.findWorkflowIdsWithScopeForUser).toHaveBeenCalledWith(
			['readable', 'hidden'],
			expect.anything(),
			['workflow:read'],
		);
		expect([...result.workflowNames]).toEqual([['readable', 'Helper']]);
	});

	it('names a dependency by its committed name when this instance cannot, and prefers the local name', async () => {
		workflowRepository.findByIds.mockResolvedValue([
			{ id: 'readable', name: 'Helper here', isArchived: false },
			{ id: 'hidden', name: 'Secret helper', isArchived: false },
		] as WorkflowEntity[]);
		workflowFinder.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set(['readable']));
		credentialsFinder.findCredentialIdsWithScopeForUser.mockResolvedValue(new Set());
		const references = ['readable', 'hidden', 'deleted'].map((id) => ({ id, workflows: [] }));

		const result = await facts({
			references,
			requirements: {
				workflows: [
					{ id: 'readable', name: 'Helper', usedBy: [] },
					{ id: 'hidden', name: 'Hidden', usedBy: [] },
					{ id: 'deleted', name: 'Notify', usedBy: [] },
				],
				// A derived row without a committed name has the id as its name.
				credentials: [
					{ id: 'beta-key', name: 'Beta key', type: 'httpHeaderAuth', usedBy: [] },
					{ id: 'gamma-key', name: 'gamma-key', type: 'httpHeaderAuth', usedBy: [] },
				],
			},
		});

		expect(Object.fromEntries(result.workflowNames)).toEqual({
			readable: 'Helper here',
			hidden: 'Hidden',
			deleted: 'Notify',
		});
		expect(Object.fromEntries(result.credentialNames)).toEqual({ 'beta-key': 'Beta key' });
	});

	it('gives the default caller policy and the applied workflows, and reads no workflow without a reference', async () => {
		const result = await facts({});

		expect(result.callerPolicyDefault).toBe('none');
		expect([...result.appliedWorkflowIds]).toEqual(['applied']);
		expect(result.instanceWorkflows.size).toBe(0);
		expect(result.removedWorkflowIds.size).toBe(0);
		expect(result.selectableWorkflowIds.size).toBe(0);
		expect(workflowRepository.findByIds).not.toHaveBeenCalled();
	});

	it('reads the access only to the owner projects of the credentials that the plan does not find', async () => {
		const user = userWith('project:create');

		await facts({ user, missingCredentialIds: ['gamma-key', 'top-level-key', 'no-file'] });

		expect(projectService.getProjectIdsWithScope).toHaveBeenCalledWith(
			user,
			['credential:create'],
			['gamma'],
		);
	});

	it('reads no access to a credential project when the plan finds every credential', async () => {
		const result = await facts({
			user: userWith('project:create'),
			missingCredentialIds: [],
		});

		expect(result.credentialProjectIds.size).toBe(0);
		expect(projectService.getProjectIdsWithScope).not.toHaveBeenCalled();
	});

	it('lets a project member create a credential only in a project that grants it', async () => {
		const user = userWith();
		projectService.getProjectIdsWithScope.mockResolvedValue(['beta']);

		const result = await facts({ user });

		expect([...result.credentialProjectIds]).toEqual(['beta']);
		expect(projectService.getProjectIdsWithScope).toHaveBeenCalledWith(
			user,
			['credential:create'],
			['beta'],
		);
	});

	it('lets the user create a credential in a project that the Apply creates first', async () => {
		const result = await facts({ createdProjectIds: ['beta'] });

		expect([...result.credentialProjectIds]).toEqual(['beta']);
	});

	it('gives a user who can create projects no access to a project that the Apply does not create', async () => {
		// A project Apply plans only its own project, even when the owner project is missing.
		const result = await facts({ user: userWith('project:create'), createdProjectIds: ['alpha'] });

		expect([...result.credentialProjectIds]).toEqual([]);
	});

	it('reads which of the credentials that the plan did not find exist on this instance', async () => {
		const unresolved = (
			sourceId: string,
			kind: Extract<BlockingIssue, { type: 'credential-unresolved' }>['kind'] = 'not_found',
		): BlockingIssue => ({ type: 'credential-unresolved', kind, sourceId, usedBy: [] });
		credentialsService.findUsageScopes.mockResolvedValue(new Map([['unshared', 'project']]));

		const result = await facts({
			issues: [
				unresolved('unshared'),
				unresolved('missing'),
				// Two projects of the package raise the issue for one credential.
				unresolved('missing'),
				unresolved('other-type', 'type_mismatch'),
				{ type: 'policy-check-failed', point: 'contentImport' },
			],
		});

		// The lookup does not depend on the access of the user.
		expect(credentialsService.findUsageScopes).toHaveBeenCalledWith(['unshared', 'missing']);
		expect([...result.unusableCredentials]).toEqual([['unshared', 'project']]);
	});

	it('reads the names on this instance of the unresolved credentials that the user can read', async () => {
		credentialsRepository.findNamesByIds.mockResolvedValue([{ id: 'unshared', name: 'My key' }]);

		const result = await facts({
			missingCredentialIds: [],
			issues: [
				{ type: 'credential-unresolved', kind: 'not_found', sourceId: 'unshared', usedBy: [] },
				{ type: 'credential-unresolved', kind: 'type_mismatch', sourceId: 'other', usedBy: [] },
				{ type: 'credential-unresolved', kind: 'not_found', sourceId: 'unshared', usedBy: [] },
			],
		});

		expect(credentialsRepository.findNamesByIds).toHaveBeenCalledWith(['unshared', 'other']);
		expect([...result.credentialNames]).toEqual([['unshared', 'My key']]);
	});

	it('reads no name of an unresolved credential that the user cannot read', async () => {
		credentialsFinder.findCredentialIdsWithScopeForUser.mockResolvedValue(new Set(['other']));

		await facts({
			missingCredentialIds: [],
			issues: [
				{ type: 'credential-unresolved', kind: 'not_found', sourceId: 'unshared', usedBy: [] },
				{ type: 'credential-unresolved', kind: 'type_mismatch', sourceId: 'other', usedBy: [] },
			],
		});

		expect(credentialsFinder.findCredentialIdsWithScopeForUser).toHaveBeenCalledWith(
			['unshared', 'other'],
			expect.anything(),
			['credential:read'],
		);
		expect(credentialsRepository.findNamesByIds).toHaveBeenCalledWith(['other']);
	});

	it.each([
		{ readable: true, names: [['shared-key', 'Shared key']] },
		{ readable: false, names: [] },
	])(
		'reads the name of a credential with two types that the plan resolves, when readable is $readable',
		async ({ readable, names }) => {
			credentialsFinder.findCredentialIdsWithScopeForUser.mockResolvedValue(
				new Set(readable ? ['shared-key'] : []),
			);
			credentialsRepository.findNamesByIds.mockImplementation(async (ids) =>
				ids.includes('shared-key') ? [{ id: 'shared-key', name: 'Shared key' }] : [],
			);

			// The plan resolves the first type, so it raises no issue for the credential.
			const result = await facts({
				missingCredentialIds: [],
				credentialReferences: [
					{
						sourceId: 'shared-key',
						name: 'Shared key',
						expectedTypes: ['httpHeaderAuth', 'httpBasicAuth'],
						file: undefined,
						workflows: [],
					},
				],
			});

			expect(credentialsFinder.findCredentialIdsWithScopeForUser).toHaveBeenCalledWith(
				['shared-key'],
				expect.anything(),
				['credential:read'],
			);
			expect([...result.credentialNames]).toEqual(names);
		},
	);

	it('reads the state and the owner project of a referenced workflow that the Apply does not import', async () => {
		workflowRepository.findByIds.mockResolvedValue([
			workflowRow('target', { isArchived: true, settings: { callerPolicy: 'any' } }),
			workflowRow('orphan'),
		]);
		sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
			new Map([['target', project('gamma')]]),
		);

		const result = await facts({
			references: [reference('applied'), reference('target'), reference('orphan')],
		});

		expect(workflowRepository.findByIds).toHaveBeenCalledWith(['target', 'orphan'], {
			fields: ['name', 'isArchived', 'settings'],
		});
		expect([...result.instanceWorkflows]).toEqual([
			['target', { isArchived: true, settings: { callerPolicy: 'any' }, projectId: 'gamma' }],
			['orphan', { isArchived: false, settings: undefined, projectId: null }],
		]);
	});

	it('keeps the state and the owner project of a workflow that the Apply deletes', async () => {
		workflowRepository.findByIds.mockResolvedValue([workflowRow('kept'), workflowRow('removed')]);
		sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
			new Map([['removed', project('alpha')]]),
		);

		const result = await facts({
			references: [reference('kept'), reference('removed')],
			removedIds: ['removed', 'not-referenced'],
		});

		expect([...result.removedWorkflowIds]).toEqual(['removed']);
		expect(result.instanceWorkflows.get('removed')).toEqual({
			isArchived: false,
			settings: undefined,
			projectId: 'alpha',
		});
		expect([...result.instanceWorkflows.keys()]).toEqual(['kept', 'removed']);
		// The selection is known, so no entry depends on it.
		expect(result.selectableWorkflowIds.size).toBe(0);
	});

	it('marks a workflow of a team project that an Apply of the whole instance deletes', async () => {
		workflowRepository.findByIds.mockResolvedValue([
			workflowRow('in-package-project'),
			workflowRow('in-other-team-project'),
			workflowRow('in-personal-project'),
		]);
		sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
			new Map([
				['in-package-project', project('alpha')],
				['in-other-team-project', project('delta')],
				['in-personal-project', project('personal', 'personal')],
			]),
		);
		const references = [
			reference('in-package-project'),
			reference('in-other-team-project'),
			reference('in-personal-project'),
		];

		const wholeInstance = await facts({ references, wholeInstance: true });
		const projectOnly = await facts({ references });

		expect([...wholeInstance.removedWorkflowIds]).toEqual(['in-other-team-project']);
		expect(wholeInstance.instanceWorkflows.get('in-other-team-project')?.projectId).toBe('delta');
		expect(wholeInstance.instanceWorkflows.size).toBe(3);
		// A project Apply deletes no project.
		expect(projectOnly.removedWorkflowIds.size).toBe(0);
		expect(projectOnly.instanceWorkflows.size).toBe(3);
	});

	it('reads the access to the project of a workflow that the Apply deletes', async () => {
		const user = userWith();
		workflowRepository.findByIds.mockResolvedValue([workflowRow('removed')]);
		sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
			new Map([['removed', project('delta')]]),
		);
		projectService.getProjectIdsWithScope.mockImplementation(async (_user, scopes) =>
			scopes.includes('project:read') ? ['delta'] : [],
		);

		const result = await facts({
			user,
			references: [reference('removed')],
			removedIds: ['removed'],
		});

		expect(projectService.getProjectIdsWithScope).toHaveBeenCalledWith(
			user,
			['project:read'],
			['delta'],
		);
		expect([...result.readableProjectIds]).toEqual(['delta']);
	});

	it('with an open selection, also reads the applied workflows and makes the planned changes selectable', async () => {
		workflowRepository.findByIds.mockResolvedValue([
			workflowRow('applied'),
			workflowRow('removed'),
		]);
		sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
			new Map([
				['applied', project('alpha')],
				['removed', project('alpha')],
			]),
		);
		const references = [reference('applied'), reference('removed'), reference('other')];

		const open = await facts({ references, removedIds: ['removed'], selectionOpen: true });

		expect(workflowRepository.findByIds).toHaveBeenCalledWith(['applied', 'removed', 'other'], {
			fields: ['name', 'isArchived', 'settings'],
		});
		expect([...open.instanceWorkflows.keys()]).toEqual(['applied', 'removed']);
		expect([...open.selectableWorkflowIds]).toEqual(['applied', 'removed']);

		const known = await facts({ references, removedIds: ['removed'] });

		expect(workflowRepository.findByIds).toHaveBeenLastCalledWith(['removed', 'other'], {
			fields: ['name', 'isArchived', 'settings'],
		});
		expect(known.selectableWorkflowIds.size).toBe(0);
	});

	it('reads the access to the projects that hold a referenced workflow, on the branch or on this instance', async () => {
		const user = userWith();
		workflowRepository.findByIds.mockResolvedValue([workflowRow('target')]);
		sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
			new Map([['target', project('gamma')]]),
		);
		projectService.getProjectIdsWithScope.mockImplementation(async (_user, scopes) =>
			scopes.includes('project:read') ? ['gamma'] : [],
		);

		const result = await facts({
			user,
			references: [reference('target'), reference('on-branch'), reference('missing')],
		});

		expect(projectService.getProjectIdsWithScope).toHaveBeenCalledWith(
			user,
			['project:read'],
			['beta', 'gamma'],
		);
		expect([...result.readableProjectIds]).toEqual(['gamma']);
	});

	it('gives a user who reads every project access to a project that this instance lacks', async () => {
		const result = await facts({
			user: userWith('project:read'),
			references: [reference('on-branch')],
		});

		expect([...result.readableProjectIds]).toEqual(['beta']);
	});
});
