import { ModuleRegistry } from '@n8n/backend-common';
import { AiPreferenceService, InstanceWriteAccessService } from '@n8n/backend-services';
import { createTeamProject, getPersonalProject } from '@n8n/backend-test-utils';
import { AiPreferenceRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { ConflictError } from '@n8n/errors';
import { randomUUID } from 'node:crypto';

import { streamToBuffer } from '@/modules/n8n-packages/__tests__/utils/tar-support';
import { TarPackageWriter } from '@/modules/n8n-packages/io/tar/tar-package-writer';
import { createMemberWithApiKey, createOwnerWithApiKey } from '../shared/db/users';
import { setupTestServer } from '../shared/utils';

const server = setupTestServer({ endpointGroups: ['publicApi'] });
let owner: User;
const repository = () => Container.get(AiPreferenceRepository);

beforeAll(async () => {
	Container.get(ModuleRegistry).settings.set('mcp', { mcpAccessEnabled: true });
	owner = await createOwnerWithApiKey();
});
beforeEach(async () => {
	await repository().delete({});
	Container.get(InstanceWriteAccessService).setReadOnly(false);
});
afterEach(() => Container.get(InstanceWriteAccessService).setReadOnly(false));

async function archive(
	id: string = randomUUID(),
	content = 'Use clear names',
	additional: { id: string; content: string }[] = [],
	projectId?: string,
	scope: 'instance' | 'user' | 'project' = 'instance',
) {
	const items = [{ id, content }, ...additional];
	const prefix = projectId ? `projects/${projectId}/` : '';
	const writer = new TarPackageWriter();
	writer.writeFile(
		'manifest.json',
		JSON.stringify({
			packageFormatVersion: '1',
			sourceId: 'source',
			sourceN8nVersion: '2.50.0',
			...(projectId
				? { projects: [{ id: projectId, name: 'Destination', target: `projects/${projectId}` }] }
				: {}),
			preferences: items.map(({ id }) => ({
				id,
				name: 'Preference',
				target: `${prefix}preferences/${id}`,
			})),
		}),
	);
	if (projectId) {
		writer.writeFile(
			`${prefix}project.json`,
			JSON.stringify({ id: projectId, name: 'Destination' }),
		);
	}
	for (const { id, content } of items) {
		writer.writeFile(
			`${prefix}preferences/${id}/preference.json`,
			JSON.stringify({ id, scope: projectId ? 'project' : scope, content }),
		);
	}
	return await streamToBuffer(writer.finalize());
}

it.each(['instance', 'user'] as const)(
	'exports %s Preferences with the export scope',
	async (scope) => {
		const createActor = scope === 'user' ? createMemberWithApiKey : createOwnerWithApiKey;
		const actor = await createActor({ scopes: ['aiPreference:export'] });
		const row = await Container.get(AiPreferenceService).create(
			actor,
			{ scope, content: 'Export' },
			'ui',
		);
		const response = await server
			.publicApiAgentFor(actor)
			.post('/n8n-packages/export')
			.send({ preferenceIds: [row.id] });
		expect(response.statusCode).toBe(200);
		expect(JSON.parse(response.headers['x-n8n-export-counts'])).toMatchObject({ preferences: 1 });
	},
);

it('requires the export scope even when the key can read and list Preferences', async () => {
	const actor = await createOwnerWithApiKey({ scopes: ['aiPreference:read', 'aiPreference:list'] });
	const response = await server
		.publicApiAgentFor(actor)
		.post('/n8n-packages/export')
		.send({ preferenceIds: [randomUUID()] });
	expect(response.statusCode).toBe(403);
});

it.each(['instance', 'user'] as const)(
	'imports and explicitly replaces %s Preferences through multipart fields',
	async (scope) => {
		const id = randomUUID();
		const createActor = scope === 'user' ? createMemberWithApiKey : createOwnerWithApiKey;
		const actor = await createActor({
			scopes: ['aiPreference:import', 'aiPreference:create', 'aiPreference:update'],
		});
		const agent = server.publicApiAgentFor(actor);
		const initialArchive = await archive(id, 'Use clear names', [], undefined, scope);
		const changedArchive = await archive(id, 'Changed', [], undefined, scope);
		const create = await agent
			.post('/n8n-packages/import')
			.field('conflictPolicy', 'fail')
			.attach('package', initialArchive, 'preferences.n8np');
		expect(create.statusCode, JSON.stringify(create.body)).toBe(200);
		expect(create.body.preferences).toEqual([{ id, scope, status: 'created' }]);
		expect(create.body.counts.preferences).toEqual({
			created: 1,
			updated: 0,
			removed: 0,
			skipped: 0,
		});
		const conflict = await agent
			.post('/n8n-packages/import')
			.field('conflictPolicy', 'new-version')
			.attach('package', changedArchive, 'preferences.n8np');
		expect(conflict.statusCode).toBe(409);
		expect(conflict.body.issues).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ type: 'preference-conflict', kind: 'conflict' }),
			]),
		);
		const replace = await agent
			.post('/n8n-packages/import')
			.field('conflictPolicy', 'fail')
			.field('preferenceConflictPolicy', 'replace')
			.attach('package', changedArchive, 'preferences.n8np');
		expect(replace.statusCode).toBe(200);
		expect(replace.body.counts.preferences.updated).toBe(1);
		expect(await repository().findOneByOrFail({ id })).toMatchObject({
			content: 'Changed',
			source: 'import',
			createdById: actor.id,
			userId: scope === 'user' ? actor.id : null,
		});
	},
);

