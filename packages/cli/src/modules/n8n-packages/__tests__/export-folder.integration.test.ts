import { EventService } from '@n8n/backend-services';
import { createTeamProject, createWorkflow, testDb, testModules } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { jsonParse } from 'n8n-workflow';

import { saveCredential } from '@test-integration/db/credentials';
import { createFolder } from '@test-integration/db/folders';
import { createMember, createOwner } from '@test-integration/db/users';
import { createVariable } from '@test-integration/db/variables';

import { PackageEntityAccessDeniedError } from '../entities/package-export.errors';
import { N8nPackagesService } from '../n8n-packages.service';
import { readExport } from './utils/tar-support';
import {
	buildWorkflowCallingSubWorkflow,
	buildWorkflowReferencingCredential,
	buildWorkflowReferencingVariables,
} from './utils/test-builders';

type ExportEntries = Awaited<ReturnType<typeof readExport>>['entries'];

function folderShell(entries: ExportEntries, target: string): Record<string, unknown> {
	const file = entries.find((e) => e.name === `${target}/folder.json`);
	if (!file) throw new Error(`missing ${target}/folder.json`);
	return jsonParse<Record<string, unknown>>(file.content.toString());
}

beforeAll(async () => {
	await testModules.loadModules(['n8n-packages']);
	await testDb.init();
});

afterAll(async () => {
	await testDb.terminate();
});

beforeEach(async () => {
	await testDb.truncate([
		'Folder',
		'WorkflowEntity',
		'SharedWorkflow',
		'CredentialsEntity',
		'SharedCredentials',
		'Variables',
		'ProjectRelation',
		'Project',
	]);
});

