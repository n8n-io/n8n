import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CUSTOM_MCP_SERVERS_FLAG, CUSTOM_MCP_SERVERS_FLAG_VARIANT } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import {
	clearMcpServerTables,
	createMcpServer,
	findMcpServerTools,
} from '@n8n/backend-module-mcp-servers/testing';
import {
	CacheService,
	EventService,
	PostHogClient,
	UrlService,
	type OAuthDiscoveryClient,
} from '@n8n/backend-services';
import { createTeamProject, linkUserToProject, testDb, testModules } from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { LocalAuthorizationServer } from '@n8n/inbound-auth';
import { DataSource } from '@n8n/typeorm';
import { generateNanoId } from '@n8n/utils/generate-nano-id';
import type { AddressInfo } from 'node:net';
import { v7 as uuidv7 } from 'uuid';
import { mock } from 'vitest-mock-extended';

import { TrustedSourceDiscoveryService } from '@/modules/inbound-auth-core/trusted-source-discovery.service';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { KnowledgeCollection } from '@/modules/knowledge/entities';
import { KnowledgeConfig } from '@/modules/knowledge/knowledge.config';
import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';
import { OAuthTokenService } from '@/modules/oauth-server/oauth-token.service';
import { createMember, createOwner } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

/**
 * A builder adds a knowledge collection to a custom MCP server, and a real MCP client (the
 * official SDK, streamable HTTP, a real token of the n8n sign-in) reads its files as resources.
 */
// Load the collection entities and the Agents availability adapter before the database starts.
beforeAll(async () => {
	await testModules.loadModules(['knowledge', 'agents']);
});

const testServer = setupTestServer({
	modules: ['inbound-auth-core', 'oauth-jwe', 'oauth-server', 'mcp', 'mcp-servers'],
	endpointGroups: ['mcp', 'jwks', 'mcp-servers', 'ai'],
});

const CLIENT_ID = 'claude-code-client';

let editor: User;
let viewer: User;
let chatUser: User;
let project: Project;
let otherProject: Project;
let serverSlug: string;
let serverId: string;

const publishedUrl = () =>
	`${Container.get(UrlService).getInstanceBaseUrl()}/mcp-servers/${serverSlug}`;

const runtimeUrl = (resource: string) => {
	const { port } = testServer.httpServer.address() as AddressInfo;
	return new URL(`http://127.0.0.1:${port}${new URL(resource).pathname}`);
};

async function tokenFor(user: User, resource: string) {
	const tokens = Container.get(OAuthTokenService);
	const pair = tokens.generateTokenPair(user.id, CLIENT_ID, resource, []);
	await tokens.saveTokenPair(
		pair.accessToken,
		pair.refreshToken,
		CLIENT_ID,
		user.id,
		[],
		pair.audience,
	);
	return pair.accessToken;
}

async function connect(user: User, resource = publishedUrl()) {
	const client = new Client({ name: 'collections-test', version: '1.0.0' });
	const transport = new StreamableHTTPClientTransport(runtimeUrl(resource), {
		requestInit: { headers: { Authorization: `Bearer ${await tokenFor(user, resource)}` } },
	});
	await client.connect(transport);
	return client;
}

async function insertCollection(name: string, projectId: string) {
	const id = generateNanoId();
	await Container.get(DataSource)
		.getRepository(KnowledgeCollection)
		.insert({
			id,
			name,
			description: `Use for ${name.toLowerCase()} questions`,
			slug: `c_${id}`.slice(0, 24),
			kind: 'shared',
			projectId,
		});
	return id;
}

const textFilesPath = (collectionId: string, projectId = project.id) =>
	`/projects/${projectId}/knowledge/collections/${collectionId}/text-files`;
const serverPath = () => `/projects/${project.id}/mcp-servers/${serverId}`;

async function writeTextFile(collectionId: string, fileName: string, content: string) {
	const response = await testServer
		.authAgentFor(editor)
		.post(textFilesPath(collectionId))
		.send({ fileName, content });
	expect(response.status).toBe(200);
	return response.body.data as { id: string; fileName: string; mimeType: string };
}

async function addCollections(user: User, collectionIds: string[], draftVersionId?: string) {
	return await testServer
		.authAgentFor(user)
		.post(`${serverPath()}/collections`)
		.send({ collectionIds, draftVersionId });
}

async function addCollectionAndPublish(collectionId: string) {
	const added = await addCollections(editor, [collectionId]);
	expect(added.status).toBe(200);
	const draftVersionId = JSON.parse(added.headers.etag) as string;
	await testServer
		.authAgentFor(editor)
		.post(`${serverPath()}/publish`)
		.send({ draftVersionId, versionName: 'Add collection' })
		.expect(200);
}