it('requires a create grant for personal imports', async () => {
	const actor = await createMemberWithApiKey({ scopes: ['aiPreference:import'] });
	const buffer = await archive(randomUUID(), 'Personal', [], undefined, 'user');
	const response = await server
		.publicApiAgentFor(actor)
		.post('/n8n-packages/import')
		.field('conflictPolicy', 'fail')
		.attach('package', buffer, 'preferences.n8np');
	expect(response.statusCode).toBe(403);
	expect(await repository().count()).toBe(0);
});

it('imports and exports Preferences in the caller’s personal project', async () => {
	const actor = await createMemberWithApiKey({
		scopes: ['aiPreference:export', 'aiPreference:import', 'aiPreference:create'],
	});
	const project = await getPersonalProject(actor);
	const id = randomUUID();
	const buffer = await archive(id, 'Personal project rule', [], undefined, 'project');
	const agent = server.publicApiAgentFor(actor);
	Container.get(InstanceWriteAccessService).setReadOnly(true);
	const imported = await agent
		.post('/n8n-packages/import')
		.field('conflictPolicy', 'fail')
		.field('projectId', project.id)
		.attach('package', buffer, 'preferences.n8np');
	expect(imported.statusCode, JSON.stringify(imported.body)).toBe(200);
	expect(imported.body.preferences).toEqual([
		{ id, scope: 'project', projectId: project.id, status: 'created' },
	]);
	expect(await repository().findOneByOrFail({ id })).toMatchObject({
		projectId: project.id,
		userId: null,
	});
	const exported = await agent.post('/n8n-packages/export').send({ preferenceIds: [id] });
	expect(exported.statusCode).toBe(200);
	expect(JSON.parse(exported.headers['x-n8n-export-counts'])).toMatchObject({ preferences: 1 });
});

it('rejects missing import or action scopes and insufficient user permissions before writes', async () => {
	const createOnly = await createOwnerWithApiKey({ scopes: ['aiPreference:create'] });
	const workflowImport = await createOwnerWithApiKey({
		scopes: ['workflow:import', 'aiPreference:create'],
	});
	const importOnly = await createOwnerWithApiKey({ scopes: ['aiPreference:import'] });
	const member = await createMemberWithApiKey({
		scopes: ['aiPreference:import', 'aiPreference:create'],
	});
	for (const [actor, expected] of [
		[createOnly, 403],
		[workflowImport, 403],
		[importOnly, 403],
		[member, 422],
	] as const) {
		const buffer = await archive();
		const result = await server
			.publicApiAgentFor(actor)
			.post('/n8n-packages/import')
			.field('conflictPolicy', 'fail')
			.attach('package', buffer, 'preferences.n8np');
		expect(result.statusCode, JSON.stringify(result.body)).toBe(expected);
	}
	expect(await repository().count()).toBe(0);
});

it('allows an unchanged import with only the import scope', async () => {
	const row = await Container.get(AiPreferenceService).create(
		owner,
		{ scope: 'instance', content: 'Unchanged' },
		'ui',
	);
	const actor = await createOwnerWithApiKey({ scopes: ['aiPreference:import'] });
	const buffer = await archive(row.id, row.content);
	const response = await server
		.publicApiAgentFor(actor)
		.post('/n8n-packages/import')
		.field('conflictPolicy', 'fail')
		.attach('package', buffer, 'preferences.n8np');
	expect(response.statusCode, JSON.stringify(response.body)).toBe(200);
	expect(response.body.counts.preferences.skipped).toBe(1);
});

