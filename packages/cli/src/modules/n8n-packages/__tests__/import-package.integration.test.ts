import { WorkflowService } from '@/workflows/workflow.service';
import { ImportOrchestrator } from '../engine/import-orchestrator';
import { LicenseState } from '@n8n/backend-common';
import { WorkflowPublicationNotifier } from '@/workflows/publication/workflow-publication-notifier';
import { WorkflowPublishGuardProxy, EventService } from '@n8n/backend-services';
import {
	createActiveWorkflow,
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	mockInstance,
	randomCredentialPayload,
	shareWorkflowWithProjects,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import { WorkflowsConfig } from '@n8n/config';
import type { Folder, OperationContext, Project } from '@n8n/db';
import type { SecurityContext } from '@n8n/permissions';
import {
	WorkflowPublicationOutboxRepository,
	WorkflowPublishHistoryRepository,
	ProjectRepository,
	SharedCredentialsRepository,
	SharedWorkflowRepository,
	subscribers,
	WorkflowHistoryRepository,
	WorkflowRepository,
	CredentialsRepository,
	SecretsProviderConnectionRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { Credentials } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { CredentialTypes } from '@/credential-types';
import { ExternalHooks } from '@/external-hooks';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { BadRequestError, ForbiddenError, UnprocessableRequestError } from '@n8n/errors';
import type { RelayEventMap } from '@/events/maps/relay.event-map';
import {
	affixRoleToSaveCredential,
	saveCredential,
	shareCredentialWithProjects,
} from '@test-integration/db/credentials';
import { createFolder } from '@test-integration/db/folders';
import { createMember, createOwner } from '@test-integration/db/users';
import { LicenseMocker } from '@test-integration/license';
import { initNodeTypes } from '@test-integration/utils';

import { TarPackageWriter } from '../io/tar/tar-package-writer';
import { N8nPackagesService } from '../n8n-packages.service';
import { importPackageRequest } from './fixtures/import-request';
import {
	ImportConflictPolicy,
	WorkflowIdPolicy,
	WorkflowPublishingPolicy,
	type ImportPackageRequest,
} from '../n8n-packages.types';
import type { WorkflowPublishingPolicy as WorkflowPublishingPolicyValue } from '../entities/workflow/workflow-publishing-policy.types';
import { FORMAT_VERSION } from '../spec/constants';
import type { PackageManifest } from '../spec/manifest.schema';
import {
	buildImportPackageBuffer,
	githubCredentialPayload,
	PACKAGE_GITHUB_CREDENTIAL_TYPE,
	serializedWorkflow,
	serializedWorkflowWithCredential,
	WIRE_VERSION_ID,
	type PackageWorkflow,
} from './fixtures/package-fixtures';
import { buildWorkflowReferencingCredential } from './utils/test-builders';
import { streamToBuffer } from './utils/tar-support';

type ImportPackageParams = Pick<ImportPackageRequest, 'user' | 'packageBuffer'> &
	Partial<ImportPackageRequest>;

async function importPackage(params: ImportPackageParams) {
	return await Container.get(N8nPackagesService).importPackage(
		importPackageRequest({ variableParentPolicy: 'project', ...params }),
	);
}

/**
 * Workflow with a structurally invalid connection: the source node referenced
 * by `connections` does not exist in `nodes`. `validateWorkflowStructure`
 * rejects this during the pipeline's pre-pass.
 */
const brokenWorkflow = (id: string, name: string): PackageWorkflow =>
	serializedWorkflow({
		id,
		name,
		connections: {
			'Phantom Node That Does Not Exist': {
				main: [[{ node: 'Manual Trigger', type: 'main', index: 0 }]],
			},
		},
	});

/**
 * Seeds an owned workflow in a project with a given `sourceWorkflowId` (the
 * `createWorkflow` helper's `Partial<IWorkflowDb>` param doesn't expose that
 * column, so it's set directly after creation).
 */
async function seedExistingWorkflow(
	project: Project,
	name: string,
	sourceWorkflowId: string,
	parentFolder?: Folder,
) {
	const workflow = await createWorkflow({ name }, project);
	await Container.get(WorkflowRepository).update(workflow.id, {
		sourceWorkflowId,
		...(parentFolder ? { parentFolder } : {}),
	});
	workflow.sourceWorkflowId = sourceWorkflowId;
	return workflow;
}

const licenseMocker = new LicenseMocker();
const saveOwnedCredential = affixRoleToSaveCredential('credential:owner');

// Reactivating an active workflow on new-version import calls into the active
// workflow manager; mock it so trigger registration succeeds without real infra.
// The assertions below target that legacy path, so the publication service is off.
const activeWorkflowManager = mockInstance(ActiveWorkflowManager);
const workflowsConfig = Container.get(WorkflowsConfig);
const originalUseWorkflowPublicationService = workflowsConfig.useWorkflowPublicationService;

beforeAll(async () => {
	workflowsConfig.useWorkflowPublicationService = false;
	await testModules.loadModules(['n8n-packages']);
	await testDb.init();
	// Register node types so the reactivation path's webhook-conflict check can
	// resolve the trigger nodes used by the seeded/imported workflows.
	await initNodeTypes();
	licenseMocker.mockLicenseState(Container.get(LicenseState));

	const credentialTypesMock = mockInstance(CredentialTypes);
	credentialTypesMock.recognizes.mockImplementation(
		(type: string) => type !== 'totallyUnknownCredentialType',
	);
});

afterAll(async () => {
	workflowsConfig.useWorkflowPublicationService = originalUseWorkflowPublicationService;
	await testDb.terminate();
});

beforeEach(async () => {
	await testDb.truncate([
		'WorkflowEntity',
		'WorkflowHistory',
		'SharedWorkflow',
		'Folder',
		'Project',
		'CredentialsEntity',
		'SharedCredentials',
		'SecretsProviderConnection',
	]);
});

describe('Package re-publication', () => {
	beforeEach(async () => {
		workflowsConfig.useWorkflowPublicationService = true;
		// Stop at the durable boundary. These tests inspect the pending records.
		vi.spyOn(Container.get(WorkflowPublicationNotifier), 'requestDrain').mockImplementation(
			() => {},
		);
		await testDb.truncate(['WorkflowPublicationOutbox']);
	});

	afterEach(() => {
		workflowsConfig.useWorkflowPublicationService = false;
	});

	async function publishedTargets(team?: {
		user: Awaited<ReturnType<typeof createMember>>;
		project: Project;
	}) {
		const user = team?.user ?? (await createOwner());
		const repo = Container.get(WorkflowRepository);
		const project =
			team?.project ??
			(await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(user.id));
		const active = await Promise.all(
			['first', 'second', 'third'].map(async (name) => {
				const stored = await createActiveWorkflow({ name }, project);
				await repo.update(stored.id, { sourceWorkflowId: name });
				return stored;
			}),
		);
		const incoming = active.map(({ name }) =>
			serializedWorkflow({
				id: name,
				name,
				publishedVersionId: WIRE_VERSION_ID,
				nodes: [
					{
						id: 'trigger',
						name: 'Schedule Trigger',
						type: 'n8n-nodes-base.scheduleTrigger',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
			}),
		);
		return {
			user,
			repo,
			active,
			incoming,
			run: async () =>
				await importPackage({
					user,
					projectId: project.id,
					packageBuffer: await buildImportPackageBuffer(incoming),
					conflictPolicy: ImportConflictPolicy.NewVersion,
				}),
		};
	}

	it('commits accepted publications together and keeps a refused version live', async () => {
		const { repo, active, run } = await publishedTargets();
		const outbox = Container.get(WorkflowPublicationOutboxRepository);
		const history = Container.get(WorkflowPublishHistoryRepository);
		const events = vi.spyOn(Container.get(EventService), 'emit');
		const policy = Container.get(PolicyEnforcementService);
		const hasChecks = policy.hasChecksFor.bind(policy);
		vi.spyOn(policy, 'hasChecksFor').mockImplementation(
			(action) => action === 'workflowPublish' || hasChecks(action),
		);
		const check = policy.enforceWorkflowPublish.bind(policy);
		vi.spyOn(policy, 'enforceWorkflowPublish').mockImplementation(async (...args) => {
			if (args[0].workflow.id === active[1].id) throw new ForbiddenError('Publish refused');
			return await check(...args);
		});
		const observed: Promise<number>[] = [];
		vi.spyOn(Container.get(WorkflowPublicationNotifier), 'requestDrain').mockImplementation(() => {
			observed.push(outbox.count());
		});

		const result = await run();

		expect(result.workflows.map((w) => w.publishing?.state)).toEqual([
			'published',
			'failed',
			'published',
		]);
		expect(await Promise.all(observed)).toEqual([2]);
		for (const [i, old] of active.entries()) {
			const saved = await repo.findOneByOrFail({ id: old.id });
			expect(saved.versionId).not.toBe(old.activeVersionId);
			const records = await outbox.findBy({ workflowId: old.id });
			if (i === 1) {
				expect(saved.activeVersionId).toBe(old.activeVersionId);
				expect(records).toHaveLength(0);
				continue;
			}
			expect(saved.activeVersionId).toBe(saved.versionId);
			expect(records).toMatchObject([{ publishedVersionId: saved.versionId, status: 'pending' }]);
			expect(await history.findByVersion(old.id, saved.versionId)).toMatchObject([
				{ event: 'activated' },
			]);
			expect(await history.findByVersion(old.id, old.activeVersionId!)).toContainEqual(
				expect.objectContaining({ event: 'deactivated' }),
			);
			expect(events).toHaveBeenCalledWith(
				'workflow-activated',
				expect.objectContaining({
					workflowId: old.id,
					previousActiveVersionId: old.activeVersionId,
					source: 'import',
				}),
			);
		}
	});

	it('saves and republishes a batch for a team project admin', async () => {
		const project = await createTeamProject('Team', await createOwner());
		const user = await createMember();
		await linkUserToProject(user, project, 'project:admin');
		const { active, run, repo } = await publishedTargets({ user, project });

		const result = await run();

		expect(result.workflows.map((w) => w.publishing?.state)).toEqual([
			'published',
			'published',
			'published',
		]);
		for (const { id, activeVersionId } of active) {
			const saved = await repo.findOneByOrFail({ id });
			expect(saved.activeVersionId).toBe(saved.versionId);
			expect(saved.activeVersionId).not.toBe(activeVersionId);
		}
	});

	it('reports missing publish access when the project role changes before review', async () => {
		const project = await createTeamProject('Team', await createOwner());
		const user = await createMember();
		await linkUserToProject(user, project, 'project:admin');
		const { run } = await publishedTargets({ user, project });
		const service = Container.get(WorkflowService);
		const publish = service.republishFromImport.bind(service);
		vi.spyOn(service, 'republishFromImport').mockImplementationOnce(async (...args) => {
			await linkUserToProject(user, project, 'project:viewer');
			return await publish(...args);
		});

		const result = await run();

		expect(result.workflows).toHaveLength(3);
		for (const { publishing } of result.workflows) {
			expect(publishing).toEqual({
				state: 'failed',
				error:
					'You do not have permission to activate this workflow. Ask the owner to share it with you.',
			});
		}
		expect(await Container.get(WorkflowPublicationOutboxRepository).count()).toBe(0);
	});

	it('checks the current project role before it commits a publication batch', async () => {
		const project = await createTeamProject('Team', await createOwner());
		const user = await createMember();
		await linkUserToProject(user, project, 'project:admin');
		const { active, run, repo } = await publishedTargets({ user, project });
		const guard = Container.get(WorkflowPublishGuardProxy);
		const check = guard.assertCanPublish.bind(guard);
		vi.spyOn(guard, 'assertCanPublish').mockImplementationOnce(async (...args) => {
			await linkUserToProject(user, project, 'project:viewer');
			await check(...args);
		});

		const result = await run();

		expect(result.workflows.map((w) => w.publishing?.state)).toEqual([
			'failed',
			'failed',
			'failed',
		]);
		expect(await Container.get(WorkflowPublicationOutboxRepository).count()).toBe(0);
		for (const { id, activeVersionId } of active) {
			const saved = await repo.findOneByOrFail({ id });
			expect(saved.activeVersionId).toBe(activeVersionId);
			expect(saved.versionId).not.toBe(activeVersionId);
		}
	});

	it('keeps the previous version live when a later credential needs an end-user identity', async () => {
		const project = await createTeamProject('Team', await createOwner());
		const user = await createMember();
		await linkUserToProject(user, project, 'project:admin');
		const credential = await saveOwnedCredential(githubCredentialPayload({ name: 'GitHub' }), {
			project,
		});
		const { active, incoming, run, repo } = await publishedTargets({ user, project });
		const second = incoming[1];
		const [request] = serializedWorkflowWithCredential({
			id: second.id,
			name: second.name,
			credentialId: credential.id,
			credentialName: credential.name,
		}).nodes;
		second.nodes.push(request);
		second.connections['Schedule Trigger'] = {
			main: [[{ node: request.name, type: 'main', index: 0 }]],
		};
		const guard = Container.get(WorkflowPublishGuardProxy);
		const check = guard.assertCanPublish.bind(guard);
		vi.spyOn(guard, 'assertCanPublish').mockImplementationOnce(async (...args) => {
			await Container.get(CredentialsRepository).update(credential.id, { isResolvable: true });
			await check(...args);
		});

		const result = await run();

		expect(result.workflows.map((w) => w.publishing?.state)).toEqual([
			'published',
			'failed',
			'published',
		]);
		expect(result.workflows[1].publishing).toMatchObject({
			error: expect.stringContaining('end-user credentials'),
		});
		const saved = await repo.findOneByOrFail({ id: active[1].id });
		expect(saved.activeVersionId).toBe(active[1].activeVersionId);
		expect(saved.versionId).not.toBe(saved.activeVersionId);
		expect(
			await Container.get(WorkflowPublicationOutboxRepository).countBy({ workflowId: saved.id }),
		).toBe(0);
	});

	it('honors individual review refusals and keeps publishing the other workflows', async () => {
		const { active, run, repo } = await publishedTargets();
		vi.spyOn(Container.get(WorkflowPublishGuardProxy), 'assertCanPublish').mockImplementation(
			async (id) => {
				if (id === active[0].id) throw new ForbiddenError('Approval required');
			},
		);

		const result = await run();

		expect(result.workflows.map((w) => w.publishing?.state)).toEqual([
			'failed',
			'published',
			'published',
		]);
		expect((await repo.findOneByOrFail({ id: active[0].id })).activeVersionId).toBe(
			active[0].activeVersionId,
		);
	});

	it('honors an activation hook registered during publication', async () => {
		const { active, run, repo } = await publishedTargets();
		const hooks = Container.get(ExternalHooks);
		let registered = false;
		vi.spyOn(hooks, 'hasHook').mockImplementation(
			(name) => registered && name === 'workflow.activate',
		);
		vi.spyOn(hooks, 'run').mockImplementation(async (name) => {
			if (registered && name === 'workflow.activate') throw new Error('Approval required');
		});
		vi.spyOn(Container.get(WorkflowPublishGuardProxy), 'assertCanPublish').mockImplementationOnce(
			async () => {
				registered = true;
			},
		);

		const result = await run();

		expect(result.workflows.map((w) => w.publishing?.state)).toEqual([
			'published',
			'failed',
			'failed',
		]);
		for (const { id, activeVersionId } of active.slice(1)) {
			expect((await repo.findOneByOrFail({ id })).activeVersionId).toBe(activeVersionId);
		}
	});

	it.each(['before', 'during'])('keeps a workflow unpublished %s review', async (when) => {
		const { active, run, repo } = await publishedTargets();
		const unpublish = async () => {
			await repo.update(active[1].id, { activeVersionId: null });
		};
		if (when === 'before') {
			const service = Container.get(WorkflowService);
			const publish = service.republishFromImport.bind(service);
			vi.spyOn(service, 'republishFromImport').mockImplementationOnce(async (...args) => {
				await unpublish();
				return await publish(...args);
			});
		} else {
			vi.spyOn(Container.get(WorkflowPublishGuardProxy), 'assertCanPublish').mockImplementationOnce(
				unpublish,
			);
		}

		const result = await run();

		expect(result.workflows.map((workflow) => workflow.publishing.state)).toEqual([
			'published',
			'failed',
			'published',
		]);
		const outbox = Container.get(WorkflowPublicationOutboxRepository);
		expect(await outbox.count()).toBe(2);
		for (const [i, old] of active.entries()) {
			const saved = await repo.findOneByOrFail({ id: old.id });
			expect(saved.activeVersionId).toBe(i === 1 ? null : saved.versionId);
			expect(result.workflows[i].activeVersionId).toBe(saved.activeVersionId);
			expect(await outbox.countBy({ workflowId: old.id })).toBe(i === 1 ? 0 : 1);
		}
	});

	it('keeps each review refusal when the accepted publications roll back', async () => {
		const { active, run } = await publishedTargets();
		vi.spyOn(Container.get(WorkflowPublishGuardProxy), 'assertCanPublish').mockImplementation(
			async (id) => {
				if (id === active[1].id) throw new ForbiddenError('Approval required');
			},
		);
		vi.spyOn(
			Container.get(WorkflowPublicationOutboxRepository),
			'enqueuePublications',
		).mockRejectedValueOnce(new Error('Outbox unavailable'));

		const result = await run();

		expect(result.workflows.map((workflow) => workflow.publishing)).toEqual([
			{ state: 'failed', error: 'Outbox unavailable' },
			{ state: 'failed', error: 'Approval required' },
			{ state: 'failed', error: 'Outbox unavailable' },
		]);
	});

	it('keeps the previous versions live if the outbox write fails', async () => {
		const { active, run, repo } = await publishedTargets();
		const outbox = Container.get(WorkflowPublicationOutboxRepository);
		const history = Container.get(WorkflowPublishHistoryRepository);
		const count = await history.count();
		const events = vi.spyOn(Container.get(EventService), 'emit');
		vi.spyOn(outbox, 'enqueuePublications').mockRejectedValueOnce(new Error('Outbox unavailable'));

		const result = await run();

		expect(result.workflows.map((w) => w.publishing?.state)).toEqual([
			'failed',
			'failed',
			'failed',
		]);
		expect(await outbox.count()).toBe(0);
		expect(await history.count()).toBe(count);
		expect(events).not.toHaveBeenCalledWith('workflow-activated', expect.anything());
		for (const old of active) {
			const saved = await repo.findOneByOrFail({ id: old.id });
			expect(saved.versionId).not.toBe(old.versionId);
			expect(saved.activeVersionId).toBe(old.activeVersionId);
		}
	});

	it('lets activation hooks observe earlier commits', async () => {
		const { run } = await publishedTargets();
		const hooks = Container.get(ExternalHooks);
		const counts: number[] = [];
		vi.spyOn(hooks, 'hasHook').mockImplementation((name) => name === 'workflow.activate');
		vi.spyOn(hooks, 'run').mockImplementation(async (name) => {
			if (name === 'workflow.activate')
				counts.push(await Container.get(WorkflowPublicationOutboxRepository).count());
		});

		await run();

		expect(counts).toEqual([0, 1, 2]);
	});
});

describe('Package import batch validation', () => {
	async function prepareReimport(ids = ['first', 'second']) {
		const user = await createOwner();
		const workflows = ids.map((id) => serializedWorkflow({ id, name: id }));
		await importPackage({
			user,
			packageBuffer: await buildImportPackageBuffer(workflows),
			idPolicy: WorkflowIdPolicy.Source,
		});
		for (const workflow of workflows) {
			workflow.name += ' edited';
			workflow.nodes[0].parameters = { message: 'Changed' };
		}
		return {
			user,
			packageBuffer: await buildImportPackageBuffer(workflows),
			conflictPolicy: ImportConflictPolicy.NewVersion,
		};
	}

	it('does not save earlier updates or emit their events if a later policy check fails', async () => {
		const request = await prepareReimport();
		const policy = Container.get(PolicyEnforcementService);
		const check = policy.enforceWorkflowSave.bind(policy);
		vi.spyOn(policy, 'enforceWorkflowSave')
			.mockImplementationOnce(check)
			.mockRejectedValueOnce(new ForbiddenError('Save refused'));
		const events = vi.spyOn(Container.get(EventService), 'emit');

		await expect(importPackage(request)).rejects.toThrow('Save refused');

		expect((await Container.get(WorkflowRepository).findOneByOrFail({ id: 'first' })).name).toBe(
			'first',
		);
		expect(await Container.get(WorkflowHistoryRepository).count()).toBe(2);
		expect(events).not.toHaveBeenCalledWith('workflow-saved', expect.anything());
	});

	it('keeps the first 25 updates if the next group cannot be saved', async () => {
		const ids = Array.from({ length: 27 }, (_, i) => String(i + 100));
		const request = await prepareReimport(ids);
		const policy = Container.get(PolicyEnforcementService);
		const check = policy.enforceWorkflowSave.bind(policy);
		let checked = 0;
		vi.spyOn(policy, 'enforceWorkflowSave').mockImplementation(async (...args) => {
			if (++checked === ids.length) throw new ForbiddenError('Save refused');
			return await check(...args);
		});

		await expect(importPackage(request)).rejects.toThrow('Save refused');

		const workflows = await Container.get(WorkflowRepository).find();
		expect(workflows.filter(({ name }) => name.endsWith(' edited'))).toHaveLength(25);
		expect(await Container.get(WorkflowHistoryRepository).count()).toBe(ids.length + 25);
	});

	it('rolls back the drafts if the history insert fails', async () => {
		const request = await prepareReimport();
		const repo = Container.get(WorkflowRepository);
		const history = Container.get(WorkflowHistoryRepository);
		const before = await repo.find({ order: { id: 'ASC' } });
		const events = vi.spyOn(Container.get(EventService), 'emit');
		vi.spyOn(history, 'insertImportedVersions').mockRejectedValueOnce(new Error('History failed'));

		await expect(importPackage(request)).rejects.toThrow('History failed');

		expect(await repo.find({ order: { id: 'ASC' } })).toEqual(before);
		expect(await history.count()).toBe(2);
		expect(events).not.toHaveBeenCalledWith('workflow-saved', expect.anything());
	});

	it.each(['create', 'update'])('rejects a credential rename during a batch %s', async (action) => {
		const user = await createOwner();
		const project = await createTeamProject('Team', user);
		const incoming = [];
		for (const name of ['First', 'Second', 'Third']) {
			if (action === 'update') await seedExistingWorkflow(project, name, name);
			const credential = await saveOwnedCredential(githubCredentialPayload({ name }), { project });
			incoming.push(
				serializedWorkflowWithCredential({
					id: name,
					name: name + ' changed',
					credentialId: credential.id,
					credentialName: name,
				}),
			);
		}
		const policy = Container.get(PolicyEnforcementService);
		const check = policy.enforceWorkflowSave.bind(policy);
		vi.spyOn(policy, 'enforceWorkflowSave').mockImplementationOnce(async (...args) => {
			await Container.get(CredentialsRepository).update({ name: 'Third' }, { name: 'Renamed' });
			return await check(...args);
		});

		await expect(
			importPackage({
				user,
				projectId: project.id,
				packageBuffer: await buildImportPackageBuffer(incoming),
				conflictPolicy: ImportConflictPolicy.NewVersion,
			}),
		).rejects.toThrow('A credential changed during import');
		const workflows = await Container.get(WorkflowRepository).find();
		expect(workflows).toHaveLength(action === 'create' ? 0 : 3);
		for (const workflow of workflows) expect(workflow.name).not.toContain('changed');
	});

	it('uses the current credential name when an earlier batch saved before a rename', async () => {
		const user = await createOwner();
		const project = await createTeamProject('Team', user);
		await seedExistingWorkflow(project, 'First', 'first');
		const later = [];
		for (const name of ['Second', 'Third']) {
			const credential = await saveOwnedCredential(githubCredentialPayload({ name }), { project });
			later.push(
				serializedWorkflowWithCredential({
					id: name,
					name,
					credentialId: credential.id,
					credentialName: name,
				}),
			);
		}
		const policy = Container.get(PolicyEnforcementService);
		const check = policy.enforceWorkflowSave.bind(policy);
		vi.spyOn(policy, 'enforceWorkflowSave').mockImplementationOnce(async (...args) => {
			await Container.get(CredentialsRepository).update({ name: 'Third' }, { name: 'Renamed' });
			return await check(...args);
		});

		const result = await importPackage({
			user,
			projectId: project.id,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'first', name: 'First change' }),
				...later,
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
		});

		const saved = await Container.get(WorkflowRepository).findOneByOrFail({
			id: result.workflows[2].localId,
		});
		expect(saved.nodes[0].credentials?.[PACKAGE_GITHUB_CREDENTIAL_TYPE]?.name).toBe('Renamed');
	});

	it('keeps an edit made after the import read the stored drafts', async () => {
		const request = await prepareReimport();
		const repo = Container.get(WorkflowRepository);
		const policy = Container.get(PolicyEnforcementService);
		const check = policy.enforceWorkflowSave.bind(policy);
		vi.spyOn(policy, 'enforceWorkflowSave').mockImplementationOnce(async (...args) => {
			await repo.update('first', { name: 'Concurrent edit', versionId: 'new-version' });
			return await check(...args);
		});

		await expect(importPackage(request)).rejects.toThrow('A workflow changed during import');

		expect((await repo.findOneByOrFail({ id: 'first' })).name).toBe('Concurrent edit');
		expect((await repo.findOneByOrFail({ id: 'second' })).name).toBe('second');
		expect(await Container.get(WorkflowHistoryRepository).count()).toBe(2);
	});

	it.each(['workflow.update', 'workflow.afterUpdate'] as const)(
		'keeps prior edits visible to the %s hook',
		async (hookName) => {
			const request = await prepareReimport();
			const hooks = Container.get(ExternalHooks);
			const counts: number[] = [];
			vi.spyOn(hooks, 'hasHook').mockImplementation((name) => name === hookName);
			vi.spyOn(hooks, 'run').mockImplementation(async (name) => {
				if (name === hookName) counts.push(await Container.get(WorkflowHistoryRepository).count());
			});

			await importPackage(request);

			expect(counts).toEqual(hookName === 'workflow.update' ? [2, 3] : [3, 4]);
		},
	);

	it('persists the order of parameter keys without adding a version for the order alone', async () => {
		const user = await createOwner();
		const workflows = ['first', 'second'].map((id) => serializedWorkflow({ id, name: id }));
		workflows[0].nodes[0].parameters = { a: 1, b: 2 };
		await importPackage({ user, packageBuffer: await buildImportPackageBuffer(workflows) });
		workflows[0].nodes[0].parameters = { b: 2, a: 1 };

		await importPackage({
			user,
			packageBuffer: await buildImportPackageBuffer(workflows),
			conflictPolicy: ImportConflictPolicy.NewVersion,
		});

		const saved = await Container.get(WorkflowRepository).findOneByOrFail({ id: 'first' });
		expect(Object.keys(saved.nodes[0].parameters)).toEqual(['b', 'a']);
		expect(await Container.get(WorkflowHistoryRepository).count()).toBe(2);
	});

	it('checks the current project role before it commits a draft batch', async () => {
		const project = await createTeamProject('Team', await createOwner());
		const user = await createMember();
		await linkUserToProject(user, project, 'project:editor');
		const first = await seedExistingWorkflow(project, 'First', 'first');
		const second = await seedExistingWorkflow(project, 'Second', 'second');
		const packageBuffer = await buildImportPackageBuffer([
			serializedWorkflow({ id: 'first', name: 'First change' }),
			serializedWorkflow({ id: 'second', name: 'Second change' }),
		]);
		const policy = Container.get(PolicyEnforcementService);
		const check = policy.enforceWorkflowSave.bind(policy);
		vi.spyOn(policy, 'enforceWorkflowSave').mockImplementationOnce(async (...args) => {
			await linkUserToProject(user, project, 'project:viewer');
			return await check(...args);
		});

		await expect(
			importPackage({
				user,
				projectId: project.id,
				packageBuffer,
				conflictPolicy: ImportConflictPolicy.NewVersion,
			}),
		).rejects.toThrow('You do not have permission to update this workflow');

		const repo = Container.get(WorkflowRepository);
		for (const { id, name, versionId } of [first, second]) {
			expect(await repo.findOneByOrFail({ id })).toMatchObject({ name, versionId });
		}
	});

	it('checks a later workflow after a credential share ends', async ({ onTestFinished }) => {
		licenseMocker.enable('feat:sharing');
		onTestFinished(() => licenseMocker.reset());
		const owner = await createOwner();
		const project = await createTeamProject('Team', owner);
		const user = await createMember();
		await linkUserToProject(user, project, 'project:editor');
		const credential = await saveOwnedCredential(githubCredentialPayload({ name: 'GitHub' }), {
			user: owner,
		});
		await shareCredentialWithProjects(credential, [project]);
		await seedExistingWorkflow(project, 'First', 'first');
		const second = await seedExistingWorkflow(project, 'Second', 'second');
		const packageBuffer = await buildImportPackageBuffer([
			serializedWorkflow({ id: 'first', name: 'First change' }),
			serializedWorkflowWithCredential({
				id: 'second',
				name: 'Second change',
				credentialId: credential.id,
				credentialName: credential.name,
			}),
		]);
		const policy = Container.get(PolicyEnforcementService);
		const check = policy.enforceWorkflowSave.bind(policy);
		vi.spyOn(policy, 'enforceWorkflowSave').mockImplementationOnce(async (...args) => {
			await Container.get(SharedCredentialsRepository).delete({
				projectId: project.id,
				credentialsId: credential.id,
			});
			return await check(...args);
		});

		await expect(
			importPackage({
				user,
				projectId: project.id,
				packageBuffer,
				conflictPolicy: ImportConflictPolicy.NewVersion,
			}),
		).rejects.toThrow("You don't have access to the credentials");
		const saved = await Container.get(WorkflowRepository).findOneByOrFail({ id: second.id });
		expect(saved.versionId).toBe(second.versionId);
		expect(saved.nodes).toEqual(second.nodes);
	});

	it('saves a shared workflow before a later update can change its credential access', async ({
		onTestFinished,
	}) => {
		licenseMocker.enable('feat:sharing');
		onTestFinished(() => licenseMocker.reset());
		const owner = await createOwner();
		const project = await createTeamProject('Team', owner);
		const user = await createMember();
		await linkUserToProject(user, project, 'project:editor');
		const credential = await saveOwnedCredential(githubCredentialPayload({ name: 'GitHub' }), {
			user: owner,
		});
		await shareCredentialWithProjects(credential, [project]);
		const first = await seedExistingWorkflow(project, 'First', 'first');
		await shareWorkflowWithProjects(first, [{ project: await createTeamProject('Other', owner) }]);
		const second = await seedExistingWorkflow(project, 'Second', 'second');
		const packageBuffer = await buildImportPackageBuffer([
			serializedWorkflowWithCredential({
				id: 'first',
				name: 'First change',
				credentialId: credential.id,
				credentialName: credential.name,
			}),
			serializedWorkflow({ id: 'second', name: 'Second change' }),
		]);
		const policy = Container.get(PolicyEnforcementService);
		const check = policy.enforceWorkflowSave.bind(policy);
		const repo = Container.get(WorkflowRepository);
		let savedCredentialId: string | undefined | null;
		vi.spyOn(policy, 'enforceWorkflowSave').mockImplementation(async (...args) => {
			if (args[0].workflow.id === second.id) {
				const saved = await repo.findOneByOrFail({ id: first.id });
				savedCredentialId = saved.nodes[0]?.credentials?.[PACKAGE_GITHUB_CREDENTIAL_TYPE]?.id;
				await Container.get(SharedCredentialsRepository).delete({
					projectId: project.id,
					credentialsId: credential.id,
				});
			}
			return await check(...args);
		});

		await importPackage({
			user,
			projectId: project.id,
			packageBuffer,
			conflictPolicy: ImportConflictPolicy.NewVersion,
		});

		expect(savedCredentialId).toBe(credential.id);
		expect((await repo.findOneByOrFail({ id: second.id })).name).toBe('Second change');
	});

	it('uses the current project role for saves after reactivation', async () => {
		const project = await createTeamProject('Team', await createOwner());
		const user = await createMember();
		await linkUserToProject(user, project, 'project:editor');
		const first = await createActiveWorkflow({ name: 'First' }, project);
		const repo = Container.get(WorkflowRepository);
		await repo.update(first.id, { sourceWorkflowId: 'first' });
		const second = await seedExistingWorkflow(project, 'Second', 'second');
		const packageBuffer = await buildImportPackageBuffer([
			serializedWorkflow({ id: 'first', name: 'Changed', settings: { timezone: 'Asia/Tokyo' } }),
			serializedWorkflow({ id: 'second', name: 'Later' }),
		]);
		const service = Container.get(WorkflowService);
		const activate = service.activateWorkflow.bind(service);
		vi.spyOn(service, 'activateWorkflow').mockImplementationOnce(async (...args) => {
			const published = await activate(...args);
			await linkUserToProject(user, project, 'project:viewer');
			return published;
		});

		await expect(
			importPackage({
				user,
				projectId: project.id,
				packageBuffer,
				conflictPolicy: ImportConflictPolicy.NewVersion,
			}),
		).rejects.toThrow('You do not have permission to update this workflow');

		expect((await repo.findOneByOrFail({ id: first.id })).name).toBe('Changed');
		expect((await repo.findOneByOrFail({ id: second.id })).name).toBe('Second');
	});

	it('stops before the next update if a live settings change fails to reactivate', async () => {
		const user = await createOwner();
		const project = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(user.id);
		const active = await createActiveWorkflow({ name: 'First' }, project);
		const repo = Container.get(WorkflowRepository);
		await repo.update(active.id, { sourceWorkflowId: 'first' });
		const second = await seedExistingWorkflow(project, 'Second', 'second');
		const packageBuffer = await buildImportPackageBuffer([
			serializedWorkflow({ id: 'first', name: 'Changed', settings: { timezone: 'Asia/Tokyo' } }),
			serializedWorkflow({ id: 'second', name: 'Later' }),
		]);
		vi.spyOn(Container.get(WorkflowService), 'activateWorkflow').mockRejectedValueOnce(
			new Error('Reactivation failed'),
		);

		await expect(
			importPackage({ user, packageBuffer, conflictPolicy: ImportConflictPolicy.NewVersion }),
		).rejects.toThrow('Reactivation failed');

		expect((await repo.findOneByOrFail({ id: active.id })).name).toBe('Changed');
		expect((await repo.findOneByOrFail({ id: second.id })).name).toBe('Second');
	});

	it('updates a published draft by lineage and keeps target data on a rename', async () => {
		const user = await createOwner();
		const project = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(user.id);
		const active = await createActiveWorkflow({ name: 'Published' }, project);
		const repo = Container.get(WorkflowRepository);
		await repo.update(active.id, { sourceWorkflowId: 'source-active' });
		const first = serializedWorkflow({
			id: 'source-draft',
			name: 'Draft',
			description: 'Original',
		});
		await importPackage({ user, packageBuffer: await buildImportPackageBuffer([first]) });
		const target = {
			settings: { timezone: 'Europe/Berlin' },
			pinData: { 'Manual Trigger': [{ json: { test: true } }] },
			staticData: { global: { count: 10 } },
		};
		await repo.update(first.id, target);
		const draft = await repo.findOneByOrFail({ id: first.id });
		const events = vi.spyOn(Container.get(EventService), 'emit');
		const history = Container.get(WorkflowHistoryRepository);
		const count = await history.count();

		const result = await importPackage({
			user,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'source-active', name: 'Updated draft' }),
				serializedWorkflow({ id: first.id, name: 'Renamed' }),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
		});

		expect(result.workflows.map((w) => w.localId)).toEqual([active.id, first.id]);
		const saved = await repo.findOneByOrFail({ id: active.id });
		expect(saved.activeVersionId).toBe(active.activeVersionId);
		expect(saved.versionId).not.toBe(active.versionId);
		expect(await history.count()).toBe(count + 1);
		const renamed = {
			...target,
			id: first.id,
			name: 'Renamed',
			description: null,
			versionId: draft.versionId,
		};
		expect(await repo.findOneByOrFail({ id: first.id })).toMatchObject(renamed);
		const saves = events.mock.calls.filter(([name]) => name === 'workflow-saved');
		expect(saves).toHaveLength(2);
		expect(saves[0][1]).toMatchObject({
			workflow: { id: active.id, activeVersion: { versionId: active.activeVersionId } },
		});
		expect(saves[1][1]).toMatchObject({ workflow: renamed });
	});

	it.each(['workflow.create', 'workflow.afterCreate'] as const)(
		'keeps prior writes visible to the %s hook',
		async (hookName) => {
			const user = await createOwner();
			const hooks = Container.get(ExternalHooks);
			const counts: number[] = [];
			vi.spyOn(hooks, 'hasHook').mockImplementation((name) => name === hookName);
			vi.spyOn(hooks, 'run').mockImplementation(async (name) => {
				if (name === hookName) counts.push(await Container.get(WorkflowRepository).count());
			});
			const packageBuffer = await buildImportPackageBuffer([
				serializedWorkflow({ id: 'first', name: 'First' }),
				serializedWorkflow({ id: 'second', name: 'Second' }),
			]);

			await importPackage({ user, packageBuffer });

			expect(counts).toEqual(hookName === 'workflow.create' ? [0, 1] : [1, 2]);
		},
	);

	it('writes no workflows or creation events from a batch if a later save is refused', async () => {
		const user = await createOwner();
		const packageBuffer = await buildImportPackageBuffer([
			serializedWorkflow({ id: 'first', name: 'First' }),
			serializedWorkflow({ id: 'second', name: 'Second' }),
		]);
		const policy = Container.get(PolicyEnforcementService);
		const check = policy.enforceWorkflowSave.bind(policy);
		vi.spyOn(policy, 'enforceWorkflowSave')
			.mockImplementationOnce(check)
			.mockRejectedValueOnce(new ForbiddenError('Save refused'));
		const events = vi.spyOn(Container.get(EventService), 'emit');

		await expect(importPackage({ user, packageBuffer })).rejects.toThrow('Save refused');
		expect(await Container.get(WorkflowRepository).count()).toBe(0);
		expect(await Container.get(WorkflowHistoryRepository).count()).toBe(0);
		expect(events).not.toHaveBeenCalledWith('workflow-created', expect.anything());
	});

	it('rejects the package before any workflow is persisted when prepare-phase validation fails', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);

		const tarBuffer = await buildImportPackageBuffer([
			serializedWorkflow({ id: 'wf-source-1', name: 'Good Workflow' }),
			brokenWorkflow('wf-source-2', 'Broken Workflow'),
			serializedWorkflow({ id: 'wf-source-3', name: 'Never Reached' }),
		]);

		const workflowRepo = Container.get(WorkflowRepository);
		const sharedRepo = Container.get(SharedWorkflowRepository);

		const workflowsBefore = await workflowRepo.count();
		const sharedBefore = await sharedRepo.count({ where: { projectId: personalProject.id } });

		await expect(
			importPackage({
				user: owner,
				packageBuffer: tarBuffer,
			}),
		).rejects.toThrow();

		const workflowsAfter = await workflowRepo.count();
		const sharedAfter = await sharedRepo.count({ where: { projectId: personalProject.id } });

		expect(workflowsAfter).toBe(workflowsBefore);
		expect(sharedAfter).toBe(sharedBefore);
	});

	it('persists every workflow and its first version when the whole package is valid', async ({
		onTestFinished,
	}) => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);

		const tarBuffer = await buildImportPackageBuffer([
			serializedWorkflow({
				id: 'wf-source-1',
				name: 'First',
				settings: { engineType: 'v1', timezone: 'Europe/Berlin' },
			}),
			serializedWorkflow({
				id: 'wf-source-2',
				name: 'Second',
				settings: { engineType: 'v2', timezone: 'Europe/Paris' },
			}),
		]);

		// Check the insert events from the database driver with the production subscriber.
		const db = Container.get(DataSource);
		const guard = new subscribers.WorkflowEntitySubscriber(true);
		db.subscribers.push(guard);
		onTestFinished(() => {
			db.subscribers.splice(db.subscribers.indexOf(guard), 1);
		});

		const result = await importPackage({
			user: owner,
			packageBuffer: tarBuffer,
		});

		expect(result.workflows).toHaveLength(2);
		expect(result.bindings.credentials).toEqual({});

		const workflowRepo = Container.get(WorkflowRepository);
		const sharedRepo = Container.get(SharedWorkflowRepository);

		expect(await workflowRepo.count()).toBe(2);
		expect(await sharedRepo.count({ where: { projectId: personalProject.id } })).toBe(2);

		const allWorkflows = await workflowRepo.find({ order: { name: 'ASC' } });
		expect(allWorkflows.map((w) => w.sourceWorkflowId)).toEqual(['wf-source-1', 'wf-source-2']);
		const versions = await Container.get(WorkflowHistoryRepository).find();
		expect(versions).toHaveLength(2);
		for (const { id, versionId, name, nodes, connections, nodeGroups } of allWorkflows) {
			const version = versions.find((candidate) => candidate.workflowId === id);
			expect(version).toMatchObject({
				versionId,
				nodes,
				connections,
				nodeGroups,
				autosaved: false,
				isDisposable: false,
			});
			expect(version?.settings).toEqual({ engineType: name === 'First' ? 'v1' : 'v2' });
		}
	});

	it('rejects a manifest with the obsolete exportedAt field', async () => {
		const owner = await createOwner();

		const tarBuffer = await buildImportPackageBuffer(
			[serializedWorkflow({ id: 'wf-older', name: 'Older' })],
			{ manifestExtras: { exportedAt: '2026-05-18T12:00:00.000Z' } as Partial<PackageManifest> },
		);

		await expect(importPackage({ user: owner, packageBuffer: tarBuffer })).rejects.toThrow(
			'Package manifest failed validation',
		);
		expect(await Container.get(WorkflowRepository).count()).toBe(0);
	});
});

