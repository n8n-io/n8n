import { EventService } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	getPersonalProject,
	linkUserToProject,
	shareWorkflowWithProjects,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { jsonParse, type INode } from 'n8n-workflow';

import type { RelayEventMap } from '@/events/maps/relay.event-map';
import { saveCredential } from '@test-integration/db/credentials';
import { createFolder } from '@test-integration/db/folders';
import { createMember, createOwner } from '@test-integration/db/users';
import { createProjectVariable } from '@test-integration/db/variables';

import { PackageEntityNotFoundError } from '../entities/package-export.errors';
import { N8nPackagesService } from '../n8n-packages.service';
import { ExportDependencyPolicy } from '../n8n-packages.types';
import { FORMAT_VERSION } from '../spec/constants';
import { readExport } from './utils/tar-support';
import {
	buildVersionedWorkflow,
	buildWorkflowReferencingCredential,
	buildWorkflowCallingSubWorkflow,
	buildWorkflowReferencingVariables,
	noOpNode,
} from './utils/test-builders';

let service: N8nPackagesService;

beforeAll(async () => {
	await testModules.loadModules(['n8n-packages']);
	await testDb.init();
	service = Container.get(N8nPackagesService);
});

afterAll(async () => {
	await testDb.terminate();
});

beforeEach(async () => {
	await testDb.truncate([
		'Folder',
		// WorkflowEntity first: its activeVersionId points at WorkflowHistory.
		'WorkflowEntity',
		'WorkflowHistory',
		'SharedWorkflow',
		'CredentialsEntity',
		'SharedCredentials',
		'Variables',
		'ProjectRelation',
		'Project',
	]);
});

async function exportProjects(user: User, projectIds: string[]) {
	return await readExport((await service.exportPackage({ user, projectIds })).stream);
}

async function exportProject(user: User, projectId: string) {
	return await exportProjects(user, [projectId]);
}

