import { EventService } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	createWorkflowWithHistory,
	linkUserToProject,
	setActiveVersion,
	shareWorkflowWithUsers,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import type { OperationContext, User } from '@n8n/db';
import { ProjectRepository, WorkflowRepository } from '@n8n/db';
import { WorkflowsConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import type { SecurityContext } from '@n8n/permissions';
import { jsonParse, type INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { RelayEventMap } from '@/events/maps/relay.event-map';
import { createMember, createOwner } from '@test-integration/db/users';
import { saveCredential } from '@test-integration/db/credentials';

import { PackageExportBlockedError } from '../entities/package-export.errors';
import { N8nPackagesService } from '../n8n-packages.service';
import { FORMAT_VERSION } from '../spec/constants';
import { readExport } from './utils/tar-support';
import type { UnpackedEntry } from './utils/tar-support';
import {
	buildVersionedWorkflow,
	buildWorkflowCallingSubWorkflow,
	buildWorkflowReferencingCredential,
	buildWorkflowUsingErrorWorkflow,
	credentialNode,
	executeWorkflowNode,
	noOpNode,
} from './utils/test-builders';

beforeAll(async () => {
	Container.get(WorkflowsConfig).ownersEnabled = true;
	await testModules.loadModules(['n8n-packages']);
	await testDb.init();
});

afterAll(async () => {
	await testDb.terminate();
});

beforeEach(async () => {
	// WorkflowEntity first: its activeVersionId points at WorkflowHistory.
	await testDb.truncate([
		'WorkflowEntity',
		'WorkflowHistory',
		'SharedWorkflow',
		'ProjectRelation',
		'Project',
	]);
});

function workflowFile(entries: UnpackedEntry[], target: string) {
	const file = entries.find((entry) => entry.name === `${target}/workflow.json`);
	if (!file) throw new Error(`missing ${target}/workflow.json`);
	return file.content.toString();
}

function workflowJson(entries: UnpackedEntry[], target: string) {
	return jsonParse<Record<string, unknown>>(workflowFile(entries, target));
}

function workflowMetadataJson(entries: UnpackedEntry[], target: string) {
	const file = entries.find((entry) => entry.name === `${target}/workflow-metadata.json`);
	if (!file) throw new Error(`missing ${target}/workflow-metadata.json`);
	return jsonParse<{ versionId: string; publishedVersionId: string | null }>(
		file.content.toString(),
	);
}

const nodeNames = (workflow: Record<string, unknown>) =>
	(workflow.nodes as INode[]).map((node) => node.name);

describe('workflow package export', () => {
	let service: N8nPackagesService;

	beforeAll(() => {
		service = Container.get(N8nPackagesService);
	});

	async function exportSingleWorkflow(
		user: User,
		workflowId: string,
		includeUserReferences?: boolean,
	) {
		const { stream } = await service.exportPackage({
			user,
			workflowIds: [workflowId],
			includeUserReferences,
		});
		return await readExport(stream);
	}

	describe('package contents', () => {
		it('emits a tar with manifest.json first and a workflow.json per requested workflow', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const workflow = await createWorkflow(
				{
					name: 'My Workflow',
					nodes: [
						{
							id: 'n1',
							name: 'Start',
							type: 'n8n-nodes-base.manualTrigger',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
						},
					],
					connections: {},
				},
				project,
			);

			const { manifest, entries } = await exportSingleWorkflow(owner, workflow.id);

			expect(entries[0].name).toBe('manifest.json');
			expect(manifest).toMatchObject({
				packageFormatVersion: FORMAT_VERSION,
				sourceN8nVersion: expect.any(String),
				sourceId: expect.any(String),
			});
			expect(manifest).not.toHaveProperty('exportedAt');
			expect(manifest.workflows).toEqual([
				{ id: workflow.id, name: 'My Workflow', target: expect.any(String), isArchived: false },
			]);

			const workflowFile = entries.find(
				(e) => e.name === `${manifest.workflows![0].target}/workflow.json`,
			);
			expect(workflowFile).toBeDefined();
			const serialized = JSON.parse(workflowFile!.content.toString());
			expect(serialized.id).toBe(workflow.id);
			expect(serialized.nodes).toHaveLength(1);
		});

		it('writes the version ids beside the workflow, and the archived flag inside it', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const workflow = await createWorkflow({ name: 'My Workflow' }, project);

			const { manifest, entries } = await exportSingleWorkflow(owner, workflow.id);
			const target = manifest.workflows![0].target;

			expect(workflowJson(entries, target)).not.toHaveProperty('versionId');
			expect(workflowJson(entries, target)).not.toHaveProperty('publishedVersionId');
			expect(workflowJson(entries, target).isArchived).toBe(false);
			expect(workflowMetadataJson(entries, target)).toEqual({
				versionId: workflow.versionId,
				publishedVersionId: null,
			});
		});

		it('emits the same workflow.json after the workflow is published', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const workflow = await createWorkflowWithHistory({ name: 'My Workflow' }, project);

			const before = await exportSingleWorkflow(owner, workflow.id);
			const target = before.manifest.workflows![0].target;

			await setActiveVersion(workflow.id, workflow.versionId);
			const after = await exportSingleWorkflow(owner, workflow.id);

			expect(workflowFile(after.entries, target)).toBe(workflowFile(before.entries, target));
			expect(workflowMetadataJson(after.entries, target)).toEqual({
				versionId: workflow.versionId,
				publishedVersionId: workflow.versionId,
			});
		});

		it('writes the owner email beside the workflow when asked, so a new owner does not change workflow.json', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const workflow = await createWorkflow({ name: 'My Workflow' }, project);
			const before = await exportSingleWorkflow(owner, workflow.id, true);
			const target = before.manifest.workflows![0].target;

			await Container.get(WorkflowRepository).update(workflow.id, { ownerUserId: owner.id });
			const after = await exportSingleWorkflow(owner, workflow.id, true);

			expect(workflowMetadataJson(before.entries, target)).toHaveProperty('ownerEmail', null);
			expect(workflowMetadataJson(after.entries, target)).toHaveProperty('ownerEmail', owner.email);
			expect(workflowFile(after.entries, target)).toBe(workflowFile(before.entries, target));
		});

		it('writes no owner email when owners are off, also when asked', async () => {
			const config = Container.get(WorkflowsConfig);
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const workflow = await createWorkflow({ name: 'My Workflow' }, project);
			await Container.get(WorkflowRepository).update(workflow.id, { ownerUserId: owner.id });

			config.ownersEnabled = false;
			const exported = await exportSingleWorkflow(owner, workflow.id, true).finally(() => {
				config.ownersEnabled = true;
			});

			const target = exported.manifest.workflows![0].target;
			expect(workflowMetadataJson(exported.entries, target)).not.toHaveProperty('ownerEmail');
		});

		it('exports an explicitly listed archived workflow under the default', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const workflow = await createWorkflow(
				{ name: 'Archived Workflow', nodes: [], connections: {} },
				project,
			);
			await Container.get(WorkflowRepository).update(workflow.id, { isArchived: true });

			const exported = await service.exportPackage({ user: owner, workflowIds: [workflow.id] });
			const exportedPackage = await readExport(exported.stream);

			expect(exportedPackage.manifest.workflows).toEqual([
				{ id: workflow.id, name: workflow.name, target: expect.any(String), isArchived: true },
			]);
			const content = workflowJson(
				exportedPackage.entries,
				exportedPackage.manifest.workflows![0].target,
			);
			expect(content.isArchived).toBe(true);
		});

		it('writes each workflow under a distinct slugged target', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const wfA = await createWorkflow({ name: 'Alpha', nodes: [], connections: {} }, project);
			const wfB = await createWorkflow({ name: 'Beta', nodes: [], connections: {} }, project);

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [wfA.id, wfB.id],
			});
			const { manifest, entries } = await readExport(stream);

			expect(manifest.workflows).toHaveLength(2);
			expect(manifest.workflows!.map((w) => w.id).sort()).toEqual([wfA.id, wfB.id].sort());
			expect(new Set(manifest.workflows!.map((w) => w.target)).size).toBe(2);

			for (const entry of manifest.workflows!) {
				expect(entries.find((e) => e.name === `${entry.target}/workflow.json`)).toBeDefined();
			}
		});

		it('folds node type usage into manifest.requirements.nodeTypes', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const trigger = (id: string) => ({
				id,
				name: `Trigger ${id}`,
				type: 'n8n-nodes-base.manualTrigger',
				typeVersion: 1,
				position: [0, 0] as [number, number],
				parameters: {},
			});
			const wfA = await createWorkflow(
				{ name: 'Alpha', nodes: [trigger('t1')], connections: {} },
				project,
			);
			const wfB = await createWorkflow(
				{
					name: 'Beta',
					nodes: [
						trigger('t2'),
						{
							id: 's1',
							name: 'Set',
							type: 'n8n-nodes-base.set',
							typeVersion: 3.4,
							position: [200, 0],
							parameters: {},
						},
					],
					connections: {},
				},
				project,
			);

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [wfA.id, wfB.id],
			});
			const { manifest } = await readExport(stream);

			expect(manifest.requirements).toEqual({
				nodeTypes: [
					{
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						usedBy: [
							{ kind: 'workflow', id: wfA.id },
							{ kind: 'workflow', id: wfB.id },
						],
					},
					{
						type: 'n8n-nodes-base.set',
						typeVersion: 3.4,
						usedBy: [{ kind: 'workflow', id: wfB.id }],
					},
				],
			});
		});

		it('disambiguates targets when two workflows share a name', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const wfA = await createWorkflow({ name: 'Duplicate', nodes: [], connections: {} }, project);
			const wfB = await createWorkflow({ name: 'Duplicate', nodes: [], connections: {} }, project);

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [wfA.id, wfB.id],
			});
			const { manifest, entries } = await readExport(stream);

			const targetsById = new Map(manifest.workflows!.map((w) => [w.id, w.target]));
			expect(targetsById.get(wfA.id)).toBeDefined();
			expect(targetsById.get(wfB.id)).toBeDefined();
			expect(targetsById.get(wfA.id)).not.toBe(targetsById.get(wfB.id));

			// Cross-paste guard: each target's workflow.json must serialize the
			// matching workflow id, proving slug collision didn't swap contents.
			for (const [id, target] of targetsById) {
				const file = entries.find((e) => e.name === `${target}/workflow.json`);
				expect(file).toBeDefined();
				expect(JSON.parse(file!.content.toString()).id).toBe(id);
			}
		});

		it('blocks workflow exports when workflow dependencies are not explicitly selected', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const workflowC = await createWorkflow(
				{ name: 'Workflow C', nodes: [], connections: {} },
				project,
			);
			const workflowB = await buildWorkflowCallingSubWorkflow({
				name: 'Workflow B',
				project,
				subWorkflowId: workflowC.id,
			});
			const workflowA = await buildWorkflowCallingSubWorkflow({
				name: 'Workflow A',
				project,
				subWorkflowId: workflowB.id,
			});

			const missingDependencyExport = service.exportPackage({
				user: owner,
				workflowIds: [workflowA.id],
			});
			await expect(missingDependencyExport).rejects.toThrow(PackageExportBlockedError);
			await expect(missingDependencyExport).rejects.toThrow(
				'2 workflow dependencies not included in the package',
			);

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [workflowA.id, workflowB.id, workflowC.id],
			});
			const { manifest, entries } = await readExport(stream);

			expect(manifest.workflows!.map(({ id }) => id).sort()).toEqual(
				[workflowA.id, workflowB.id, workflowC.id].sort(),
			);
			for (const entry of manifest.workflows!) {
				expect(entries.find((e) => e.name === `${entry.target}/workflow.json`)).toBeDefined();
			}
			expect(manifest.requirements?.workflows).toHaveLength(2);
			expect(manifest.requirements?.workflows).toEqual(
				expect.arrayContaining([
					{
						id: workflowB.id,
						name: workflowB.name,
						usedBy: [{ kind: 'workflow', id: workflowA.id }],
					},
					{
						id: workflowC.id,
						name: workflowC.name,
						usedBy: [{ kind: 'workflow', id: workflowB.id }],
					},
				]),
			);
		});

		it('blocks exports when a legacy Execute Sub-workflow node statically references a missing workflow', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const child = await createWorkflow(
				{ name: 'Legacy Child', nodes: [], connections: {} },
				project,
			);
			// Legacy v1 stores the sub-workflow id as a plain string, not a resource-locator.
			const parent = await createWorkflow(
				{
					name: 'Legacy Parent',
					nodes: [
						{
							id: 'execute-legacy',
							name: 'Execute Workflow',
							type: 'n8n-nodes-base.executeWorkflow',
							typeVersion: 1,
							position: [0, 0],
							parameters: { workflowId: child.id },
						},
					],
					connections: {},
				},
				project,
			);

			await expect(
				service.exportPackage({ user: owner, workflowIds: [parent.id] }),
			).rejects.toThrow(PackageExportBlockedError);
			await expect(
				service.exportPackage({ user: owner, workflowIds: [parent.id] }),
			).rejects.toThrow('workflow dependency not included in the package');

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [parent.id, child.id],
			});
			const { manifest } = await readExport(stream);

			expect(manifest.requirements).toEqual({
				workflows: [
					{ id: child.id, name: child.name, usedBy: [{ kind: 'workflow', id: parent.id }] },
				],
				nodeTypes: [
					{
						type: 'n8n-nodes-base.executeWorkflow',
						typeVersion: 1,
						usedBy: [{ kind: 'workflow', id: parent.id }],
					},
				],
			});
		});

		it('exports Tool Workflow requirements and blocks when the target workflow is missing', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const child = await createWorkflow(
				{ name: 'Tool Child', nodes: [], connections: {} },
				project,
			);
			const parent = await createWorkflow(
				{
					name: 'Tool Parent',
					nodes: [
						{
							id: 'tool-workflow',
							name: 'Call workflow',
							type: '@n8n/n8n-nodes-langchain.toolWorkflow',
							typeVersion: 2.2,
							position: [0, 0],
							parameters: {
								workflowId: { __rl: true, mode: 'list', value: child.id },
							},
						},
					],
					connections: {},
				},
				project,
			);

			await expect(
				service.exportPackage({ user: owner, workflowIds: [parent.id] }),
			).rejects.toThrow(PackageExportBlockedError);
			await expect(
				service.exportPackage({ user: owner, workflowIds: [parent.id] }),
			).rejects.toThrow('workflow dependency not included in the package');

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [parent.id, child.id],
			});
			const { manifest } = await readExport(stream);

			expect(manifest.requirements).toEqual({
				workflows: [
					{ id: child.id, name: child.name, usedBy: [{ kind: 'workflow', id: parent.id }] },
				],
				nodeTypes: [
					{
						type: '@n8n/n8n-nodes-langchain.toolWorkflow',
						typeVersion: 2.2,
						usedBy: [{ kind: 'workflow', id: parent.id }],
					},
				],
			});
		});

		it('exports error workflow requirements and blocks when the target workflow is missing', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const errorHandler = await createWorkflow(
				{ name: 'Error Handler', nodes: [], connections: {} },
				project,
			);
			const parent = await buildWorkflowUsingErrorWorkflow({
				name: 'Parent',
				project,
				errorWorkflowId: errorHandler.id,
			});

			await expect(
				service.exportPackage({ user: owner, workflowIds: [parent.id] }),
			).rejects.toThrow(PackageExportBlockedError);
			await expect(
				service.exportPackage({ user: owner, workflowIds: [parent.id] }),
			).rejects.toThrow('workflow dependency not included in the package');

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [parent.id, errorHandler.id],
			});
			const { manifest } = await readExport(stream);

			expect(manifest.requirements).toEqual({
				workflows: [
					{
						id: errorHandler.id,
						name: errorHandler.name,
						usedBy: [{ kind: 'workflow', id: parent.id }],
					},
				],
			});
		});

		it('groups workflow requirements by referenced workflow', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const child = await createWorkflow(
				{ name: 'Shared Child', nodes: [], connections: {} },
				project,
			);
			const parentA = await buildWorkflowCallingSubWorkflow({
				name: 'Parent A',
				project,
				subWorkflowId: child.id,
			});
			const parentB = await buildWorkflowCallingSubWorkflow({
				name: 'Parent B',
				project,
				subWorkflowId: child.id,
			});

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [parentA.id, parentB.id, child.id],
			});
			const { manifest } = await readExport(stream);
			const expectedUsedBy = manifest
				.workflows!.map(({ id }) => id)
				.filter((id) => id === parentA.id || id === parentB.id)
				.map((id) => ({ kind: 'workflow', id }));

			expect(manifest.requirements).toEqual({
				workflows: [{ id: child.id, name: child.name, usedBy: expectedUsedBy }],
				nodeTypes: [
					{
						type: 'n8n-nodes-base.executeWorkflow',
						typeVersion: 1,
						usedBy: [
							{ kind: 'workflow', id: parentA.id },
							{ kind: 'workflow', id: parentB.id },
						],
					},
				],
			});
		});

		it('treats fail policy like the default for missing static sub-workflows', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const child = await createWorkflow({ name: 'Child', nodes: [], connections: {} }, project);
			const parent = await buildWorkflowCallingSubWorkflow({
				name: 'Parent',
				project,
				subWorkflowId: child.id,
			});

			await expect(
				service.exportPackage({
					user: owner,
					workflowIds: [parent.id],
					dependencyPolicy: 'fail',
				}),
			).rejects.toThrow(PackageExportBlockedError);
		});

		it('auto-includes transitive static sub-workflows and their requirements', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const credential = await saveCredential(
				{ name: 'Linear API', type: 'httpHeaderAuth', data: { name: 'X-Auth', value: 'secret' } },
				{ project, role: 'credential:owner' },
			);
			const workflowC = await buildWorkflowReferencingCredential({
				name: 'Workflow C',
				project,
				credential,
			});
			const workflowB = await buildWorkflowCallingSubWorkflow({
				name: 'Workflow B',
				project,
				subWorkflowId: workflowC.id,
			});
			const workflowA = await buildWorkflowCallingSubWorkflow({
				name: 'Workflow A',
				project,
				subWorkflowId: workflowB.id,
			});

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [workflowA.id],
				dependencyPolicy: 'include-in-package',
			});
			const { manifest, entries } = await readExport(stream);

			expect(manifest.workflows!.map(({ id }) => id).sort()).toEqual(
				[workflowA.id, workflowB.id, workflowC.id].sort(),
			);
			for (const entry of manifest.workflows!) {
				expect(entry.target).toMatch(/^workflows\//);
				expect(entries.find((e) => e.name === `${entry.target}/workflow.json`)).toBeDefined();
			}
			expect(manifest.requirements?.credentials).toEqual([
				{
					id: credential.id,
					name: credential.name,
					type: 'httpHeaderAuth',
					usedBy: [{ kind: 'workflow', id: workflowC.id }],
				},
			]);
			expect(manifest.requirements?.workflows).toEqual([
				{
					id: workflowB.id,
					name: workflowB.name,
					usedBy: [{ kind: 'workflow', id: workflowA.id }],
				},
				{
					id: workflowC.id,
					name: workflowC.name,
					usedBy: [{ kind: 'workflow', id: workflowB.id }],
				},
			]);
		});

		it('adds the login of the operation context to the export event', async () => {
			const owner = await createOwner();
			const workflow = await createWorkflow({ name: 'Login', nodes: [], connections: {} }, owner);
			const emitSpy = vi.spyOn(Container.get(EventService), 'emit');
			const ctx: OperationContext = {
				security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
			};

			try {
				await service.exportPackage({ user: owner, ctx, workflowIds: [workflow.id] });

				const exportedEvents = emitSpy.mock.calls.filter(
					([name]) => name === 'n8n-package-exported',
				);
				expect(exportedEvents).toHaveLength(1);
				expect((exportedEvents[0][1] as RelayEventMap['n8n-package-exported']).loginId).toBe(
					'login-1',
				);
			} finally {
				emitSpy.mockRestore();
			}
		});

		it('emits all exported workflow IDs when static sub-workflows are auto-included', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const child = await createWorkflow({ name: 'Child', nodes: [], connections: {} }, project);
			const parent = await buildWorkflowCallingSubWorkflow({
				name: 'Parent',
				project,
				subWorkflowId: child.id,
			});
			const emitSpy = vi.spyOn(Container.get(EventService), 'emit');

			try {
				await service.exportPackage({
					user: owner,
					workflowIds: [parent.id],
					dependencyPolicy: 'include-in-package',
				});

				const exportedEvents = emitSpy.mock.calls.filter(
					([name]) => name === 'n8n-package-exported',
				);
				expect(exportedEvents).toHaveLength(1);
				const payload = exportedEvents[0][1] as RelayEventMap['n8n-package-exported'];
				expect(payload.workflowIds?.sort()).toEqual([parent.id, child.id].sort());
			} finally {
				emitSpy.mockRestore();
			}
		});

		it('auto-includes circular static sub-workflows once each', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const workflowA = await createWorkflow(
				{ name: 'Workflow A', nodes: [], connections: {} },
				project,
			);
			const workflowB = await buildWorkflowCallingSubWorkflow({
				name: 'Workflow B',
				project,
				subWorkflowId: workflowA.id,
			});
			workflowA.nodes = [
				{
					id: 'execute-b',
					name: 'Execute B',
					type: 'n8n-nodes-base.executeWorkflow',
					typeVersion: 1,
					position: [0, 0],
					parameters: { workflowId: { __rl: true, mode: 'list', value: workflowB.id } },
				},
			];
			await Container.get(WorkflowRepository).save(workflowA);

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [workflowA.id],
				dependencyPolicy: 'include-in-package',
			});
			const { manifest, entries } = await readExport(stream);

			expect(manifest.workflows!.map(({ id }) => id).sort()).toEqual(
				[workflowA.id, workflowB.id].sort(),
			);
			expect(entries.filter((e) => e.name.endsWith('/workflow.json'))).toHaveLength(2);
		});

		it('allows circular sub-workflow references when both workflows are selected', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const workflowA = await createWorkflow(
				{ name: 'Workflow A', nodes: [], connections: {} },
				project,
			);
			const workflowB = await buildWorkflowCallingSubWorkflow({
				name: 'Workflow B',
				project,
				subWorkflowId: workflowA.id,
			});
			workflowA.nodes = [
				{
					id: 'execute-b',
					name: 'Execute B',
					type: 'n8n-nodes-base.executeWorkflow',
					typeVersion: 1,
					position: [0, 0],
					parameters: { workflowId: { __rl: true, mode: 'list', value: workflowB.id } },
				},
			];
			await Container.get(WorkflowRepository).save(workflowA);

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [workflowA.id, workflowB.id],
			});
			const { manifest } = await readExport(stream);

			expect(manifest.workflows!.map(({ id }) => id).sort()).toEqual(
				[workflowA.id, workflowB.id].sort(),
			);
			expect(manifest.requirements?.workflows).toEqual([
				{
					id: workflowB.id,
					name: workflowB.name,
					usedBy: [{ kind: 'workflow', id: workflowA.id }],
				},
				{
					id: workflowA.id,
					name: workflowA.name,
					usedBy: [{ kind: 'workflow', id: workflowB.id }],
				},
			]);
		});
	});

	describe('reference-only missing dependency policy', () => {
		async function exportReferenceOnly(user: User, workflowIds: string[]) {
			const { stream } = await service.exportPackage({
				user,
				workflowIds,
				dependencyPolicy: 'reference-only',
			});
			return await readExport(stream);
		}

		it('lists a missing sub-workflow as a requirement instead of failing', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const child = await createWorkflow({ name: 'Child', nodes: [], connections: {} }, project);
			const parent = await buildWorkflowCallingSubWorkflow({
				name: 'Parent',
				project,
				subWorkflowId: child.id,
			});

			const { manifest, entries } = await exportReferenceOnly(owner, [parent.id]);

			expect(manifest.workflows).toEqual([
				{ id: parent.id, name: 'Parent', target: expect.any(String), isArchived: false },
			]);
			expect(manifest.requirements?.workflows).toEqual([
				{ id: child.id, name: child.name, usedBy: [{ kind: 'workflow', id: parent.id }] },
			]);
			// Only the parent's workflow.json travels; the referenced child stays out.
			expect(entries.filter((e) => e.name.endsWith('/workflow.json'))).toHaveLength(1);
		});

		it('does not bundle or require credentials used only by a referenced sub-workflow', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const credential = await saveCredential(
				{ name: 'Child API', type: 'httpHeaderAuth', data: { name: 'X-Auth', value: 'secret' } },
				{ project, role: 'credential:owner' },
			);
			const child = await buildWorkflowReferencingCredential({
				name: 'Child',
				project,
				credential,
			});
			const parent = await buildWorkflowCallingSubWorkflow({
				name: 'Parent',
				project,
				subWorkflowId: child.id,
			});

			const { manifest, entries } = await exportReferenceOnly(owner, [parent.id]);

			expect(manifest.credentials).toBeUndefined();
			expect(manifest.requirements?.credentials).toBeUndefined();
			expect(entries.some((e) => e.name.includes('credential'))).toBe(false);
			expect(manifest.requirements?.workflows).toEqual([
				{ id: child.id, name: child.name, usedBy: [{ kind: 'workflow', id: parent.id }] },
			]);
		});

		it('keeps a credential shared with a referenced sub-workflow, attributed to the exported workflow only', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const credential = await saveCredential(
				{ name: 'Shared API', type: 'httpHeaderAuth', data: { name: 'X-Auth', value: 'secret' } },
				{ project, role: 'credential:owner' },
			);
			const child = await buildWorkflowReferencingCredential({
				name: 'Child',
				project,
				credential,
			});
			const parent = await createWorkflow(
				{
					name: 'Parent',
					nodes: [
						executeWorkflowNode(child.id),
						{
							id: 'http',
							name: 'HTTP',
							type: 'n8n-nodes-base.httpRequest',
							typeVersion: 1,
							position: [200, 0],
							parameters: {},
							credentials: {
								[credential.type]: { id: credential.id, name: credential.name },
							},
						},
					],
					connections: {},
				},
				project,
			);

			const { manifest } = await exportReferenceOnly(owner, [parent.id]);

			expect(manifest.requirements?.credentials).toEqual([
				{
					id: credential.id,
					name: credential.name,
					type: credential.type,
					usedBy: [{ kind: 'workflow', id: parent.id }],
				},
			]);
			expect(manifest.requirements?.workflows).toEqual([
				{ id: child.id, name: child.name, usedBy: [{ kind: 'workflow', id: parent.id }] },
			]);
		});

		it('references a self-calling sub-workflow once and exports the requested workflow normally', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const brie = await createWorkflow({ name: 'BRIE', nodes: [], connections: {} }, project);
			brie.nodes = [executeWorkflowNode(brie.id)];
			await Container.get(WorkflowRepository).save(brie);
			const cheddar = await buildWorkflowCallingSubWorkflow({
				name: 'CHEDDAR',
				project,
				subWorkflowId: brie.id,
			});

			const { manifest, entries } = await exportReferenceOnly(owner, [cheddar.id]);

			expect(manifest.workflows).toEqual([
				{ id: cheddar.id, name: 'CHEDDAR', target: expect.any(String), isArchived: false },
			]);
			expect(manifest.requirements?.workflows).toEqual([
				{ id: brie.id, name: 'BRIE', usedBy: [{ kind: 'workflow', id: cheddar.id }] },
			]);
			expect(entries.filter((e) => e.name.endsWith('/workflow.json'))).toHaveLength(1);
		});

		it('lists only direct references, not the referenced workflows own dependencies', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const workflowC = await createWorkflow(
				{ name: 'Workflow C', nodes: [], connections: {} },
				project,
			);
			const workflowB = await buildWorkflowCallingSubWorkflow({
				name: 'Workflow B',
				project,
				subWorkflowId: workflowC.id,
			});
			const workflowA = await buildWorkflowCallingSubWorkflow({
				name: 'Workflow A',
				project,
				subWorkflowId: workflowB.id,
			});

			const { manifest } = await exportReferenceOnly(owner, [workflowA.id]);

			expect(manifest.requirements?.workflows).toEqual([
				{
					id: workflowB.id,
					name: workflowB.name,
					usedBy: [{ kind: 'workflow', id: workflowA.id }],
				},
			]);
		});

		it('omits the name when the referenced workflow is not accessible to the exporting user', async () => {
			const owner = await createOwner();
			const ownerProject = await createTeamProject('Owner Project', owner);
			const foreignWorkflow = await createWorkflow(
				{ name: 'Foreign', nodes: [], connections: {} },
				ownerProject,
			);
			const member = await createMember();
			const memberPersonal = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
				member.id,
			);
			const parent = await buildWorkflowCallingSubWorkflow({
				name: 'Parent',
				project: memberPersonal,
				subWorkflowId: foreignWorkflow.id,
			});

			const { manifest } = await exportReferenceOnly(member, [parent.id]);

			expect(manifest.requirements?.workflows).toEqual([
				{ id: foreignWorkflow.id, usedBy: [{ kind: 'workflow', id: parent.id }] },
			]);
			expect(manifest.requirements?.workflows?.[0]).not.toHaveProperty('name');
		});

		it('still lists references that are satisfied inside the package', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const child = await createWorkflow({ name: 'Child', nodes: [], connections: {} }, project);
			const parent = await buildWorkflowCallingSubWorkflow({
				name: 'Parent',
				project,
				subWorkflowId: child.id,
			});

			const { manifest, entries } = await exportReferenceOnly(owner, [parent.id, child.id]);

			expect(manifest.workflows!.map(({ id }) => id).sort()).toEqual([parent.id, child.id].sort());
			expect(entries.filter((e) => e.name.endsWith('/workflow.json'))).toHaveLength(2);
			expect(manifest.requirements?.workflows).toEqual([
				{ id: child.id, name: child.name, usedBy: [{ kind: 'workflow', id: parent.id }] },
			]);
		});

		it('lists a missing error workflow as a requirement instead of failing', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const errorHandler = await createWorkflow(
				{ name: 'Error Handler', nodes: [], connections: {} },
				project,
			);
			const parent = await buildWorkflowUsingErrorWorkflow({
				name: 'Parent',
				project,
				errorWorkflowId: errorHandler.id,
			});

			const { manifest } = await exportReferenceOnly(owner, [parent.id]);

			expect(manifest.workflows).toEqual([
				{ id: parent.id, name: 'Parent', target: expect.any(String), isArchived: false },
			]);
			expect(manifest.requirements?.workflows).toEqual([
				{
					id: errorHandler.id,
					name: errorHandler.name,
					usedBy: [{ kind: 'workflow', id: parent.id }],
				},
			]);
		});
	});

	describe('workflow version policy', () => {
		it.each(['latest', 'published-strict'] as const)(
			'exports a single-version workflow under %s',
			async (versionPolicy) => {
				const owner = await createOwner();
				const project = await createTeamProject('Project A', owner);
				const { workflow } = await buildVersionedWorkflow({
					name: 'Single version',
					project,
					versions: [[noOpNode('v1')]],
					publishedVersion: 0,
				});

				const { stream } = await service.exportPackage({
					user: owner,
					workflowIds: [workflow.id],
					versionPolicy,
				});
				const { manifest, entries } = await readExport(stream);

				expect(manifest.workflows).toHaveLength(1);
				expect(nodeNames(workflowJson(entries, manifest.workflows![0].target))).toEqual(['v1']);
			},
		);

		it('exports the latest version by default even when an older version is published', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const { workflow, versionIds } = await buildVersionedWorkflow({
				name: 'Published but edited',
				project,
				versions: [[noOpNode('v1')], [noOpNode('v2')], [noOpNode('v3')]],
				publishedVersion: 1,
			});

			const { stream } = await service.exportPackage({ user: owner, workflowIds: [workflow.id] });
			const { manifest, entries } = await readExport(stream);

			const target = manifest.workflows![0].target;
			const exported = workflowJson(entries, target);
			expect(nodeNames(exported)).toEqual(['v3']);
			// The metadata file still names the live version, which this package does not carry.
			expect(workflowMetadataJson(entries, target)).toEqual({
				versionId: versionIds[2],
				publishedVersionId: versionIds[1],
			});
		});

		it('exports the published version rather than the draft', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const { workflow, versionIds } = await buildVersionedWorkflow({
				name: 'Published but edited',
				project,
				versions: [[noOpNode('v1')], [noOpNode('v2')], [noOpNode('v3')]],
				publishedVersion: 0,
				settings: { executionOrder: 'v1', timezone: 'Europe/Berlin' },
			});

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [workflow.id],
				versionPolicy: 'published-strict',
			});
			const { manifest, entries } = await readExport(stream);

			const target = manifest.workflows![0].target;
			const exported = workflowJson(entries, target);
			expect(nodeNames(exported)).toEqual(['v1']);
			expect(workflowMetadataJson(entries, target)).toEqual({
				versionId: versionIds[0],
				publishedVersionId: versionIds[0],
			});
			// Workflow history carries no settings, so they always come from the draft.
			expect(exported.settings).toEqual({ executionOrder: 'v1', timezone: 'Europe/Berlin' });
		});

		it('aborts under published-strict when a workflow has no published version', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const { workflow } = await buildVersionedWorkflow({
				name: 'Never published',
				project,
				versions: [[noOpNode('v1')], [noOpNode('v2')]],
			});

			await expect(
				service.exportPackage({
					user: owner,
					workflowIds: [workflow.id],
					versionPolicy: 'published-strict',
				}),
			).rejects.toThrow('1 workflow(s) have no published version. Export aborted.');
		});

		it('falls back to the draft for unpublished workflows under prefer-published', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const { workflow: published } = await buildVersionedWorkflow({
				name: 'Published',
				project,
				versions: [[noOpNode('published-v1')], [noOpNode('published-v2')]],
				publishedVersion: 0,
			});
			const { workflow: unpublished } = await buildVersionedWorkflow({
				name: 'Never published',
				project,
				versions: [[noOpNode('draft-v1')], [noOpNode('draft-v2')]],
			});

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [published.id, unpublished.id],
				versionPolicy: 'prefer-published',
			});
			const { manifest, entries } = await readExport(stream);

			expect(manifest.workflows).toHaveLength(2);
			expect(
				manifest.workflows!.map(({ target }) => nodeNames(workflowJson(entries, target))),
			).toEqual([['published-v1'], ['draft-v2']]);
		});

		it('leaves unpublished workflows out of the package under ignore-unpublished', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const { workflow: published } = await buildVersionedWorkflow({
				name: 'Published',
				project,
				versions: [[noOpNode('published-v1')], [noOpNode('published-v2')]],
				publishedVersion: 0,
			});
			const { workflow: unpublished } = await buildVersionedWorkflow({
				name: 'Never published',
				project,
				versions: [[noOpNode('draft-v1')]],
			});

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [published.id, unpublished.id],
				versionPolicy: 'ignore-unpublished',
			});
			const { manifest, entries } = await readExport(stream);

			expect(manifest.workflows!.map(({ id }) => id)).toEqual([published.id]);
			expect(entries.filter((e) => e.name.endsWith('/workflow.json'))).toHaveLength(1);
		});

		it('names the unpublished sub-workflow when auto-include meets ignore-unpublished', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const { workflow: child } = await buildVersionedWorkflow({
				name: 'Unpublished helper',
				project,
				versions: [[noOpNode('child-v1')]],
			});
			const { workflow: parent } = await buildVersionedWorkflow({
				name: 'Published caller',
				project,
				versions: [[executeWorkflowNode(child.id)]],
				publishedVersion: 0,
			});

			await expect(
				service.exportPackage({
					user: owner,
					workflowIds: [parent.id],
					versionPolicy: 'ignore-unpublished',
					dependencyPolicy: 'include-in-package',
				}),
			).rejects.toThrow('1 sub-workflow dependency has no published version. Export aborted.');
		});

		it('bundles the credentials the exported version references, not the draft ones', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const publishedCredential = await saveCredential(
				{ name: 'Published cred', type: 'httpHeaderAuth', data: { name: 'X', value: 'y' } },
				{ project, role: 'credential:owner' },
			);
			const draftCredential = await saveCredential(
				{ name: 'Draft cred', type: 'httpHeaderAuth', data: { name: 'X', value: 'y' } },
				{ project, role: 'credential:owner' },
			);
			const { workflow } = await buildVersionedWorkflow({
				name: 'Swapped credential',
				project,
				versions: [[credentialNode(publishedCredential)], [credentialNode(draftCredential)]],
				publishedVersion: 0,
			});

			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [workflow.id],
				versionPolicy: 'published-strict',
			});
			const { manifest } = await readExport(stream);

			expect(manifest.credentials!.map(({ id }) => id)).toEqual([publishedCredential.id]);
			expect(manifest.requirements?.credentials).toEqual([
				{
					id: publishedCredential.id,
					name: publishedCredential.name,
					type: 'httpHeaderAuth',
					usedBy: [{ kind: 'workflow', id: workflow.id }],
				},
			]);
		});
	});

	describe('authorization', () => {
		it('Lists count of workflows inaccessible', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const wf = await createWorkflow({ name: 'Alpha', nodes: [], connections: {} }, project);

			await expect(
				service.exportPackage({
					user: owner,
					workflowIds: [wf.id, 'missing-1', 'missing-2'],
				}),
			).rejects.toThrow('2 workflow(s) not found or not accessible. Export aborted.');
		});

		it('denies a caller with no access', async () => {
			// Unauthorized and truly-missing ids surface with the same message so a caller
			// can't probe whether a workflow exists outside their permission scope.
			const owner = await createOwner();
			const ownerProject = await createTeamProject('Owner Project', owner);
			const ownerWorkflow = await createWorkflow(
				{ name: 'Owners Workflow', nodes: [], connections: {} },
				ownerProject,
			);
			const outsider = await createMember();

			await expect(
				service.exportPackage({ user: outsider, workflowIds: [ownerWorkflow.id] }),
			).rejects.toThrow('1 workflow(s) not found or not accessible. Export aborted.');
		});

		it('fails the whole batch and only names the inaccessible ids when mixed with accessible ones', async () => {
			const owner = await createOwner();
			const ownerProject = await createTeamProject('Owner Project', owner);
			const ownerWorkflow = await createWorkflow(
				{ name: 'Owner Only', nodes: [], connections: {} },
				ownerProject,
			);
			const member = await createMember();
			const memberPersonal = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
				member.id,
			);
			const memberWorkflow = await createWorkflow(
				{ name: 'Member Workflow', nodes: [], connections: {} },
				memberPersonal,
			);

			const error = (await service
				.exportPackage({
					user: member,
					workflowIds: [memberWorkflow.id, ownerWorkflow.id],
				})
				.catch((e: Error) => e)) as Error;

			expect(error).toBeInstanceOf(Error);
			expect(error.message).toContain('1 workflow(s) not found or not accessible. Export aborted.');
		});

		it("denies one member access to another member's personal workflow", async () => {
			const memberA = await createMember();
			const memberB = await createMember();
			const memberAPersonal = await Container.get(
				ProjectRepository,
			).getPersonalProjectForUserOrFail(memberA.id);
			const wf = await createWorkflow(
				{ name: 'Member A Workflow', nodes: [], connections: {} },
				memberAPersonal,
			);

			await expect(service.exportPackage({ user: memberB, workflowIds: [wf.id] })).rejects.toThrow(
				'1 workflow(s) not found or not accessible. Export aborted.',
			);
		});

		it('denies a member access to a workflow shared only with someone else', async () => {
			const owner = await createOwner();
			const ownerProject = await createTeamProject('Source Project', owner);
			const wf = await createWorkflow(
				{ name: 'Shared Workflow', nodes: [], connections: {} },
				ownerProject,
			);
			const sharee = await createMember();
			const bystander = await createMember();
			await shareWorkflowWithUsers(wf, [sharee]);

			await expect(
				service.exportPackage({ user: bystander, workflowIds: [wf.id] }),
			).rejects.toThrow('1 workflow(s) not found or not accessible. Export aborted.');
		});

		it('allows a personal-project owner to export their own workflows', async () => {
			const member = await createMember();
			const personal = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
				member.id,
			);
			const wf = await createWorkflow(
				{ name: 'Member Workflow', nodes: [], connections: {} },
				personal,
			);

			const { manifest } = await exportSingleWorkflow(member, wf.id);
			expect(manifest.workflows![0].id).toBe(wf.id);
		});

		it('allows a project editor to export team project workflows', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Editor Project', owner);
			const editor = await createMember();
			await linkUserToProject(editor, project, 'project:editor');
			const wf = await createWorkflow({ name: 'Editable', nodes: [], connections: {} }, project);

			const { manifest } = await exportSingleWorkflow(editor, wf.id);
			expect(manifest.workflows![0].id).toBe(wf.id);
		});

		it('allows a project viewer to export team project workflows', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Viewer Project', owner);
			const viewer = await createMember();
			await linkUserToProject(viewer, project, 'project:viewer');
			const wf = await createWorkflow({ name: 'Viewable', nodes: [], connections: {} }, project);

			const { manifest } = await exportSingleWorkflow(viewer, wf.id);
			expect(manifest.workflows![0].id).toBe(wf.id);
		});

		it("allows a global owner to export a team project's workflows without being a member", async () => {
			// Global owners bypass the per-project scope check, so the typical operator
			// path — exporting a workflow from a project they have no relation to — must work.
			const projectAdmin = await createMember();
			const project = await createTeamProject('Foreign Project', projectAdmin);
			const wf = await createWorkflow(
				{ name: 'Foreign Workflow', nodes: [], connections: {} },
				project,
			);
			const globalOwner = await createOwner();

			const { manifest } = await exportSingleWorkflow(globalOwner, wf.id);
			expect(manifest.workflows![0].id).toBe(wf.id);
		});

		it('allows a direct-share recipient to export the shared workflow', async () => {
			const owner = await createOwner();
			const ownerProject = await createTeamProject('Source Project', owner);
			const wf = await createWorkflow(
				{ name: 'Shared Workflow', nodes: [], connections: {} },
				ownerProject,
			);
			const sharee = await createMember();
			await shareWorkflowWithUsers(wf, [sharee]);

			const { manifest } = await exportSingleWorkflow(sharee, wf.id);
			expect(manifest.workflows![0].id).toBe(wf.id);
		});
	});
});