describe('Package import routing matrix', () => {
	async function singleWorkflowPackage(): Promise<Buffer> {
		return await buildImportPackageBuffer([
			serializedWorkflow({ id: 'wf-routed', name: 'Routed Workflow' }),
		]);
	}

	it("lands in the importer's personal project root when no projectId is given", async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);

		const result = await importPackage({
			user: owner,
			packageBuffer: await singleWorkflowPackage(),
		});

		const shared = await Container.get(SharedWorkflowRepository).findOneOrFail({
			where: { projectId: personalProject.id },
		});
		expect(shared.role).toBe('workflow:owner');

		const workflow = await Container.get(WorkflowRepository).findOneOrFail({
			where: { name: 'Routed Workflow' },
			relations: ['parentFolder'],
		});
		expect(workflow.parentFolder).toBeNull();

		// The response carries the source→target workflow id binding.
		expect(result.bindings.workflows).toEqual({ 'wf-routed': workflow.id });
	});

	it('lands in the requested folder of the personal project when only folderId is given', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const folder = await createFolder(personalProject, { name: 'Imports' });

		const result = await importPackage({
			user: owner,
			folderId: folder.id,
			packageBuffer: await singleWorkflowPackage(),
		});

		expect(result.workflows[0]).toMatchObject({
			status: 'created',
			parentFolderId: folder.id,
		});

		const workflow = await Container.get(WorkflowRepository).findOneOrFail({
			where: { name: 'Routed Workflow' },
			relations: ['parentFolder'],
		});
		expect(workflow.parentFolder?.id).toBe(folder.id);
	});

	it('blocks folder import when a matching workflow already exists elsewhere in the project', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const folder = await createFolder(personalProject, { name: 'Target Folder' });

		const firstImport = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'wf-root', name: 'Root Workflow' }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
		});
		expect(firstImport.workflows[0].parentFolderId).toBeNull();

		const workflowRepo = Container.get(WorkflowRepository);
		const countBefore = await workflowRepo.count();

		await expect(
			importPackage({
				user: owner,
				folderId: folder.id,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({ id: 'wf-root', name: 'Folder Workflow' }),
				]),
				conflictPolicy: ImportConflictPolicy.NewVersion,
				idPolicy: WorkflowIdPolicy.Source,
			}),
		).rejects.toMatchObject({
			message: expect.stringContaining('Import blocked'),
			meta: {
				issues: [
					{
						type: 'workflow-folder-conflict',
						sourceWorkflowId: 'wf-root',
						existingWorkflowId: 'wf-root',
						existingParentFolderId: null,
						targetFolderId: folder.id,
						name: 'Root Workflow',
					},
				],
			},
		});

		expect(await workflowRepo.count()).toBe(countBefore);
		const stored = await workflowRepo.findOneOrFail({
			where: { id: 'wf-root' },
			relations: ['parentFolder'],
		});
		expect(stored.name).toBe('Root Workflow');
		expect(stored.parentFolder).toBeNull();
	});

	it('lands in the team project root when projectId is given and the user has scope', async () => {
		const owner = await createOwner();
		const teamProject = await createTeamProject('Team Project', owner);

		await importPackage({
			user: owner,
			projectId: teamProject.id,
			packageBuffer: await singleWorkflowPackage(),
		});

		const shared = await Container.get(SharedWorkflowRepository).findOneOrFail({
			where: { projectId: teamProject.id },
		});
		expect(shared.role).toBe('workflow:owner');

		const workflow = await Container.get(WorkflowRepository).findOneOrFail({
			where: { name: 'Routed Workflow' },
			relations: ['parentFolder'],
		});
		expect(workflow.parentFolder).toBeNull();
	});

	it('lands in the requested folder of the team project when both projectId and folderId are given', async () => {
		const owner = await createOwner();
		const teamProject = await createTeamProject('Team Project', owner);
		const folder = await createFolder(teamProject, { name: 'Team Imports' });

		await importPackage({
			user: owner,
			projectId: teamProject.id,
			folderId: folder.id,
			packageBuffer: await singleWorkflowPackage(),
		});

		const workflow = await Container.get(WorkflowRepository).findOneOrFail({
			where: { name: 'Routed Workflow' },
			relations: ['parentFolder'],
		});
		expect(workflow.parentFolder?.id).toBe(folder.id);
	});
});

