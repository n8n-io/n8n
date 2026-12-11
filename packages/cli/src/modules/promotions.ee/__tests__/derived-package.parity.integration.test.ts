import { packagedModules } from '@/modules/modules.manifest';
import { mockDataTableSizeValidator } from '@n8n/backend-module-data-table/testing';
import { DataTableService } from '@n8n/backend-module-data-table';
import {
	createTeamProject,
	createWorkflow,
	getPersonalProject,
	randomCredentialPayload,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { getN8nVersion } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import { jsonParse } from 'n8n-workflow';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { N8nPackagesService } from '@/modules/n8n-packages/n8n-packages.service';
import type { PackageManifest } from '@/modules/n8n-packages/spec/manifest.schema';
import { saveCredential } from '@test-integration/db/credentials';
import { assignTagToWorkflow, createTag } from '@test-integration/db/tags';
import { createOwner } from '@test-integration/db/users';
import { createProjectVariable, createVariable } from '@test-integration/db/variables';
import { VariablesService } from '@/environments.ee/variables/variables.service.ee';

import {
	buildVersionedWorkflow,
	buildWorkflowCallingSubWorkflow,
	buildWorkflowReferencingCredential,
	buildWorkflowReferencingDataTables,
	buildWorkflowReferencingVariables,
	buildWorkflowUsingErrorWorkflow,
	credentialNode,
	noOpNode,
} from '@/modules/n8n-packages/__tests__/utils/test-builders';

import { canonicalizeManifest, DerivedPackageReader } from '../derived-package';
import { GitCommitPackageReader } from '../git-commit-package-reader';
import { instancePromotionExportRequest } from '../instance-package';

async function collectFiles(root: string): Promise<Map<string, Buffer>> {
	const files = new Map<string, Buffer>();

	const walk = async (dir: string): Promise<void> => {
		for (const entry of await readdir(dir, { withFileTypes: true })) {
			const absolute = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				await walk(absolute);
				continue;
			}
			const relative = path.relative(root, absolute).split(path.sep).join('/');
			files.set(relative, await readFile(absolute));
		}
	};

	await walk(root);
	return files;
}

function idsInFiles(files: Map<string, Buffer>, fileName: string): Set<string> {
	const ids = new Set<string>();
	for (const [filePath, content] of files) {
		if (!filePath.endsWith(`/${fileName}`) && filePath !== fileName) continue;
		const parsed: unknown = jsonParse(content.toString('utf-8'));
		if (
			typeof parsed === 'object' &&
			parsed !== null &&
			'id' in parsed &&
			typeof parsed.id === 'string'
		) {
			ids.add(parsed.id);
		}
	}
	return ids;
}

/**
 * The accepted known gap: without an entity file the reader cannot know a name.
 * Credentials fall back to the id. Workflows get no name, also when the exporter
 * could read the name of a workflow outside the package.
 */
function applyNamedNameException(
	manifest: PackageManifest,
	files: Map<string, Buffer>,
): { expected: PackageManifest; credentialIds: string[]; workflowIds: string[] } {
	const credentialFileIds = idsInFiles(files, 'credential.json');
	const workflowFileIds = idsInFiles(files, 'workflow.json');
	const credentialIds: string[] = [];
	const workflowIds: string[] = [];

	const credentials = manifest.requirements?.credentials?.map((row) => {
		if (credentialFileIds.has(row.id)) return row;
		credentialIds.push(row.id);
		return { ...row, name: row.id };
	});
	const workflows = manifest.requirements?.workflows?.map((row) => {
		if (workflowFileIds.has(row.id)) return row;
		workflowIds.push(row.id);
		const { name: _name, ...rest } = row;
		return rest;
	});

	const requirements = manifest.requirements
		? {
				...manifest.requirements,
				...(credentials ? { credentials } : {}),
				...(workflows ? { workflows } : {}),
			}
		: undefined;

	return {
		expected: { ...manifest, ...(requirements ? { requirements } : {}) },
		credentialIds,
		workflowIds,
	};
}