it('requires the import grant before reporting a Preference conflict', async () => {
	const row = await Container.get(AiPreferenceService).create(
		owner,
		{ scope: 'instance', content: 'Original' },
		'ui',
	);
	const actor = await createOwnerWithApiKey({
		scopes: ['workflow:import', 'aiPreference:update'],
	});
	const buffer = await archive(row.id, 'Changed');
	const response = await server
		.publicApiAgentFor(actor)
		.post('/n8n-packages/import')
		.field('conflictPolicy', 'fail')
		.attach('package', buffer, 'preferences.n8np');
	expect(response.statusCode).toBe(403);
	expect(await repository().findOneByOrFail({ id: row.id })).toMatchObject({ content: 'Original' });
});

it('checks the Preference import grant for selected project content', async () => {
	const project = await createTeamProject('Destination', owner);
	const id = randomUUID();
	const buffer = await archive(id, 'Project rule', [], project.id);
	const workflowImport = await createOwnerWithApiKey({
		scopes: ['workflow:import', 'aiPreference:create'],
	});
	const preferenceImport = await createOwnerWithApiKey({
		scopes: ['aiPreference:import', 'aiPreference:create'],
	});
	for (const [actor, expected] of [
		[workflowImport, 403],
		[preferenceImport, 200],
	] as const) {
		const response = await server
			.publicApiAgentFor(actor)
			.post('/n8n-packages/import-selection')
			.field('selectedProjectId', project.id)
			.field('selectedWorkflowIds', '[]')
			.field('selectedPreferenceIds', JSON.stringify([id]))
			.attach('package', buffer, 'preferences.n8np');
		expect(response.statusCode, JSON.stringify(response.body)).toBe(expected);
		if (expected === 403) expect(await repository().count()).toBe(0);
	}
	expect(await repository().findOneByOrFail({ id })).toMatchObject({ projectId: project.id });
});

it('rejects malformed Preference fields and protected writes', async () => {
	const buffer = await archive();
	const agent = server.publicApiAgentFor(owner);
	const invalid = await agent
		.post('/n8n-packages/import')
		.field('conflictPolicy', 'fail')
		.field('deletedPreferenceIds', '["invalid"]')
		.attach('package', buffer, 'preferences.n8np');
	expect(invalid.statusCode).toBe(400);
	Container.get(InstanceWriteAccessService).setReadOnly(true);
	const result = await agent
		.post('/n8n-packages/import')
		.field('conflictPolicy', 'fail')
		.attach('package', buffer, 'preferences.n8np');
	expect(result.statusCode, JSON.stringify(result.body)).toBe(422);
	expect(result.body.issues).toEqual([expect.objectContaining({ kind: 'forbidden' })]);
	const ordinary = await agent
		.post('/ai-preferences')
		.send({ scope: 'instance', content: 'Protected' });
	expect(ordinary.statusCode).toBe(403);
	expect(await repository().count()).toBe(0);
});

it.each([409, 500])('returns completed Preference results after HTTP %i', async (status) => {
	const firstId = randomUUID();
	const secondId = randomUUID();
	const buffer = await archive(firstId, 'First', [{ id: secondId, content: 'Second' }]);
	const create = repository().createPreference.bind(repository());
	const error =
		status === 409 ? new ConflictError('Preference changed') : new Error('Database detail');
	vi.spyOn(repository(), 'createPreference')
		.mockImplementationOnce(create)
		.mockRejectedValueOnce(error);
	const result = await server
		.publicApiAgentFor(owner)
		.post('/n8n-packages/import')
		.field('conflictPolicy', 'fail')
		.attach('package', buffer, 'preferences.n8np');
	expect(result.statusCode, JSON.stringify(result.body)).toBe(status);
	expect(result.body.preferences).toEqual([{ id: firstId, scope: 'instance', status: 'created' }]);
	expect(result.body.counts.preferences).toEqual({
		created: 1,
		updated: 0,
		removed: 0,
		skipped: 0,
	});
	if (status === 409) {
		expect(result.body.issues).toEqual([
			expect.objectContaining({
				type: 'preference-conflict',
				kind: 'conflict',
				preferenceId: secondId,
			}),
		]);
	}
	expect(JSON.stringify(result.body)).not.toContain('Database detail');
	expect(await repository().existsBy({ id: firstId })).toBe(true);
	expect(await repository().existsBy({ id: secondId })).toBe(false);
});
