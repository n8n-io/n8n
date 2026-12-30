import type { CredentialTypes } from '@/credential-types';
import type { ModuleRegistry } from '@n8n/backend-common';
import { BadRequestError, UserError } from '@n8n/errors';
import type { InstanceSettings } from 'n8n-core';
import type { INode, INodeCredentialsDetails } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { CredentialRequirementsExtractor } from '@/modules/n8n-packages/entities/credential/credential-requirements.extractor';
import { DataTableRequirementsExtractor } from '@/modules/n8n-packages/entities/data-table/data-table-requirements.extractor';
import { TagRequirementsExtractor } from '@/modules/n8n-packages/entities/tag/tag-requirements.extractor';
import { VariableRequirementsExtractor } from '@/modules/n8n-packages/entities/variable/variable-requirements.extractor';
import { WorkflowSerializer } from '@/modules/n8n-packages/entities/workflow/workflow.serializer';
import type { WorkflowPackageContent } from '@/modules/n8n-packages/entities/workflow/workflow.serializer';
import {
	PackageDirectoryInventoryReader,
	type PackageDirectoryInventory,
	type InventoryWorkflow,
} from '@/modules/n8n-packages/io/directory/package-directory-inventory-reader';
import type { PackageManifest } from '@/modules/n8n-packages/spec/manifest.schema';

import {
	canonicalizeManifest,
	DerivedPackageReader,
	derivePackage,
	freezeDerivedPackage,
	type DerivedPackageHeader,
	type RequirementExtractors,
} from '../derived-package';
import { commitFileSource } from '../git-commit-package-reader';

const header: DerivedPackageHeader = {
	packageFormatVersion: '1',
	sourceN8nVersion: '1.99.0',
	sourceId: 'inst-1',
};

const extractors: RequirementExtractors = {
	credential: new CredentialRequirementsExtractor(),
	dataTable: new DataTableRequirementsExtractor(),
	variable: new VariableRequirementsExtractor(),
	tag: new TagRequirementsExtractor(),
};

function emptyInventory(
	overrides: Partial<PackageDirectoryInventory> = {},
): PackageDirectoryInventory {
	return {
		projects: [],
		workflows: [],
		folders: [],
		credentials: [],
		variables: [],
		dataTables: [],
		tags: [],
		customFields: [],
		...overrides,
	};
}

function workflowContent(
	overrides: Partial<WorkflowPackageContent> & { nodes?: INode[] } = {},
): WorkflowPackageContent {
	return {
		name: 'Workflow',
		description: null,
		nodes: [],
		connections: {},
		nodeGroups: [],
		isArchived: false,
		...overrides,
	};
}

function inventoryWorkflow(
	overrides: Partial<InventoryWorkflow> & Pick<InventoryWorkflow, 'id' | 'name' | 'path'>,
): InventoryWorkflow {
	return {
		projectId: 'p1',
		tagIds: [],
		content: workflowContent({ name: overrides.name }),
		...overrides,
	};
}

/** Without `credentialName`, the reference has no name, as on a branch written before names. */
function credentialNode(id: string, type = 'githubApi', credentialName?: string): INode {
	const details = credentialName === undefined ? { id } : { id, name: credentialName };
	return {
		id: `http-${id}`,
		name: 'HTTP',
		type: 'n8n-nodes-base.httpRequest',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		credentials: { [type]: details as INodeCredentialsDetails },
	};
}

function dataTableNode(id: string): INode {
	return {
		id: `dt-${id}`,
		name: 'Data table',
		type: 'n8n-nodes-base.dataTable',
		typeVersion: 1,
		position: [0, 0],
		parameters: {
			dataTableId: { __rl: true, mode: 'id', value: id },
		},
	};
}

function executeWorkflowNode(workflowId: string, cachedResultName?: string): INode {
	return {
		id: `exec-${workflowId}`,
		name: 'Execute Workflow',
		type: 'n8n-nodes-base.executeWorkflow',
		typeVersion: 1,
		position: [0, 0],
		parameters: {
			workflowId: {
				__rl: true,
				mode: 'list',
				value: workflowId,
				...(cachedResultName !== undefined ? { cachedResultName } : {}),
			},
		},
	};
}

function filesOf(files: Record<string, unknown>): Map<string, Buffer> {
	return new Map(
		Object.entries(files).map(([filePath, content]) => [
			filePath,
			Buffer.from(typeof content === 'string' ? content : JSON.stringify(content)),
		]),
	);
}

function serializedWorkflow(
	id: string,
	name: string,
	overrides: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		id,
		name,
		nodes: [],
		connections: {},
		parentFolderId: null,
		isArchived: false,
		...overrides,
	};
}

const metadata = { versionId: 'v1', publishedVersionId: null };

function makeReader(instanceId = 'inst-test', dataTablesActive = true): DerivedPackageReader {
	const credentialTypes = mock<CredentialTypes>();
	credentialTypes.recognizes.mockReturnValue(false);
	return new DerivedPackageReader(
		new PackageDirectoryInventoryReader(new WorkflowSerializer(), credentialTypes),
		mock<InstanceSettings>({ instanceId }),
		new CredentialRequirementsExtractor(),
		new DataTableRequirementsExtractor(),
		new VariableRequirementsExtractor(),
		new TagRequirementsExtractor(),
		mock<ModuleRegistry>({ isActive: () => dataTablesActive }),
	);
}