describe('Package import idPolicy: source', () => {
	it('creates with the source id and records it as sourceWorkflowId when the id is free', async () => {
		const owner = await createOwner();

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'BRIE', name: 'Brie workflow' }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
		});

		expect(result.workflows[0]).toMatchObject({ localId: 'BRIE', sourceWorkflowId: 'BRIE' });
		const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: 'BRIE' });
		expect(stored.sourceWorkflowId).toBe('BRIE');
	});

	it('updates the existing workflow in place on re-import, without duplicating', async () => {
		const owner = await createOwner();

		await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton v1' }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
		});

		const reimport = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton v2' }),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
			idPolicy: WorkflowIdPolicy.Source,
		});

		expect(reimport.workflows[0]).toMatchObject({ localId: 'STILTON', status: 'updated' });
		const workflowRepo = Container.get(WorkflowRepository);
		expect(await workflowRepo.count()).toBe(1);
		expect((await workflowRepo.findOneByOrFail({ id: 'STILTON' })).name).toBe('Stilton v2');
	});

	it('keeps the matched workflow id when it differs from the source id', async () => {
		const owner = await createOwner();
		const project = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const existing = await seedExistingWorkflow(project, 'Stilton v1', 'STILTON');
		const reimport = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton v2' }),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
			idPolicy: WorkflowIdPolicy.Source,
		});

		expect(reimport.workflows[0]).toMatchObject({
			localId: existing.id,
			sourceWorkflowId: 'STILTON',
			status: 'updated',
		});
		expect(await Container.get(WorkflowRepository).findOneBy({ id: 'STILTON' })).toBeNull();
	});

	it('rejects an invalid source id on an update, and leaves the matched workflow unchanged', async () => {
		const owner = await createOwner();
		const project = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const existing = await seedExistingWorkflow(project, 'Stilton v1', 'a.b');

		await expect(
			importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({ id: 'a.b', name: 'Stilton v2' }),
				]),
				conflictPolicy: ImportConflictPolicy.NewVersion,
				idPolicy: WorkflowIdPolicy.Source,
			}),
		).rejects.toThrow('Invalid workflow ids in package: a.b');

		const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: existing.id });
		expect(stored.name).toBe('Stilton v1');
	});

	it('updates in place when re-imported into the same folder', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const folder = await createFolder(personalProject, { name: 'Imports' });

		await importPackage({
			user: owner,
			folderId: folder.id,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton v1' }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
		});

		const reimport = await importPackage({
			user: owner,
			folderId: folder.id,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton v2' }),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
			idPolicy: WorkflowIdPolicy.Source,
		});

		expect(reimport.workflows[0]).toMatchObject({
			localId: 'STILTON',
			status: 'updated',
			parentFolderId: folder.id,
		});

		const stored = await Container.get(WorkflowRepository).findOneOrFail({
			where: { id: 'STILTON' },
			relations: ['parentFolder'],
		});
		expect(stored.name).toBe('Stilton v2');
		expect(stored.parentFolder?.id).toBe(folder.id);
	});

	it('blocks the import when the source id already exists in a different project', async () => {
		const owner = await createOwner();
		const projectP1 = await createTeamProject('P1', owner);
		const projectP2 = await createTeamProject('P2', owner);

		// STILTON already lives in P1.
		await importPackage({
			user: owner,
			projectId: projectP1.id,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton' }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
		});

		const workflowRepo = Container.get(WorkflowRepository);
		const countBefore = await workflowRepo.count();

		// Importing the same id into P2 must fail with an id-conflict issue naming P1.
		await expect(
			importPackage({
				user: owner,
				projectId: projectP2.id,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({ id: 'STILTON', name: 'Stilton clone' }),
				]),
				idPolicy: WorkflowIdPolicy.Source,
			}),
		).rejects.toMatchObject({
			message: expect.stringContaining('Import blocked'),
			meta: {
				issues: [
					{
						type: 'workflow-id-conflict',
						sourceWorkflowId: 'STILTON',
						existingWorkflowId: 'STILTON',
						existingProjectId: projectP1.id,
						isArchived: false,
						name: 'Stilton',
					},
				],
			},
		});

		// Nothing written, and P1's workflow is untouched (still owned by P1).
		expect(await workflowRepo.count()).toBe(countBefore);
		const p1Share = await Container.get(SharedWorkflowRepository).findOneByOrFail({
			workflowId: 'STILTON',
		});
		expect(p1Share.projectId).toBe(projectP1.id);
	});

	it('unarchives and updates a previously imported workflow that was archived on the target', async () => {
		const owner = await createOwner();

		await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton' }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
		});

		// An archived target still matches, so the re-import updates it in place
		// and brings it back to the package's (active) state.
		await Container.get(WorkflowRepository).update({ id: 'STILTON' }, { isArchived: true });

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton v2' }),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
			idPolicy: WorkflowIdPolicy.Source,
		});

		expect(result.workflows).toEqual([
			expect.objectContaining({
				sourceWorkflowId: 'STILTON',
				localId: 'STILTON',
				status: 'updated',
				isArchived: false,
			}),
		]);
		const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: 'STILTON' });
		expect(stored.name).toBe('Stilton v2');
		expect(stored.isArchived).toBe(false);
	});

	it('archives an active workflow after it updates the content', async () => {
		const owner = await createOwner();

		await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton' }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
		});

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton v2', isArchived: true }),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
			idPolicy: WorkflowIdPolicy.Source,
		});

		expect(result.workflows[0]).toMatchObject({
			localId: 'STILTON',
			status: 'updated',
			isArchived: true,
		});
		const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: 'STILTON' });
		expect(stored.name).toBe('Stilton v2');
		expect(stored.isArchived).toBe(true);
	});

	it('updates content when both workflows are archived', async () => {
		const owner = await createOwner();

		await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton' }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
		});
		await Container.get(WorkflowRepository).update({ id: 'STILTON' }, { isArchived: true });

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton v2', isArchived: true }),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
			idPolicy: WorkflowIdPolicy.Source,
		});

		expect(result.workflows[0]).toMatchObject({
			localId: 'STILTON',
			status: 'updated',
			isArchived: true,
		});
		const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: 'STILTON' });
		expect(stored.name).toBe('Stilton v2');
		expect(stored.isArchived).toBe(true);
	});

	it('blocks the whole package when one source id collides, writing nothing', async () => {
		const owner = await createOwner();
		const projectP1 = await createTeamProject('P1', owner);
		const projectP2 = await createTeamProject('P2', owner);

		// CHEDDAR already lives in P1.
		await importPackage({
			user: owner,
			projectId: projectP1.id,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'CHEDDAR', name: 'Cheddar' }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
		});

		const workflowRepo = Container.get(WorkflowRepository);
		const countBefore = await workflowRepo.count();

		// A package mixing a free id (GOUDA) with the colliding one must abort wholesale.
		await expect(
			importPackage({
				user: owner,
				projectId: projectP2.id,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({ id: 'GOUDA', name: 'Gouda' }),
					serializedWorkflow({ id: 'CHEDDAR', name: 'Cheddar clone' }),
				]),
				idPolicy: WorkflowIdPolicy.Source,
			}),
		).rejects.toThrow('Import blocked');

		// All-or-nothing: the free workflow was not written either.
		expect(await workflowRepo.count()).toBe(countBefore);
		expect(await workflowRepo.findOneBy({ id: 'GOUDA' })).toBeNull();
	});

	it('reports a single workflow-conflict (no id-conflict) when source + fail matches in the same project', async () => {
		const owner = await createOwner();

		// STILTON imported into the project under source policy → id STILTON exists here.
		await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton' }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
		});

		// Re-importing the same id under `fail` blocks as a conflict — and must NOT
		// also raise an id-conflict for the same workflow (the blocked create is
		// excluded from the global id check).
		await expect(
			importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({ id: 'STILTON', name: 'Stilton again' }),
				]),
				conflictPolicy: ImportConflictPolicy.Fail,
				idPolicy: WorkflowIdPolicy.Source,
			}),
		).rejects.toMatchObject({
			meta: {
				issues: [
					{
						type: 'workflow-conflict',
						sourceWorkflowId: 'STILTON',
						existingWorkflowId: 'STILTON',
					},
				],
			},
		});
	});
});