describe('project package export', () => {
	it('keeps Agent folders out of workflow project exports', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Mixed trees', owner);
		const workflowFolder = await createFolder(project, { name: 'Workflows' });
		await createFolder(project, { name: 'Agents', resourceType: 'agent' });

		const { manifest } = await readExport(
			(await service.exportPackage({ user: owner, projectIds: [project.id], includeAgents: false }))
				.stream,
		);

		expect(manifest.folders?.map(({ id }) => id)).toEqual([workflowFolder.id]);
	});

	it('emits a tar with manifest.json first and project.json for an empty team project', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Empty Project', owner);

		const { manifest, entries } = await exportProject(owner, project.id);

		expect(entries[0].name).toBe('manifest.json');
		expect(manifest).toMatchObject({
			packageFormatVersion: FORMAT_VERSION,
			sourceN8nVersion: expect.any(String),
			sourceId: expect.any(String),
		});
		expect(manifest).not.toHaveProperty('exportedAt');
		expect(manifest.projects).toEqual([
			{ id: project.id, name: 'Empty Project', target: expect.any(String) },
		]);
		expect(manifest.workflows).toBeUndefined();

		const projectFile = entries.find(
			(e) => e.name === `${manifest.projects![0].target}/project.json`,
		);
		expect(projectFile).toBeDefined();
		const serialized = JSON.parse(projectFile!.content.toString());
		expect(serialized).toEqual({
			id: project.id,
			name: 'Empty Project',
		});
	});

	it('keeps each project and its workflows under its own path in a multi-project export', async () => {
		const owner = await createOwner();
		const first = await createTeamProject('Alpha Project', owner);
		const second = await createTeamProject('Beta Project', owner);
		const firstFolder = await createFolder(first, { name: 'in_progress' });
		const secondFolder = await createFolder(second, { name: 'backlog' });
		const triage = await createWorkflow({ name: 'triage', parentFolder: firstFolder }, first);
		const sync = await createWorkflow({ name: 'sync', parentFolder: secondFolder }, second);
		const emit = vi.spyOn(Container.get(EventService), 'emit');

		const { manifest, entries } = await exportProjects(owner, [second.id, first.id]);

		expect(manifest.projects).toHaveLength(2);
		expect(manifest.workflows).toHaveLength(2);
		for (const [project, workflow, target] of [
			[first, triage, `projects/alpha-project-${first.id}`],
			[second, sync, `projects/beta-project-${second.id}`],
		] as const) {
			const { id, name } = project;
			expect(manifest.projects).toContainEqual({ id, name, target });
			const file = entries.find((entry) => entry.name === `${target}/project.json`)!;
			expect(jsonParse(file.content.toString())).toEqual({ id, name });
			const workflowEntry = manifest.workflows!.find((w) => w.id === workflow.id)!;
			expect(workflowEntry.target.startsWith(`${target}/`)).toBe(true);
		}
		const events = emit.mock.calls.filter(([name]) => name === 'n8n-package-exported');
		expect(events).toHaveLength(1);
		const payload = events[0][1] as RelayEventMap['n8n-package-exported'];
		expect([...payload.projectIds!].sort()).toEqual([first.id, second.id].sort());
		expect(payload.counts).toMatchObject({ folders: 2, workflows: 2 });
	});

	it('blocks a project export until the project of its sub-workflow is selected as well', async () => {
		const owner = await createOwner();
		const projectA = await createTeamProject('Project A', owner);
		const projectB = await createTeamProject('Project B', owner);
		const child = await createWorkflow({ name: 'Child', nodes: [], connections: {} }, projectB);
		const parent = await buildWorkflowCallingSubWorkflow({
			name: 'Parent',
			project: projectA,
			subWorkflowId: child.id,
		});

		await expect(service.exportPackage({ user: owner, projectIds: [projectA.id] })).rejects.toThrow(
			'workflow dependency not included in the package',
		);

		const { manifest } = await exportProjects(owner, [projectA.id, projectB.id]);

		expect(manifest.workflows!.map(({ id }) => id).sort()).toEqual([parent.id, child.id].sort());
		expect(manifest.requirements?.workflows).toEqual([
			{ id: child.id, name: child.name, usedBy: [{ kind: 'workflow', id: parent.id }] },
		]);
	});

	it('auto-includes a static sub-workflow in another project folder under a partial project shell', async () => {
		const owner = await createOwner();
		const projectA = await createTeamProject('Project A', owner);
		const projectB = await createTeamProject('Project B', owner);
		const dependencyRoot = await createFolder(projectB, { name: 'Dependencies' });
		const dependencyFolder = await createFolder(projectB, {
			name: 'Nested',
			parentFolder: dependencyRoot,
		});
		const siblingFolder = await createFolder(projectB, { name: 'Sibling' });
		const dependency = await createWorkflow(
			{ name: 'External Child', parentFolder: dependencyFolder },
			projectB,
		);
		await createWorkflow({ name: 'Unrelated', parentFolder: siblingFolder }, projectB);
		await buildWorkflowCallingSubWorkflow({
			name: 'Parent',
			project: projectA,
			subWorkflowId: dependency.id,
		});

		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const { stream } = await service.exportPackage({
			user: owner,
			projectIds: [projectA.id],
			dependencyPolicy: 'include-in-package',
		});
		const { manifest, entries } = await readExport(stream);

		const projectBEntry = manifest.projects!.find(({ id }) => id === projectB.id)!;
		expect(projectBEntry.target).toMatch(/^projects\//);
		expect(entries.find((e) => e.name === `${projectBEntry.target}/project.json`)).toBeDefined();
		expect(manifest.folders!.map(({ id }) => id).sort()).toEqual(
			expect.arrayContaining([dependencyRoot.id, dependencyFolder.id]),
		);
		expect(manifest.folders!.some(({ id }) => id === siblingFolder.id)).toBe(false);

		const dependencyFolderEntry = manifest.folders!.find(({ id }) => id === dependencyFolder.id)!;
		const dependencyEntry = manifest.workflows!.find(({ id }) => id === dependency.id)!;
		expect(dependencyEntry.target).toMatch(
			new RegExp(`^${dependencyFolderEntry.target}/workflows/[^/]+$`),
		);

		const events = emit.mock.calls.filter(([name]) => name === 'n8n-package-exported');
		expect(events).toHaveLength(1);
		const payload = events[0][1] as RelayEventMap['n8n-package-exported'];
		expect(payload.projectIds?.sort()).toEqual([projectA.id, projectB.id].sort());
		expect(payload.folderIds?.sort()).toEqual([dependencyRoot.id, dependencyFolder.id].sort());
	});

	it('auto-includes a shared workflow under its owner project', async () => {
		const owner = await createOwner();
		const projectA = await createTeamProject('Project A', owner);
		const projectB = await createTeamProject('Project B', owner);
		const dependency = await createWorkflow({ name: 'Shared Child' }, projectB);
		await shareWorkflowWithProjects(dependency, [{ project: projectA, role: 'workflow:editor' }]);
		await buildWorkflowCallingSubWorkflow({
			name: 'Parent',
			project: projectA,
			subWorkflowId: dependency.id,
		});

		const { stream } = await service.exportPackage({
			user: owner,
			projectIds: [projectA.id],
			dependencyPolicy: 'include-in-package',
		});
		const { manifest } = await readExport(stream);

		const projectBEntry = manifest.projects!.find(({ id }) => id === projectB.id)!;
		const dependencyEntry = manifest.workflows!.find(({ id }) => id === dependency.id)!;
		expect(dependencyEntry.target).toMatch(new RegExp(`^${projectBEntry.target}/workflows/[^/]+$`));
	});

	it('exports the owner personal project', async () => {
		const owner = await createOwner();
		const personalProject = await getPersonalProject(owner);

		const { manifest, entries } = await exportProject(owner, personalProject.id);

		expect(manifest.projects).toEqual([
			{ id: personalProject.id, name: personalProject.name, target: expect.any(String) },
		]);

		const projectFile = entries.find(
			(entry) => entry.name === `${manifest.projects![0].target}/project.json`,
		);
		expect(projectFile).toBeDefined();
		expect(JSON.parse(projectFile!.content.toString())).toEqual({
			id: personalProject.id,
			name: personalProject.name,
		});
	});

	it('allows a project editor to export an empty team project', async () => {
		const owner = await createOwner();
		const editor = await createMember();
		const project = await createTeamProject('Editor Project', owner);
		await linkUserToProject(editor, project, 'project:editor');

		const { manifest } = await exportProject(editor, project.id);

		expect(manifest.projects).toEqual([
			{ id: project.id, name: 'Editor Project', target: expect.any(String) },
		]);
	});

	it('rejects export when the user lacks project access', async () => {
		const owner = await createOwner();
		const outsider = await createMember();
		const project = await createTeamProject('Private Project', owner);

		await expect(exportProject(outsider, project.id)).rejects.toThrow(
			'1 project(s) not found or not accessible. Export aborted.',
		);
	});

	it("rejects exporting another user's personal project", async () => {
		const projectOwner = await createMember();
		const otherUser = await createMember();
		const personalProject = await getPersonalProject(projectOwner);

		await expect(exportProject(otherUser, personalProject.id)).rejects.toThrow(
			'1 project(s) not found or not accessible. Export aborted.',
		);
	});
});