describe('derivePackage', () => {
	it('omits empty entity lists and requirements', () => {
		expect(derivePackage(emptyInventory(), header, extractors)).toEqual({
			packageFormatVersion: '1',
			sourceN8nVersion: '1.99.0',
			sourceId: 'inst-1',
		});
	});

	it('builds list entries from inventory files', () => {
		const manifest = derivePackage(
			emptyInventory({
				projects: [{ path: 'projects/alpha-p1', id: 'p1', name: 'Alpha' }],
				folders: [
					{
						path: 'projects/alpha-p1/folders/ops-f1/folder.json',
						projectId: 'p1',
						folder: { id: 'f1', name: 'Ops', parentFolderId: null, resourceType: 'workflow' },
					},
				],
				workflows: [
					inventoryWorkflow({
						id: 'w1',
						name: 'Root',
						path: 'projects/alpha-p1/workflows/root-w1/workflow.json',
					}),
				],
				credentials: [
					{
						path: 'projects/alpha-p1/credentials/gh-c1/credential.json',
						projectId: 'p1',
						credential: { id: 'c1', name: 'GitHub', type: 'githubApi' },
					},
				],
				dataTables: [
					{
						path: 'data-tables/orders-dt1/data-table.json',
						dataTable: {
							id: 'dt1',
							name: 'Orders',
							columns: [{ name: 'email', type: 'string', index: 0 }],
						},
					},
				],
				variables: [
					{
						path: 'variables/apiurl-var_g/variable.json',
						projectId: null,
						variable: { name: 'API_URL', type: 'string' },
					},
				],
				tags: [{ path: 'tags/urgent-t1/tag.json', tag: { id: 't1', name: 'Urgent' } }],
			}),
			header,
			extractors,
		);

		expect(manifest.projects).toEqual([{ id: 'p1', name: 'Alpha', target: 'projects/alpha-p1' }]);
		expect(manifest.folders).toEqual([
			{ id: 'f1', name: 'Ops', target: 'projects/alpha-p1/folders/ops-f1' },
		]);
		expect(manifest.workflows).toEqual([
			{
				id: 'w1',
				name: 'Root',
				target: 'projects/alpha-p1/workflows/root-w1',
				isArchived: false,
			},
		]);
		expect(manifest.credentials).toEqual([
			{ id: 'c1', name: 'GitHub', target: 'projects/alpha-p1/credentials/gh-c1' },
		]);
		expect(manifest.dataTables).toEqual([
			{ id: 'dt1', name: 'Orders', target: 'data-tables/orders-dt1' },
		]);
		expect(manifest.variables).toEqual([
			{ id: 'var_g', name: 'API_URL', target: 'variables/apiurl-var_g' },
		]);
		expect(manifest.tags).toEqual([{ id: 't1', name: 'Urgent', target: 'tags/urgent-t1' }]);
	});

	it('uses the directory id for two variable files that share a key', () => {
		const manifest = derivePackage(
			emptyInventory({
				variables: [
					{
						path: 'variables/apiurl-var_g/variable.json',
						projectId: null,
						variable: { name: 'API_URL', type: 'string' },
					},
					{
						path: 'projects/x/variables/apiurl-var_p/variable.json',
						projectId: 'p1',
						variable: { name: 'API_URL', type: 'string' },
					},
				],
			}),
			header,
			extractors,
		);

		expect(manifest.variables).toEqual([
			{ id: 'var_p', name: 'API_URL', target: 'projects/x/variables/apiurl-var_p' },
			{ id: 'var_g', name: 'API_URL', target: 'variables/apiurl-var_g' },
		]);
	});

	it('throws a UserError when two variable directories have the same id', () => {
		const inventory = emptyInventory({
			variables: [
				{
					path: 'variables/a-var_1/variable.json',
					projectId: null,
					variable: { name: 'A', type: 'string' },
				},
				{
					path: 'projects/x/variables/b-var_1/variable.json',
					projectId: 'p1',
					variable: { name: 'B', type: 'string' },
				},
			],
		});

		expect(() => derivePackage(inventory, header, extractors)).toThrow(UserError);
		expect(() => derivePackage(inventory, header, extractors)).toThrow('have the same id "var_1"');
	});

	it('uses the first credential type when the credential file is absent', () => {
		const manifest = derivePackage(
			emptyInventory({
				workflows: [
					inventoryWorkflow({
						id: 'w1',
						name: 'First',
						path: 'projects/p/workflows/first-w1/workflow.json',
						content: workflowContent({ nodes: [credentialNode('c1', 'githubApi')] }),
					}),
					inventoryWorkflow({
						id: 'w2',
						name: 'Second',
						path: 'projects/p/workflows/second-w2/workflow.json',
						content: workflowContent({ nodes: [credentialNode('c1', 'githubOAuth2Api')] }),
					}),
				],
			}),
			header,
			extractors,
		);

		expect(manifest.requirements?.credentials).toEqual([
			expect.objectContaining({ id: 'c1', type: 'githubApi' }),
		]);
	});

	it('groups a credential shared by two workflows and sorts usedBy', () => {
		const manifest = derivePackage(
			emptyInventory({
				workflows: [
					inventoryWorkflow({
						id: 'w-b',
						name: 'B',
						path: 'projects/p1/workflows/b/workflow.json',
						content: workflowContent({ nodes: [credentialNode('c1')] }),
					}),
					inventoryWorkflow({
						id: 'w-a',
						name: 'A',
						path: 'projects/p1/workflows/a/workflow.json',
						content: workflowContent({ nodes: [credentialNode('c1')] }),
					}),
				],
				credentials: [
					{
						path: 'projects/p1/credentials/c1/credential.json',
						projectId: 'p1',
						credential: { id: 'c1', name: 'GitHub', type: 'githubApi' },
					},
				],
			}),
			header,
			extractors,
		);

		expect(manifest.requirements?.credentials).toEqual([
			{
				id: 'c1',
				name: 'GitHub',
				type: 'githubApi',
				usedBy: [
					{ kind: 'workflow', id: 'w-a' },
					{ kind: 'workflow', id: 'w-b' },
				],
			},
		]);
	});

	it('uses the id as the name when a required credential, data table or tag file is absent', () => {
		const manifest = derivePackage(
			emptyInventory({
				workflows: [
					inventoryWorkflow({
						id: 'Y',
						name: 'Y',
						path: 'projects/p1/workflows/y/workflow.json',
						tagIds: ['t-missing'],
						content: workflowContent({
							nodes: [credentialNode('c-missing'), dataTableNode('T')],
						}),
					}),
				],
			}),
			header,
			extractors,
		);

		expect(manifest.requirements?.credentials).toEqual([
			{
				id: 'c-missing',
				name: 'c-missing',
				type: 'githubApi',
				usedBy: [{ kind: 'workflow', id: 'Y' }],
			},
		]);
		expect(manifest.requirements?.dataTables).toEqual([
			{ id: 'T', name: 'T', usedBy: [{ kind: 'workflow', id: 'Y' }] },
		]);
		expect(manifest.requirements?.tags).toEqual([
			{ id: 't-missing', name: 't-missing', usedBy: [{ kind: 'workflow', id: 'Y' }] },
		]);
	});

	it('names a credential without a file by the name in the workflow file', () => {
		const manifest = derivePackage(
			emptyInventory({
				workflows: [
					inventoryWorkflow({
						id: 'A',
						name: 'A',
						path: 'projects/p1/workflows/a/workflow.json',
						content: workflowContent({ nodes: [credentialNode('c-other', 'githubApi')] }),
					}),
					inventoryWorkflow({
						id: 'B',
						name: 'B',
						path: 'projects/p1/workflows/b/workflow.json',
						content: workflowContent({
							nodes: [credentialNode('c-other', 'githubApi', 'GitHub key')],
						}),
					}),
				],
			}),
			header,
			extractors,
		);

		// Workflow A has no name for the credential, so the name of workflow B is used.
		expect(manifest.requirements?.credentials).toEqual([
			{
				id: 'c-other',
				name: 'GitHub key',
				type: 'githubApi',
				usedBy: [
					{ kind: 'workflow', id: 'A' },
					{ kind: 'workflow', id: 'B' },
				],
			},
		]);
	});

	it('prefers the name in the credential file to the name in the workflow file', () => {
		const manifest = derivePackage(
			emptyInventory({
				workflows: [
					inventoryWorkflow({
						id: 'A',
						name: 'A',
						path: 'projects/p1/workflows/a/workflow.json',
						content: workflowContent({
							nodes: [credentialNode('c1', 'githubApi', 'Old name')],
						}),
					}),
				],
				credentials: [
					{
						path: 'projects/p1/credentials/gh-c1/credential.json',
						projectId: 'p1',
						credential: { id: 'c1', name: 'New name', type: 'githubApi' },
					},
				],
			}),
			header,
			extractors,
		);

		expect(manifest.requirements?.credentials?.[0]).toMatchObject({ id: 'c1', name: 'New name' });
	});

	it('omits the name of a referenced workflow that has no file, even when a node keeps one', () => {
		const manifest = derivePackage(
			emptyInventory({
				workflows: [
					inventoryWorkflow({
						id: 'Y',
						name: 'Y',
						path: 'projects/p1/workflows/y/workflow.json',
						content: workflowContent({ nodes: [executeWorkflowNode('sub-1', 'Helper')] }),
					}),
				],
			}),
			header,
			extractors,
		);

		expect(manifest.requirements?.workflows).toEqual([
			{ id: 'sub-1', usedBy: [{ kind: 'workflow', id: 'Y' }] },
		]);
		expect(manifest.requirements?.workflows?.[0]).not.toHaveProperty('name');
	});

	it('names a required credential, data table or workflow without a file by its id', () => {
		const manifest = derivePackage(
			emptyInventory({
				workflows: [
					inventoryWorkflow({
						id: 'Y',
						name: 'Y',
						path: 'projects/p1/workflows/y/workflow.json',
						content: workflowContent({
							nodes: [
								credentialNode('c-missing'),
								dataTableNode('T'),
								executeWorkflowNode('sub-1', 'Helper'),
								executeWorkflowNode('sub-2', 'Report'),
							],
						}),
					}),
					inventoryWorkflow({
						id: 'sub-2',
						name: 'Report',
						path: 'projects/p1/workflows/sub-2/workflow.json',
					}),
				],
			}),
			header,
			extractors,
		);

		// A dependency without a file of its own keeps its id as the name.
		expect(manifest.requirements?.credentials?.[0]).toMatchObject({
			id: 'c-missing',
			name: 'c-missing',
		});
		expect(manifest.requirements?.dataTables?.[0]).toMatchObject({ id: 'T', name: 'T' });
		// sub-1 has no file, so it has no name; sub-2 has a file, so its file name wins.
		expect(manifest.requirements?.workflows).toEqual([
			{ id: 'sub-1', usedBy: [{ kind: 'workflow', id: 'Y' }] },
			{ id: 'sub-2', name: 'Report', usedBy: [{ kind: 'workflow', id: 'Y' }] },
		]);
	});
	it('derives custom field requirements from the definitions file and the workflow values', () => {
		const department = {
			key: 'department',
			label: 'Department',
			type: 'single-select' as const,
			required: true,
			appliesTo: ['workflow' as const],
			options: ['Finance', 'Sales'],
		};
		const steward = {
			...department,
			key: 'steward',
			label: 'Steward',
			type: 'user' as const,
			options: [],
		};
		const unused = { ...department, key: 'unused', label: 'Unused' };
		const manifest = derivePackage(
			emptyInventory({
				workflows: [
					inventoryWorkflow({
						id: 'B',
						name: 'B',
						path: 'projects/p1/workflows/b/workflow.json',
						customFields: { department: ['Legal'], steward: ['a@n8n.io'], missing: ['X'] },
					}),
					inventoryWorkflow({
						id: 'A',
						name: 'A',
						path: 'projects/p1/workflows/a/workflow.json',
						customFields: { department: [] },
					}),
				],
				customFields: [unused, steward, department].map((definition) => ({
					path: 'custom-fields.json',
					definition,
				})),
			}),
			header,
			extractors,
		);

		// The file holds the preset options. A label that only a value has is added.
		expect(manifest.requirements?.customFields).toEqual([
			{
				...department,
				options: ['Finance', 'Sales', 'Legal'],
				usedBy: [
					{ kind: 'workflow', id: 'A' },
					{ kind: 'workflow', id: 'B' },
				],
			},
			{ ...steward, usedBy: [{ kind: 'workflow', id: 'B' }] },
		]);
	});
});