describe('Package import workflow conflict policy', () => {
	it.each<ImportConflictPolicy>([ImportConflictPolicy.NewVersion, ImportConflictPolicy.Skip])(
		'%s handles matched and fresh workflows in one package',
		async (conflictPolicy) => {
			const owner = await createOwner();
			const personalProject = await Container.get(
				ProjectRepository,
			).getPersonalProjectForUserOrFail(owner.id);
			const folder = await createFolder(personalProject, { name: 'Existing folder' });
			const existing = await seedExistingWorkflow(
				personalProject,
				'Existing workflow',
				'wf-existing',
				folder,
			);

			const baseNodes = serializedWorkflow({
				id: 'wf-existing',
				name: 'Imported replacement',
			}).nodes;

			const result = await importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({
						id: 'wf-existing',
						name: 'Imported replacement',
						nodes: [
							...baseNodes,
							{
								id: 'set-node',
								name: 'Set Data',
								type: 'n8n-nodes-base.set',
								typeVersion: 3,
								position: [200, 0],
								parameters: {},
							},
						],
					}),
					serializedWorkflow({ id: 'wf-fresh', name: 'Fresh workflow' }),
				]),
				conflictPolicy,
			});

			const matchedSummary = result.workflows.find(
				({ sourceWorkflowId }) => sourceWorkflowId === 'wf-existing',
			);
			const freshSummary = result.workflows.find(
				({ sourceWorkflowId }) => sourceWorkflowId === 'wf-fresh',
			);

			expect(matchedSummary).toMatchObject({
				localId: existing.id,
				status: conflictPolicy === ImportConflictPolicy.NewVersion ? 'updated' : 'skipped',
				parentFolderId: folder.id,
			});
			expect(freshSummary).toMatchObject({
				status: 'created',
				name: 'Fresh workflow',
				parentFolderId: null,
			});

			const workflows = await Container.get(WorkflowRepository).find();
			expect(workflows).toHaveLength(2);

			const storedExisting = await Container.get(WorkflowRepository).findOneOrFail({
				where: { id: existing.id },
				relations: ['parentFolder'],
			});
			expect(storedExisting.name).toBe(
				conflictPolicy === ImportConflictPolicy.NewVersion
					? 'Imported replacement'
					: 'Existing workflow',
			);
			// The update path must leave the workflow in its original folder; the
			// handler only patches the response object's `parentFolder`, so assert
			// the persisted row directly rather than trusting that field.
			expect(storedExisting.parentFolder?.id).toBe(folder.id);
		},
	);

	it('new-version reactivates an active workflow and advances its active version', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);

		const active = await createActiveWorkflow({ name: 'Active workflow' }, personalProject);
		await Container.get(WorkflowRepository).update(active.id, { sourceWorkflowId: 'wf-active' });
		const originalActiveVersionId = active.activeVersionId;
		expect(originalActiveVersionId).not.toBeNull();

		const historyRepo = Container.get(WorkflowHistoryRepository);
		const historyBefore = await historyRepo.count({ where: { workflowId: active.id } });

		const result = await importPackage({
			user: owner,
			// Different nodes than the seeded workflow → saves a new version → republishes.
			// Uses a real trigger node so the reactivation validation passes.
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({
					id: 'wf-active',
					name: 'Active updated',
					// Published in the package and in the target project so preserve-published-state should publish the new version.
					publishedVersionId: WIRE_VERSION_ID,
					nodes: [
						{
							id: 'schedule-trigger',
							name: 'Schedule Trigger',
							type: 'n8n-nodes-base.scheduleTrigger',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
						},
					],
				}),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
		});

		const summary = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-active',
		);
		expect(summary).toMatchObject({
			localId: active.id,
			status: 'updated',
		});
		// A non-null activeVersionId is how the response signals the workflow is published.
		expect(summary?.activeVersionId).toEqual(expect.any(String));
		expect(summary?.activeVersionId).not.toBe(originalActiveVersionId);

		const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: active.id });
		expect(stored.active).toBe(true);
		expect(stored.activeVersionId).toBe(summary?.activeVersionId);
		expect(stored.activeVersionId).not.toBe(originalActiveVersionId);

		// A new history version was written for the imported content.
		const historyAfter = await historyRepo.count({ where: { workflowId: active.id } });
		expect(historyAfter).toBe(historyBefore + 1);

		// Reactivation went through the active workflow manager.
		expect(activeWorkflowManager.add).toHaveBeenCalled();
	});

	it('fails before writing any workflows when conflicts exist under fail policy', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const existing = await seedExistingWorkflow(
			personalProject,
			'Existing workflow',
			'wf-existing',
		);
		const workflowRepo = Container.get(WorkflowRepository);
		const workflowsBefore = await workflowRepo.count();

		await expect(
			importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({ id: 'wf-existing', name: 'Conflicting workflow' }),
					serializedWorkflow({ id: 'wf-fresh', name: 'Fresh workflow' }),
				]),
				conflictPolicy: ImportConflictPolicy.Fail,
			}),
		).rejects.toMatchObject({
			message: expect.stringContaining('Import blocked'),
			meta: {
				issues: [
					{
						type: 'workflow-conflict',
						sourceWorkflowId: 'wf-existing',
						existingWorkflowId: existing.id,
						name: 'Existing workflow',
					},
				],
			},
		});

		expect(await workflowRepo.count()).toBe(workflowsBefore);
	});

	it('blocks when duplicate active source workflow matches exist', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const first = await seedExistingWorkflow(personalProject, 'First match', 'wf-ambiguous');
		const second = await seedExistingWorkflow(personalProject, 'Second match', 'wf-ambiguous');

		await expect(
			importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({ id: 'wf-ambiguous', name: 'Incoming' }),
				]),
				conflictPolicy: ImportConflictPolicy.Skip,
			}),
		).rejects.toMatchObject({
			message: expect.stringContaining('Import blocked'),
			meta: {
				issues: [
					{
						type: 'workflow-lineage-conflict',
						sourceWorkflowId: 'wf-ambiguous',
						projectId: personalProject.id,
						existingWorkflows: [
							{ id: first.id, name: 'First match', isArchived: false },
							{ id: second.id, name: 'Second match', isArchived: false },
						].sort((left, right) => left.id.localeCompare(right.id)),
					},
				],
			},
		});
	});

	it('prefers an active workflow over an archived duplicate source match', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const archived = await seedExistingWorkflow(personalProject, 'Archived match', 'wf-legacy');
		await Container.get(WorkflowRepository).update(archived.id, { isArchived: true });
		const active = await seedExistingWorkflow(personalProject, 'Active match', 'wf-legacy');

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'wf-legacy', name: 'Updated active match' }),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
		});

		expect(result.workflows[0]).toMatchObject({ localId: active.id, status: 'updated' });
		const workflowRepo = Container.get(WorkflowRepository);
		expect((await workflowRepo.findOneByOrFail({ id: active.id })).name).toBe(
			'Updated active match',
		);
		expect((await workflowRepo.findOneByOrFail({ id: archived.id })).name).toBe('Archived match');
	});

	it('matches a workflow authored on this instance when re-importing the package it exported', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);

		const original = await createWorkflow({ name: 'Authored here' }, personalProject);

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: original.id, name: 'Updated via re-import' }),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
		});

		expect(result.workflows).toEqual([
			expect.objectContaining({
				sourceWorkflowId: original.id,
				localId: original.id,
				status: 'updated',
			}),
		]);
		expect(result.bindings.workflows).toEqual({ [original.id]: original.id });

		// Updated in place — no duplicate created.
		const workflows = await Container.get(WorkflowRepository).find();
		expect(workflows).toHaveLength(1);
		expect(workflows[0].name).toBe('Updated via re-import');
	});
});

describe('Package import workflow description', () => {
	const importDescription = async (
		description: string | null | undefined,
		conflictPolicy: ImportConflictPolicy = ImportConflictPolicy.NewVersion,
	) => {
		const owner = await createOwner();
		await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'wf-desc', name: 'Described', description: 'Old description' }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
		});
		await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'wf-desc', name: 'Described', description }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
			conflictPolicy,
		});
		return await Container.get(WorkflowRepository).findOneByOrFail({ id: 'wf-desc' });
	};

	it('gives a created workflow the package description', async () => {
		const owner = await createOwner();

		await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'wf-new', name: 'New', description: 'From the source' }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
		});

		const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: 'wf-new' });
		expect(stored.description).toBe('From the source');
	});

	it('gives an updated workflow the package description', async () => {
		const stored = await importDescription('New description');

		expect(stored.description).toBe('New description');
	});

	it('clears the description of an updated workflow when the package has none', async () => {
		const stored = await importDescription(undefined);

		expect(stored.description).toBeNull();
	});

	it('keeps the description of a workflow that the import skips', async () => {
		const stored = await importDescription('New description', ImportConflictPolicy.Skip);

		expect(stored.description).toBe('Old description');
	});
});

describe('Package import rejection cases', () => {
	async function singleWorkflowPackage(): Promise<Buffer> {
		return await buildImportPackageBuffer([serializedWorkflow({ id: 'wf-x', name: 'X' })]);
	}

	it.each(['2', '3', '4', '99'])(
		'rejects unsupported format %s before content writes',
		async (packageFormatVersion) => {
			const owner = await createOwner();
			const workflowRepo = Container.get(WorkflowRepository);
			const projectRepo = Container.get(ProjectRepository);
			const projectsBefore = await projectRepo.count();
			const tarBuffer = await buildImportPackageBuffer(
				[serializedWorkflow({ id: 'unsupported-format', name: 'Support' })],
				{ manifestExtras: { packageFormatVersion } as Partial<PackageManifest> },
			);

			await expect(importPackage({ user: owner, packageBuffer: tarBuffer })).rejects.toThrow(
				`Package format ${packageFormatVersion} is not supported. Expected format 1.`,
			);
			expect(await workflowRepo.count()).toBe(0);
			expect(await projectRepo.count()).toBe(projectsBefore);
		},
	);

	it('rejects a workflow without its metadata file', async () => {
		const owner = await createOwner();

		await expect(
			importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer(
					[serializedWorkflow({ id: 'wf-x', name: 'X' })],
					{ workflowMetadata: 'omit' },
				),
			}),
		).rejects.toThrow(/metadata file is missing at workflows\/wf-0\/workflow-metadata\.json/);
	});

	it('rejects a workflow whose metadata file does not match the schema', async () => {
		const owner = await createOwner();

		await expect(
			importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer(
					[serializedWorkflow({ id: 'wf-x', name: 'X' })],
					{ workflowMetadata: { publishedVersionId: '' } },
				),
			}),
		).rejects.toThrow(/metadata file at workflows\/wf-0\/workflow-metadata\.json failed schema/);
	});

	it('rejects when the requested projectId does not exist', async () => {
		const owner = await createOwner();

		await expect(
			importPackage({
				user: owner,
				projectId: 'does-not-exist',
				packageBuffer: await singleWorkflowPackage(),
			}),
		).rejects.toThrow(/Project not found/i);
	});

	it('rejects when the user lacks workflow:import on the target project', async () => {
		const owner = await createOwner();
		const teamProject = await createTeamProject('Owner-Only Project', owner);
		const outsider = await createMember();

		await expect(
			importPackage({
				user: outsider,
				projectId: teamProject.id,
				packageBuffer: await singleWorkflowPackage(),
			}),
		).rejects.toThrow();
	});

	it('rejects when the requested folder is not in the target project', async () => {
		const owner = await createOwner();
		const teamProject = await createTeamProject('Team Project', owner);
		// Folder lives in a *different* project.
		const otherProject = await createTeamProject('Other Project', owner);
		const strayFolder = await createFolder(otherProject, { name: 'Wrong Place' });

		await expect(
			importPackage({
				user: owner,
				projectId: teamProject.id,
				folderId: strayFolder.id,
				packageBuffer: await singleWorkflowPackage(),
			}),
		).rejects.toThrow(/folder/i);
	});

	it('rejects packages with a mismatched packageFormatVersion', async () => {
		const owner = await createOwner();
		const writer = new TarPackageWriter();
		writer.writeFile(
			'manifest.json',
			JSON.stringify({
				packageFormatVersion: '99',
				sourceN8nVersion: '1.0.0',
				sourceId: 'integration-test-source',
				workflows: [{ id: 'wf-x', name: 'X', target: 'workflows/wf-x' }],
			}),
		);
		writer.writeDirectory('workflows/wf-x');
		writer.writeFile(
			'workflows/wf-x/workflow.json',
			JSON.stringify(serializedWorkflow({ id: 'wf-x', name: 'X' })),
		);

		await expect(
			importPackage({
				user: owner,
				packageBuffer: await streamToBuffer(writer.finalize()),
			}),
		).rejects.toThrow(BadRequestError);
	});

	it('rejects when the manifest references a workflow file that is not in the tar', async () => {
		const owner = await createOwner();
		const writer = new TarPackageWriter();
		writer.writeFile(
			'manifest.json',
			JSON.stringify({
				packageFormatVersion: FORMAT_VERSION,
				sourceN8nVersion: '1.0.0',
				sourceId: 'integration-test-source',
				workflows: [{ id: 'wf-missing', name: 'Missing', target: 'workflows/nowhere-to-be-found' }],
			}),
		);
		// Intentionally NOT writing workflows/nowhere-to-be-found/workflow.json

		await expect(
			importPackage({
				user: owner,
				packageBuffer: await streamToBuffer(writer.finalize()),
			}),
		).rejects.toThrow(/missing/i);
	});
});