describe('folder package export', () => {
	let service: N8nPackagesService;

	beforeAll(() => {
		service = Container.get(N8nPackagesService);
	});

	it('exports an empty folder as a folder.json shell with a manifest pointer', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		const folder = await createFolder(project, { name: 'to_production' });

		const { stream } = await service.exportPackage({
			user: owner,
			workflowIds: [],
			folderIds: [folder.id],
		});
		const { manifest, entries } = await readExport(stream);

		expect(manifest.folders).toHaveLength(1);
		expect(manifest.folders![0]).toMatchObject({ id: folder.id, name: 'to_production' });
		const target = manifest.folders![0].target;
		expect(target).toMatch(/^folders\//);

		expect(manifest.workflows).toBeUndefined();
		expect(entries.some((e) => e.name.includes('/workflows/'))).toBe(false);
		expect(folderShell(entries, target)).toEqual({
			id: folder.id,
			name: 'to_production',
			resourceType: 'workflow',
			parentFolderId: null,
		});
	});

	it('blocks a folder export until its external workflow dependency is selected as well', async () => {
		const owner = await createOwner();
		const projectA = await createTeamProject('Project A', owner);
		const projectB = await createTeamProject('Project B', owner);
		const folder = await createFolder(projectA, { name: 'Folder A' });
		const externalChild = await createWorkflow(
			{ name: 'External Child', nodes: [], connections: {} },
			projectB,
		);
		const parent = await buildWorkflowCallingSubWorkflow({
			name: 'Parent',
			project: projectA,
			parentFolder: folder,
			subWorkflowId: externalChild.id,
		});

		await expect(service.exportPackage({ user: owner, folderIds: [folder.id] })).rejects.toThrow(
			'workflow dependency not included in the package',
		);

		const { stream } = await service.exportPackage({
			user: owner,
			folderIds: [folder.id],
			workflowIds: [externalChild.id],
		});
		const { manifest, entries } = await readExport(stream);

		const childEntry = manifest.workflows!.find(({ id }) => id === externalChild.id);
		expect(childEntry?.target).toBe(`workflows/external-child-${externalChild.id}`);
		expect(entries.find((e) => e.name === `${childEntry!.target}/workflow.json`)).toBeDefined();
		expect(manifest.requirements?.workflows).toEqual([
			{
				id: externalChild.id,
				name: externalChild.name,
				usedBy: [{ kind: 'workflow', id: parent.id }],
			},
		]);
	});

	it('auto-includes a foldered static sub-workflow with only its ancestor folder chain', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		const exportedFolder = await createFolder(project, { name: 'Exported' });
		const dependencyRoot = await createFolder(project, { name: 'Dependencies' });
		const dependencyFolder = await createFolder(project, {
			name: 'Nested',
			parentFolder: dependencyRoot,
		});
		const siblingFolder = await createFolder(project, { name: 'Sibling' });
		const dependency = await createWorkflow(
			{ name: 'Dependency', parentFolder: dependencyFolder },
			project,
		);
		await createWorkflow({ name: 'Unrelated', parentFolder: siblingFolder }, project);
		await buildWorkflowCallingSubWorkflow({
			name: 'Parent',
			project,
			parentFolder: exportedFolder,
			subWorkflowId: dependency.id,
		});

		const { stream } = await service.exportPackage({
			user: owner,
			folderIds: [exportedFolder.id],
			dependencyPolicy: 'include-in-package',
		});
		const { manifest, entries } = await readExport(stream);

		expect(manifest.folders!.map(({ id }) => id).sort()).toEqual(
			[exportedFolder.id, dependencyRoot.id, dependencyFolder.id].sort(),
		);
		expect(manifest.folders!.some(({ id }) => id === siblingFolder.id)).toBe(false);

		const dependencyFolderEntry = manifest.folders!.find(({ id }) => id === dependencyFolder.id)!;
		const dependencyEntry = manifest.workflows!.find(({ id }) => id === dependency.id)!;
		expect(dependencyEntry.target).toMatch(
			new RegExp(`^${dependencyFolderEntry.target}/workflows/[^/]+$`),
		);
		expect(entries.find((e) => e.name === `${dependencyEntry.target}/workflow.json`)).toBeDefined();
	});

	it('keeps explicit workflowIds top-level while structured auto-included dependencies win', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		const exportedFolder = await createFolder(project, { name: 'Exported' });
		const dependencyFolder = await createFolder(project, { name: 'Dependencies' });
		const dependency = await createWorkflow(
			{ name: 'Dependency', parentFolder: dependencyFolder },
			project,
		);
		await buildWorkflowCallingSubWorkflow({
			name: 'Folder Parent',
			project,
			parentFolder: exportedFolder,
			subWorkflowId: dependency.id,
		});
		const topLevelParent = await buildWorkflowCallingSubWorkflow({
			name: 'Top Level Parent',
			project,
			subWorkflowId: dependency.id,
		});

		const { stream } = await service.exportPackage({
			user: owner,
			folderIds: [exportedFolder.id],
			workflowIds: [topLevelParent.id],
			dependencyPolicy: 'include-in-package',
		});
		const { manifest } = await readExport(stream);

		const explicitEntry = manifest.workflows!.find(({ id }) => id === topLevelParent.id)!;
		expect(explicitEntry.target).toMatch(/^workflows\//);

		const dependencyFolderEntry = manifest.folders!.find(({ id }) => id === dependencyFolder.id)!;
		const dependencyEntry = manifest.workflows!.find(({ id }) => id === dependency.id)!;
		expect(dependencyEntry.target).toMatch(
			new RegExp(`^${dependencyFolderEntry.target}/workflows/[^/]+$`),
		);
	});

	it('preserves nesting through multiple levels when exporting a folder subtree', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		const parent = await createFolder(project, { name: 'in_progress' });
		const child = await createFolder(project, { name: 'nested', parentFolder: parent });
		const grandchild = await createFolder(project, { name: 'deep', parentFolder: child });
		const workflow = await createWorkflow({ name: 'playground', parentFolder: child }, project);

		const { stream } = await service.exportPackage({
			user: owner,
			workflowIds: [],
			folderIds: [parent.id],
		});
		const { manifest, entries } = await readExport(stream);

		expect(manifest.folders).toHaveLength(3);
		const parentEntry = manifest.folders!.find((f) => f.id === parent.id)!;
		const childEntry = manifest.folders!.find((f) => f.id === child.id)!;
		const grandchildEntry = manifest.folders!.find((f) => f.id === grandchild.id)!;

		// Each level nests directly under its parent dir — recursion reaches beyond
		// the first nesting level, with no repeated "folders/" segment.
		expect(childEntry.target).toMatch(new RegExp(`^${parentEntry.target}/[^/]+$`));
		expect(grandchildEntry.target).toMatch(new RegExp(`^${childEntry.target}/[^/]+$`));
		expect(folderShell(entries, parentEntry.target).parentFolderId).toBeNull();
		expect(folderShell(entries, childEntry.target).parentFolderId).toBe(parent.id);
		expect(folderShell(entries, grandchildEntry.target).parentFolderId).toBe(child.id);

		const workflowEntry = manifest.workflows!.find((w) => w.id === workflow.id)!;
		expect(workflowEntry.target).toMatch(new RegExp(`^${childEntry.target}/workflows/[^/]+$`));
		expect(entries.find((e) => e.name === `${workflowEntry.target}/workflow.json`)).toBeDefined();
	});

	it('gives same-named sibling folders their own targets', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		const older = await createFolder(project, {
			name: 'in_progress',
			createdAt: new Date('2026-01-01T00:00:00.000Z'),
		});
		const newer = await createFolder(project, {
			name: 'in_progress',
			createdAt: new Date('2026-02-01T00:00:00.000Z'),
		});

		const { stream } = await service.exportPackage({
			user: owner,
			workflowIds: [],
			folderIds: [older.id, newer.id],
		});
		const { manifest } = await readExport(stream);

		expect(manifest.folders).toHaveLength(2);
		const olderTarget = manifest.folders!.find((f) => f.id === older.id)!.target;
		const newerTarget = manifest.folders!.find((f) => f.id === newer.id)!.target;
		// Each keeps its own id, so neither target depends on which was created first.
		expect(olderTarget).toBe(`folders/inprogress-${older.id}`);
		expect(newerTarget).toBe(`folders/inprogress-${newer.id}`);
	});

	it('re-roots an exported folder whose parent is left out of the export', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		const parent = await createFolder(project, { name: 'in_progress' });
		const child = await createFolder(project, { name: 'nested', parentFolder: parent });

		// Request only the child; its real parent stays behind.
		const { stream } = await service.exportPackage({
			user: owner,
			workflowIds: [],
			folderIds: [child.id],
		});
		const { manifest, entries } = await readExport(stream);

		// Only the child ships, and it roots the package's forest.
		expect(manifest.folders).toHaveLength(1);
		const childEntry = manifest.folders![0];
		expect(childEntry).toMatchObject({ id: child.id, name: 'nested' });
		expect(childEntry.target).toMatch(/^folders\/[^/]+$/);
		// Its out-of-set parent ref is severed so every parent ref resolves in-package.
		expect(folderShell(entries, childEntry.target).parentFolderId).toBeNull();
	});

	it('aborts the whole export when any requested folder is inaccessible', async () => {
		const member = await createMember();
		const accessibleProject = await createTeamProject('Member project', member);
		const accessibleFolder = await createFolder(accessibleProject, { name: 'to_production' });

		const owner = await createOwner();
		const foreignProject = await createTeamProject('Owner project', owner);
		const inaccessibleFolder = await createFolder(foreignProject, { name: 'secret' });

		await expect(
			service.exportPackage({
				user: member,
				workflowIds: [],
				folderIds: [accessibleFolder.id, inaccessibleFolder.id],
			}),
		).rejects.toThrow(/1 folder\(s\) not found or not accessible/);
	});
});