describe('project package export — with folders / workflows', () => {
	it('preserves nested folders and exports an empty folder as a shell', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('team-ligo', owner);
		const emptyFolder = await createFolder(project, { name: 'to_production' });
		const inProgress = await createFolder(project, { name: 'in_progress' });
		const nested = await createFolder(project, { name: 'nested', parentFolder: inProgress });
		const workflow = await createWorkflow({ name: 'playground', parentFolder: nested }, project);

		const { manifest, entries } = await exportProject(owner, project.id);

		const projectEntry = manifest.projects!.find((p) => p.id === project.id)!;
		const inProgressEntry = manifest.folders!.find((f) => f.id === inProgress.id)!;
		const nestedEntry = manifest.folders!.find((f) => f.id === nested.id)!;

		expect(inProgressEntry.target).toMatch(new RegExp(`^${projectEntry.target}/folders/[^/]+$`));
		expect(nestedEntry.target).toMatch(new RegExp(`^${inProgressEntry.target}/[^/]+$`));

		const emptyEntry = manifest.folders!.find((f) => f.id === emptyFolder.id)!;
		expect(emptyEntry.target).toMatch(new RegExp(`^${projectEntry.target}/folders/[^/]+$`));
		expect(entries.some((e) => e.name.startsWith(`${emptyEntry.target}/workflows/`))).toBe(false);

		const workflowEntry = manifest.workflows!.find((w) => w.id === workflow.id)!;
		expect(workflowEntry.target).toMatch(new RegExp(`^${nestedEntry.target}/workflows/[^/]+$`));
	});

	it('namespaces project-owned credentials and variables inside the project directory and counts them', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('team-ligo', owner);
		const folder = await createFolder(project, { name: 'in_progress' });
		const credential = await saveCredential(
			{ name: 'Linear API', type: 'httpHeaderAuth', data: { name: 'X-Auth', value: 'secret' } },
			{ project, role: 'credential:owner' },
		);
		const variable = await createProjectVariable('API_URL', 'https://team.example.com', project);
		const credentialWorkflow = await buildWorkflowReferencingCredential({
			name: 'triage',
			project,
			credential,
			parentFolder: folder,
		});
		const variableWorkflow = await buildWorkflowReferencingVariables({
			name: 'sync',
			project,
			variableNames: ['API_URL'],
			parentFolder: folder,
		});

		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const { manifest, entries } = await exportProject(owner, project.id);

		const projectTarget = manifest.projects!.find((p) => p.id === project.id)!.target;
		expect(manifest.credentials).toEqual([
			{
				id: credential.id,
				name: credential.name,
				target: expect.stringMatching(new RegExp(`^${projectTarget}/credentials/[^/]+$`)) as string,
			},
		]);
		expect(manifest.variables).toEqual([
			{
				id: variable.id,
				name: 'API_URL',
				target: expect.stringMatching(new RegExp(`^${projectTarget}/variables/[^/]+$`)) as string,
			},
		]);
		const file = entries.find(
			(entry) => entry.name === `${manifest.credentials![0].target}/credential.json`,
		)!;
		expect(jsonParse(file.content.toString())).toMatchObject({
			id: credential.id,
			name: credential.name,
		});
		expect(entries.map((e) => e.name)).toContain(`${manifest.variables![0].target}/variable.json`);
		expect(manifest.requirements).toEqual({
			nodeTypes: expect.arrayContaining([
				{
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 1,
					usedBy: [{ kind: 'workflow', id: credentialWorkflow.id }],
				},
			]),
			credentials: [
				{
					id: credential.id,
					name: credential.name,
					type: 'httpHeaderAuth',
					usedBy: [{ kind: 'workflow', id: credentialWorkflow.id }],
				},
			],
			variables: [{ name: 'API_URL', usedBy: [{ kind: 'workflow', id: variableWorkflow.id }] }],
		});

		const events = emit.mock.calls.filter(([name]) => name === 'n8n-package-exported');
		expect(events).toHaveLength(1);
		const payload = events[0][1] as RelayEventMap['n8n-package-exported'];
		expect(payload.counts).toMatchObject({ credentials: 1, variables: 1 });
	});

	it('writes a credential shared across two exported projects once, under its owner', async () => {
		const owner = await createOwner();
		const projectA = await createTeamProject('team-ligo', owner);
		const projectB = await createTeamProject('team-stilton', owner);
		const credential = await saveCredential(
			{ name: 'Linear API', type: 'httpHeaderAuth', data: { name: 'X', value: 'y' } },
			{ project: projectA, role: 'credential:owner' },
		);
		const workflowA = await buildWorkflowReferencingCredential({
			name: 'in-a',
			project: projectA,
			credential,
		});
		const workflowB = await buildWorkflowReferencingCredential({
			name: 'in-b',
			project: projectB,
			credential,
		});

		const external = await exportProject(owner, projectB.id);
		expect(external.manifest.credentials).toEqual([
			expect.objectContaining({
				id: credential.id,
				target: expect.stringMatching(/^credentials\/[^/]+$/),
			}),
		]);

		const { manifest } = await exportProjects(owner, [projectA.id, projectB.id]);

		const projectAEntry = manifest.projects!.find((p) => p.id === projectA.id)!;
		expect(manifest.credentials).toHaveLength(1);
		expect(manifest.credentials![0].id).toBe(credential.id);
		expect(manifest.credentials![0].target).toMatch(
			new RegExp(`^${projectAEntry.target}/credentials/[^/]+$`),
		);
		const usedBy = (manifest.requirements?.credentials ?? []).flatMap((c) => c.usedBy);
		expect(usedBy).toHaveLength(2);
		expect(usedBy).toEqual(
			expect.arrayContaining([
				{ kind: 'workflow', id: workflowA.id },
				{ kind: 'workflow', id: workflowB.id },
			]),
		);
	});

	it('exports a root workflow shared across two projects only under its owner', async () => {
		const owner = await createOwner();
		const ownerProject = await createTeamProject('team-ligo', owner);
		const otherProject = await createTeamProject('team-stilton', owner);
		const workflow = await createWorkflow({ name: 'shared-root' }, ownerProject);
		await shareWorkflowWithProjects(workflow, [{ project: otherProject, role: 'workflow:editor' }]);

		const { manifest } = await exportProjects(owner, [ownerProject.id, otherProject.id]);

		const ownerProjectEntry = manifest.projects!.find((p) => p.id === ownerProject.id)!;
		const matching = manifest.workflows!.filter((w) => w.id === workflow.id);
		expect(matching).toHaveLength(1);
		expect(matching[0].target.startsWith(`${ownerProjectEntry.target}/`)).toBe(true);
	});

	it('allocates same-named credentials independently per namespace', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('team-ligo', owner);
		const otherProject = await createTeamProject('team-stilton', owner);
		const ownedCred = await saveCredential(
			{ name: 'Shared API', type: 'httpHeaderAuth', data: { name: 'X', value: 'y' } },
			{ project, role: 'credential:owner' },
		);
		const externalCred = await saveCredential(
			{ name: 'Shared API', type: 'httpHeaderAuth', data: { name: 'X', value: 'y' } },
			{ project: otherProject, role: 'credential:owner' },
		);
		await buildWorkflowReferencingCredential({
			name: 'uses-owned',
			project,
			credential: ownedCred,
		});
		await buildWorkflowReferencingCredential({
			name: 'uses-external',
			project,
			credential: externalCred,
		});

		const { manifest } = await exportProject(owner, project.id);

		const projectEntry = manifest.projects!.find((p) => p.id === project.id)!;
		const ownedEntry = manifest.credentials!.find((c) => c.id === ownedCred.id)!;
		const externalEntry = manifest.credentials!.find((c) => c.id === externalCred.id)!;
		// Same name, different base dirs → each keeps the bare slug, no cross-namespace suffixing.
		expect(ownedEntry.target).toMatch(new RegExp(`^${projectEntry.target}/credentials/[^/]+$`));
		expect(externalEntry.target).toMatch(/^credentials\/[^/]+$/);
		expect(ownedEntry.target).not.toBe(externalEntry.target);
	});

	it('exports a project folder workflow at its published version, skipping unpublished ones', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('team-ligo', owner);
		const folder = await createFolder(project, { name: 'in_progress' });
		const { workflow: published } = await buildVersionedWorkflow({
			name: 'triage',
			project,
			parentFolder: folder,
			versions: [[noOpNode('published-v1')], [noOpNode('published-v2')]],
			publishedVersion: 0,
		});
		await buildVersionedWorkflow({ name: 'sync', project, versions: [[noOpNode('draft-v1')]] });

		const { stream } = await service.exportPackage({
			user: owner,
			projectIds: [project.id],
			versionPolicy: 'ignore-unpublished',
		});
		const { manifest, entries } = await readExport(stream);

		expect(manifest.workflows!.map(({ id }) => id)).toEqual([published.id]);
		const exported = jsonParse<{ nodes: INode[] }>(
			entries
				.find((e) => e.name === `${manifest.workflows![0].target}/workflow.json`)!
				.content.toString(),
		);
		expect(exported.nodes.map(({ name }) => name)).toEqual(['published-v1']);
	});

	// Abort propagates through the project → folder → workflow composition
	it('aborts when the project contains a workflow the caller cannot export', async () => {
		const member = await createMember();
		const memberProject = await createTeamProject('team-ligo', member);
		const folder = await createFolder(memberProject, { name: 'in_progress' });

		const owner = await createOwner();
		const ownerProject = await createTeamProject('owner-project', owner);
		// The workflow sits in the member's folder but is shared only with the owner's
		// project, so the member can project:export their own project yet cannot
		// workflow:export this workflow — the composition must abort, not ship partial.
		await createWorkflow({ name: 'secret', parentFolder: folder }, ownerProject);

		await expect(
			service.exportPackage({ user: member, projectIds: [memberProject.id] }),
		).rejects.toThrow(/workflow\(s\) not found or not accessible/);
	});
});