describe('Package import event emission', () => {
	it("emits workflow-created per workflow with the request's public API client, plus one n8n-package-imported on success", async () => {
		const owner = await createOwner();
		const eventService = Container.get(EventService);
		const emitSpy = vi.spyOn(eventService, 'emit');

		try {
			await importPackage({
				user: owner,
				publicApi: 'editor_ui',
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({ id: 'wf-event-1', name: 'Event One' }),
					serializedWorkflow({ id: 'wf-event-2', name: 'Event Two' }),
				]),
			});

			const createdEvents = emitSpy.mock.calls.filter(([name]) => name === 'workflow-created');
			const importedEvents = emitSpy.mock.calls.filter(([name]) => name === 'n8n-package-imported');

			expect(createdEvents.map(([, payload]) => payload)).toEqual([
				expect.objectContaining({ source: 'import', publicApi: 'editor_ui' }),
				expect.objectContaining({ source: 'import', publicApi: 'editor_ui' }),
			]);
			expect(importedEvents).toHaveLength(1);

			const importedPayload = importedEvents[0][1] as RelayEventMap['n8n-package-imported'];
			expect(importedPayload.workflowIds).toHaveLength(2);
			expect(importedPayload.credentialIds).toEqual({
				matched: [],
				created: [],
				updated: [],
			});
			expect(importedPayload.folderId).toBeNull();
			expect(importedPayload.options.workflowConflictPolicy).toBe(ImportConflictPolicy.Fail);
			expect(importedPayload.options.workflowIdPolicy).toBe(WorkflowIdPolicy.Source);
			expect(importedPayload.options.agentIdPolicy).toBe(WorkflowIdPolicy.Source);
			expect(importedPayload.options.credentialMatchingMode).toBe('id-only');
			expect(importedPayload.options.credentialMissingMode).toBe('must-preexist');
			expect(importedPayload.options.workflowPublishingPolicy).toBe(
				WorkflowPublishingPolicy.PreservePublishedState,
			);
			expect(importedPayload.options.agentPublishingPolicy).toBe(
				WorkflowPublishingPolicy.PreservePublishedState,
			);
			expect(importedPayload.options.dataTableMatchingMode).toBe('by-id');
			expect(importedPayload.options.dataTableMissingMode).toBe('create');
			expect(importedPayload.options.dataTableSchemaConflictPolicy).toBe('keep-existing');
			expect(importedPayload.packageSourceId).toBe('integration-test-source');
			expect(importedPayload.packageVersion).toBe(FORMAT_VERSION);
			expect(importedPayload.counts).toEqual({
				agents: { created: 0, updated: 0, skipped: 0 },
				workflows: {
					created: 2,
					updated: 0,
					skipped: 0,
					archived: 0,
					deleted: 0,
				},
				folders: {
					removed: 0,
				},
				credentials: {
					matched: 0,
					created: 0,
					updated: 0,
					requirements: 0,
				},
				dataTables: {
					matched: 0,
					created: 0,
					updated: 0,
					requirements: 0,
				},
				variables: {
					matched: 0,
					missing: 0,
					created: 0,
					stubbed: 0,
					updated: 0,
					requirements: 0,
				},
				tags: {
					matched: 0,
					created: 0,
					renamed: 0,
					reconciled: 0,
					skipped: 0,
					requirements: 0,
				},
			});
		} finally {
			emitSpy.mockRestore();
		}
	});

	it('adds the login of the operation context to the import events', async () => {
		const owner = await createOwner();
		const emitSpy = vi.spyOn(Container.get(EventService), 'emit');
		const ctx: OperationContext = {
			security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
		};

		try {
			await importPackage({
				user: owner,
				ctx,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({ id: 'wf-login-1', name: 'Login One' }),
				]),
			});

			const loginIdOfEvent = (eventName: string) =>
				emitSpy.mock.calls
					.filter(([name]) => name === eventName)
					.map(([, payload]) => (payload as { loginId?: string }).loginId);
			expect(loginIdOfEvent('workflow-created')).toEqual(['login-1']);
			expect(loginIdOfEvent('n8n-package-imported')).toEqual(['login-1']);
		} finally {
			emitSpy.mockRestore();
		}
	});

	it('records matched and created credential ids on n8n-package-imported', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const firstCredential = await saveOwnedCredential(
			githubCredentialPayload({ name: 'First GitHub' }),
			{ project: personalProject },
		);
		const secondCredential = await saveOwnedCredential(
			githubCredentialPayload({ name: 'Second GitHub' }),
			{ project: personalProject },
		);
		const eventService = Container.get(EventService);
		const emitSpy = vi.spyOn(eventService, 'emit');

		try {
			await importPackage({
				user: owner,
				credentialMissingMode: 'create-stub',
				packageBuffer: await buildImportPackageBuffer(
					[
						serializedWorkflowWithCredential({
							id: 'wf-first-cred',
							name: 'First credential workflow',
							credentialId: firstCredential.id,
							credentialName: firstCredential.name,
						}),
						serializedWorkflowWithCredential({
							id: 'wf-second-cred',
							name: 'Second credential workflow',
							credentialId: secondCredential.id,
							credentialName: secondCredential.name,
						}),
						serializedWorkflowWithCredential({
							id: 'wf-stub-cred',
							name: 'Stub credential workflow',
							credentialId: 'missing-cred',
							credentialName: 'Missing GitHub',
						}),
					],
					{ sourceId: 'credential-audit-test' },
				),
			});

			const importedEvents = emitSpy.mock.calls.filter(([name]) => name === 'n8n-package-imported');
			expect(importedEvents).toHaveLength(1);

			const importedPayload = importedEvents[0][1] as RelayEventMap['n8n-package-imported'];
			expect(importedPayload.credentialIds.matched).toEqual(
				expect.arrayContaining([firstCredential.id, secondCredential.id]),
			);
			expect(importedPayload.credentialIds.matched).toHaveLength(2);
			expect(importedPayload.credentialIds.created).toHaveLength(1);
			expect(importedPayload.credentialIds.created[0]).toBe('missing-cred');
			expect(importedPayload.credentialIds.updated).toEqual([]);
			expect(importedPayload.counts).toEqual({
				agents: { created: 0, updated: 0, skipped: 0 },
				workflows: {
					created: 3,
					updated: 0,
					skipped: 0,
					archived: 0,
					deleted: 0,
				},
				folders: {
					removed: 0,
				},
				credentials: {
					matched: 2,
					created: 1,
					updated: 0,
					requirements: 3,
				},
				dataTables: {
					matched: 0,
					created: 0,
					updated: 0,
					requirements: 0,
				},
				variables: {
					matched: 0,
					missing: 0,
					created: 0,
					stubbed: 0,
					updated: 0,
					requirements: 0,
				},
				tags: {
					matched: 0,
					created: 0,
					renamed: 0,
					reconciled: 0,
					skipped: 0,
					requirements: 0,
				},
			});
		} finally {
			emitSpy.mockRestore();
		}
	});

	it('excludes skipped workflow ids from n8n-package-imported payload', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		await seedExistingWorkflow(personalProject, 'Existing workflow', 'wf-existing-skip');
		const eventService = Container.get(EventService);
		const emitSpy = vi.spyOn(eventService, 'emit');

		try {
			const result = await importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({ id: 'wf-existing-skip', name: 'Skipped duplicate' }),
					serializedWorkflow({ id: 'wf-new-only', name: 'Fresh workflow' }),
				]),
				conflictPolicy: ImportConflictPolicy.Skip,
			});

			const importedEvents = emitSpy.mock.calls.filter(([name]) => name === 'n8n-package-imported');
			expect(importedEvents).toHaveLength(1);

			const { workflowIds, counts } = importedEvents[0][1] as RelayEventMap['n8n-package-imported'];
			const createdWorkflow = result.workflows.find(({ status }) => status === 'created');
			expect(workflowIds).toEqual([createdWorkflow!.localId]);
			expect(result.workflows.find(({ status }) => status === 'skipped')?.sourceWorkflowId).toBe(
				'wf-existing-skip',
			);
			expect(counts).toEqual({
				agents: { created: 0, updated: 0, skipped: 0 },
				workflows: {
					created: 1,
					updated: 0,
					skipped: 1,
					archived: 0,
					deleted: 0,
				},
				folders: {
					removed: 0,
				},
				credentials: {
					matched: 0,
					created: 0,
					updated: 0,
					requirements: 0,
				},
				dataTables: {
					matched: 0,
					created: 0,
					updated: 0,
					requirements: 0,
				},
				variables: {
					matched: 0,
					missing: 0,
					created: 0,
					stubbed: 0,
					updated: 0,
					requirements: 0,
				},
				tags: {
					matched: 0,
					created: 0,
					renamed: 0,
					reconciled: 0,
					skipped: 0,
					requirements: 0,
				},
			});
		} finally {
			emitSpy.mockRestore();
		}
	});

	it('reports updated workflows in the counts on a new-version re-import', async () => {
		const owner = await createOwner();
		// Seed the workflow first (un-spied) so the spy only captures the re-import's event.
		await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'wf-update', name: 'Update me v1' }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
		});

		const eventService = Container.get(EventService);
		const emitSpy = vi.spyOn(eventService, 'emit');

		try {
			await importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({ id: 'wf-update', name: 'Update me v2' }),
				]),
				conflictPolicy: ImportConflictPolicy.NewVersion,
				idPolicy: WorkflowIdPolicy.Source,
			});

			const importedEvents = emitSpy.mock.calls.filter(([name]) => name === 'n8n-package-imported');
			expect(importedEvents).toHaveLength(1);

			const { counts } = importedEvents[0][1] as RelayEventMap['n8n-package-imported'];
			expect(counts).toEqual({
				agents: { created: 0, updated: 0, skipped: 0 },
				workflows: {
					created: 0,
					updated: 1,
					skipped: 0,
					archived: 0,
					deleted: 0,
				},
				folders: {
					removed: 0,
				},
				credentials: {
					matched: 0,
					created: 0,
					updated: 0,
					requirements: 0,
				},
				dataTables: {
					matched: 0,
					created: 0,
					updated: 0,
					requirements: 0,
				},
				variables: {
					matched: 0,
					missing: 0,
					created: 0,
					stubbed: 0,
					updated: 0,
					requirements: 0,
				},
				tags: {
					matched: 0,
					created: 0,
					renamed: 0,
					reconciled: 0,
					skipped: 0,
					requirements: 0,
				},
			});
		} finally {
			emitSpy.mockRestore();
		}
	});

	it('emits no events when the prepare-phase validation rejects the package', async () => {
		const owner = await createOwner();
		const eventService = Container.get(EventService);
		const emitSpy = vi.spyOn(eventService, 'emit');

		try {
			await expect(
				importPackage({
					user: owner,
					packageBuffer: await buildImportPackageBuffer([
						serializedWorkflow({ id: 'wf-good', name: 'Good' }),
						brokenWorkflow('wf-broken', 'Broken'),
					]),
				}),
			).rejects.toThrow();

			const created = emitSpy.mock.calls.filter(([name]) => name === 'workflow-created');
			const imported = emitSpy.mock.calls.filter(([name]) => name === 'n8n-package-imported');

			expect(created).toHaveLength(0);
			expect(imported).toHaveLength(0);
		} finally {
			emitSpy.mockRestore();
		}
	});

	it('emits no n8n-package-imported event when a blocking conflict aborts the import', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		await seedExistingWorkflow(personalProject, 'Existing workflow', 'wf-blocking');
		const eventService = Container.get(EventService);
		const emitSpy = vi.spyOn(eventService, 'emit');

		try {
			await expect(
				importPackage({
					user: owner,
					packageBuffer: await buildImportPackageBuffer([
						serializedWorkflow({ id: 'wf-blocking', name: 'Conflicting workflow' }),
					]),
					conflictPolicy: ImportConflictPolicy.Fail,
				}),
			).rejects.toThrow('Import blocked');

			const imported = emitSpy.mock.calls.filter(([name]) => name === 'n8n-package-imported');
			expect(imported).toHaveLength(0);
		} finally {
			emitSpy.mockRestore();
		}
	});
});

describe('Package import credential resolution', () => {
	const sourceId = 'credential-resolution-test';

	it('imports when credentials are accessible to the importer', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);

		const ownedCredential = await saveOwnedCredential(
			githubCredentialPayload({ name: 'GitHub Auth' }),
			{
				project: personalProject,
			},
		);
		const globalCredential = await saveCredential(
			githubCredentialPayload({ name: 'Global GitHub', isGlobal: true }),
			{ user: owner, role: 'credential:owner' },
		);

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflowWithCredential({
						id: 'wf-with-owned-cred',
						name: 'With owned cred',
						credentialId: ownedCredential.id,
						credentialName: ownedCredential.name,
					}),
					serializedWorkflowWithCredential({
						id: 'wf-with-global-cred',
						name: 'With global cred',
						credentialId: globalCredential.id,
						credentialName: globalCredential.name,
					}),
				],
				{ sourceId },
			),
		});

		expect(result.bindings.credentials).toEqual({
			[ownedCredential.id]: ownedCredential.id,
			[globalCredential.id]: globalCredential.id,
		});
		expect(await Container.get(WorkflowRepository).count()).toBe(2);
	});

	it('should succeed when importing workflows with explicit credential bindings', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const targetCredential = await saveOwnedCredential(
			githubCredentialPayload({ name: 'Target GitHub' }),
			{
				project: personalProject,
			},
		);

		const result = await importPackage({
			user: owner,
			bindings: { credentials: new Map([['source-credential', targetCredential.id]]) },
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflowWithCredential({
						id: 'wf-bound-cred',
						name: 'With bound cred',
						credentialId: 'source-credential',
						credentialName: 'Source GitHub',
					}),
				],
				{ sourceId },
			),
		});

		expect(result.bindings.credentials).toEqual({
			'source-credential': targetCredential.id,
		});

		const workflow = await Container.get(WorkflowRepository).findOneOrFail({
			where: { name: 'With bound cred' },
		});
		expect(workflow.nodes[0].credentials?.[PACKAGE_GITHUB_CREDENTIAL_TYPE]?.id).toBe(
			targetCredential.id,
		);
	});

	it('blocks an explicit credential binding whose target type differs from the requirement', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		// The bound target is a real, accessible credential — but a different type
		// than the workflow node's githubApi slot requires.
		const mismatchedCredential = await saveOwnedCredential(
			randomCredentialPayload({ type: 'slackApi' }),
			{ project: personalProject },
		);

		await expect(
			importPackage({
				user: owner,
				bindings: { credentials: new Map([['source-credential', mismatchedCredential.id]]) },
				packageBuffer: await buildImportPackageBuffer(
					[
						serializedWorkflowWithCredential({
							id: 'wf-wrong-type-binding',
							name: 'Wrong type binding',
							credentialId: 'source-credential',
							credentialName: 'Source GitHub',
						}),
					],
					{ sourceId },
				),
			}),
		).rejects.toMatchObject({
			meta: {
				issues: expect.arrayContaining([
					expect.objectContaining({
						type: 'credential-unresolved',
						kind: 'type_mismatch',
						sourceId: 'source-credential',
						targetId: mismatchedCredential.id,
						expectedType: PACKAGE_GITHUB_CREDENTIAL_TYPE,
						actualType: 'slackApi',
					}),
				]),
			},
		});

		// The import is gated before anything is written.
		expect(await Container.get(WorkflowRepository).count()).toBe(0);
	});

	it('reports mixed unknown_type and not_found failures in one response', async () => {
		const owner = await createOwner();

		await expect(
			importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer(
					[
						serializedWorkflowWithCredential({
							id: 'wf-unknown-type',
							name: 'Unknown Type',
							credentialId: 'cred-unknown',
							credentialName: 'Bad Type',
							credentialType: 'totallyUnknownCredentialType',
						}),
						serializedWorkflowWithCredential({
							id: 'wf-missing',
							name: 'Missing',
							credentialId: 'missing-a',
							credentialName: 'A',
						}),
					],
					{ sourceId },
				),
			}),
		).rejects.toMatchObject({
			meta: {
				issues: expect.arrayContaining([
					expect.objectContaining({
						type: 'credential-unresolved',
						kind: 'unknown_type',
						sourceId: 'cred-unknown',
					}),
					expect.objectContaining({
						type: 'credential-unresolved',
						kind: 'not_found',
						sourceId: 'missing-a',
					}),
				]),
			},
		});

		expect(await Container.get(WorkflowRepository).count()).toBe(0);
	});
});

