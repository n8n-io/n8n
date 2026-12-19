import type { KnowledgeCollectionDto } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { User } from '@n8n/db';
import { readFile } from 'node:fs/promises';
import { mock } from 'vitest-mock-extended';

import { knowledgeActions } from '..';
import { Catalog } from '../../../catalog';
import type { Call } from '../../../operation';

import {
	KnowledgeAvailabilityService,
	KnowledgeCollectionCatalogService,
	KnowledgeCollectionFileService,
	KnowledgeCollectionUsageProxy,
} from '@/modules/knowledge';
import { userHasScopes } from '@/permissions.ee/check-access';

vi.mock('@/permissions.ee/check-access', () => ({ userHasScopes: vi.fn() }));

vi.mock('@/modules/knowledge', () => ({
	KnowledgeAvailabilityService: class {},
	KnowledgeCollectionCatalogService: class {},
	KnowledgeCollectionFileService: class {},
	KnowledgeCollectionUsageProxy: class {},
}));

const settings: ModuleRegistry['settings'] = new Map();
const registry = Object.assign(mockInstance(ModuleRegistry), { settings });
const availability = mockInstance(KnowledgeAvailabilityService);
const catalog = mockInstance(KnowledgeCollectionCatalogService);
const files = mockInstance(KnowledgeCollectionFileService);
const usage = mockInstance(KnowledgeCollectionUsageProxy);
const user = new User();
const ref = { projectId: 'team', collectionId: 'docs' };
const call: Call = {
	user,
	ctx: {},
	signal: new AbortController().signal,
	scopes: [],
	editorScopes: ['knowledge:list', 'knowledge:read', 'knowledge:update'],
};
const actions = new Catalog(knowledgeActions());

async function invoke(name: string, input: unknown, tool = 'read_operation') {
	return await actions.execute(call, tool, { name, input });
}

beforeEach(() => {
	vi.clearAllMocks();
	settings.clear();
	registry.isActive.mockReturnValue(true);
	availability.isCollectionsEnabled.mockResolvedValue(true);
	vi.mocked(userHasScopes).mockResolvedValue(true);
});

it.each(['knowledge', 'agents'])(
	'hides data operations when the %s switch is off',
	async (module) => {
		settings.set(
			module,
			module === 'agents' ? { enabled: false } : { collectionsSwitchEnabled: false },
		);
		await expect(
			actions.execute(call, 'discover_operations', { domain: 'knowledge' }),
		).resolves.toMatchObject({
			operations: [{ name: 'get_knowledge_state' }],
		});
		await expect(invoke('get_knowledge_collection', ref)).rejects.toThrow(
			'Operation not available',
		);
	},
);

it('lists only the requested page in the project from the caller’s visible collections', async () => {
	const collection = mock<KnowledgeCollectionDto>({
		id: 'one',
		homeProject: { id: 'team', name: 'Team', type: 'team' },
	});
	catalog.listForUser.mockResolvedValue({
		count: 3,
		data: [
			{ ...collection, homeProject: { ...collection.homeProject, id: 'other' } },
			collection,
			{ ...collection, id: 'two' },
		],
	});
	await expect(
		invoke('list_knowledge_collections', { projectId: 'team', limit: 1 }),
	).resolves.toEqual({
		count: 2,
		data: [collection],
		nextOffset: 1,
	});
	expect(catalog.listForUser).toHaveBeenCalledWith(user);
});

it('checks the project before reporting the live collections state', async () => {
	vi.mocked(userHasScopes).mockImplementation(
		async (_user, scopes, _global, target) =>
			scopes.includes('agent:read') && target.projectId === 'team',
	);
	availability.isCollectionsEnabled.mockResolvedValue(false);
	await expect(invoke('get_knowledge_state', { projectId: 'other' })).rejects.toThrow(
		'unavailable',
	);
	await expect(invoke('get_knowledge_state', { projectId: 'team' })).resolves.toEqual({
		enabled: false,
	});
});

it('lists only active agents in the collection project', async () => {
	catalog.listAgentIds.mockResolvedValue(['a', 'b', 'c']);
	const agent = { id: 'a', name: 'Agent', projectId: 'team' };
	usage.findAgents.mockResolvedValue([
		{ ...agent, isArchived: false },
		{ ...agent, id: 'b', isArchived: true },
		{ ...agent, id: 'c', projectId: 'other', isArchived: false },
	]);
	await expect(invoke('list_knowledge_collection_agents', ref)).resolves.toEqual({
		count: 1,
		data: [agent],
	});
	expect(catalog.listAgentIds).toHaveBeenCalledWith(user, ref);
});

const input = { ...ref, fileName: 'Plan.md', content: 'café' };
it('imports inline text through a temporary upload and returns only the saved metadata', async () => {
	let path = '';
	files.uploadFiles.mockImplementation(async ({ files: [upload] }) => {
		path = upload.path;
		expect(await readFile(path, 'utf8')).toBe('café');
		return [
			{
				file: {
					id: 'new',
					collectionId: 'docs',
					fileName: 'Plan.md',
					fileSizeBytes: 5,
					mimeType: 'text/markdown',
					createdAt: '',
				},
				contentHash: 'internal',
			},
		];
	});
	const result = await invoke('import_knowledge_file', input, 'write_operation');
	expect(result).toMatchObject({ id: 'new' });
	expect(result).not.toHaveProperty('contentHash');
	expect(catalog.getInProject).toHaveBeenCalledWith(user, ref, 'agent:update');
	expect(files.uploadFiles).toHaveBeenCalledWith({
		user,
		...ref,
		files: [
			expect.objectContaining({ originalname: 'Plan.md', mimetype: 'text/markdown', size: 5 }),
		],
	});
	await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
});

it.each([
	{ fileName: 'folder/file.txt' },
	{ fileName: 'file.pdf' },
	{ content: 'é'.repeat(65537) },
	{ url: 'ignored' },
])('refuses an invalid inline upload (%#)', async (change) => {
	await expect(
		invoke('import_knowledge_file', { ...input, ...change }, 'write_operation'),
	).rejects.toThrow('Invalid input');
});

it('keeps UTF-8 characters whole across export pages and reports a partial source', async () => {
	const first = 'a'.repeat(131071);
	files.readFileContent.mockResolvedValue({ content: first + 'é', truncated: true });
	const target = { ...ref, fileId: 'plan' };
	await expect(invoke('export_knowledge_file', target)).resolves.toEqual({
		content: first,
		nextOffset: 131071,
		truncated: true,
	});
	await expect(invoke('export_knowledge_file', { ...target, offset: 131071 })).resolves.toEqual({
		content: 'é',
		truncated: true,
	});
	expect(files.readFileContent).toHaveBeenCalledWith({ user, ...target });
});