describe('folder package export — with contained workflows', () => {
	let service: N8nPackagesService;

	beforeAll(() => {
		service = Container.get(N8nPackagesService);
	});

	it('exports and counts the workflows in a selected folder', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		const folder = await createFolder(project, { name: 'in_progress' });
		const workflow = await createWorkflow({ name: 'triage', parentFolder: folder }, project);
		const second = await createWorkflow({ name: 'playground', parentFolder: folder }, project);
		const emit = vi.spyOn(Container.get(EventService), 'emit');

		const { stream } = await service.exportPackage({
			user: owner,
			workflowIds: [],
			folderIds: [folder.id],
		});
		const { manifest, entries } = await readExport(stream);

		const folderEntry = manifest.folders!.find((f) => f.id === folder.id)!;
		expect(manifest.workflows!.map(({ id }) => id).sort()).toEqual([workflow.id, second.id].sort());
		for (const { id, target } of manifest.workflows!) {
			expect(target).toMatch(new RegExp(`^${folderEntry.target}/workflows/[^/]+$`));
			const file = entries.find((entry) => entry.name === `${target}/workflow.json`)!;
			expect(jsonParse(file.content.toString())).toMatchObject({ id });
		}
		expect(emit.mock.calls.filter(([name]) => name === 'n8n-package-exported')).toEqual([
			[
				'n8n-package-exported',
				expect.objectContaining({
					folderIds: [folder.id],
					counts: expect.objectContaining({ workflows: 2, folders: 1 }),
				}),
			],
		]);
	});

	it("gathers the contained workflows' credentials and variables at the package top level", async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		const folder = await createFolder(project, { name: 'in_progress' });
		const credential = await saveCredential(
			{ name: 'Linear API', type: 'httpHeaderAuth', data: { name: 'X-Auth', value: 'secret' } },
			{ project, role: 'credential:owner' },
		);
		const variable = await createVariable('API_URL', 'https://api.example.com');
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

		const { stream } = await service.exportPackage({
			user: owner,
			workflowIds: [],
			folderIds: [folder.id],
		});
		const { manifest, entries } = await readExport(stream);

		// Both bundle at the top level, not under the folder.
		expect(manifest.credentials).toEqual([
			{
				id: credential.id,
				name: credential.name,
				target: expect.stringMatching(/^credentials\//) as string,
			},
		]);
		expect(manifest.variables).toEqual([
			{ id: variable.id, name: 'API_URL', target: `variables/apiurl-${variable.id}` },
		]);
		expect(manifest.requirements).toEqual({
			credentials: [
				{
					id: credential.id,
					name: credential.name,
					type: 'httpHeaderAuth',
					usedBy: [{ kind: 'workflow', id: credentialWorkflow.id }],
				},
			],
			variables: [{ name: 'API_URL', usedBy: [{ kind: 'workflow', id: variableWorkflow.id }] }],
			nodeTypes: expect.arrayContaining([
				{
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 1,
					usedBy: [{ kind: 'workflow', id: credentialWorkflow.id }],
				},
			]),
		});
		const fileNames = entries.map((e) => e.name);
		expect(fileNames).toContain(`${manifest.credentials![0].target}/credential.json`);
		expect(fileNames).toContain(`${manifest.variables![0].target}/variable.json`);
	});

	it('aborts the whole export when a contained workflow is not exportable by the caller', async () => {
		const member = await createMember();
		const memberProject = await createTeamProject('Member project', member);
		const folder = await createFolder(memberProject, { name: 'in_progress' });

		const owner = await createOwner();
		const ownerProject = await createTeamProject('Owner project', owner);
		// The workflow is shared only with the owner's project but sits in the
		// member's folder, so the member can folder:read the folder yet cannot
		// workflow:export the workflow. The per-workflow export gate must abort.
		await createWorkflow({ name: 'secret', parentFolder: folder }, ownerProject);

		const exportPromise = service.exportPackage({
			user: member,
			workflowIds: [],
			folderIds: [folder.id],
		});
		await expect(exportPromise).rejects.toThrow(/workflow\(s\) not found or not accessible/);
		await expect(exportPromise).rejects.toBeInstanceOf(PackageEntityAccessDeniedError);
	});

	// Edge: a workflow in both folderIds and workflowIds is placed in the folder, once.
	it('places a workflow listed in both a folder and workflowIds inside the folder only', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Project A', owner);
		const folder = await createFolder(project, { name: 'in_progress' });
		const workflow = await createWorkflow({ name: 'triage', parentFolder: folder }, project);

		const { stream } = await service.exportPackage({
			user: owner,
			workflowIds: [workflow.id],
			folderIds: [folder.id],
		});
		const { manifest, entries } = await readExport(stream);

		const folderEntry = manifest.folders!.find((f) => f.id === folder.id)!;
		expect(manifest.workflows).toHaveLength(1);
		expect(manifest.workflows![0].id).toBe(workflow.id);
		expect(manifest.workflows![0].target).toMatch(
			new RegExp(`^${folderEntry.target}/workflows/[^/]+$`),
		);

		// Exactly one workflow.json on disk — no double write, no top-level orphan.
		expect(entries.filter((e) => e.name.endsWith('/workflow.json'))).toHaveLength(1);
	});
});