describe('ImportPipeline credential matching modes', () => {
	const sourceId = 'credential-matching-mode-test';
	const SOURCE_CRED_ID = 'src-cred';
	const MATCHING_NAME = 'QA GitHub';

	async function setUpdatedAt(credentialId: string, iso: string) {
		await Container.get(CredentialsRepository).update(credentialId, { updatedAt: new Date(iso) });
	}

	async function importWithMode(params: {
		user: Awaited<ReturnType<typeof createOwner>>;
		projectId?: string;
		credentialMatchingMode: ImportPackageRequest['credentialMatchingMode'];
		credentialMissingMode?: ImportPackageRequest['credentialMissingMode'];
		bindings?: ImportPackageRequest['bindings'];
		workflowId: string;
		credentialName?: string;
	}) {
		return await importPackage({
			user: params.user,
			projectId: params.projectId,
			credentialMatchingMode: params.credentialMatchingMode,
			credentialMissingMode: params.credentialMissingMode ?? 'must-preexist',
			bindings: params.bindings,
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflowWithCredential({
						id: params.workflowId,
						name: params.workflowId,
						credentialId: SOURCE_CRED_ID,
						credentialName: params.credentialName ?? 'Source GitHub',
					}),
				],
				{ sourceId },
			),
		});
	}

	const expectNotFound = async (promise: Promise<unknown>) =>
		await expect(promise).rejects.toMatchObject({
			meta: {
				issues: expect.arrayContaining([
					expect.objectContaining({
						type: 'credential-unresolved',
						kind: 'not_found',
						sourceId: SOURCE_CRED_ID,
					}),
				]),
			},
		});

	describe('name-and-type', () => {
		it('binds to a credential with the exact same name and type owned by the target project', async () => {
			const owner = await createOwner();
			const teamProject = await createTeamProject('Team Project', owner);
			const target = await saveOwnedCredential(githubCredentialPayload({ name: MATCHING_NAME }), {
				project: teamProject,
			});

			const result = await importWithMode({
				user: owner,
				projectId: teamProject.id,
				credentialMatchingMode: 'name-and-type',
				workflowId: 'wf-name-type-match',
				credentialName: MATCHING_NAME,
			});

			expect(result.bindings.credentials).toEqual({ [SOURCE_CRED_ID]: target.id });
			expect(result.credentials).toEqual({
				matched: [SOURCE_CRED_ID],
				stubbed: [],
				seeded: [],
				incomplete: [],
				updated: [],
			});
		});

		it('does not match when only the name is equal but the type differs', async () => {
			const owner = await createOwner();
			const teamProject = await createTeamProject('Team Project', owner);
			await saveOwnedCredential(
				{ ...randomCredentialPayload({ type: 'slackApi' }), name: MATCHING_NAME },
				{ project: teamProject },
			);

			await expectNotFound(
				importWithMode({
					user: owner,
					projectId: teamProject.id,
					credentialMatchingMode: 'name-and-type',
					workflowId: 'wf-name-only',
					credentialName: MATCHING_NAME,
				}),
			);
			expect(await Container.get(WorkflowRepository).count()).toBe(0);
		});

		it('does not match when only the type is equal but the name differs', async () => {
			const owner = await createOwner();
			const teamProject = await createTeamProject('Team Project', owner);
			await saveOwnedCredential(githubCredentialPayload({ name: 'Unrelated' }), {
				project: teamProject,
			});

			await expectNotFound(
				importWithMode({
					user: owner,
					projectId: teamProject.id,
					credentialMatchingMode: 'name-and-type',
					workflowId: 'wf-type-only',
					credentialName: MATCHING_NAME,
				}),
			);
			expect(await Container.get(WorkflowRepository).count()).toBe(0);
		});

		it('binds to the most recently updated candidate when several share the same name and type', async () => {
			const owner = await createOwner();
			const teamProject = await createTeamProject('Team Project', owner);
			const older = await saveOwnedCredential(githubCredentialPayload({ name: MATCHING_NAME }), {
				project: teamProject,
			});
			const newer = await saveOwnedCredential(githubCredentialPayload({ name: MATCHING_NAME }), {
				project: teamProject,
			});
			await setUpdatedAt(older.id, '2024-01-01T00:00:00.000Z');
			await setUpdatedAt(newer.id, '2024-06-01T00:00:00.000Z');

			const first = await importWithMode({
				user: owner,
				projectId: teamProject.id,
				credentialMatchingMode: 'name-and-type',
				workflowId: 'wf-tie-1',
				credentialName: MATCHING_NAME,
			});
			expect(first.bindings.credentials).toEqual({ [SOURCE_CRED_ID]: newer.id });

			// Bumping the older credential's updatedAt past the newer one flips the winner
			await setUpdatedAt(older.id, '2024-12-01T00:00:00.000Z');
			const second = await importWithMode({
				user: owner,
				projectId: teamProject.id,
				credentialMatchingMode: 'name-and-type',
				workflowId: 'wf-tie-2',
				credentialName: MATCHING_NAME,
			});
			expect(second.bindings.credentials).toEqual({ [SOURCE_CRED_ID]: older.id });
		});
	});

	describe('type-only', () => {
		it('binds to any credential of the required type regardless of name', async () => {
			const owner = await createOwner();
			const teamProject = await createTeamProject('Team Project', owner);
			const target = await saveOwnedCredential(githubCredentialPayload({ name: 'Random Name' }), {
				project: teamProject,
			});

			const result = await importWithMode({
				user: owner,
				projectId: teamProject.id,
				credentialMatchingMode: 'type-only',
				workflowId: 'wf-type-match',
				credentialName: 'Totally Different Name',
			});

			expect(result.bindings.credentials).toEqual({ [SOURCE_CRED_ID]: target.id });
		});

		it('binds to the most recently updated candidate when several share the required type', async () => {
			const owner = await createOwner();
			const teamProject = await createTeamProject('Team Project', owner);
			const older = await saveOwnedCredential(githubCredentialPayload({ name: 'Cred Old' }), {
				project: teamProject,
			});
			const newer = await saveOwnedCredential(githubCredentialPayload({ name: 'Cred New' }), {
				project: teamProject,
			});
			await setUpdatedAt(older.id, '2024-01-01T00:00:00.000Z');
			await setUpdatedAt(newer.id, '2024-06-01T00:00:00.000Z');

			const result = await importWithMode({
				user: owner,
				projectId: teamProject.id,
				credentialMatchingMode: 'type-only',
				workflowId: 'wf-type-tie',
			});

			expect(result.bindings.credentials).toEqual({ [SOURCE_CRED_ID]: newer.id });
		});

		it('fails under must-preexist and stubs under create-stub when no credential of the type exists', async () => {
			const owner = await createOwner();
			const teamProject = await createTeamProject('Team Project', owner);

			await expectNotFound(
				importWithMode({
					user: owner,
					projectId: teamProject.id,
					credentialMatchingMode: 'type-only',
					credentialMissingMode: 'must-preexist',
					workflowId: 'wf-missing-preexist',
				}),
			);
			expect(await Container.get(CredentialsRepository).count()).toBe(0);

			const stubbed = await importWithMode({
				user: owner,
				projectId: teamProject.id,
				credentialMatchingMode: 'type-only',
				credentialMissingMode: 'create-stub',
				workflowId: 'wf-missing-stub',
			});
			expect(stubbed.credentials.stubbed).toEqual([SOURCE_CRED_ID]);
			expect(await Container.get(CredentialsRepository).count()).toBe(1);
		});
	});

	describe('scope priority (owned > shared-in > global)', () => {
		it('prefers the target-project-owned credential over shared-in and global, even when it is the oldest', async () => {
			const owner = await createOwner();
			const member = await createMember();
			const teamProject = await createTeamProject('Team Project', owner);

			const owned = await saveOwnedCredential(githubCredentialPayload({ name: 'Owned' }), {
				project: teamProject,
			});
			await setUpdatedAt(owned.id, '2024-01-01T00:00:00.000Z');

			const shared = await saveCredential(githubCredentialPayload({ name: 'Shared' }), {
				user: member,
				role: 'credential:owner',
			});
			await shareCredentialWithProjects(shared, [teamProject]);
			await setUpdatedAt(shared.id, '2024-06-01T00:00:00.000Z');

			const global = await saveCredential(
				githubCredentialPayload({ name: 'Global', isGlobal: true }),
				{ user: member, role: 'credential:owner' },
			);
			await setUpdatedAt(global.id, '2024-12-01T00:00:00.000Z');

			const result = await importWithMode({
				user: owner,
				projectId: teamProject.id,
				credentialMatchingMode: 'type-only',
				workflowId: 'wf-scope-owned',
			});

			expect(result.bindings.credentials).toEqual({ [SOURCE_CRED_ID]: owned.id });
		});

		it('falls back to a credential shared into the target project over a newer global one when none is owned', async () => {
			const owner = await createOwner();
			const member = await createMember();
			const teamProject = await createTeamProject('Team Project', owner);

			const shared = await saveCredential(githubCredentialPayload({ name: 'Shared' }), {
				user: member,
				role: 'credential:owner',
			});
			await shareCredentialWithProjects(shared, [teamProject]);
			await setUpdatedAt(shared.id, '2024-01-01T00:00:00.000Z');
			const global = await saveCredential(
				githubCredentialPayload({ name: 'Global', isGlobal: true }),
				{ user: member, role: 'credential:owner' },
			);
			await setUpdatedAt(global.id, '2024-12-01T00:00:00.000Z');

			const result = await importWithMode({
				user: owner,
				projectId: teamProject.id,
				credentialMatchingMode: 'type-only',
				workflowId: 'wf-scope-shared',
			});

			expect(result.bindings.credentials).toEqual({ [SOURCE_CRED_ID]: shared.id });
		});

		it('falls back to a global credential when nothing is owned by or shared into the target project', async () => {
			const owner = await createOwner();
			const member = await createMember();
			const teamProject = await createTeamProject('Team Project', owner);

			const global = await saveCredential(
				githubCredentialPayload({ name: 'Global', isGlobal: true }),
				{ user: member, role: 'credential:owner' },
			);

			const result = await importWithMode({
				user: owner,
				projectId: teamProject.id,
				credentialMatchingMode: 'type-only',
				workflowId: 'wf-scope-global',
			});

			expect(result.bindings.credentials).toEqual({ [SOURCE_CRED_ID]: global.id });
		});

		it('does not match a credential that only lives in another project (importing into a team project)', async () => {
			const owner = await createOwner();
			const member = await createMember();
			const teamProject = await createTeamProject('Team Project', owner);
			// A matching-name/type credential owned by the member's personal project,
			// neither shared into the team project nor global — out of reach for the
			// team project import.
			await saveCredential(githubCredentialPayload({ name: MATCHING_NAME }), {
				user: member,
				role: 'credential:owner',
			});

			await expectNotFound(
				importWithMode({
					user: owner,
					projectId: teamProject.id,
					credentialMatchingMode: 'name-and-type',
					workflowId: 'wf-scope-isolated',
					credentialName: MATCHING_NAME,
				}),
			);
			expect(await Container.get(WorkflowRepository).count()).toBe(0);
		});
	});

	describe('explicit credentialBindings', () => {
		it('bypasses type-only matching and binds to the explicit target even when another credential would win the search', async () => {
			const owner = await createOwner();
			const teamProject = await createTeamProject('Team Project', owner);

			const fuzzyWinner = await saveOwnedCredential(githubCredentialPayload({ name: 'Fuzzy' }), {
				project: teamProject,
			});
			await setUpdatedAt(fuzzyWinner.id, '2024-12-10T00:00:00.000Z');
			// The explicitly bound target (older, so it would lose the fuzzy search).
			const explicitTarget = await saveOwnedCredential(
				githubCredentialPayload({ name: 'Explicit' }),
				{ project: teamProject },
			);
			await setUpdatedAt(explicitTarget.id, '2024-12-05T00:00:00.000Z');

			const result = await importWithMode({
				user: owner,
				projectId: teamProject.id,
				credentialMatchingMode: 'type-only',
				bindings: { credentials: new Map([[SOURCE_CRED_ID, explicitTarget.id]]) },
				workflowId: 'wf-explicit-bypass',
			});

			expect(result.bindings.credentials).toEqual({ [SOURCE_CRED_ID]: explicitTarget.id });
		});

		it('fails with a type mismatch when the explicit binding targets a wrong-type credential, without falling back to the fuzzy match', async () => {
			const owner = await createOwner();
			const teamProject = await createTeamProject('Team Project', owner);
			await saveOwnedCredential(githubCredentialPayload({ name: 'Fuzzy' }), {
				project: teamProject,
			});
			const wrongType = await saveOwnedCredential(randomCredentialPayload({ type: 'slackApi' }), {
				project: teamProject,
			});

			await expect(
				importWithMode({
					user: owner,
					projectId: teamProject.id,
					credentialMatchingMode: 'type-only',
					bindings: { credentials: new Map([[SOURCE_CRED_ID, wrongType.id]]) },
					workflowId: 'wf-explicit-mismatch',
				}),
			).rejects.toMatchObject({
				meta: {
					issues: expect.arrayContaining([
						expect.objectContaining({
							type: 'credential-unresolved',
							kind: 'type_mismatch',
							sourceId: SOURCE_CRED_ID,
							targetId: wrongType.id,
							expectedType: PACKAGE_GITHUB_CREDENTIAL_TYPE,
							actualType: 'slackApi',
						}),
					]),
				},
			});
			expect(await Container.get(WorkflowRepository).count()).toBe(0);
		});
	});

	describe('id-only (default) is unchanged', () => {
		it('does not fall back to name/type matching for a credential whose id differs', async () => {
			const owner = await createOwner();
			const teamProject = await createTeamProject('Team Project', owner);
			await saveOwnedCredential(githubCredentialPayload({ name: MATCHING_NAME }), {
				project: teamProject,
			});

			await expectNotFound(
				importWithMode({
					user: owner,
					projectId: teamProject.id,
					credentialMatchingMode: 'id-only',
					workflowId: 'wf-id-only',
					credentialName: MATCHING_NAME,
				}),
			);
			expect(await Container.get(WorkflowRepository).count()).toBe(0);
		});
	});
});

describe('credential-missing-mode: create-stub', () => {
	const sourceId = 'create-stub-test';

	it('should create stub credentials for credentials that are missing', async () => {
		const owner = await createOwner();

		const result = await importPackage({
			user: owner,
			credentialMissingMode: 'create-stub',
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflowWithCredential({
						id: 'wf-stubbed',
						name: 'Stubbed cred workflow',
						credentialId: 'missing-cred',
						credentialName: 'Missing GitHub',
					}),
				],
				{ sourceId },
			),
		});

		expect(result.credentials).toEqual({
			matched: [],
			stubbed: ['missing-cred'],
			seeded: [],
			incomplete: [],
			updated: [],
		});
		expect(result.bindings.credentials['missing-cred']).toBe('missing-cred');

		const workflow = await Container.get(WorkflowRepository).findOneOrFail({
			where: { name: 'Stubbed cred workflow' },
		});
		expect(workflow.nodes[0].credentials?.[PACKAGE_GITHUB_CREDENTIAL_TYPE]?.id).toBe(
			result.bindings.credentials['missing-cred'],
		);
		expect(await Container.get(CredentialsRepository).count()).toBe(1);
	});

	it('should only create one stub credential when multiple workflows share the same missing credential', async () => {
		const owner = await createOwner();

		const result = await importPackage({
			user: owner,
			credentialMissingMode: 'create-stub',
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflowWithCredential({
						id: 'wf-a',
						name: 'Workflow A',
						credentialId: 'shared-missing',
						credentialName: 'Shared Missing',
					}),
					serializedWorkflowWithCredential({
						id: 'wf-b',
						name: 'Workflow B',
						credentialId: 'shared-missing',
						credentialName: 'Shared Missing',
					}),
				],
				{ sourceId },
			),
		});

		expect(result.credentials.stubbed).toEqual(['shared-missing']);
		expect(await Container.get(CredentialsRepository).count()).toBe(1);
		expect(await Container.get(WorkflowRepository).count()).toBe(2);
	});

	it('should not publish workflows that use stubbed credentials', async () => {
		const owner = await createOwner();
		const scheduleTriggerNodes = () => [
			{
				id: 'schedule-trigger',
				name: 'Schedule Trigger',
				type: 'n8n-nodes-base.scheduleTrigger',
				typeVersion: 1,
				position: [0, 0] as [number, number],
				parameters: {},
			},
		];

		const result = await importPackage({
			user: owner,
			credentialMissingMode: 'create-stub',
			publishingPolicy: WorkflowPublishingPolicy.PublishAll,
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflow({
						id: 'wf-no-stub',
						name: 'No stub',
						publishedVersionId: WIRE_VERSION_ID,
						nodes: scheduleTriggerNodes(),
					}),
					serializedWorkflow({
						id: 'wf-with-stub',
						name: 'With stub',
						publishedVersionId: WIRE_VERSION_ID,
						nodes: [
							...scheduleTriggerNodes(),
							{
								id: 'http-node',
								name: 'HTTP Request',
								type: 'n8n-nodes-base.httpRequest',
								typeVersion: 1,
								position: [300, 0],
								parameters: {},
								credentials: {
									[PACKAGE_GITHUB_CREDENTIAL_TYPE]: {
										id: 'missing-cred',
										name: 'Missing GitHub',
									},
								},
							},
						],
					}),
				],
				{ sourceId },
			),
		});

		const withoutStub = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-no-stub',
		);
		const withStub = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-with-stub',
		);

		expect(withoutStub?.activeVersionId).toEqual(expect.any(String));
		expect(withoutStub?.publishing).toEqual({ state: 'published' });
		expect(withStub?.activeVersionId).toBeNull();
		expect(withStub?.publishing).toEqual({
			state: 'blocked',
			blockedReason: 'stub-credential',
		});
	});

	it('should keep the prior published version active when stub credentials block republishing an update', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const active = await createActiveWorkflow({ name: 'Published workflow' }, personalProject);
		await Container.get(WorkflowRepository).update(active.id, {
			sourceWorkflowId: 'wf-stub-update',
		});
		const originalActiveVersionId = active.activeVersionId;
		expect(originalActiveVersionId).not.toBeNull();

		const result = await importPackage({
			user: owner,
			credentialMissingMode: 'create-stub',
			conflictPolicy: ImportConflictPolicy.NewVersion,
			publishingPolicy: WorkflowPublishingPolicy.PreservePublishedState,
			packageBuffer: await buildImportPackageBuffer(
				[
					{
						...serializedWorkflowWithCredential({
							id: 'wf-stub-update',
							name: 'Published workflow updated',
							credentialId: 'missing-cred',
							credentialName: 'Missing GitHub',
						}),
						publishedVersionId: WIRE_VERSION_ID,
					},
				],
				{ sourceId: 'stub-update-published' },
			),
		});

		const summary = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-stub-update',
		);

		expect(summary?.status).toBe('updated');
		expect(summary?.activeVersionId).toBe(originalActiveVersionId);
		expect(summary?.publishing).toEqual({
			state: 'unchanged',
			skippedPublishReason: 'stub-credential',
		});

		const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: active.id });
		expect(stored.activeVersionId).toBe(originalActiveVersionId);
	});

	it.each(['create-stub', 'create-with-values'] as const)(
		'requires the credential:create scope when %s creates a credential, and writes nothing without it',
		async (credentialMissingMode) => {
			const owner = await createOwner();
			const packageBuffer = await buildImportPackageBuffer(
				[
					serializedWorkflowWithCredential({
						id: 'wf-missing-cred',
						name: 'Missing cred workflow',
						credentialId: 'missing-cred',
						credentialName: 'Missing GitHub',
					}),
				],
				{ sourceId },
			);

			await expect(
				importPackage({
					user: owner,
					credentialMissingMode,
					apiKeyScopes: ['workflow:import'],
					packageBuffer,
				}),
			).rejects.toThrow(ForbiddenError);
			expect(await Container.get(CredentialsRepository).count()).toBe(0);
			expect(await Container.get(WorkflowRepository).count()).toBe(0);

			const result = await importPackage({
				user: owner,
				credentialMissingMode,
				apiKeyScopes: ['workflow:import', 'credential:create'],
				packageBuffer,
			});
			expect(result.credentials.stubbed).toEqual(['missing-cred']);
		},
	);
});

