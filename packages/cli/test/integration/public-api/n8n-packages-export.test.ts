import { ModuleRegistry } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	testDb,
} from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { ProjectRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import { jsonParse } from 'n8n-workflow';

import { TarPackageReader } from '@/modules/n8n-packages/io/tar/tar-package-reader';
import { PackageImportConfig } from '@/modules/n8n-packages/n8n-packages.config';
import { packageManifestSchema } from '@/modules/n8n-packages/spec/manifest.schema';
import { createFolder } from '@test-integration/db/folders';

import { saveCredential } from '../shared/db/credentials';
import { createCustomRoleWithScopeSlugs } from '../shared/db/roles';
import { createMemberWithApiKey, createOwnerWithApiKey } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils/';

const testServer = utils.setupTestServer({ endpointGroups: ['publicApi'] });

let owner: User;
let authOwnerAgent: SuperAgentTest;

beforeAll(async () => {
	owner = await createOwnerWithApiKey();
	Container.get(InstanceSettings).markAsLeader();
});

beforeEach(async () => {
	authOwnerAgent = testServer.publicApiAgentFor(owner);
});

afterEach(async () => {
	await testDb.truncate([
		'SharedCredentials',
		'CredentialsEntity',
		'Folder',
		'WorkflowEntity',
		'SharedWorkflow',
		'ProjectRelation',
		'Project',
	]);
});

describe('POST /n8n-packages/export', () => {
	test.each(['workflowIds', 'folderIds', 'agentIds'] as const)(
		'rejects projects mixed with %s',
		async (field) => {
			const emitSpy = vi.spyOn(Container.get(EventService), 'emit');

			const response = await authOwnerAgent.post('/n8n-packages/export').send({
				[field]: ['selected-id'],
				projectIds: ['project-1'],
			});

			expect(response.statusCode).toBe(400);
			expect(response.body).toEqual({
				message: 'Provide either agentIds/workflowIds/folderIds or projectIds, not both',
			});
			expect(emitSpy).toHaveBeenCalledWith(
				'n8n-package-export-failed',
				expect.objectContaining({
					reason: 'validation',
					[field]: ['selected-id'],
					projectIds: ['project-1'],
				}),
			);
		},
	);

	test('rejects export when the API key lacks workflow:export scope', async () => {
		const limitedOwner = await createOwnerWithApiKey({ scopes: ['project:export'] });
		const emitSpy = vi.spyOn(Container.get(EventService), 'emit');

		const response = await testServer
			.publicApiAgentFor(limitedOwner)
			.post('/n8n-packages/export')
			.send({ workflowIds: ['wf-1'] });

		expect(response.statusCode).toBe(403);
		expect(emitSpy).toHaveBeenCalledWith(
			'n8n-package-export-failed',
			expect.objectContaining({ reason: 'access-denied', workflowIds: ['wf-1'] }),
		);
	});

	test.each([
		{
			kind: 'workflow',
			field: 'workflowIds',
			createIn: async (project: Project) => await createWorkflow({ name: 'Private' }, project),
		},
		{ kind: 'project', field: 'projectIds', createIn: async (project: Project) => project },
		{
			kind: 'folder',
			field: 'folderIds',
			createIn: async (project: Project) => await createFolder(project, { name: 'secret' }),
		},
	])(
		'returns the same response whether a $kind is inaccessible or missing, but tells them apart in the audit trail',
		async ({ field, createIn }) => {
			const otherOwner = await createOwnerWithApiKey();
			const project = await createTeamProject('Someone else project', otherOwner);
			const { id } = await createIn(project);
			const outsider = await createMemberWithApiKey();
			const emitSpy = vi.spyOn(Container.get(EventService), 'emit');

			const deniedResponse = await testServer
				.publicApiAgentFor(outsider)
				.post('/n8n-packages/export')
				.send({ [field]: [id] });

			const notFoundResponse = await authOwnerAgent
				.post('/n8n-packages/export')
				.send({ [field]: ['does-not-exist'] });

			expect(deniedResponse.statusCode).toBe(notFoundResponse.statusCode);
			expect(deniedResponse.body).toEqual(notFoundResponse.body);

			expect(emitSpy).toHaveBeenCalledWith(
				'n8n-package-export-failed',
				expect.objectContaining({ reason: 'access-denied', [field]: [id] }),
			);
			expect(emitSpy).toHaveBeenCalledWith(
				'n8n-package-export-failed',
				expect.objectContaining({ reason: 'entity-not-found', [field]: ['does-not-exist'] }),
			);
		},
	);

	test('rejects Agent selection when its module is disabled', async () => {
		expect(Container.get(ModuleRegistry).isActive('agents')).toBe(false);
		const response = await authOwnerAgent
			.post('/n8n-packages/export')
			.send({ agentIds: ['agent-1'] });
		expect(response.statusCode).toBe(400);
		expect(response.body.message).toContain('agents module is disabled');
	});

	test.each([
		{ versionPolicy: 'published' },
		{ dependencyPolicy: 'skip' },
		{ agentIds: [] },
		{ includeAgents: false },
		{ credentialExportPolicy: 'all-values' },
	])('rejects invalid or internal export options: %j', async (options) => {
		const project = await createTeamProject('Export project', owner);
		const folder = await createFolder(project, { name: 'Selected' });
		const response = await authOwnerAgent
			.post('/n8n-packages/export')
			.send({ folderIds: [folder.id], ...options });
		expect(response.statusCode).toBe(400);
	});

	test('streams a gzipped package when exporting a folder', async () => {
		const project = await createTeamProject('Export project', owner);
		const folder = await createFolder(project, { name: 'to_production' });

		const response = await authOwnerAgent
			.post('/n8n-packages/export')
			.buffer(true)
			// supertest buffers only text and JSON bodies by default
			.parse((res, callback) => {
				const chunks: Buffer[] = [];
				res.on('data', (chunk: Buffer) => chunks.push(chunk));
				res.on('end', () => callback(null, Buffer.concat(chunks)));
			})
			.send({ folderIds: [folder.id], includeTags: false });

		expect(response.statusCode).toBe(200);
		expect(response.headers['content-type']).toContain('application/gzip');
		expect(response.headers['content-disposition']).toContain('export.n8np');

		const counts = JSON.parse(response.headers['x-n8n-export-counts']);
		expect(counts).toMatchObject({ workflows: 0, folders: 1 });
		expect(response.headers['access-control-expose-headers']).toBe('X-N8n-Export-Counts');

		// Gzip magic number
		const body: Buffer = response.body;
		expect([body[0], body[1]]).toEqual([0x1f, 0x8b]);
	});

	test('exports a project whose id has characters that are unsafe in a path', async () => {
		const id = 'Ventas & Operación';
		const segment = 'equipo-ai-Ventas.20.26.20Operaci.C3.B3n';
		const projectRepository = Container.get(ProjectRepository);
		const project = await projectRepository.save(
			projectRepository.create({ id, name: 'Equipo AI', type: 'team', creatorId: owner.id }),
		);
		await linkUserToProject(owner, project, 'project:admin');
		const workflow = await createWorkflow({ name: 'Daily Report' }, project);

		const response = await authOwnerAgent
			.post('/n8n-packages/export')
			.buffer(true)
			.parse((res, callback) => {
				const chunks: Buffer[] = [];
				res.on('data', (chunk: Buffer) => chunks.push(chunk));
				res.on('end', () => callback(null, Buffer.concat(chunks)));
			})
			.send({
				projectIds: [id],
				includeArchived: true,
				credentialExportPolicy: 'no-values',
				includeVariableValues: false,
				dependencyPolicy: 'reference-only',
			});

		expect(response.statusCode).toBe(200);
		const reader = new TarPackageReader(response.body, new PackageImportConfig());
		const manifest = packageManifestSchema.parse(await reader.readManifest());
		expect(manifest.projects).toEqual([{ id, name: 'Equipo AI', target: `projects/${segment}` }]);
		expect(manifest.workflows).toEqual([
			{
				id: workflow.id,
				name: 'Daily Report',
				target: `projects/${segment}/workflows/daily-report-${workflow.id}`,
				isArchived: false,
			},
		]);
		expect(await reader.listEntries()).toEqual(
			expect.arrayContaining([
				`projects/${segment}/project.json`,
				`projects/${segment}/workflows/daily-report-${workflow.id}/workflow.json`,
			]),
		);
	});

	test.each([
		{ role: 'project:viewer' as const, data: undefined },
		{ role: 'project:editor' as const, data: { value: '={{ "expression value" }}' } },
		{ role: 'promotion role' as const, data: undefined },
	])(
		'exports credential values to a $role only when it can update the credential',
		async ({ role, data }) => {
			const project = await createTeamProject('Export project', owner);
			const credential = await saveCredential(
				{
					name: 'Header key',
					type: 'httpHeaderAuth',
					data: { name: 'X-Plain-Header', value: '={{ "expression value" }}' },
				},
				{ project, role: 'credential:owner' },
			);
			const workflow = await createWorkflow(
				{
					name: 'Uses the credential',
					nodes: [
						{
							id: 'node-1',
							name: 'HTTP Request',
							type: 'n8n-nodes-base.httpRequest',
							typeVersion: 4,
							position: [0, 0],
							parameters: {},
							credentials: { httpHeaderAuth: { id: credential.id, name: credential.name } },
						},
					],
				},
				project,
			);
			const member = await createMemberWithApiKey({ scopes: ['workflow:export'] });
			const roleSlug =
				role === 'promotion role'
					? (
							await createCustomRoleWithScopeSlugs(
								['promotions:promote', 'project:export', 'workflow:export', 'credential:read'],
								{ roleType: 'project' },
							)
						).slug
					: role;
			await linkUserToProject(member, project, roleSlug);

			const response = await testServer
				.publicApiAgentFor(member)
				.post('/n8n-packages/export')
				.buffer(true)
				.parse((res, callback) => {
					const chunks: Buffer[] = [];
					res.on('data', (chunk: Buffer) => chunks.push(chunk));
					res.on('end', () => callback(null, Buffer.concat(chunks)));
				})
				.send({ workflowIds: [workflow.id] });

			expect(response.statusCode).toBe(200);
			const reader = new TarPackageReader(response.body, new PackageImportConfig());
			const manifest = packageManifestSchema.parse(await reader.readManifest());
			const [entry] = manifest.credentials ?? [];
			const file = jsonParse<Record<string, unknown>>(
				(await reader.readFile(`${entry.target}/credential.json`)).toString(),
			);
			expect(file.data).toEqual(data);
		},
	);

	test('rejects an unauthenticated request with 401', async () => {
		const response = await testServer
			.publicApiAgentWithoutApiKey()
			.post('/n8n-packages/export')
			.send({ workflowIds: ['wf-1'] });

		expect(response.statusCode).toBe(401);
	});

	test('rejects a key with neither project:export nor workflow:export with 403, before the handler runs', async () => {
		const readOnlyOwner = await createOwnerWithApiKey({ scopes: ['workflow:read'] });
		const emitSpy = vi.spyOn(Container.get(EventService), 'emit');

		const response = await testServer
			.publicApiAgentFor(readOnlyOwner)
			.post('/n8n-packages/export')
			.send({ workflowIds: ['wf-1'] });

		expect(response.statusCode).toBe(403);
		expect(emitSpy).not.toHaveBeenCalledWith('n8n-package-export-failed', expect.anything());
	});

	test('rejects a non-JSON Content-Type with 415', async () => {
		const response = await authOwnerAgent
			.post('/n8n-packages/export')
			.set('Content-Type', 'text/plain')
			.send('workflowIds');

		expect(response.statusCode).toBe(415);
	});

	test('rejects an unknown body field with 400', async () => {
		const response = await authOwnerAgent
			.post('/n8n-packages/export')
			.send({ workflowIds: ['wf-1'], evil: 'x' });

		expect(response.statusCode).toBe(400);
		expect(response.body.message).toContain('evil');
	});
});