describe('canonicalizeManifest', () => {
	it('returns the same lists when the input order changes', () => {
		const base = derivePackage(
			emptyInventory({
				projects: [
					{ path: 'projects/b-p2', id: 'p2', name: 'B' },
					{ path: 'projects/a-p1', id: 'p1', name: 'A' },
				],
			}),
			header,
			extractors,
		);
		const reversed: PackageManifest = {
			...base,
			projects: [...(base.projects ?? [])].reverse(),
		};

		expect(canonicalizeManifest(reversed)).toEqual(base);
	});

	it('adds no keys that the input does not have', () => {
		const input: PackageManifest = {
			packageFormatVersion: '1',
			sourceN8nVersion: '1.99.0',
			sourceId: 'inst-1',
			workflows: [{ id: 'w1', name: 'A', target: 'workflows/a-w1', isArchived: false }],
			requirements: { variables: [{ name: 'X', usedBy: [{ kind: 'workflow', id: 'w1' }] }] },
		};

		const output = canonicalizeManifest(input);

		expect(Object.keys(output).sort()).toEqual(Object.keys(input).sort());
		expect(Object.keys(output.requirements ?? {})).toEqual(['variables']);
	});
});

describe('DerivedPackageReader', () => {
	const reader = makeReader();

	it('returns null for an empty source', async () => {
		expect(await reader.read(commitFileSource(new Map()))).toBeNull();
	});

	it('returns null for a source with only files outside the package', async () => {
		expect(await reader.read(commitFileSource(filesOf({ 'README.md': 'hi' })))).toBeNull();
	});

	it('derives a package from the entity files when manifest.json is missing', async () => {
		const files = filesOf({ 'tags/urgent-t1/tag.json': { id: 't1', name: 'Urgent' } });
		const derived = await reader.read(commitFileSource(files));
		expect(derived?.inventory.tags).toHaveLength(1);
	});

	it('ignores manifest.json and derives from the entity files', async () => {
		const derived = await reader.read(
			commitFileSource(
				filesOf({
					'manifest.json': 'not json {',
					'tags/urgent-t1/tag.json': { id: 't1', name: 'Urgent' },
				}),
			),
		);
		expect(derived?.inventory.tags).toHaveLength(1);
	});

	it('reads custom field definitions from custom-fields.json', async () => {
		const definition = {
			key: 'region',
			label: 'Region',
			type: 'multi-select',
			required: false,
			appliesTo: ['workflow'],
			options: ['EU', 'US', 'APAC'],
		};
		const derived = await reader.read(
			commitFileSource(
				filesOf({
					'custom-fields.json': [definition],
					'projects/p1-p1/project.json': { id: 'p1', name: 'P1' },
					'projects/p1-p1/workflows/w-w1/workflow.json': serializedWorkflow('w1', 'W', {
						customFields: { region: ['EU'] },
					}),
					'projects/p1-p1/workflows/w-w1/workflow-metadata.json': metadata,
				}),
			),
		);

		expect(derived?.manifest.requirements?.customFields).toEqual([
			{ ...definition, usedBy: [{ kind: 'workflow', id: 'w1' }] },
		]);
	});

	it('throws a UserError when custom-fields.json is invalid', async () => {
		const read = reader.read(
			commitFileSource(
				filesOf({
					'custom-fields.json': [{ key: 'Bad Key' }],
					'tags/urgent-t1/tag.json': { id: 't1', name: 'Urgent' },
				}),
			),
		);
		await expect(read).rejects.toThrow(UserError);
		await expect(read).rejects.toThrow('custom-fields.json');
	});

	it('throws a UserError when a node credential has an empty type key', async () => {
		const files = filesOf({
			'projects/alpha-p1/project.json': { id: 'p1', name: 'Alpha' },
			'projects/alpha-p1/workflows/a-w1/workflow.json': serializedWorkflow('w1', 'A', {
				nodes: [{ ...credentialNode('c1'), credentials: { '': { id: 'c1' } } }],
			}),
			'projects/alpha-p1/workflows/a-w1/workflow-metadata.json': metadata,
		});

		await expect(reader.read(commitFileSource(files))).rejects.toThrow(UserError);
		await expect(reader.read(commitFileSource(files))).rejects.toThrow(
			'Package workflow file at projects/alpha-p1/workflows/a-w1/workflow.json has an invalid reference to credential "c1"',
		);
	});

	describe('the type of a credential outside a slice', () => {
		// The slice of p1 has no file for c1, because another project holds it. The type comes from
		// the workflow node, as Apply resolves it, with no committed manifest to read.
		const sliceWorkflow = (credentials: Record<string, unknown>) =>
			filesOf({
				'projects/alpha-p1/project.json': { id: 'p1', name: 'Alpha' },
				'projects/alpha-p1/workflows/a-w1/workflow.json': serializedWorkflow('w1', 'A', {
					nodes: [{ ...credentialNode('c1'), credentials }],
				}),
				'projects/alpha-p1/workflows/a-w1/workflow-metadata.json': metadata,
			});

		it('comes from the workflow when the slice holds no file for it', async () => {
			const slice = await reader.read(
				commitFileSource(sliceWorkflow({ httpBasicAuth: { id: 'c1' } })),
			);
			expect(slice?.manifest.requirements?.credentials).toEqual([
				expect.objectContaining({ id: 'c1', type: 'httpBasicAuth' }),
			]);
		});

		it('fails the read when the workflow references it with no type', async () => {
			// An empty type key has no credential file. The read reports the bad reference,
			// and does not use a different type.
			await expect(
				reader.read(commitFileSource(sliceWorkflow({ '': { id: 'c1' } }))),
			).rejects.toThrow('invalid reference to credential "c1"');
		});
	});

	it('throws a UserError that names the metadata path when a workflow has no metadata file', async () => {
		const files = filesOf({
			'projects/alpha-p1/project.json': { id: 'p1', name: 'Alpha' },
			'projects/alpha-p1/workflows/a-w1/workflow.json': serializedWorkflow('w1', 'A'),
		});

		const read = reader.read(commitFileSource(files));

		await expect(read).rejects.toThrow(UserError);
		await expect(read).rejects.toThrow(
			'Package workflow metadata file is missing at projects/alpha-p1/workflows/a-w1/workflow-metadata.json.',
		);
	});

	it('throws a UserError that names the metadata path when the metadata file is invalid', async () => {
		const files = filesOf({
			'projects/alpha-p1/project.json': { id: 'p1', name: 'Alpha' },
			'projects/alpha-p1/workflows/a-w1/workflow.json': serializedWorkflow('w1', 'A'),
			'projects/alpha-p1/workflows/a-w1/workflow-metadata.json': { publishedVersionId: 42 },
		});

		const read = reader.read(commitFileSource(files));

		await expect(read).rejects.toThrow(UserError);
		await expect(read).rejects.toThrow(
			'Package workflow metadata file at projects/alpha-p1/workflows/a-w1/workflow-metadata.json failed schema validation.',
		);
	});

	it('throws a UserError that names both files when two workflows have the same id', async () => {
		const files = filesOf({
			'projects/alpha-p1/project.json': { id: 'p1', name: 'Alpha' },
			'projects/alpha-p1/workflows/a-w1/workflow.json': serializedWorkflow('w1', 'A'),
			'projects/alpha-p1/workflows/a-w1/workflow-metadata.json': metadata,
			'projects/alpha-p1/workflows/b-w1/workflow.json': serializedWorkflow('w1', 'B'),
			'projects/alpha-p1/workflows/b-w1/workflow-metadata.json': metadata,
		});

		const read = reader.read(commitFileSource(files));

		await expect(read).rejects.toThrow(UserError);
		await expect(read).rejects.toThrow(
			'The files at projects/alpha-p1/workflows/a-w1/workflow.json and projects/alpha-p1/workflows/b-w1/workflow.json both use it.',
		);
	});

	it('throws a UserError that names the file for a credential nested too deeply', async () => {
		// JSON.stringify overflows at this depth too, so build the file text directly.
		const depth = 20_000;
		const data = `${'{"nested":'.repeat(depth)}"x"${'}'.repeat(depth)}`;
		const path = 'projects/alpha-p1/credentials/deep-c1/credential.json';

		const read = reader.read(
			commitFileSource(
				filesOf({
					'projects/alpha-p1/project.json': { id: 'p1', name: 'Alpha' },
					[path]: `{"id":"c1","name":"Deep","type":"githubApi","data":{"deep":${data}}}`,
				}),
			),
		);

		await expect(read).rejects.toThrow(UserError);
		await expect(read).rejects.toThrow(
			`Package credential file at ${path} is nested too deeply to read.`,
		);
	});

	it('reads lists from entity files and ignores lists on the branch manifest', async () => {
		const result = await reader.read(
			commitFileSource(
				filesOf({
					'manifest.json': {
						packageFormatVersion: '3',
						sourceN8nVersion: 'old',
						sourceId: 'old-instance',
						projects: [{ id: 'stale', name: 'Stale', target: 'projects/stale' }],
						workflows: [{ id: 'stale-w', name: 'Stale', target: 'workflows/stale' }],
					},
					'projects/alpha-p1/project.json': { id: 'p1', name: 'Alpha' },
					'projects/alpha-p1/workflows/root-w1/workflow.json': serializedWorkflow('w1', 'Root'),
					'projects/alpha-p1/workflows/root-w1/workflow-metadata.json': metadata,
				}),
			),
		);

		expect(result).not.toBeNull();
		expect(result?.manifest.projects).toEqual([
			{ id: 'p1', name: 'Alpha', target: 'projects/alpha-p1' },
		]);
		expect(result?.manifest.workflows).toEqual([
			{ id: 'w1', name: 'Root', target: 'projects/alpha-p1/workflows/root-w1', isArchived: false },
		]);
		expect(result?.manifest.sourceId).toBe('inst-test');
		expect(result?.manifest.packageFormatVersion).toBe('1');
		expect(result?.manifest).not.toEqual(
			expect.objectContaining({
				projects: [{ id: 'stale', name: 'Stale', target: 'projects/stale' }],
			}),
		);
	});

	it('names a credential without a file by its id and ignores a leftover manifest row', async () => {
		const result = await reader.read(
			commitFileSource(
				filesOf({
					// A leftover manifest row is ignored; the id is the name.
					'manifest.json': {
						packageFormatVersion: '3',
						requirements: {
							credentials: [{ id: 'c-missing', name: 'GitHub key', type: 'githubApi', usedBy: [] }],
						},
					},
					'projects/alpha-p1/project.json': { id: 'p1', name: 'Alpha' },
					'projects/alpha-p1/workflows/root-w1/workflow.json': serializedWorkflow('w1', 'Root', {
						nodes: [credentialNode('c-missing')],
					}),
					'projects/alpha-p1/workflows/root-w1/workflow-metadata.json': metadata,
				}),
			),
		);

		expect(result?.manifest.requirements?.credentials?.[0]).toMatchObject({
			id: 'c-missing',
			name: 'c-missing',
		});
	});

	it('names a credential without a file by the name in workflow.json', async () => {
		const result = await reader.read(
			commitFileSource(
				filesOf({
					'projects/alpha-p1/project.json': { id: 'p1', name: 'Alpha' },
					'projects/alpha-p1/workflows/root-w1/workflow.json': serializedWorkflow('w1', 'Root', {
						nodes: [credentialNode('c-other', 'githubApi', 'GitHub key')],
					}),
					'projects/alpha-p1/workflows/root-w1/workflow-metadata.json': metadata,
				}),
			),
		);

		expect(result?.manifest.requirements?.credentials?.[0]).toMatchObject({
			id: 'c-other',
			name: 'GitHub key',
		});
	});

	it('ignores an agent.json file on the branch', async () => {
		const result = await reader.read(
			commitFileSource(
				filesOf({
					'projects/alpha-p1/project.json': { id: 'p1', name: 'Alpha' },
					'agents/bot-a1/agent.json': { id: 'a1', name: 'Bot' },
				}),
			),
		);

		expect(result?.manifest.agents).toBeUndefined();
		expect(result?.manifest.projects).toEqual([
			{ id: 'p1', name: 'Alpha', target: 'projects/alpha-p1' },
		]);
	});

	describe('readAtCommit', () => {
		const files = () =>
			filesOf({
				'projects/alpha-p1/project.json': { id: 'p1', name: 'Alpha' },
			});

		it('reads the files of a commit once and returns a frozen package', async () => {
			const readFiles = vi.fn(async () => files());

			const a = await reader.readAtCommit({ commitSha: 'sha-1' }, readFiles);
			const b = await reader.readAtCommit({ commitSha: 'sha-1' }, readFiles);

			expect(b).toBe(a);
			expect(readFiles).toHaveBeenCalledTimes(1);
			expect(Object.isFrozen(a?.manifest.projects)).toBe(true);
			expect(Object.isFrozen(a?.inventory.projects[0])).toBe(true);
		});

		it('caches a commit without a package', async () => {
			await reader.readAtCommit({ commitSha: 'sha-2' }, async () => new Map());
			const readFiles = vi.fn(async () => files());

			expect(await reader.readAtCommit({ commitSha: 'sha-2' }, readFiles)).toBeNull();
			expect(readFiles).not.toHaveBeenCalled();
		});

		it('reads a generic source again on each call and does not freeze it', async () => {
			const a = await reader.read(commitFileSource(files()));
			const b = await reader.read(commitFileSource(files()));

			expect(b).not.toBe(a);
			expect(Object.isFrozen(a?.manifest)).toBe(false);
		});

		it('derives a commit once, and its reader gives the derived manifest', async () => {
			const branchFiles = files();
			branchFiles.set(
				'manifest.json',
				Buffer.from(JSON.stringify({ packageFormatVersion: '3', projects: [] })),
			);

			const a = await reader.readCommit({ commitSha: 'sha-3', files: branchFiles });
			const b = await reader.readCommit({ commitSha: 'sha-3', files: new Map() });

			expect(b.manifest).toBe(a.manifest);
			expect(b.inventory).toBe(a.inventory);
			expect(await a.reader.readManifest()).toBe(a.manifest);
			expect(a.manifest.projects).toEqual([
				{ id: 'p1', name: 'Alpha', target: 'projects/alpha-p1' },
			]);
		});

		it('leaves a data table without a file out of what the importer reads', async () => {
			const { manifest, reader: importReader } = await reader.readCommit({
				commitSha: 'sha-missing-table',
				files: filesOf({
					'projects/alpha-p1/project.json': { id: 'p1', name: 'Alpha' },
					'projects/alpha-p1/data-tables/orders-dt1/data-table.json': {
						id: 'dt1',
						name: 'Orders',
						columns: [],
					},
					'projects/alpha-p1/workflows/a-w1/workflow.json': serializedWorkflow('w1', 'A', {
						nodes: [dataTableNode('dt1'), dataTableNode('dt-deleted')],
					}),
					'projects/alpha-p1/workflows/a-w1/workflow-metadata.json': metadata,
				}),
			});
			const usedBy = [{ kind: 'workflow', id: 'w1' }];

			expect((await importReader.readManifest()).requirements?.dataTables).toEqual([
				{ id: 'dt1', name: 'Orders', usedBy },
			]);
			expect(manifest.requirements?.dataTables).toEqual([
				{ id: 'dt-deleted', name: 'dt-deleted', usedBy },
				{ id: 'dt1', name: 'Orders', usedBy },
			]);
		});

		it('keeps a data table without a file when data tables are off, so the import stops', async () => {
			const { reader: importReader } = await makeReader('inst-test', false).readCommit({
				commitSha: 'sha-tables-off',
				files: filesOf({
					'projects/alpha-p1/project.json': { id: 'p1', name: 'Alpha' },
					'projects/alpha-p1/workflows/a-w1/workflow.json': serializedWorkflow('w1', 'A', {
						nodes: [dataTableNode('dt-deleted')],
					}),
					'projects/alpha-p1/workflows/a-w1/workflow-metadata.json': metadata,
				}),
			});

			expect((await importReader.readManifest()).requirements?.dataTables).toEqual([
				{ id: 'dt-deleted', name: 'dt-deleted', usedBy: [{ kind: 'workflow', id: 'w1' }] },
			]);
		});

		it('keeps the slice of each project apart from the whole package of the same commit', async () => {
			const sliceOf = (id: string, name: string) =>
				filesOf({
					[`projects/${name.toLowerCase()}-${id}/project.json`]: { id, name },
				});
			const read = async (projectId: string | undefined, source: Map<string, Buffer>) =>
				await reader.readAtCommit({ commitSha: 'sha-5', projectId }, async () => source);
			const projectIds = (read: Awaited<ReturnType<typeof reader.readAtCommit>>) =>
				read?.manifest.projects?.map(({ id }) => id);

			const whole = await read(
				undefined,
				filesOf({
					'projects/alpha-p1/project.json': { id: 'p1', name: 'Alpha' },
					'projects/beta-p2/project.json': { id: 'p2', name: 'Beta' },
				}),
			);
			const first = await read('p1', sliceOf('p1', 'Alpha'));
			const second = await read('p2', sliceOf('p2', 'Beta'));

			expect(projectIds(whole)).toEqual(['p1', 'p2']);
			expect(projectIds(first)).toEqual(['p1']);
			expect(projectIds(second)).toEqual(['p2']);
			// A later read of each scope gets its own package, and reads no file again.
			const unused = vi.fn(async () => new Map<string, Buffer>());
			await expect(reader.readAtCommit({ commitSha: 'sha-5' }, unused)).resolves.toBe(whole);
			await expect(
				reader.readAtCommit({ commitSha: 'sha-5', projectId: 'p1' }, unused),
			).resolves.toBe(first);
			await expect(
				reader.readAtCommit({ commitSha: 'sha-5', projectId: 'p2' }, unused),
			).resolves.toBe(second);
			expect(unused).not.toHaveBeenCalled();
		});

		it('reads the files of a commit once for concurrent calls', async () => {
			const readFiles = vi.fn(async () => files());

			const [a, b] = await Promise.all([
				reader.readAtCommit({ commitSha: 'sha-concurrent' }, readFiles),
				reader.readAtCommit({ commitSha: 'sha-concurrent' }, readFiles),
			]);

			expect(b).toBe(a);
			expect(readFiles).toHaveBeenCalledTimes(1);
		});

		it('throws for a commit without a package', async () => {
			const read = reader.readCommit({ commitSha: 'sha-4', files: new Map() });
			await expect(read).rejects.toThrow(BadRequestError);
			await expect(read).rejects.toThrow(
				'The remote branch has no exported package to import. Promote to it first.',
			);
		});

		it('reads the files of a commit again after a concurrent read fails', async () => {
			const broken = vi.fn(async (): Promise<ReadonlyMap<string, Buffer>> => {
				throw new Error('git read failed');
			});

			await expect(
				Promise.all([
					reader.readAtCommit({ commitSha: 'sha-failed' }, broken),
					reader.readAtCommit({ commitSha: 'sha-failed' }, broken),
				]),
			).rejects.toThrow('git read failed');
			expect(broken).toHaveBeenCalledTimes(1);

			expect(
				await reader.readAtCommit({ commitSha: 'sha-failed' }, async () => files()),
			).not.toBeNull();
		});

		it('does not keep a commit whose files the reader refuses', async () => {
			const broken = vi.fn(async () => filesOf({ 'tags/broken-t1/tag.json': 'not json' }));

			const refusal = 'tags/broken-t1/tag.json is not valid JSON';
			await expect(reader.readAtCommit({ commitSha: 'sha-refused' }, broken)).rejects.toThrow(
				refusal,
			);
			await expect(reader.readAtCommit({ commitSha: 'sha-refused' }, broken)).rejects.toThrow(
				refusal,
			);

			expect(broken).toHaveBeenCalledTimes(2);
		});

		it('keeps at most 64 packages', async () => {
			const first = vi.fn(async () => files());
			const second = vi.fn(async () => files());
			await reader.readAtCommit({ commitSha: 'sha-lru-0' }, first);
			await reader.readAtCommit({ commitSha: 'sha-lru-1' }, second);
			for (let i = 2; i <= 64; i++) {
				await reader.readAtCommit({ commitSha: `sha-lru-${i}` }, async () => files());
			}

			// The 65th package pushes out the first one, and the second one is still there.
			await reader.readAtCommit({ commitSha: 'sha-lru-1' }, second);
			await reader.readAtCommit({ commitSha: 'sha-lru-0' }, first);

			expect(second).toHaveBeenCalledTimes(1);
			expect(first).toHaveBeenCalledTimes(2);
		});

		it('does not keep a package whose files take more than 128 MB', async () => {
			const readFiles = vi.fn(async () => {
				const large = files();
				// The cache weighs the byte length of each file. A real 128 MB buffer is too slow for a unit test.
				Object.defineProperty(large.get('projects/alpha-p1/project.json'), 'byteLength', {
					value: 128 * 1024 * 1024 + 1,
				});
				return large;
			});

			await reader.readAtCommit({ commitSha: 'sha-large' }, readFiles);
			await reader.readAtCommit({ commitSha: 'sha-large' }, readFiles);

			expect(readFiles).toHaveBeenCalledTimes(2);
		});

		it('reads a package again after 15 minutes without a read', async () => {
			const readFiles = vi.fn(async () => files());
			await reader.readAtCommit({ commitSha: 'sha-ttl' }, readFiles);
			// The cache keeps the current time for 1 ms.
			await new Promise((resolve) => setTimeout(resolve, 5));
			const start = performance.now();
			const now = vi.spyOn(performance, 'now').mockReturnValue(start + 15 * 60 * 1000 + 1);

			try {
				await reader.readAtCommit({ commitSha: 'sha-ttl' }, readFiles);
			} finally {
				now.mockRestore();
			}

			expect(readFiles).toHaveBeenCalledTimes(2);
		});
	});

	it('throws a UserError that names the file for a workflow nested too deeply', async () => {
		// JSON.stringify overflows at this depth too, so build the file text directly.
		const depth = 20_000;
		const parameters = `${'{"nested":'.repeat(depth)}"={{ $vars.deep }}"${'}'.repeat(depth)}`;
		const node = `{"id":"deep","name":"Deep","type":"n8n-nodes-base.set","typeVersion":1,"position":[0,0],"parameters":${parameters}}`;
		const workflow = `{"id":"w1","name":"Deep","nodes":[${node}],"connections":{},"parentFolderId":null,"isArchived":false}`;

		const read = reader.read(
			commitFileSource(
				filesOf({
					'projects/alpha-p1/project.json': { id: 'p1', name: 'Alpha' },
					'projects/alpha-p1/workflows/deep-w1/workflow.json': workflow,
					'projects/alpha-p1/workflows/deep-w1/workflow-metadata.json': metadata,
				}),
			),
		);

		await expect(read).rejects.toThrow(UserError);
		await expect(read).rejects.toThrow(
			'projects/alpha-p1/workflows/deep-w1/workflow.json is nested too deeply',
		);
	});
});