describe('credential-missing-mode: create-with-values', () => {
	const sourceId = 'create-with-values-test';
	beforeEach(async () => {
		await Container.get(SecretsProviderConnectionRepository).save({
			providerKey: 'github',
			type: 'dummy',
			encryptedSettings: '{}',
		});
	});
	afterEach(() => licenseMocker.reset());

	const scheduleTriggerNodes = () => [
		{
			id: 'schedule-trigger',
			name: 'Schedule Trigger',
			type: 'n8n-nodes-base.scheduleTrigger',
			typeVersion: 1,
			position: [0, 0] as [number, number],
			parameters: {},
		},
	];
	const credentialNode = (credentialId: string, credentialName: string) => ({
		id: 'http-node',
		name: 'HTTP Request',
		type: 'n8n-nodes-base.httpRequest',
		typeVersion: 1,
		position: [300, 0] as [number, number],
		parameters: {},
		credentials: {
			[PACKAGE_GITHUB_CREDENTIAL_TYPE]: { id: credentialId, name: credentialName },
		},
	});

	it('lists a credential as incomplete when its package data has no completeness flag', async () => {
		const owner = await createOwner();

		const result = await importPackage({
			user: owner,
			credentialMissingMode: 'create-with-values',
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflowWithCredential({
						id: 'wf-seeded',
						name: 'Seeded cred workflow',
						credentialId: 'missing-cred',
						credentialName: 'Missing GitHub',
					}),
				],
				{
					sourceId,
					credentials: [
						{
							id: 'missing-cred',
							name: 'Missing GitHub',
							type: PACKAGE_GITHUB_CREDENTIAL_TYPE,
							data: { accessToken: '={{ $secrets.github.token }}' },
						},
					],
				},
			),
		});

		expect(result.credentials).toEqual({
			matched: [],
			stubbed: [],
			seeded: [],
			incomplete: ['missing-cred'],
			updated: [],
		});

		const targetId = result.bindings.credentials['missing-cred'];
		const stored = await Container.get(CredentialsRepository).findOneByOrFail({ id: targetId });
		const decrypted = await new Credentials(
			{ id: stored.id, name: stored.name },
			stored.type,
			stored.data,
		).getData();
		expect(decrypted).toEqual({ accessToken: '={{ $secrets.github.token }}' });
	});

	it('rejects seeded external-secret data when the user lacks externalSecret:list', async () => {
		const member = await createMember();

		await expect(
			importPackage({
				user: member,
				credentialMissingMode: 'create-with-values',
				packageBuffer: await buildImportPackageBuffer(
					[
						serializedWorkflowWithCredential({
							id: 'wf-seeded',
							name: 'Seeded cred workflow',
							credentialId: 'missing-cred',
							credentialName: 'Missing GitHub',
						}),
					],
					{
						sourceId,
						credentials: [
							{
								id: 'missing-cred',
								name: 'Missing GitHub',
								type: PACKAGE_GITHUB_CREDENTIAL_TYPE,
								data: { accessToken: '={{ $secrets.github.token }}' },
							},
						],
					},
				),
			}),
		).rejects.toThrow('Lacking permissions to reference external secrets in credentials');
		expect(await Container.get(CredentialsRepository).count()).toBe(0);
		expect(await Container.get(WorkflowRepository).count()).toBe(0);
	});

	it('publishes workflows with seeded credentials but blocks those with fallback stubs', async () => {
		const owner = await createOwner();

		const result = await importPackage({
			user: owner,
			credentialMissingMode: 'create-with-values',
			publishingPolicy: WorkflowPublishingPolicy.PublishAll,
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflow({
						id: 'wf-seeded',
						name: 'Seeded',
						publishedVersionId: WIRE_VERSION_ID,
						nodes: [...scheduleTriggerNodes(), credentialNode('seeded-cred', 'Seeded GitHub')],
					}),
					serializedWorkflow({
						id: 'wf-stubbed',
						name: 'Stubbed',
						publishedVersionId: WIRE_VERSION_ID,
						nodes: [
							...scheduleTriggerNodes(),
							{ ...credentialNode('bare-cred', 'Bare GitHub'), id: 'http-node-2' },
						],
					}),
				],
				{
					sourceId,
					credentials: [
						{
							id: 'seeded-cred',
							name: 'Seeded GitHub',
							type: PACKAGE_GITHUB_CREDENTIAL_TYPE,
							data: { accessToken: '={{ $secrets.github.token }}' },
							dataIsComplete: true,
						},
					],
				},
			),
		});

		expect(result.credentials).toEqual({
			matched: [],
			stubbed: ['bare-cred'],
			seeded: ['seeded-cred'],
			incomplete: [],
			updated: [],
		});

		const seeded = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-seeded',
		);
		const stubbed = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-stubbed',
		);
		expect(seeded?.publishing).toEqual({ state: 'published' });
		expect(stubbed?.publishing).toEqual({ state: 'blocked', blockedReason: 'stub-credential' });
	});

	it('blocks publishing a workflow whose credential the import created from partial package data', async () => {
		licenseMocker.enable('feat:projectRole:admin');
		licenseMocker.setQuota('quota:maxTeamProjects', 100);
		const owner = await createOwner();
		const project = await createTeamProject('Partial data', owner);
		const credential = await saveOwnedCredential(
			{
				name: 'Header Auth',
				type: 'httpHeaderAuth',
				data: { name: 'X-Auth', value: '={{ $secrets.github.token }}' },
			},
			{ project },
		);
		await buildWorkflowReferencingCredential({ name: 'Uses header auth', project, credential });
		const { stream } = await Container.get(N8nPackagesService).exportPackage({
			user: owner,
			projectIds: [project.id],
		});
		const packageBuffer = await streamToBuffer(stream);

		await testDb.truncate([
			'Folder',
			'Project',
			'ProjectRelation',
			'SharedWorkflow',
			'WorkflowEntity',
			'SharedCredentials',
			'CredentialsEntity',
		]);
		const importer = await createOwner();

		const result = await importPackage({
			user: importer,
			packageBuffer,
			credentialMissingMode: 'create-with-values',
			publishingPolicy: WorkflowPublishingPolicy.PublishAll,
			variableParentPolicy: undefined,
		});

		expect(result.credentials).toEqual({
			matched: [],
			stubbed: [],
			seeded: [],
			incomplete: [credential.id],
			updated: [],
		});
		expect(result.workflows[0]?.publishing).toEqual({
			state: 'blocked',
			blockedReason: 'incomplete-credential',
		});
	});

	it('reports an empty stub or a missing node type before an incomplete credential', async () => {
		const owner = await createOwner();
		const incompleteNode = credentialNode('incomplete-cred', 'Incomplete GitHub');

		const result = await importPackage({
			user: owner,
			credentialMissingMode: 'create-with-values',
			missingNodeTypeMode: 'import-anyway',
			publishingPolicy: WorkflowPublishingPolicy.PublishAll,
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflow({
						id: 'wf-stub',
						name: 'Stub',
						nodes: [
							...scheduleTriggerNodes(),
							incompleteNode,
							{ ...credentialNode('bare-cred', 'Bare GitHub'), id: 'http-node-2', name: 'HTTP 2' },
						],
					}),
					serializedWorkflow({
						id: 'wf-unknown',
						name: 'Unknown node type',
						nodes: [
							...scheduleTriggerNodes(),
							incompleteNode,
							{
								id: 'unknown-node',
								name: 'Unknown Node',
								type: 'n8n-nodes-community.chatBot',
								typeVersion: 1,
								position: [600, 0] as [number, number],
								parameters: {},
							},
						],
					}),
				],
				{
					sourceId,
					credentials: [
						{
							id: 'incomplete-cred',
							name: 'Incomplete GitHub',
							type: PACKAGE_GITHUB_CREDENTIAL_TYPE,
							data: { accessToken: '={{ $secrets.github.token }}' },
							dataIsComplete: false,
						},
					],
				},
			),
		});

		expect(result.credentials).toEqual({
			matched: [],
			stubbed: ['bare-cred'],
			seeded: [],
			incomplete: ['incomplete-cred'],
			updated: [],
		});
		const publishingOf = (id: string) =>
			result.workflows.find(({ sourceWorkflowId }) => sourceWorkflowId === id)?.publishing;
		expect(publishingOf('wf-stub')).toEqual({ state: 'blocked', blockedReason: 'stub-credential' });
		expect(publishingOf('wf-unknown')).toEqual({
			state: 'blocked',
			blockedReason: 'missing-node-type',
		});
	});

	it('keeps the prior published version active when an incomplete credential blocks republishing an update', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const active = await createActiveWorkflow({ name: 'Published workflow' }, personalProject);
		await Container.get(WorkflowRepository).update(active.id, {
			sourceWorkflowId: 'wf-incomplete-update',
		});
		const originalActiveVersionId = active.activeVersionId;

		const result = await importPackage({
			user: owner,
			credentialMissingMode: 'create-with-values',
			conflictPolicy: ImportConflictPolicy.NewVersion,
			publishingPolicy: WorkflowPublishingPolicy.PreservePublishedState,
			packageBuffer: await buildImportPackageBuffer(
				[
					{
						...serializedWorkflowWithCredential({
							id: 'wf-incomplete-update',
							name: 'Published workflow updated',
							credentialId: 'incomplete-cred',
							credentialName: 'Incomplete GitHub',
						}),
						publishedVersionId: WIRE_VERSION_ID,
					},
				],
				{
					sourceId,
					credentials: [
						{
							id: 'incomplete-cred',
							name: 'Incomplete GitHub',
							type: PACKAGE_GITHUB_CREDENTIAL_TYPE,
							data: { accessToken: '={{ $secrets.github.token }}' },
							dataIsComplete: false,
						},
					],
				},
			),
		});

		const summary = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-incomplete-update',
		);

		expect(summary?.status).toBe('updated');
		expect(summary?.activeVersionId).toBe(originalActiveVersionId);
		expect(summary?.publishing).toEqual({
			state: 'unchanged',
			skippedPublishReason: 'incomplete-credential',
		});
	});

	it('drops a literal value from bundled credential data and creates the credential as a stub', async () => {
		const owner = await createOwner();

		const result = await importPackage({
			user: owner,
			credentialMissingMode: 'create-with-values',
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflowWithCredential({
						id: 'wf-leak',
						name: 'Leaky workflow',
						credentialId: 'leaky-cred',
						credentialName: 'Leaky GitHub',
					}),
				],
				{
					sourceId,
					credentials: [
						{
							id: 'leaky-cred',
							name: 'Leaky GitHub',
							type: PACKAGE_GITHUB_CREDENTIAL_TYPE,
							data: { accessToken: 'ghp_literal_secret' },
						},
					],
				},
			),
		});

		// The literal never reaches the destination, so no package data is left to seed from.
		expect(result.credentials.stubbed).toEqual(['leaky-cred']);
		expect(result.credentials.seeded).toEqual([]);
		expect(result.credentials.incomplete).toEqual([]);
		expect(await Container.get(CredentialsRepository).count()).toBe(1);
	});

	it('does not require the credential:create scope when every credential resolves', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const credential = await saveOwnedCredential(githubCredentialPayload({ name: 'GitHub' }), {
			project: personalProject,
		});

		const result = await importPackage({
			user: owner,
			credentialMissingMode: 'create-with-values',
			apiKeyScopes: ['workflow:import'],
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflowWithCredential({
						id: 'wf-resolved-cred',
						name: 'Resolved cred workflow',
						credentialId: credential.id,
						credentialName: credential.name,
					}),
				],
				{ sourceId },
			),
		});

		expect(result.credentials).toEqual({
			matched: [credential.id],
			stubbed: [],
			seeded: [],
			incomplete: [],
			updated: [],
		});
	});
});

