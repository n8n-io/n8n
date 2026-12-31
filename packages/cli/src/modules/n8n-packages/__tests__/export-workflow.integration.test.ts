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

	async function exportSingleWorkflow(user: User, workflowId: string) {
		const { stream } = await service.exportPackage({ user, workflowIds: [workflowId] });
		return await readExport(stream);
	}

	describe('package contents', () => {
		it('emits a tar with manifest.json first and a workflow.json per requested workflow', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const workflow = await createWorkflow(
				{
					name: 'My Workflow',
					description: 'Syncs orders',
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

			const target = manifest.workflows![0].target;
			const serialized = workflowJson(entries, target);
			expect(serialized).toMatchObject({
				id: workflow.id,
				isArchived: false,
				description: 'Syncs orders',
			});
			expect(serialized.nodes).toHaveLength(1);
			expect(serialized).not.toHaveProperty('versionId');
			expect(serialized).not.toHaveProperty('publishedVersionId');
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

			expect(manifest.workflows!.map(({ id }) => id).sort()).toEqual([wfA.id, wfB.id].sort());
			for (const { id, target } of manifest.workflows!) {
				expect(workflowJson(entries, target).id).toBe(id);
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
				expect(workflowJson(entries, entry.target).id).toBe(entry.id);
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

		it('requires selection of the error workflow unless references are allowed', async () => {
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

			const request = { user: owner, workflowIds: [parent.id] };
			const blocked = service.exportPackage(request);
			await expect(blocked).rejects.toThrow(PackageExportBlockedError);
			await expect(blocked).rejects.toThrow('workflow dependency not included in the package');
			const external = await service.exportPackage({
				...request,
				dependencyPolicy: 'reference-only',
			});
			const reference = await readExport(external.stream);
			expect(reference.manifest.workflows?.map(({ id }) => id)).toEqual([parent.id]);
			const { stream } = await service.exportPackage({
				user: owner,
				workflowIds: [parent.id, errorHandler.id],
			});
			const { manifest } = await readExport(stream);

			expect(reference.manifest.requirements).toEqual(manifest.requirements);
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

			const emit = vi.spyOn(Container.get(EventService), 'emit');
			const ctx: OperationContext = {
				security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
			};
			const { stream } = await service.exportPackage({
				ctx,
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
				expect(workflowJson(entries, entry.target).id).toBe(entry.id);
			}
			const events = emit.mock.calls.filter(([name]) => name === 'n8n-package-exported');
			expect(events).toHaveLength(1);
			const payload = events[0][1] as RelayEventMap['n8n-package-exported'];
			expect(payload.loginId).toBe('login-1');
			expect(payload.workflowIds?.slice().sort()).toEqual(
				[workflowA.id, workflowB.id, workflowC.id].sort(),
			);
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

		it('lists only the direct reference and leaves out what the referenced workflow needs', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Project A', owner);
			const credential = await saveCredential(
				{ name: 'Child API', type: 'httpHeaderAuth', data: { name: 'X-Auth', value: 'secret' } },
				{ project, role: 'credential:owner' },
			);
			const grandchild = await createWorkflow(
				{ name: 'Grandchild', nodes: [], connections: {} },
				project,
			);
			const child = await createWorkflow(
				{
					name: 'Child',
					nodes: [credentialNode(credential), executeWorkflowNode(grandchild.id)],
					connections: {},
				},
				project,
			);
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
			expect(manifest.credentials).toBeUndefined();
			expect(manifest.requirements?.credentials).toBeUndefined();
			expect(entries.some((e) => e.name.includes('credential'))).toBe(false);
		});

		it('attributes shared credentials only to selected workflows and retains internal references', async () => {
			const owner = await createOwner();
			const project = await createTeamProject('Team', owner);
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
					nodes: [executeWorkflowNode(child.id), credentialNode(credential)],
					connections: {},
				},
				project,
			);
			const reference = {
				id: child.id,
				name: child.name,
				usedBy: [{ kind: 'workflow', id: parent.id }],
			};
			const external = await exportReferenceOnly(owner, [parent.id]);
			expect(external.manifest.requirements?.credentials).toEqual([
				{
					id: credential.id,
					name: credential.name,
					type: credential.type,
					usedBy: [{ kind: 'workflow', id: parent.id }],
				},
			]);
			expect(external.manifest.requirements?.workflows).toEqual([reference]);
			const included = await exportReferenceOnly(owner, [parent.id, child.id]);
			expect(included.manifest.workflows?.map(({ id }) => id).sort()).toEqual(
				[parent.id, child.id].sort(),
			);
			expect(included.manifest.requirements?.workflows).toEqual([reference]);
			expect(included.manifest.requirements?.credentials?.[0].usedBy).toEqual(
				expect.arrayContaining([
					{ kind: 'workflow', id: parent.id },
					{ kind: 'workflow', id: child.id },
				]),
			);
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
	});

	describe('workflow version policy', () => {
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
		it('aborts a mixed export and reports only the number of unavailable workflows', async () => {
			const ownerProject = await createTeamProject('Owner Project', await createOwner());
			const inaccessible = await createWorkflow({ name: 'Owner Only' }, ownerProject);
			const member = await createMember();
			const personal = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
				member.id,
			);
			const accessible = await createWorkflow({ name: 'Member Workflow' }, personal);
			const emit = vi.spyOn(Container.get(EventService), 'emit');

			await expect(
				service.exportPackage({
					user: member,
					workflowIds: [accessible.id, inaccessible.id, 'missing'],
				}),
			).rejects.toMatchObject({
				message: '2 workflow(s) not found or not accessible. Export aborted.',
			});
			expect(emit).not.toHaveBeenCalledWith('n8n-package-exported', expect.anything());
		});

		it('allows the owner to export a personal workflow and denies another member', async () => {
			const memberA = await createMember();
			const memberB = await createMember();
			const memberAPersonal = await Container.get(
				ProjectRepository,
			).getPersonalProjectForUserOrFail(memberA.id);
			const wf = await createWorkflow(
				{ name: 'Member A Workflow', nodes: [], connections: {} },
				memberAPersonal,
			);

			const { manifest } = await exportSingleWorkflow(memberA, wf.id);
			expect(manifest.workflows?.map(({ id }) => id)).toEqual([wf.id]);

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

		it.each(['project:editor', 'project:viewer'] as const)(
			'allows a %s to export team workflows',
			async (role) => {
				const project = await createTeamProject('Team', await createOwner());
				const member = await createMember();
				await linkUserToProject(member, project, role);
				const workflow = await createWorkflow({ name: 'Report' }, project);
				const { manifest } = await exportSingleWorkflow(member, workflow.id);
				expect(manifest.workflows![0].id).toBe(workflow.id);
			},
		);
	});
});