describe('freezeDerivedPackage', () => {
	it('throws a UserError that names the file for a workflow too deep to freeze', () => {
		let value: Record<string, unknown> = {};
		for (let depth = 0; depth < 200_000; depth++) value = { nested: value };
		const workflow = inventoryWorkflow({
			id: 'w1',
			name: 'Deep',
			path: 'projects/p/workflows/deep-w1/workflow.json',
		});
		workflow.content.settings = value;

		expect(() =>
			freezeDerivedPackage({
				inventory: emptyInventory({ workflows: [workflow] }),
				manifest: { packageFormatVersion: '1', sourceN8nVersion: '1', sourceId: 'i' },
			}),
		).toThrow('projects/p/workflows/deep-w1/workflow.json is nested too deeply');
	});

	it('throws a UserError that names the file for a credential too deep to freeze', () => {
		let value: Record<string, unknown> = {};
		for (let depth = 0; depth < 200_000; depth++) value = { nested: value };
		const path = 'projects/p/credentials/deep-c1/credential.json';
		const credential = { path, projectId: 'p', credential: { id: 'c1', data: value } };

		const freeze = () =>
			freezeDerivedPackage({
				inventory: emptyInventory({
					credentials: [credential as unknown as PackageDirectoryInventory['credentials'][number]],
				}),
				manifest: { packageFormatVersion: '1', sourceN8nVersion: '1', sourceId: 'i' },
			});

		expect(freeze).toThrow(UserError);
		expect(freeze).toThrow(`Package file at ${path} is nested too deeply to read.`);
	});
});
