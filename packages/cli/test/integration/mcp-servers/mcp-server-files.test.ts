import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
	CUSTOM_MCP_SERVERS_FLAG,
	CUSTOM_MCP_SERVERS_FLAG_VARIANT,
	KNOWLEDGE_FILE_CONTENT_MAX_BYTES,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { McpServerFilePort } from '@n8n/backend-module-mcp-servers';
import { clearMcpServerTables, createMcpServer } from '@n8n/backend-module-mcp-servers/testing';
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
import { context, propagation, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import type { AddressInfo } from 'node:net';
import { v7 as uuidv7 } from 'uuid';
import { mock } from 'vitest-mock-extended';

import { TrustedSourceDiscoveryService } from '@/modules/inbound-auth-core/trusted-source-discovery.service';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { KnowledgeMcpServerFile } from '@/modules/knowledge/entities';
import { KnowledgeFileStore } from '@/modules/knowledge/files/knowledge-file-store';
import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';
import { OAuthTokenService } from '@/modules/oauth-server/oauth-token.service';
import { ProjectService } from '@/services/project.service.ee';
import { createMember, createOwner } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

/**
 * A builder uploads files to a custom MCP server, and a real MCP client (the official SDK,
 * streamable HTTP, a real token of the n8n sign-in) reads them as resources and through tools.
 */
// `setupTestServer` accepts only modules with routes of their own. Knowledge must load before it,
// so that its entities exist when the database starts.
beforeAll(async () => {
	await testModules.loadModules(['knowledge']);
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
let projectOwner: User;
let serverSlug: string;
let serverId: string;
let otherServerId: string;

const runtimeUrl = (slug: string) => {
	const { port } = testServer.httpServer.address() as AddressInfo;
	return new URL(`http://127.0.0.1:${port}/mcp-servers/${slug}`);
};

const resourceUrl = (slug: string) =>
	`${Container.get(UrlService).getInstanceBaseUrl()}/mcp-servers/${slug}`;

async function tokenFor(user: User, slug = serverSlug) {
	const tokens = Container.get(OAuthTokenService);
	const pair = tokens.generateTokenPair(user.id, CLIENT_ID, resourceUrl(slug), []);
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

async function connect(user: User, slug = serverSlug) {
	const client = new Client({ name: 'files-test', version: '1.0.0' });
	const transport = new StreamableHTTPClientTransport(runtimeUrl(slug), {
		requestInit: { headers: { Authorization: `Bearer ${await tokenFor(user, slug)}` } },
	});
	await client.connect(transport);
	return client;
}

const filesPath = (id = serverId) => `/projects/${project.id}/mcp-servers/${id}/files`;

async function upload(name: string, content: string | Buffer, id = serverId, user = editor) {
	return await testServer
		.authAgentFor(user)
		.post(filesPath(id))
		.attach('files', Buffer.isBuffer(content) ? content : Buffer.from(content), name);
}

async function uploadFile(name: string, content: string | Buffer, id = serverId) {
	const response = await upload(name, content, id);
	expect(response.status).toBe(200);
	const [file] = response.body.data as Array<{ id: string; fileName: string; mimeType: string }>;
	return file;
}

const fileRows = async () =>
	await Container.get(DataSource).getRepository(KnowledgeMcpServerFile).find();

/** The stored bytes of each file row, or null when they are gone. */
const storedContents = async (rows: KnowledgeMcpServerFile[]) =>
	await Promise.all(
		rows.map(async (row) => await Container.get(KnowledgeFileStore).readAsBuffer(row)),
	);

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
	// The rows go with their stored content, so no test leaves content behind.
	const rows = await fileRows();
	await Container.get(KnowledgeFileStore).delete(rows);
	await Container.get(DataSource)
		.createQueryBuilder()
		.delete()
		.from(KnowledgeMcpServerFile)
		.execute();
	projectOwner = await createOwner();
	project = await createTeamProject('Sales', projectOwner);
	await linkUserToProject(editor, project, 'project:editor');
	await linkUserToProject(viewer, project, 'project:viewer');
	await linkUserToProject(chatUser, project, 'project:chatUser');
	const postHog = Container.get(PostHogClient);
	vi.mocked(postHog.getFeatureFlagForInstance).mockImplementation(async (flag) =>
		flag === CUSTOM_MCP_SERVERS_FLAG ? CUSTOM_MCP_SERVERS_FLAG_VARIANT : false,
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
		description: '',
	});
	otherServerId = uuidv7();
	await createMcpServer({
		id: otherServerId,
		projectId: project.id,
		name: 'Internal tools',
		slug: `internal-${otherServerId.slice(-8)}`,
		description: '',
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('Uploading files to a server', () => {
	it('stores the files of an editor and lists them for a viewer', async () => {
		const file = await uploadFile('policy.md', '# Refunds\nWithin 30 days.');

		expect(file).toMatchObject({ fileName: 'policy.md', mimeType: 'text/markdown' });
		const listed = await testServer.authAgentFor(viewer).get(filesPath()).expect(200);
		expect(listed.body.data).toEqual([
			expect.objectContaining({ id: file.id, fileName: 'policy.md' }),
		]);
		const read = await testServer
			.authAgentFor(viewer)
			.get(`${filesPath()}/${file.id}/content`)
			.expect(200);
		expect(read.body.data).toMatchObject({
			content: '# Refunds\nWithin 30 days.',
			truncated: false,
		});
	});

	it('counts the files of each server in the server list', async () => {
		await uploadFile('a.md', 'a');
		await uploadFile('b.md', 'b');

		const response = await testServer
			.authAgentFor(viewer)
			.get(`/projects/${project.id}/mcp-servers`)
			.expect(200);

		const counts = new Map(
			(response.body.data as Array<{ id: string; fileCount: number; toolCount: number }>).map(
				(row) => [row.id, { fileCount: row.fileCount, toolCount: row.toolCount }],
			),
		);
		expect(counts.get(serverId)).toEqual({ fileCount: 2, toolCount: 0 });
		expect(counts.get(otherServerId)).toEqual({ fileCount: 0, toolCount: 0 });
	});

	it('refuses a viewer, a type that is not allowed, and a name that the server has', async () => {
		expect((await upload('a.md', 'x', serverId, viewer)).status).toBe(403);
		expect((await upload('a.exe', 'x')).status).toBe(400);
		await uploadFile('a.md', 'x');
		expect((await upload('a.md', 'y')).status).toBe(400);
		expect(await fileRows()).toHaveLength(1);
	});

	it('answers 404 for a server of another project', async () => {
		const otherProject = await createTeamProject('Finance', await createOwner());

		await testServer
			.authAgentFor(editor)
			.get(`/projects/${otherProject.id}/mcp-servers/${serverId}/files`)
			.expect(403);
		const owner = await createOwner();
		await testServer
			.authAgentFor(owner)
			.get(`/projects/${otherProject.id}/mcp-servers/${serverId}/files`)
			.expect(404);
	});

	it('deletes a file, and every file with its server', async () => {
		const first = await uploadFile('a.md', 'a');
		await uploadFile('b.md', 'b');
		await uploadFile('c.md', 'c', otherServerId);
		const stored = await fileRows();

		await testServer.authAgentFor(viewer).delete(`${filesPath()}/${first.id}`).expect(403);
		await testServer.authAgentFor(editor).delete(`${filesPath()}/${first.id}`).expect(200);
		expect((await fileRows()).map((row) => row.name).sort()).toEqual(['b.md', 'c.md']);

		await testServer
			.authAgentFor(editor)
			.delete(`/projects/${project.id}/mcp-servers/${serverId}`)
			.expect(200);

		expect((await fileRows()).map((row) => row.name)).toEqual(['c.md']);
		const contents = await storedContents(stored);
		expect(contents.map((content) => content?.toString() ?? null)).toEqual([null, null, 'c']);
	});

	it('deletes the files and their stored content with the project', async () => {
		await uploadFile('a.md', 'a');
		await uploadFile('b.md', 'b', otherServerId);
		const stored = await fileRows();

		await Container.get(ProjectService).deleteProject(projectOwner, project.id);

		expect(await fileRows()).toEqual([]);
		expect(await storedContents(stored)).toEqual([null, null]);
	});
});

describe('Files with a real MCP client', () => {
	it('lists and reads the files as resources, and refuses a file of another server', async () => {
		const policy = await uploadFile('policy.md', '# Refunds\nWithin 30 days.');
		const secret = await uploadFile('secret.txt', 'not on this server', otherServerId);

		const client = await connect(viewer);
		expect(client.getServerCapabilities()).toHaveProperty('resources');

		const { resources } = await client.listResources();
		expect(resources).toEqual([
			{ uri: `n8n://files/${policy.id}`, name: 'policy.md', mimeType: 'text/markdown' },
		]);

		const read = await client.readResource({ uri: `n8n://files/${policy.id}` });
		expect(read.contents).toEqual([
			{
				uri: `n8n://files/${policy.id}`,
				mimeType: 'text/markdown',
				text: '# Refunds\nWithin 30 days.',
			},
		]);

		await expect(client.readResource({ uri: `n8n://files/${secret.id}` })).rejects.toThrow();
		await expect(client.readResource({ uri: 'file:///etc/passwd' })).rejects.toThrow();

		const { resourceTemplates } = await client.listResourceTemplates();
		expect(resourceTemplates.map((template) => template.uriTemplate)).toEqual([
			'n8n://files/{fileId}',
		]);
		await client.close();
	});

	it('gives the model the same files through list_resources and read_resource', async () => {
		const policy = await uploadFile('policy.md', 'Within 30 days.');

		const client = await connect(viewer);
		const { tools } = await client.listTools();
		expect(tools.map((tool) => tool.name)).toEqual(['list_resources', 'read_resource']);

		const listed = await client.callTool({ name: 'list_resources', arguments: {} });
		expect(listed.structuredContent).toEqual({
			files: [{ name: 'policy.md', uri: `n8n://files/${policy.id}`, mimeType: 'text/markdown' }],
		});
		const read = await client.callTool({
			name: 'read_resource',
			arguments: { uri: `n8n://files/${policy.id}` },
		});
		expect(read.content).toEqual([{ type: 'text', text: 'Within 30 days.' }]);
		const missing = await client.callTool({
			name: 'read_resource',
			arguments: { uri: 'n8n://files/missing' },
		});
		expect(missing.isError).toBe(true);
		await client.close();
	});

	it('serves an uploaded PDF as its extracted text', async () => {
		await uploadFile('guide.pdf', minimalPdf());

		const client = await connect(viewer);
		const [resource] = (await client.listResources()).resources;
		expect(resource).toMatchObject({ name: 'guide.pdf', mimeType: 'text/plain' });
		const [content] = (await client.readResource({ uri: resource.uri })).contents;
		expect(content).toMatchObject({ mimeType: 'text/plain' });
		expect('text' in content ? content.text : '').toContain('Refunds within 30 days');
		await client.close();
	});

	it('lets a chat user of the project read the files', async () => {
		const policy = await uploadFile('policy.md', 'Within 30 days.');

		const client = await connect(chatUser);
		const read = await client.readResource({ uri: `n8n://files/${policy.id}` });

		expect(read.contents).toHaveLength(1);
		await client.close();
	});

	it('serves no resources and no file tools for a server without files', async () => {
		const client = await connect(viewer);

		expect(client.getServerCapabilities()).not.toHaveProperty('resources');
		expect((await client.listTools()).tools).toEqual([]);
		await expect(
			client.callTool({ name: 'read_resource', arguments: { uri: 'n8n://files/x' } }),
		).rejects.toThrow('Unknown tool');
		await client.close();
	});
});

describe('Spans of the file calls', () => {
	const exporter = new InMemorySpanExporter();

	beforeEach(() => {
		exporter.reset();
		new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }).register();
	});

	afterEach(() => {
		trace.disable();
		context.disable();
		propagation.disable();
	});

	/** The file spans below the span with this name. The root span ends after the response. */
	async function fileSpansBelow(parentName: string) {
		return await vi.waitFor(() => {
			const spans = exporter.getFinishedSpans();
			const parent = spans.find((span) => span.name === parentName);
			if (!parent) throw new Error(`The span "${parentName}" has not ended`);
			return spans
				.filter(
					(span) =>
						span.name.startsWith('file ') &&
						span.parentSpanContext?.spanId === parent.spanContext().spanId,
				)
				.map(({ name, attributes }) => ({ name, attributes }));
		});
	}

	const LIST = {
		name: 'file list',
		attributes: { 'n8n.file.operation': 'list', 'n8n.file.count': 1 },
	};
	const TEXT = 'Refunds für 30 days.';
	const readOf = (fileId: string) => ({
		name: 'file read',
		attributes: {
			'n8n.file.operation': 'read',
			'n8n.file.id': fileId,
			'n8n.file.text_size': Buffer.byteLength(TEXT),
			'n8n.file.truncated': false,
		},
	});

	it('records resources/list and resources/read below the root span', async () => {
		const file = await uploadFile('policy.md', TEXT);
		const client = await connect(viewer);

		await client.listResources();
		await client.readResource({ uri: `n8n://files/${file.id}` });
		await client.close();

		expect(await fileSpansBelow('resources/list')).toContainEqual(LIST);
		expect(await fileSpansBelow('resources/read')).toContainEqual(readOf(file.id));
	});

	it('records the resource tools below the tool span', async () => {
		const file = await uploadFile('policy.md', TEXT);
		const client = await connect(viewer);

		await client.callTool({ name: 'list_resources', arguments: {} });
		await client.callTool({
			name: 'read_resource',
			arguments: { uri: `n8n://files/${file.id}` },
		});
		await client.close();

		expect(await fileSpansBelow('execute_tool list_resources')).toContainEqual(LIST);
		expect(await fileSpansBelow('execute_tool read_resource')).toContainEqual(readOf(file.id));
	});

	it('records the size after the cut for a file that is too long', async () => {
		const file = await uploadFile('long.txt', 'a'.repeat(KNOWLEDGE_FILE_CONTENT_MAX_BYTES + 1));
		const client = await connect(viewer);

		await client.readResource({ uri: `n8n://files/${file.id}` });
		await client.close();

		const { name, attributes } = readOf(file.id);
		expect(await fileSpansBelow('resources/read')).toContainEqual({
			name,
			attributes: {
				...attributes,
				'n8n.file.text_size': KNOWLEDGE_FILE_CONTENT_MAX_BYTES,
				'n8n.file.truncated': true,
			},
		});
	});

	it('records no span for a list or a read outside an MCP call', async () => {
		const file = await uploadFile('policy.md', TEXT);
		const files = Container.get(McpServerFilePort);
		const ref = { projectId: project.id, serverId };
		exporter.reset();

		expect(await files.list(ref)).toHaveLength(1);
		expect(await files.read({ ...ref, fileId: file.id })).toMatchObject({ content: TEXT });

		expect(exporter.getFinishedSpans()).toEqual([]);
	});
});
