import { UserError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { CredentialTypes } from '@/credential-types';

import { postgresLikeCredentialType } from '../../entities/credential/__tests__/postgres-like-credential-type';
import { WorkflowSerializer } from '../../entities/workflow/workflow.serializer';
import {
	PackageDirectoryInventoryReader,
	type PackageFileSource,
} from '../directory/package-directory-inventory-reader';

/** A package held in memory: relative path to file content. */
function sourceOf(files: Record<string, unknown>): PackageFileSource {
	return {
		listEntries: async () => Object.keys(files),
		readFile: async (path) => {
			const content = files[path];
			return Buffer.from(typeof content === 'string' ? content : JSON.stringify(content));
		},
	};
}

const project = (id: string, name = id) => ({ id, name });

const workflow = (id: string, name = id) => ({
	id,
	name,
	nodes: [],
	connections: {},
	versionId: 'v1',
	parentFolderId: null,
	isArchived: false,
});

const credential = (id: string, type = 'githubApi') => ({ id, name: id, type });

const variable = (name: string) => ({ name, type: 'string' });

const dataTable = (id: string) => ({
	id,
	name: id,
	columns: [{ name: 'email', type: 'string', index: 0 }],
});

describe('PackageDirectoryInventoryReader', () => {
	const credentialTypes = mock<CredentialTypes>();
	const reader = new PackageDirectoryInventoryReader(new WorkflowSerializer(), credentialTypes);

	beforeEach(() => {
		credentialTypes.recognizes.mockReset().mockReturnValue(false);
	});

	it('drops the credential values that may not travel, as the package parser does', async () => {
		credentialTypes.recognizes.mockReturnValue(true);
		credentialTypes.getProperties.mockReturnValue(postgresLikeCredentialType.properties);

		const inventory = await reader.read(
			sourceOf({
				'credentials/pg-c1/credential.json': {
					id: 'c1',
					name: 'c1',
					type: 'postgres',
					data: { caCertificate: '={{ $secrets.ca }}', ssl: 'require', password: 'plain-secret' },
				},
			}),
		);

		expect(inventory.credentials[0].credential).toEqual({
			id: 'c1',
			name: 'c1',
			type: 'postgres',
			data: { caCertificate: '={{ $secrets.ca }}', ssl: 'require' },
			omittedFields: ['password'],
			dataIsComplete: false,
		});
	});

	it('reads projects, nested workflows, credentials, variables and data tables from their files and ignores other files', async () => {
		const inventory = await reader.read(
			sourceOf({
				'manifest.json': 'not json {',
				'projects/alpha-p1/project.json': project('p1', 'Alpha'),
				'projects/alpha-p1/workflows/root-w1/workflow.json': workflow('w1', 'Root'),
				'projects/alpha-p1/workflows/root-w1/workflow-metadata.json': { publishedVersionId: null },
				'projects/alpha-p1/folders/f1/folder.json': { id: 'f1', name: 'F1', parentFolderId: null },
				'projects/alpha-p1/folders/f1/folders/f2/workflows/deep-w2/workflow.json': workflow(
					'w2',
					'Deep',
				),
				'projects/alpha-p1/credentials/gh-c1/credential.json': credential('c1'),
				'projects/alpha-p1/variables/region/variable.json': variable('REGION'),
				'credentials/gh-c2/credential.json': credential('c2'),
				'variables/region/variable.json': variable('REGION'),
				'projects/alpha-p1/data-tables/orders-dt1/data-table.json': dataTable('dt1'),
				'data-tables/customers-dt2/data-table.json': dataTable('dt2'),
				'README.md': 'ignored',
			}),
		);

		expect(inventory.projects).toEqual([{ path: 'projects/alpha-p1', id: 'p1', name: 'Alpha' }]);
		expect(inventory.workflows.map(({ content, ...rest }) => rest)).toEqual([
			{
				path: 'projects/alpha-p1/folders/f1/folders/f2/workflows/deep-w2/workflow.json',
				projectId: 'p1',
				id: 'w2',
				name: 'Deep',
				tagIds: [],
			},
			{
				path: 'projects/alpha-p1/workflows/root-w1/workflow.json',
				projectId: 'p1',
				id: 'w1',
				name: 'Root',
				tagIds: [],
			},
		]);
		expect(inventory.workflows[0].content.nodes).toEqual([]);
		expect(inventory.folders).toEqual([
			{
				path: 'projects/alpha-p1/folders/f1/folder.json',
				projectId: 'p1',
				folder: { id: 'f1', name: 'F1', parentFolderId: null, resourceType: 'workflow' },
			},
		]);
		expect(inventory.credentials).toEqual([
			{ path: 'credentials/gh-c2/credential.json', projectId: null, credential: credential('c2') },
			{
				path: 'projects/alpha-p1/credentials/gh-c1/credential.json',
				projectId: 'p1',
				credential: credential('c1'),
			},
		]);
		expect(inventory.variables).toEqual([
			{
				path: 'projects/alpha-p1/variables/region/variable.json',
				projectId: 'p1',
				variable: variable('REGION'),
			},
			{ path: 'variables/region/variable.json', projectId: null, variable: variable('REGION') },
		]);
		expect(inventory.dataTables).toEqual([
			{ path: 'data-tables/customers-dt2/data-table.json', dataTable: dataTable('dt2') },
			{
				path: 'projects/alpha-p1/data-tables/orders-dt1/data-table.json',
				dataTable: dataTable('dt1'),
			},
		]);
	});

	it("accepts a workflow nested two folders deep in the export's flat layout", async () => {
		// The export nests deeper folders as bare slugs (`folders/<a>/<b>/...`), so
		// the reader must not require a repeated `folders/` segment per level.
		const inventory = await reader.read(
			sourceOf({
				'projects/alpha-p1/project.json': project('p1', 'Alpha'),
				'projects/alpha-p1/folders/ops-f1/folder.json': {
					id: 'f1',
					name: 'Ops',
					parentFolderId: null,
				},
				'projects/alpha-p1/folders/ops-f1/orders-f2/folder.json': {
					id: 'f2',
					name: 'Orders',
					parentFolderId: 'f1',
				},
				'projects/alpha-p1/folders/ops-f1/orders-f2/workflows/deep-w1/workflow.json': workflow(
					'w1',
					'Deep',
				),
			}),
		);

		expect(inventory.workflows.map(({ content, ...rest }) => rest)).toEqual([
			{
				path: 'projects/alpha-p1/folders/ops-f1/orders-f2/workflows/deep-w1/workflow.json',
				projectId: 'p1',
				id: 'w1',
				name: 'Deep',
				tagIds: [],
			},
		]);
	});

	it('retains project metadata from the package', async () => {
		const metadata = {
			...project('p1'),
			icon: { type: 'icon', value: '' },
			description: '',
			customTelemetryTags: [{ key: ' team ', value: ' Sales ' }],
		};
		const inventory = await reader.read(sourceOf({ 'projects/p1/project.json': metadata }));
		expect(inventory.projects).toEqual([{ path: 'projects/p1', ...metadata }]);
	});

	it('returns an empty inventory for a directory without entity files', async () => {
		expect(await reader.read(sourceOf({ 'manifest.json': '{}' }))).toEqual({
			projects: [],
			workflows: [],
			folders: [],
			credentials: [],
			variables: [],
			dataTables: [],
			tags: [],
			customFields: [],
		});
	});

	it('rejects a workflow that is not inside a project', async () => {
		await expect(
			reader.read(sourceOf({ 'workflows/w1/workflow.json': workflow('w1') })),
		).rejects.toThrow(
			'Package workflow file at workflows/w1/workflow.json is not inside a project.',
		);
	});

	it.each([
		['projects/orphan/workflows/w1/workflow.json', workflow('w1')],
		['projects/orphan/data-tables/dt1/data-table.json', dataTable('dt1')],
	])('rejects %s inside a project directory that has no project.json', async (path, content) => {
		await expect(reader.read(sourceOf({ [path]: content }))).rejects.toThrow(
			'is inside "projects/orphan", which has no project.json',
		);
	});

	it.each([
		['projects/p1/project.json', 'projects/p1/nested/project.json', project('p2')],
		['projects/p1/project.json', 'projects/p1/workflow.json', workflow('w1')],
		['projects/p1/project.json', 'projects/p1/folders/f1/workflow.json', workflow('w1')],
		// `folders/` with no folder entry before `workflows/` is malformed.
		['projects/p1/project.json', 'projects/p1/folders/workflows/w1/workflow.json', workflow('w1')],
		// A folder file needs a folder entry after `folders/`.
		[
			'projects/p1/project.json',
			'projects/p1/folders/folder.json',
			{ id: 'f1', name: 'F1', parentFolderId: null },
		],
		['projects/p1/project.json', 'projects/p1/credentials/credential.json', credential('c1')],
		['projects/p1/project.json', 'variables/a/b/variable.json', variable('A')],
		['projects/p1/project.json', 'projects/p1/data-tables/data-table.json', dataTable('dt1')],
	])(
		'rejects an entity file in an unsupported location (%s, %s)',
		async (projectPath, path, content) => {
			await expect(
				reader.read(sourceOf({ [projectPath]: project('p1'), [path]: content })),
			).rejects.toThrow(`file at ${path} is not in a supported location.`);
		},
	);

	it('rejects duplicate ids across the package', async () => {
		await expect(
			reader.read(
				sourceOf({
					'projects/a/project.json': project('p1'),
					'projects/b/project.json': project('p2'),
					'projects/a/workflows/x/workflow.json': workflow('w1'),
					'projects/b/workflows/y/workflow.json': workflow('w1'),
				}),
			),
		).rejects.toThrow(
			'Package contains a duplicate workflow id: w1. The files at projects/a/workflows/x/workflow.json and projects/b/workflows/y/workflow.json both use it.',
		);
		await expect(
			reader.read(
				sourceOf({
					'projects/a/project.json': project('p1'),
					'projects/a/data-tables/x/data-table.json': dataTable('dt1'),
					'data-tables/y/data-table.json': dataTable('dt1'),
				}),
			),
		).rejects.toThrow(
			'Package contains a duplicate data table id: dt1. The files at data-tables/y/data-table.json and projects/a/data-tables/x/data-table.json both use it.',
		);
		const withColumnId = (id: string) => ({
			...dataTable(id),
			columns: [{ id: 'col1', name: 'email', type: 'string', index: 0 }],
		});
		await expect(
			reader.read(
				sourceOf({
					'data-tables/x/data-table.json': withColumnId('dt1'),
					'data-tables/y/data-table.json': withColumnId('dt2'),
				}),
			),
		).rejects.toThrow(
			'Package contains a duplicate data table column id: col1. The files at data-tables/x/data-table.json and data-tables/y/data-table.json both use it.',
		);
		await expect(
			reader.read(
				sourceOf({
					'data-tables/x/data-table.json': {
						...dataTable('dt1'),
						columns: [
							{ id: 'col1', name: 'email', type: 'string', index: 0 },
							{ id: 'col1', name: 'phone', type: 'string', index: 1 },
						],
					},
				}),
			),
		).rejects.toThrow(
			'Package contains a duplicate data table column id: col1. The file at data-tables/x/data-table.json uses it more than once.',
		);
	});

	it('rejects the same variable name twice in one scope but allows it in different scopes', async () => {
		// The package schema permits '/' in IDs and names, so joined keys can collide.
		const shared = {
			'projects/a/project.json': project('p1'),
			'projects/a/variables/x/variable.json': variable('REGION'),
			'projects/a/variables/y/variable.json': variable('a/REGION'),
			'projects/b/project.json': project('p1/a'),
			'projects/b/variables/x/variable.json': variable('REGION'),
			'variables/x/variable.json': variable('REGION'),
		};

		await expect(reader.read(sourceOf(shared))).resolves.toHaveProperty('variables.length', 4);
		await expect(
			reader.read(sourceOf({ ...shared, 'variables/y/variable.json': variable('REGION') })),
		).rejects.toThrow(
			'Package contains a duplicate variable name in one scope: /REGION. The files at variables/x/variable.json and variables/y/variable.json both use it.',
		);
	});

	it('reads a top-level tag file with includeTags', async () => {
		const inventory = await reader.read(
			sourceOf({
				'tags/urgent-t1/tag.json': { id: 't1', name: 'Urgent' },
			}),
			{ includeTags: true },
		);

		expect(inventory.tags).toEqual([
			{ path: 'tags/urgent-t1/tag.json', tag: { id: 't1', name: 'Urgent' } },
		]);
	});

	it('reads tagIds from workflow.json and uses an empty list when the key is absent', async () => {
		const inventory = await reader.read(
			sourceOf({
				'projects/alpha-p1/project.json': project('p1', 'Alpha'),
				'projects/alpha-p1/workflows/tagged-w1/workflow.json': {
					...workflow('w1', 'Tagged'),
					tagIds: ['t1', 't2'],
				},
				'projects/alpha-p1/workflows/plain-w2/workflow.json': workflow('w2', 'Plain'),
			}),
		);

		expect(inventory.workflows.map(({ id, tagIds }) => ({ id, tagIds }))).toEqual([
			{ id: 'w2', tagIds: [] },
			{ id: 'w1', tagIds: ['t1', 't2'] },
		]);
	});

	it('rejects a duplicate tag id', async () => {
		await expect(
			reader.read(
				sourceOf({
					'tags/a/tag.json': { id: 't1', name: 'A' },
					'tags/b/tag.json': { id: 't1', name: 'B' },
				}),
				{ includeTags: true },
			),
		).rejects.toThrow(
			'Package contains a duplicate tag id: t1. The files at tags/a/tag.json and tags/b/tag.json both use it.',
		);
	});

	it('rejects a tag file inside a project directory', async () => {
		await expect(
			reader.read(
				sourceOf({
					'projects/alpha-p1/project.json': project('p1', 'Alpha'),
					'projects/alpha-p1/tags/urgent-t1/tag.json': { id: 't1', name: 'Urgent' },
				}),
				{ includeTags: true },
			),
		).rejects.toThrow(
			'Package tag file at projects/alpha-p1/tags/urgent-t1/tag.json is not in a supported location.',
		);
	});

	it('ignores tag files without includeTags', async () => {
		const inventory = await reader.read(
			sourceOf({
				'tags/a/tag.json': { id: 't1', name: 'A' },
				'tags/b/tag.json': { id: 't1', name: 'B' },
				'projects/alpha-p1/project.json': project('p1', 'Alpha'),
				'projects/alpha-p1/tags/urgent-t1/tag.json': 'not json',
			}),
		);

		expect(inventory.tags).toEqual([]);
	});

	it.each([
		['is not valid JSON', 'not json'],
		['failed schema validation', { id: 'w1', name: 'No nodes' }],
	])('rejects a recognized file that %s', async (message, content) => {
		await expect(
			reader.read(
				sourceOf({
					'projects/a/project.json': project('p1'),
					'projects/a/workflows/x/workflow.json': content,
				}),
			),
		).rejects.toThrow(`Package workflow file at projects/a/workflows/x/workflow.json ${message}`);
	});

	it('rejects a credential file nested too deeply and names the file', async () => {
		// JSON.stringify overflows at this depth too, so build the file text directly.
		const depth = 20_000;
		const data = `${'{"nested":'.repeat(depth)}"x"${'}'.repeat(depth)}`;
		const path = 'credentials/deep-c1/credential.json';

		const read = reader.read(
			sourceOf({ [path]: `{"id":"c1","name":"Deep","type":"githubApi","data":{"deep":${data}}}` }),
		);

		await expect(read).rejects.toThrow(UserError);
		await expect(read).rejects.toThrow(
			`Package credential file at ${path} is nested too deeply to read.`,
		);
	});
});