/** A one-page PDF with the text "Refunds within 30 days". */
function minimalPdf(): Buffer {
	const stream = 'BT /F1 12 Tf 72 720 Td (Refunds within 30 days) Tj ET';
	const objects = [
		'<< /Type /Catalog /Pages 2 0 R >>',
		'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
		'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
		`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
		'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
	];
	let pdf = '%PDF-1.4\n';
	const offsets: number[] = [];
	objects.forEach((body, index) => {
		offsets.push(pdf.length);
		pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
	});
	const xref = pdf.length;
	pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
	pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
	return Buffer.from(pdf, 'latin1');
}

function setCollectionsEnabled(enabled: boolean) {
	Container.get(KnowledgeConfig).collectionsEnabled = enabled;
}

beforeAll(async () => {
	await Container.get(CacheService).init();
	editor = await createMember();
	viewer = await createMember();
	chatUser = await createMember();
	await Container.get(DataSource)
		.getRepository(OAuthClient)
		.save({
			id: CLIENT_ID,
			name: 'Claude Code',
			redirectUris: ['https://example.com/callback'],
			grantTypes: ['authorization_code'],
			tokenEndpointAuthMethod: 'none',
		});

	const offline = mock<OAuthDiscoveryClient>();
	const refused = new Error('discovery must not go over HTTP');
	offline.fetchOpenIdConfiguration.mockRejectedValue(refused);
	offline.fetchOAuth2ServerMetadata.mockRejectedValue(refused);
	offline.fetchJwks.mockRejectedValue(refused);
	await new TrustedSourceDiscoveryService(
		Container.get(Logger),
		Container.get(TrustedSourceDbStore),
		offline,
		Container.get(LocalAuthorizationServer),
		Container.get(EventService),
	).refresh('n8n-internal');
	await Container.get(CacheService).reset();
});

beforeEach(async () => {
	await clearMcpServerTables();
	await testDb.truncate(['RefreshToken']);
	await Container.get(DataSource).createQueryBuilder().delete().from(KnowledgeCollection).execute();
	setCollectionsEnabled(true);
	project = await createTeamProject('Sales', await createOwner());
	otherProject = await createTeamProject('Finance', await createOwner());
	await linkUserToProject(editor, project, 'project:editor');
	await linkUserToProject(viewer, project, 'project:viewer');
	await linkUserToProject(chatUser, project, 'project:chatUser');
	const postHog = Container.get(PostHogClient);
	// The MCP flag is on. Only the config override enables collections.
	vi.mocked(postHog.getFeatureFlagForInstance).mockImplementation(async (flag) =>
		flag === CUSTOM_MCP_SERVERS_FLAG ? CUSTOM_MCP_SERVERS_FLAG_VARIANT : undefined,
	);
	vi.mocked(postHog.getFeatureFlags).mockResolvedValue({
		[CUSTOM_MCP_SERVERS_FLAG]: CUSTOM_MCP_SERVERS_FLAG_VARIANT,
	});
	serverId = uuidv7();
	serverSlug = `sales-${serverId.slice(-8)}`;
	await createMcpServer({
		id: serverId,
		projectId: project.id,
		name: 'Sales tools',
		slug: serverSlug,
		published: false,
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('Static text: a text file in a collection', () => {
	it('stores a text file that the builder writes, with the MIME type of its extension', async () => {
		const collectionId = await insertCollection('Pricing', project.id);

		const file = await writeTextFile(collectionId, 'policy.md', '# Refunds\nWithin 30 days.');

		expect(file).toMatchObject({ fileName: 'policy.md', mimeType: 'text/markdown' });
	});

	it('refuses a viewer, a PDF name, and a name that the collection has', async () => {
		const collectionId = await insertCollection('Pricing', project.id);
		await testServer
			.authAgentFor(viewer)
			.post(textFilesPath(collectionId))
			.send({ fileName: 'a.md', content: 'x' })
			.expect(403);
		await testServer
			.authAgentFor(editor)
			.post(textFilesPath(collectionId))
			.send({ fileName: 'a.pdf', content: 'x' })
			.expect(400);
		await writeTextFile(collectionId, 'a.md', 'x');
		await testServer
			.authAgentFor(editor)
			.post(textFilesPath(collectionId))
			.send({ fileName: 'a.md', content: 'y' })
			.expect(400);
	});
});

describe('Adding a collection to a server', () => {
	it('lists the shared collections of the project and marks the added one', async () => {
		const pricing = await insertCollection('Pricing', project.id);
		await insertCollection('Budgets', otherProject.id);
		expect((await addCollections(editor, [pricing])).status).toBe(200);

		const response = await testServer
			.authAgentFor(editor)
			.get(`${serverPath()}/collection-candidates`)
			.expect(200);

		expect(response.body.data.candidates).toEqual([
			expect.objectContaining({ collectionId: pricing, name: 'Pricing', reason: 'already_added' }),
		]);
		const rows = await findMcpServerTools(serverId);
		expect(rows).toEqual([
			expect.objectContaining({
				kind: 'collection',
				targetId: pricing,
				toolName: `collection:${pricing}`,
			}),
		]);
	});

	it('returns the new draft ID and rejects a collection add from a stale draft', async () => {
		const pricing = await insertCollection('Pricing', project.id);
		const returns = await insertCollection('Returns', project.id);
		const before = await testServer.authAgentFor(editor).get(serverPath()).expect(200);
		const draftId = before.body.data.draftVersionId as string;

		const added = await addCollections(editor, [pricing], draftId);
		expect(added.status).toBe(200);
		const afterAdd = JSON.parse(added.headers.etag) as string;
		expect(afterAdd).not.toBe(draftId);
		expect((await addCollections(editor, [returns], draftId)).status).toBe(409);
		expect(await findMcpServerTools(serverId)).toEqual([
			expect.objectContaining({
				key: added.body.data[0].id,
				versionId: afterAdd,
				targetId: pricing,
			}),
		]);
		expect((await addCollections(editor, [returns], afterAdd)).status).toBe(200);
	});

	it('refuses a collection of another project, a viewer, and collections that are off', async () => {
		const budgets = await insertCollection('Budgets', otherProject.id);
		const pricing = await insertCollection('Pricing', project.id);

		expect((await addCollections(editor, [budgets])).status).toBe(400);
		expect((await addCollections(viewer, [pricing])).status).toBe(403);
		setCollectionsEnabled(false);
		expect((await addCollections(editor, [pricing])).status).toBe(400);
	});

	it('shows a deleted collection as broken, with the name that it had', async () => {
		const pricing = await insertCollection('Pricing', project.id);
		await addCollections(editor, [pricing]);
		await testServer
			.authAgentFor(editor)
			.delete(`/projects/${project.id}/knowledge/collections/${pricing}`)
			.expect(200);

		const response = await testServer.authAgentFor(editor).get(serverPath()).expect(200);

		expect(response.body.data.tools).toEqual([
			expect.objectContaining({ kind: 'collection', toolName: 'Pricing', brokenReason: 'deleted' }),
		]);
	});
});

describe('Collection files with a real MCP client', () => {
	it('lists and reads files from the published version, but not a collection in the draft', async () => {
		const pricing = await insertCollection('Pricing', project.id);
		const other = await insertCollection('Internal', project.id);
		const policy = await writeTextFile(pricing, 'policy.md', '# Refunds\nWithin 30 days.');
		const secret = await writeTextFile(other, 'secret.txt', 'not published');
		await addCollectionAndPublish(pricing);
		expect((await addCollections(editor, [other])).status).toBe(200);

		const preview = await connect(editor, `${publishedUrl()}/preview`);
		expect((await preview.listResources()).resources.map(({ uri }) => uri)).toEqual([
			`collection://${pricing}/${policy.id}`,
			`collection://${other}/${secret.id}`,
		]);
		await preview.close();

		const client = await connect(viewer);
		expect(client.getServerCapabilities()).toHaveProperty('resources');

		const { resources } = await client.listResources();
		expect(resources).toEqual([
			{
				uri: `collection://${pricing}/${policy.id}`,
				name: 'policy.md',
				title: 'Pricing / policy.md',
				description: 'Use for pricing questions',
				mimeType: 'text/markdown',
				size: 25,
			},
		]);

		const read = await client.readResource({ uri: `collection://${pricing}/${policy.id}` });
		expect(read.contents).toEqual([
			{
				uri: `collection://${pricing}/${policy.id}`,
				mimeType: 'text/markdown',
				text: '# Refunds\nWithin 30 days.',
			},
		]);

		await expect(
			client.readResource({ uri: `collection://${other}/${secret.id}` }),
		).rejects.toThrow();

		const { resourceTemplates } = await client.listResourceTemplates();
		expect(resourceTemplates.map((template) => template.uriTemplate)).toEqual([
			'collection://{collectionId}/{fileId}',
		]);
		await client.close();
	});

	it('lists and reads a collection file and a server upload with the same name', async () => {
		const pricing = await insertCollection('Pricing', project.id);
		const policy = await writeTextFile(pricing, 'policy.md', 'Within 30 days.');
		await addCollectionAndPublish(pricing);

		const client = await connect(viewer);
		const { tools } = await client.listTools();
		expect(tools.map((tool) => tool.name)).toEqual(['list_resources', 'read_resource']);

		const collections = [
			{
				name: 'Pricing',
				description: 'Use for pricing questions',
				files: [
					{
						name: 'policy.md',
						uri: `collection://${pricing}/${policy.id}`,
						mimeType: 'text/markdown',
					},
				],
			},
		];
		const listed = await client.callTool({ name: 'list_resources', arguments: {} });
		expect(listed.structuredContent).toEqual({ collections });
		const read = await client.callTool({
			name: 'read_resource',
			arguments: { uri: `collection://${pricing}/${policy.id}` },
		});
		expect(read.content).toEqual([{ type: 'text', text: 'Within 30 days.' }]);

		// A server upload is live without another publish.
		const upload = await testServer
			.authAgentFor(editor)
			.post(`${serverPath()}/files`)
			.attach('files', Buffer.from('Bulk orders only.'), 'policy.md')
			.expect(200);
		const [uploaded] = upload.body.data as { id: string }[];
		const withUpload = await client.callTool({ name: 'list_resources', arguments: {} });
		expect(withUpload.structuredContent).toEqual({
			collections,
			files: [{ name: 'policy.md', uri: `n8n://files/${uploaded.id}`, mimeType: 'text/markdown' }],
		});
		const readUpload = await client.callTool({
			name: 'read_resource',
			arguments: { uri: `n8n://files/${uploaded.id}` },
		});
		expect(readUpload.content).toEqual([{ type: 'text', text: 'Bulk orders only.' }]);
		await client.close();
	});

	it('serves an uploaded PDF as its extracted text', async () => {
		const pricing = await insertCollection('Pricing', project.id);
		const upload = await testServer
			.authAgentFor(editor)
			.post(`/projects/${project.id}/knowledge/collections/${pricing}/files`)
			.attach('files', minimalPdf(), { filename: 'guide.pdf', contentType: 'application/pdf' });
		expect(upload.status).toBe(200);
		await addCollectionAndPublish(pricing);

		const client = await connect(viewer);
		const [resource] = (await client.listResources()).resources;
		expect(resource).toMatchObject({ name: 'guide.pdf', mimeType: 'text/plain' });
		const read = await client.readResource({ uri: resource.uri });
		const [content] = read.contents;
		expect(content).toMatchObject({ mimeType: 'text/plain' });
		expect('text' in content ? content.text : '').toContain('Refunds within 30 days');
		await client.close();
	});

	it('serves a new file of the collection without a change to the server', async () => {
		const pricing = await insertCollection('Pricing', project.id);
		await addCollectionAndPublish(pricing);
		const client = await connect(viewer);
		expect((await client.listResources()).resources).toEqual([]);

		await writeTextFile(pricing, 'later.txt', 'added after');

		expect((await client.listResources()).resources.map((r) => r.name)).toEqual(['later.txt']);
		await client.close();
	});

	it('lets a chat user read the files, although the chat user cannot open the collection', async () => {
		const pricing = await insertCollection('Pricing', project.id);
		const policy = await writeTextFile(pricing, 'policy.md', 'Within 30 days.');
		await addCollectionAndPublish(pricing);
		await testServer
			.authAgentFor(chatUser)
			.get(`/projects/${project.id}/knowledge/collections/${pricing}/files`)
			.expect(403);

		const client = await connect(chatUser);
		const read = await client.readResource({ uri: `collection://${pricing}/${policy.id}` });

		expect(read.contents).toEqual([
			{
				uri: `collection://${pricing}/${policy.id}`,
				mimeType: 'text/markdown',
				text: 'Within 30 days.',
			},
		]);
		await client.close();
	});

	it('serves no file and no file tool when collections are off or the collection is gone', async () => {
		const pricing = await insertCollection('Pricing', project.id);
		const policy = await writeTextFile(pricing, 'policy.md', 'Within 30 days.');
		await addCollectionAndPublish(pricing);

		setCollectionsEnabled(false);
		const offClient = await connect(viewer);
		expect(offClient.getServerCapabilities()).not.toHaveProperty('resources');
		expect((await offClient.listTools()).tools).toEqual([]);
		await offClient.close();

		setCollectionsEnabled(true);
		await testServer
			.authAgentFor(editor)
			.delete(`/projects/${project.id}/knowledge/collections/${pricing}`)
			.expect(200);
		const goneClient = await connect(viewer);
		expect(goneClient.getServerCapabilities()).not.toHaveProperty('resources');
		expect((await goneClient.listTools()).tools).toEqual([]);
		await expect(
			goneClient.callTool({
				name: 'read_resource',
				arguments: { uri: `collection://${pricing}/${policy.id}` },
			}),
		).rejects.toThrow('Unknown tool');
		await goneClient.close();
	});
});