describe('project package export — workflow selection', () => {
	async function exportSelection(user: User, projectId: string, projectWorkflowIds: string[]) {
		const { stream } = await service.exportPackage({
			user,
			projectIds: [projectId],
			projectWorkflowIds,
			dependencyPolicy: ExportDependencyPolicy.ReferenceOnly,
		});
		return await readExport(stream);
	}

	it('exports the selected workflows, the folders on the path to them, and their dependencies only', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('team-ligo', owner);
		const inProgress = await createFolder(project, { name: 'in_progress' });
		const nested = await createFolder(project, { name: 'nested', parentFolder: inProgress });
		const archive = await createFolder(project, { name: 'archive' });
		const selectedCredential = await saveCredential(
			{ name: 'Selected API', type: 'httpHeaderAuth', data: { name: 'X', value: 'a' } },
			{ project, role: 'credential:owner' },
		);
		const otherCredential = await saveCredential(
			{ name: 'Other API', type: 'httpHeaderAuth', data: { name: 'X', value: 'b' } },
			{ project, role: 'credential:owner' },
		);
		const selected = await buildWorkflowReferencingCredential({
			name: 'triage',
			project,
			credential: selectedCredential,
			parentFolder: nested,
		});
		await buildWorkflowReferencingCredential({
			name: 'old',
			project,
			credential: otherCredential,
			parentFolder: archive,
		});
		await createWorkflow({ name: 'standalone' }, project);
		// Unselected workflows in the folders that do travel must stay out as well.
		await createWorkflow({ name: 'on the path', parentFolder: inProgress }, project);
		await createWorkflow({ name: 'sibling', parentFolder: nested }, project);

		const { manifest, entries } = await exportSelection(owner, project.id, [selected.id]);

		expect(manifest.projects!.map(({ id }) => id)).toEqual([project.id]);
		expect(manifest.workflows!.map(({ id }) => id)).toEqual([selected.id]);
		expect(manifest.folders!.map(({ id }) => id).sort()).toEqual([inProgress.id, nested.id].sort());
		expect(manifest.credentials!.map(({ id }) => id)).toEqual([selectedCredential.id]);
		expect(manifest.requirements?.credentials).toEqual([
			expect.objectContaining({
				id: selectedCredential.id,
				usedBy: [{ kind: 'workflow', id: selected.id }],
			}),
		]);

		const projectTarget = manifest.projects![0].target;
		const nestedTarget = manifest.folders!.find((f) => f.id === nested.id)!.target;
		expect(manifest.workflows![0].target).toMatch(new RegExp(`^${nestedTarget}/workflows/[^/]+$`));
		const names = entries.map((e) => e.name);
		expect(names).toContain(`${projectTarget}/project.json`);
		expect(names.filter((n) => n.endsWith('/workflow.json'))).toHaveLength(1);
		expect(names.filter((n) => n.endsWith('/folder.json'))).toHaveLength(2);
		expect(names.filter((n) => n.endsWith('/credential.json'))).toHaveLength(1);
	});

	it('keeps the file names of a full export when siblings share a name', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('team-ligo', owner);
		const first = await createWorkflow({ name: 'Same Name' }, project);
		const second = await createWorkflow({ name: 'Same Name' }, project);

		const full = await exportProject(owner, project.id);
		const partial = await exportSelection(owner, project.id, [second.id]);

		const fullTargets = new Map(full.manifest.workflows!.map((w) => [w.id, w.target]));
		expect(new Set(fullTargets.values()).size).toBe(2);
		expect(partial.manifest.workflows).toEqual([
			{ id: second.id, name: 'Same Name', target: fullTargets.get(second.id), isArchived: false },
		]);
		expect(fullTargets.get(first.id)).not.toBe(partial.manifest.workflows![0].target);
	});

	it('lists an unselected sub-workflow of the project as a reference-only requirement', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('team-ligo', owner);
		const child = await createWorkflow({ name: 'Child', nodes: [], connections: {} }, project);
		const parent = await buildWorkflowCallingSubWorkflow({
			name: 'Parent',
			project,
			subWorkflowId: child.id,
		});

		const { manifest } = await exportSelection(owner, project.id, [parent.id]);

		expect(manifest.workflows!.map(({ id }) => id)).toEqual([parent.id]);
		expect(manifest.requirements?.workflows).toEqual([
			expect.objectContaining({ id: child.id, usedBy: [{ kind: 'workflow', id: parent.id }] }),
		]);
	});

	it('writes the project shell only for an empty selection', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('team-ligo', owner);
		await createWorkflow({ name: 'standalone' }, project);

		const { manifest, entries } = await exportSelection(owner, project.id, []);

		expect(manifest.workflows).toBeUndefined();
		expect(manifest.folders).toBeUndefined();
		const files = entries.map((e) => e.name).filter((name) => !name.endsWith('/'));
		expect(files).toEqual(['manifest.json', `${manifest.projects![0].target}/project.json`]);
	});

	it('rejects a selected workflow that is not in the project', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('team-ligo', owner);
		const otherProject = await createTeamProject('other', owner);
		const inProject = await createWorkflow({ name: 'here' }, project);
		const elsewhere = await createWorkflow({ name: 'there' }, otherProject);

		await expect(
			exportSelection(owner, project.id, [inProject.id, elsewhere.id]),
		).rejects.toMatchObject({
			constructor: PackageEntityNotFoundError,
			description: `Missing workflow IDs: ${elsewhere.id}`,
		});
	});

	it('skips a selected unpublished workflow under ignore-unpublished instead of aborting', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('team-ligo', owner);
		const { workflow: published } = await buildVersionedWorkflow({
			name: 'triage',
			project,
			versions: [[noOpNode('published-v1')]],
			publishedVersion: 0,
		});
		const { workflow: draft } = await buildVersionedWorkflow({
			name: 'sync',
			project,
			versions: [[noOpNode('draft-v1')]],
		});

		const { stream } = await service.exportPackage({
			user: owner,
			projectIds: [project.id],
			projectWorkflowIds: [published.id, draft.id],
			versionPolicy: 'ignore-unpublished',
			dependencyPolicy: ExportDependencyPolicy.ReferenceOnly,
		});
		const { manifest } = await readExport(stream);

		// The policy drops the unpublished workflow; the selection guard must not treat it as missing.
		expect(manifest.workflows!.map(({ id }) => id)).toEqual([published.id]);
	});

	it('reports an inaccessible selected workflow as missing, without revealing it exists', async () => {
		const member = await createMember();
		const memberProject = await createTeamProject('team-ligo', member);
		const folder = await createFolder(memberProject, { name: 'in_progress' });

		const owner = await createOwner();
		const ownerProject = await createTeamProject('owner-project', owner);
		// The workflow sits in the member's folder but belongs to the owner's project.
		const secret = await createWorkflow({ name: 'secret', parentFolder: folder }, ownerProject);
		const normal = await createWorkflow({ name: 'normal', parentFolder: folder }, memberProject);

		const { manifest } = await exportSelection(member, memberProject.id, [normal.id]);
		expect(manifest.workflows!.map(({ id }) => id)).toEqual([normal.id]);

		await expect(exportSelection(member, memberProject.id, [secret.id])).rejects.toMatchObject({
			constructor: PackageEntityNotFoundError,
			description: `Missing workflow IDs: ${secret.id}`,
		});
	});
});