describe('DerivedPackageReader parity with Promote export', () => {
	let packagesService: N8nPackagesService;
	let dataTableService: DataTableService;
	let owner: User;
	let project: Project;

	beforeAll(async () => {
		await testModules.loadModules(['n8n-packages', 'data-table'], packagedModules);
		await testDb.init();
		mockDataTableSizeValidator();
		packagesService = Container.get(N8nPackagesService);
		dataTableService = Container.get(DataTableService);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	beforeEach(async () => {
		await testDb.truncate([
			'WorkflowEntity',
			'WorkflowHistory',
			'SharedWorkflow',
			'Folder',
			'CredentialsEntity',
			'SharedCredentials',
			'Variables',
			'TagEntity',
			'WorkflowTagMapping',
			'DataTable',
			'DataTableColumn',
			'ProjectRelation',
			'Project',
		]);
		await Container.get(VariablesService).updateCache();
		owner = await createOwner();
		project = await createTeamProject('Project A', owner);
	});

	async function deriveFromExport(options: {
		projectIds: string[];
		credentialIds: string[];
	}): Promise<{
		derived: PackageManifest;
		expected: PackageManifest;
		files: Map<string, Buffer>;
		credentialIdsWithoutFiles: string[];
		workflowIdsWithoutFiles: string[];
	}> {
		const targetDir = await mkdtemp(path.join(tmpdir(), 'derived-package-parity-'));
		try {
			const exportResult = await packagesService.exportPackageToDirectory(
				instancePromotionExportRequest({
					user: owner,
					projectIds: options.projectIds,
					credentialIds: options.credentialIds,
				}),
				{ targetDir },
			);
			const files = await collectFiles(targetDir);
			files.set('manifest.json', Buffer.from(JSON.stringify({ packageFormatVersion: '1' })));

			const derived = await Container.get(DerivedPackageReader).read(
				new GitCommitPackageReader(files),
			);
			if (!derived) throw new Error('DerivedPackageReader returned null for an exported package');

			// The reader takes the header from the local instance, like the exporter.
			expect(derived.manifest.sourceN8nVersion).toBe(getN8nVersion());
			expect(derived.manifest.sourceId).toBe(Container.get(InstanceSettings).instanceId);

			const { expected, credentialIds, workflowIds } = applyNamedNameException(
				canonicalizeManifest(exportResult.manifest),
				files,
			);

			return {
				derived: derived.manifest,
				expected,
				files,
				credentialIdsWithoutFiles: credentialIds,
				workflowIdsWithoutFiles: workflowIds,
			};
		} finally {
			await rm(targetDir, { recursive: true, force: true });
		}
	}

	it('keeps one credential row when two workflows share it', async () => {
		const credential = await saveCredential(
			{ ...randomCredentialPayload(), name: 'Shared GitHub' },
			{
				project,
				role: 'credential:owner',
			},
		);
		await buildWorkflowReferencingCredential({
			name: 'Workflow A',
			project,
			credential,
		});
		await buildWorkflowReferencingCredential({
			name: 'Workflow B',
			project,
			credential,
		});

		const { derived, expected } = await deriveFromExport({
			projectIds: [project.id],
			credentialIds: [credential.id],
		});

		expect(derived.requirements?.credentials).toHaveLength(1);
		expect(derived.requirements?.credentials?.[0]?.usedBy).toHaveLength(2);
		expect(derived).toEqual(expected);
	});

	it('uses the credential id as the name when the owner project is not promoted', async () => {
		const other = await createTeamProject('Other', owner);
		const credential = await saveCredential(
			{ ...randomCredentialPayload(), name: 'Other GitHub' },
			{
				project: other,
				role: 'credential:owner',
			},
		);
		await buildWorkflowReferencingCredential({
			name: 'Caller',
			project,
			credential,
		});

		const { derived, expected, credentialIdsWithoutFiles, files } = await deriveFromExport({
			projectIds: [project.id],
			credentialIds: [],
		});

		expect([...files.keys()].some((filePath) => filePath.endsWith('/credential.json'))).toBe(false);
		expect(credentialIdsWithoutFiles).toEqual([credential.id]);
		expect(derived.requirements?.credentials).toEqual([
			expect.objectContaining({ id: credential.id, name: credential.id }),
		]);
		expect(derived).toEqual(expected);
	});

	it('lists a data table referenced by id and skips name and expression modes', async () => {
		const dataTable = await dataTableService.createDataTable(project.id, {
			name: 'Customers',
			columns: [{ name: 'email', type: 'string' }],
		});
		await buildWorkflowReferencingDataTables({
			name: 'By id',
			project,
			references: [{ dataTableId: dataTable.id, mode: 'id' }],
		});
		await createWorkflow(
			{
				name: 'By name',
				nodes: [
					{
						id: 'n-name',
						name: 'Data table name',
						type: 'n8n-nodes-base.dataTable',
						typeVersion: 1,
						position: [0, 0],
						parameters: {
							dataTableId: { __rl: true, mode: 'name', value: 'Customers' },
						},
					},
				],
				connections: {},
			},
			project,
		);
		await createWorkflow(
			{
				name: 'By expression',
				nodes: [
					{
						id: 'n-expr',
						name: 'Data table expr',
						type: 'n8n-nodes-base.dataTable',
						typeVersion: 1,
						position: [0, 0],
						parameters: {
							dataTableId: { __rl: true, mode: 'id', value: '={{ $json.id }}' },
						},
					},
				],
				connections: {},
			},
			project,
		);

		const { derived, expected } = await deriveFromExport({
			projectIds: [project.id],
			credentialIds: [],
		});

		expect(derived.requirements?.dataTables).toEqual([
			expect.objectContaining({ id: dataTable.id, name: 'Customers' }),
		]);
		expect(derived).toEqual(expected);
	});

	it('lists variables in dot and bracket notation, including a missing name', async () => {
		await createVariable('API_URL', 'https://example.com');
		await createVariable('legacy-key', 'legacy');
		await buildWorkflowReferencingVariables({
			name: 'Vars',
			project,
			variableNames: ['API_URL', 'legacy-key', 'MISSING_VAR'],
		});

		const { derived, expected, files } = await deriveFromExport({
			projectIds: [project.id],
			credentialIds: [],
		});

		const variableNames = derived.requirements?.variables?.map(({ name }) => name).sort();
		expect(variableNames).toEqual(['API_URL', 'MISSING_VAR', 'legacy-key']);
		expect(
			[...files.keys()].filter((filePath) => filePath.endsWith('/variable.json')),
		).toHaveLength(2);
		expect(derived).toEqual(expected);
	});

	it('keeps a project variable and a global variable with the same name', async () => {
		const projectB = await createTeamProject('Project B', owner);
		const globalVariable = await createVariable('API_URL', 'global');
		const projectVariable = await createProjectVariable('API_URL', 'project', project);
		await buildWorkflowReferencingVariables({
			name: 'Uses project API_URL',
			project,
			variableNames: ['API_URL'],
		});
		await buildWorkflowReferencingVariables({
			name: 'Uses global API_URL',
			project: projectB,
			variableNames: ['API_URL'],
		});

		const { derived, expected } = await deriveFromExport({
			projectIds: [project.id, projectB.id],
			credentialIds: [],
		});

		expect(derived.variables?.map(({ id }) => id).sort()).toEqual(
			[globalVariable.id, projectVariable.id].sort(),
		);
		expect(derived.requirements?.variables).toEqual([expect.objectContaining({ name: 'API_URL' })]);
		expect(derived).toEqual(expected);
	});

	it('lists a tag shared by two workflows', async () => {
		const workflowA = await createWorkflow({ name: 'A' }, project);
		const workflowB = await createWorkflow({ name: 'B' }, project);
		const tag = await createTag({ name: 'shared' }, workflowA);
		await assignTagToWorkflow(tag, workflowB);

		const { derived, expected } = await deriveFromExport({
			projectIds: [project.id],
			credentialIds: [],
		});

		expect(derived.requirements?.tags).toEqual([
			expect.objectContaining({
				id: tag.id,
				name: 'shared',
				usedBy: expect.arrayContaining([
					{ kind: 'workflow', id: workflowA.id },
					{ kind: 'workflow', id: workflowB.id },
				]),
			}),
		]);
		expect(derived.requirements?.tags?.[0]?.usedBy).toHaveLength(2);
		expect(derived).toEqual(expected);
	});

	it('lists a sub-workflow node and an error workflow that are in the package', async () => {
		const sub = await createWorkflow({ name: 'Sub' }, project);
		const errorWorkflow = await createWorkflow({ name: 'Error' }, project);
		await buildWorkflowCallingSubWorkflow({
			name: 'Caller',
			project,
			subWorkflowId: sub.id,
		});
		await buildWorkflowUsingErrorWorkflow({
			name: 'With error',
			project,
			errorWorkflowId: errorWorkflow.id,
		});

		const { derived, expected } = await deriveFromExport({
			projectIds: [project.id],
			credentialIds: [],
		});

		const workflowReqIds = derived.requirements?.workflows?.map(({ id }) => id).sort();
		expect(workflowReqIds).toEqual([errorWorkflow.id, sub.id].sort());
		expect(derived.requirements?.workflows?.every((row) => row.name !== undefined)).toBe(true);
		expect(derived).toEqual(expected);
	});

	it('omits the name of a sub-workflow in a personal project', async () => {
		const personal = await getPersonalProject(owner);
		const personalWorkflow = await createWorkflow({ name: 'Personal sub' }, personal);
		await buildWorkflowCallingSubWorkflow({
			name: 'Team caller',
			project,
			subWorkflowId: personalWorkflow.id,
		});

		const { derived, expected, workflowIdsWithoutFiles } = await deriveFromExport({
			projectIds: [project.id],
			credentialIds: [],
		});

		expect(workflowIdsWithoutFiles).toEqual([personalWorkflow.id]);
		expect(derived.requirements?.workflows).toEqual([
			expect.objectContaining({ id: personalWorkflow.id }),
		]);
		expect(derived.requirements?.workflows?.[0]).not.toHaveProperty('name');
		expect(derived).toEqual(expected);
	});

	it('marks an archived workflow on the workflow entry', async () => {
		await createWorkflow({ name: 'Archived', isArchived: true }, project);

		const { derived, expected } = await deriveFromExport({
			projectIds: [project.id],
			credentialIds: [],
		});

		expect(derived.workflows).toEqual([
			expect.objectContaining({ name: 'Archived', isArchived: true }),
		]);
		expect(derived).toEqual(expected);
	});

	it('uses the draft nodes, not the published-only credential', async () => {
		const draftCredential = await saveCredential(
			{ ...randomCredentialPayload(), name: 'Draft cred' },
			{
				project,
				role: 'credential:owner',
			},
		);
		const publishedCredential = await saveCredential(
			{ ...randomCredentialPayload(), name: 'Published cred' },
			{ project, role: 'credential:owner' },
		);
		await buildVersionedWorkflow({
			name: 'Versioned',
			project,
			versions: [
				[credentialNode(publishedCredential)],
				[credentialNode(draftCredential), noOpNode('Draft only')],
			],
			publishedVersion: 0,
		});

		const { derived, expected } = await deriveFromExport({
			projectIds: [project.id],
			credentialIds: [draftCredential.id, publishedCredential.id],
		});

		expect(derived.requirements?.credentials?.map(({ id }) => id)).toEqual([draftCredential.id]);
		expect(derived.requirements?.credentials?.map(({ id }) => id)).not.toContain(
			publishedCredential.id,
		);
		expect(derived).toEqual(expected);
	});

	it('exports two promoted projects in one package', async () => {
		const projectB = await createTeamProject('Project B', owner);
		await createWorkflow({ name: 'In A' }, project);
		await createWorkflow({ name: 'In B' }, projectB);

		const { derived, expected } = await deriveFromExport({
			projectIds: [project.id, projectB.id],
			credentialIds: [],
		});

		expect(derived.projects?.map(({ name }) => name).sort()).toEqual(['Project A', 'Project B']);
		expect(derived.workflows).toHaveLength(2);
		expect(derived).toEqual(expected);
	});
});