describe('Package import workflow publishing policy', () => {
	// Trigger needed to be able to publish workflows
	const scheduleTriggerNodes = () => [
		{
			id: 'schedule-trigger',
			name: 'Schedule Trigger',
			type: 'n8n-nodes-base.scheduleTrigger',
			typeVersion: 1,
			position: [0, 0] as [number, number],
			parameters: {},
		},
	];

	it.each([
		{
			publishingPolicy: WorkflowPublishingPolicy.PublishAll,
			archived: true,
			sourcePublished: false,
		},
		{
			publishingPolicy: WorkflowPublishingPolicy.MatchSource,
			archived: true,
			sourcePublished: true,
		},
		{
			publishingPolicy: WorkflowPublishingPolicy.UnpublishAll,
			archived: false,
			sourcePublished: false,
		},
		{
			publishingPolicy: WorkflowPublishingPolicy.MatchSource,
			archived: false,
			sourcePublished: false,
		},
		{
			publishingPolicy: WorkflowPublishingPolicy.PreservePublishedState,
			archived: false,
			sourcePublished: true,
		},
	])(
		'keeps the planned publication action after a state change under $publishingPolicy (archived: $archived)',
		async ({ publishingPolicy, archived, sourcePublished }) => {
			const owner = await createOwner();
			const packageBuffer = await buildImportPackageBuffer([
				serializedWorkflow({
					id: 'planned-workflow',
					name: 'Planned workflow',
					isArchived: archived,
					publishedVersionId: sourcePublished ? WIRE_VERSION_ID : null,
					nodes: scheduleTriggerNodes(),
				}),
			]);
			const seeded = await importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({
						id: 'planned-workflow',
						name: 'Planned workflow',
						isArchived: archived,
						publishedVersionId: sourcePublished ? WIRE_VERSION_ID : null,
						nodes: scheduleTriggerNodes().map((node) => ({
							...node,
							name: 'Initial Schedule Trigger',
						})),
					}),
				]),
			});
			const workflowId = seeded.workflows[0].localId;
			const service = Container.get(WorkflowService);
			const orchestrator = Container.get(ImportOrchestrator);
			const apply = orchestrator.apply.bind(orchestrator);
			let activeVersionId: string | null = null;
			const applySpy = vi.spyOn(orchestrator, 'apply').mockImplementationOnce(async (...args) => {
				if (archived) {
					await service.unarchive(owner, workflowId);
				} else {
					const published = await service.activateWorkflow(owner, workflowId);
					activeVersionId = published.activeVersionId;
				}
				return await apply(...args);
			});
			try {
				const result = await importPackage({
					user: owner,
					packageBuffer,
					conflictPolicy: ImportConflictPolicy.NewVersion,
					publishingPolicy,
					apiKeyScopes: archived
						? ['workflow:import', 'workflow:delete']
						: ['workflow:import', 'workflow:activate'],
				});
				expect(applySpy).toHaveBeenCalledOnce();
				expect(result.workflows[0].publishing).toEqual({ state: 'unchanged' });
				const saved = await Container.get(WorkflowRepository).findOneByOrFail({ id: workflowId });
				expect(saved.isArchived).toBe(false);
				expect(saved.activeVersionId).toBe(activeVersionId);
				if (!archived) expect(saved.versionId).not.toBe(activeVersionId);
			} finally {
				applySpy.mockRestore();
			}
		},
	);

	it.each<WorkflowPublishingPolicyValue>([
		WorkflowPublishingPolicy.PreservePublishedState,
		WorkflowPublishingPolicy.MatchSource,
		WorkflowPublishingPolicy.PublishAll,
		WorkflowPublishingPolicy.UnpublishAll,
	])('returns parentFolderId for folder imports under "%s"', async (publishingPolicy) => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const folder = await createFolder(personalProject, { name: 'Published imports' });

		const result = await importPackage({
			user: owner,
			folderId: folder.id,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({
					id: 'wf-fresh',
					name: 'Fresh workflow',
					publishedVersionId: null,
					nodes: scheduleTriggerNodes(),
				}),
			]),
			conflictPolicy: ImportConflictPolicy.Fail,
			publishingPolicy,
		});

		expect(result.workflows[0]).toMatchObject({
			status: 'created',
			parentFolderId: folder.id,
		});
	});

	it.each<WorkflowPublishingPolicyValue>([
		WorkflowPublishingPolicy.PreservePublishedState,
		WorkflowPublishingPolicy.MatchSource,
		WorkflowPublishingPolicy.PublishAll,
		WorkflowPublishingPolicy.UnpublishAll,
	])('returns published state for every workflow under "%s"', async (publishingPolicy) => {
		const owner = await createOwner();

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({
					id: 'wf-fresh',
					name: 'Fresh workflow',
					publishedVersionId: null,
					nodes: scheduleTriggerNodes(),
				}),
			]),
			conflictPolicy: ImportConflictPolicy.Fail,
			publishingPolicy,
		});

		expect(result.workflows).toHaveLength(1);
		// activeVersionId is non-null exactly when the workflow ends up published.
		expect(result.workflows[0]?.activeVersionId !== null).toBe(
			publishingPolicy === WorkflowPublishingPolicy.PublishAll,
		);
	});

	it('creates an archived workflow as archived and never publishes it', async () => {
		const owner = await createOwner();

		// A create carries the archived flag on the entity into the real
		// `WorkflowCreationService`. Assert the stored state, because publishing
		// reads it back to skip the workflow.
		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({
					id: 'STILTON',
					name: 'Stilton',
					isArchived: true,
					publishedVersionId: WIRE_VERSION_ID,
					nodes: scheduleTriggerNodes(),
				}),
			]),
			idPolicy: WorkflowIdPolicy.Source,
			publishingPolicy: WorkflowPublishingPolicy.PublishAll,
		});

		expect(result.workflows[0]).toMatchObject({
			localId: 'STILTON',
			status: 'created',
			isArchived: true,
			activeVersionId: null,
		});

		const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: 'STILTON' });
		expect(stored.isArchived).toBe(true);
		expect(stored.active).toBe(false);
		expect(stored.activeVersionId).toBeNull();
	});

	it('"match-source" publishes only workflows that were active in the package', async () => {
		const owner = await createOwner();

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({
					id: 'wf-published',
					name: 'Published in package',
					publishedVersionId: WIRE_VERSION_ID,
					nodes: scheduleTriggerNodes(),
				}),
				serializedWorkflow({
					id: 'wf-unpublished',
					name: 'Unpublished in package',
					publishedVersionId: null,
				}),
			]),
			conflictPolicy: ImportConflictPolicy.Fail,
			publishingPolicy: WorkflowPublishingPolicy.MatchSource,
		});

		const publishedSummary = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-published',
		);
		const unpublishedSummary = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-unpublished',
		);

		expect(publishedSummary?.activeVersionId).toEqual(expect.any(String));
		expect(unpublishedSummary?.activeVersionId).toBeNull();
	});

	it('"match-source" leaves a published target alone when the package carries a draft', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const active = await createActiveWorkflow({ name: 'Active workflow' }, personalProject);
		await Container.get(WorkflowRepository).update(active.id, { sourceWorkflowId: 'wf-active' });
		const originalActiveVersionId = active.activeVersionId;

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({
					id: 'wf-active',
					name: 'Active updated',
					nodes: scheduleTriggerNodes(),
					// The source publishes a version this package does not carry.
					publishedVersionId: 'live-elsewhere',
				}),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
			publishingPolicy: WorkflowPublishingPolicy.MatchSource,
		});

		const summary = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-active',
		);
		expect(summary?.activeVersionId).toBe(originalActiveVersionId);

		// The package content lands as a draft, but the version that was live stays live.
		const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: active.id });
		expect(stored.activeVersionId).toBe(originalActiveVersionId);
		expect(stored.versionId).not.toBe(originalActiveVersionId);
	});

	it('"unpublish-all" unpublishes a previously published matched workflow', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const active = await createActiveWorkflow({ name: 'Active workflow' }, personalProject);
		await Container.get(WorkflowRepository).update(active.id, { sourceWorkflowId: 'wf-active' });

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({
					id: 'wf-active',
					name: 'Active updated',
					publishedVersionId: WIRE_VERSION_ID,
					nodes: [
						{
							id: 'schedule-trigger',
							name: 'Schedule Trigger',
							type: 'n8n-nodes-base.scheduleTrigger',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
						},
					],
				}),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
			publishingPolicy: WorkflowPublishingPolicy.UnpublishAll,
		});

		const summary = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-active',
		);
		expect(summary?.activeVersionId).toBeNull();

		const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: active.id });
		expect(stored.active).toBe(false);
		expect(stored.activeVersionId).toBeNull();
	});

	it('"preserve-published-state" republishes on settings-only updates to published workflows', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const active = await createActiveWorkflow(
			{ name: 'Active workflow', settings: { executionOrder: 'v0' } },
			personalProject,
		);
		await Container.get(WorkflowRepository).update(active.id, { sourceWorkflowId: 'wf-active' });

		const baseWorkflow = serializedWorkflow({
			id: 'wf-active',
			name: 'Active workflow',
			publishedVersionId: WIRE_VERSION_ID,
			settings: { executionOrder: 'v1' },
		});

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([baseWorkflow]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
			publishingPolicy: WorkflowPublishingPolicy.PreservePublishedState,
		});

		const summary = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-active',
		);
		expect(summary?.activeVersionId).toEqual(expect.any(String));
		expect(activeWorkflowManager.add).toHaveBeenCalled();

		const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: active.id });
		expect(stored.active).toBe(true);
		expect(stored.activeVersionId).toEqual(expect.any(String));
	});

	it('"preserve-published-state" does not publish a draft update to a previously published workflow', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const active = await createActiveWorkflow({ name: 'Active workflow' }, personalProject);
		await Container.get(WorkflowRepository).update(active.id, { sourceWorkflowId: 'wf-active' });
		const originalActiveVersionId = active.activeVersionId;
		expect(originalActiveVersionId).not.toBeNull();

		activeWorkflowManager.add.mockClear();

		const result = await importPackage({
			user: owner,
			// New content marked as a draft in the package (publishedVersionId: null) → saves a
			// new version that preserve-published-state should not bring live.
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({
					id: 'wf-active',
					name: 'Active updated',
					publishedVersionId: null,
					nodes: scheduleTriggerNodes(),
				}),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
			publishingPolicy: WorkflowPublishingPolicy.PreservePublishedState,
		});

		const summary = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-active',
		);
		// The previously published version keeps running; the imported draft version
		// is persisted but never published, so the active version is left untouched.
		expect(summary?.activeVersionId).toBe(originalActiveVersionId);

		const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: active.id });
		expect(stored.active).toBe(true);
		expect(stored.activeVersionId).toBe(originalActiveVersionId);

		// No (re)activation was triggered for the imported draft.
		expect(activeWorkflowManager.add).not.toHaveBeenCalled();
	});

	const webhookNodes = (id: string, path: string, httpMethod?: string) => [
		{
			id,
			name: 'Webhook',
			type: 'n8n-nodes-base.webhook',
			typeVersion: 1,
			position: [0, 0] as [number, number],
			webhookId: id,
			parameters: httpMethod ? { path, httpMethod } : { path },
		},
	];

	it('"publish-all" publishes one of two workflows sharing a webhook path and reports the other as failed', async () => {
		const owner = await createOwner();

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({
					id: 'wf-webhook-a',
					name: 'Webhook A',
					publishedVersionId: null,
					nodes: webhookNodes('wh-a', '/test'),
				}),
				serializedWorkflow({
					id: 'wf-webhook-b',
					name: 'Webhook B',
					publishedVersionId: null,
					nodes: webhookNodes('wh-b', '/test'),
				}),
			]),
			conflictPolicy: ImportConflictPolicy.Fail,
			publishingPolicy: WorkflowPublishingPolicy.PublishAll,
		});

		expect(result.workflows).toHaveLength(2);
		expect(
			result.workflows.map(({ status, publishing, activeVersionId }) => ({
				status,
				publishing,
				activeVersionId,
			})),
		).toEqual(
			expect.arrayContaining([
				{
					status: 'created',
					publishing: { state: 'published' },
					activeVersionId: expect.any(String),
				},
				{
					status: 'created',
					publishing: { state: 'failed', error: 'There is a conflict with one of the webhooks.' },
					activeVersionId: null,
				},
			]),
		);
	});

	it('"publish-all" publishes both workflows when they share a webhook path under different methods', async () => {
		const owner = await createOwner();

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({
					id: 'wf-webhook-get',
					name: 'Webhook GET',
					publishedVersionId: null,
					nodes: webhookNodes('wh-get', '/test'),
				}),
				serializedWorkflow({
					id: 'wf-webhook-post',
					name: 'Webhook POST',
					publishedVersionId: null,
					nodes: webhookNodes('wh-post', '/test', 'POST'),
				}),
			]),
			conflictPolicy: ImportConflictPolicy.Fail,
			publishingPolicy: WorkflowPublishingPolicy.PublishAll,
		});

		expect(result.workflows.map(({ publishing }) => publishing)).toEqual([
			{ state: 'published' },
			{ state: 'published' },
		]);
	});

	it('publishes for an API key with workflow:activate', async () => {
		const owner = await createOwner();

		const result = await importPackage({
			user: owner,
			apiKeyScopes: ['workflow:import', 'workflow:activate'],
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'wf-api-key', name: 'API key', nodes: scheduleTriggerNodes() }),
			]),
			publishingPolicy: WorkflowPublishingPolicy.PublishAll,
		});

		expect(result.workflows.map(({ publishing }) => publishing)).toEqual([{ state: 'published' }]);
	});

	it('requires workflow:activate from an API key when the import publishes', async () => {
		const owner = await createOwner();

		await expect(
			importPackage({
				user: owner,
				apiKeyScopes: ['workflow:import'],
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({ id: 'wf-api-key', name: 'API key', nodes: scheduleTriggerNodes() }),
				]),
				publishingPolicy: WorkflowPublishingPolicy.PublishAll,
			}),
		).rejects.toThrow(ForbiddenError);
		expect(await Container.get(WorkflowRepository).count()).toBe(0);
	});
});

describe('Package import missing node type mode', () => {
	const sourceId = 'missing-node-type-mode-test';

	const scheduleTriggerNode = () => ({
		id: 'schedule-trigger',
		name: 'Schedule Trigger',
		type: 'n8n-nodes-base.scheduleTrigger',
		typeVersion: 1,
		position: [0, 0] as [number, number],
		parameters: {},
	});

	const unknownNode = () => ({
		id: 'unknown-node',
		name: 'Unknown Node',
		type: 'n8n-nodes-community.chatBot',
		typeVersion: 1,
		position: [200, 0] as [number, number],
		parameters: {},
	});

	const unresolvableCredentialNode = () => ({
		id: 'http-node',
		name: 'HTTP Request',
		type: 'n8n-nodes-base.httpRequest',
		typeVersion: 1,
		position: [400, 0] as [number, number],
		parameters: {},
		credentials: {
			[PACKAGE_GITHUB_CREDENTIAL_TYPE]: { id: 'missing-cred', name: 'Missing GitHub' },
		},
	});

	it('fail (default) lists every missing pair and writes nothing', async () => {
		const owner = await createOwner();

		const importPromise = importPackage({
			user: owner,
			// create-stub so the rollback assertion below proves no stub was written either.
			credentialMissingMode: 'create-stub',
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflow({
						id: 'wf-alpha',
						name: 'Alpha',
						nodes: [scheduleTriggerNode(), unknownNode()],
					}),
					serializedWorkflow({
						id: 'wf-beta',
						name: 'Beta',
						nodes: [scheduleTriggerNode(), unknownNode(), unresolvableCredentialNode()],
					}),
					serializedWorkflow({
						id: 'wf-gamma',
						name: 'Gamma',
						// Known node type at a version this instance does not have.
						nodes: [{ ...serializedWorkflow().nodes[0], typeVersion: 9 }],
					}),
				],
				{ sourceId },
			),
		});
		await expect(importPromise).rejects.toBeInstanceOf(UnprocessableRequestError);
		await expect(importPromise).rejects.toMatchObject({
			meta: {
				issues: expect.arrayContaining([
					{
						type: 'missing-node-type',
						nodeType: 'n8n-nodes-community.chatBot',
						typeVersion: 1,
						usedBy: [
							{ kind: 'workflow', id: 'wf-alpha' },
							{ kind: 'workflow', id: 'wf-beta' },
						],
					},
					{
						type: 'missing-node-type',
						nodeType: 'n8n-nodes-base.manualTrigger',
						typeVersion: 9,
						usedBy: [{ kind: 'workflow', id: 'wf-gamma' }],
					},
				]),
			},
		});

		expect(await Container.get(WorkflowRepository).count()).toBe(0);
		expect(await Container.get(CredentialsRepository).count()).toBe(0);
	});

	it.each<WorkflowPublishingPolicyValue>([
		WorkflowPublishingPolicy.PublishAll,
		WorkflowPublishingPolicy.MatchSource,
	])(
		'import-anyway blocks publishing only the affected workflows under "%s"',
		async (publishingPolicy) => {
			const owner = await createOwner();

			const result = await importPackage({
				user: owner,
				missingNodeTypeMode: 'import-anyway',
				// The affected workflow also gets a stubbed credential: the reported
				// reason must still be missing-node-type (it takes precedence).
				credentialMissingMode: 'create-stub',
				publishingPolicy,
				packageBuffer: await buildImportPackageBuffer(
					[
						serializedWorkflow({
							id: 'wf-ok',
							name: 'Publishable',
							publishedVersionId: WIRE_VERSION_ID,
							nodes: [scheduleTriggerNode()],
						}),
						serializedWorkflow({
							id: 'wf-broken',
							name: 'Missing node type',
							publishedVersionId: WIRE_VERSION_ID,
							nodes: [scheduleTriggerNode(), unknownNode(), unresolvableCredentialNode()],
						}),
					],
					{ sourceId },
				),
			});

			const ok = result.workflows.find(({ sourceWorkflowId }) => sourceWorkflowId === 'wf-ok');
			const broken = result.workflows.find(
				({ sourceWorkflowId }) => sourceWorkflowId === 'wf-broken',
			);

			expect(ok?.activeVersionId).toEqual(expect.any(String));
			expect(ok?.publishing).toEqual({ state: 'published' });
			expect(broken?.activeVersionId).toBeNull();
			expect(broken?.publishing).toEqual({
				state: 'blocked',
				blockedReason: 'missing-node-type',
			});
		},
	);

	it.each(['fail', 'import-anyway'] as const)(
		'"%s" imports normally and respects the publishing policy when nothing is missing',
		async (missingNodeTypeMode) => {
			const owner = await createOwner();

			const result = await importPackage({
				user: owner,
				missingNodeTypeMode,
				publishingPolicy: WorkflowPublishingPolicy.PublishAll,
				packageBuffer: await buildImportPackageBuffer(
					[serializedWorkflow({ id: 'wf-fine', name: 'Fine', nodes: [scheduleTriggerNode()] })],
					{ sourceId },
				),
			});

			expect(result.workflows[0]?.publishing).toEqual({ state: 'published' });
			expect(result.workflows[0]?.activeVersionId).toEqual(expect.any(String));
		},
	);

	it('import-anyway keeps the prior published version active when an update has missing node types', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const active = await createActiveWorkflow({ name: 'Published workflow' }, personalProject);
		await Container.get(WorkflowRepository).update(active.id, {
			sourceWorkflowId: 'wf-broken-update',
		});
		const originalActiveVersionId = active.activeVersionId;
		expect(originalActiveVersionId).not.toBeNull();

		const result = await importPackage({
			user: owner,
			missingNodeTypeMode: 'import-anyway',
			conflictPolicy: ImportConflictPolicy.NewVersion,
			publishingPolicy: WorkflowPublishingPolicy.PreservePublishedState,
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflow({
						id: 'wf-broken-update',
						name: 'Published workflow updated',
						publishedVersionId: WIRE_VERSION_ID,
						nodes: [scheduleTriggerNode(), unknownNode()],
					}),
				],
				{ sourceId },
			),
		});

		const summary = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-broken-update',
		);

		expect(summary?.status).toBe('updated');
		expect(summary?.activeVersionId).toBe(originalActiveVersionId);
		expect(summary?.publishing).toEqual({
			state: 'unchanged',
			skippedPublishReason: 'missing-node-type',
		});

		const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: active.id });
		expect(stored.activeVersionId).toBe(originalActiveVersionId);
	});

	it('fail ignores missing node types in workflows the conflict policy skips', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const existing = await createWorkflow({ name: 'Already there' }, personalProject);
		await Container.get(WorkflowRepository).update(existing.id, {
			sourceWorkflowId: 'wf-skipped-broken',
		});

		const result = await importPackage({
			user: owner,
			conflictPolicy: ImportConflictPolicy.Skip,
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflow({
						id: 'wf-skipped-broken',
						name: 'Already there',
						nodes: [scheduleTriggerNode(), unknownNode()],
					}),
					serializedWorkflow({ id: 'wf-clean', name: 'Clean', nodes: [scheduleTriggerNode()] }),
				],
				{ sourceId },
			),
		});

		expect(result.workflows).toHaveLength(2);
		expect(
			result.workflows.find(({ sourceWorkflowId }) => sourceWorkflowId === 'wf-skipped-broken')
				?.status,
		).toBe('skipped');
		expect(
			result.workflows.find(({ sourceWorkflowId }) => sourceWorkflowId === 'wf-clean')?.status,
		).toBe('created');
	});
});
