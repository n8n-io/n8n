import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
	CUSTOM_MCP_SERVERS_FLAG,
	CUSTOM_MCP_SERVERS_FLAG_VARIANT,
	type McpServerEventDefinition,
} from '@n8n/api-types';
import { Logger, ModuleRegistry } from '@n8n/backend-common';
import {
	clearMcpServerTables,
	createMcpServer,
	createMcpServerBlock,
	createMcpServerTool,
} from '@n8n/backend-module-mcp-servers/testing';
import {
	CacheService,
	EventService,
	PostHogClient,
	UrlService,
	type OAuthDiscoveryClient,
} from '@n8n/backend-services';
import { createTeamProject, linkUserToProject, testDb } from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { LocalAuthorizationServer } from '@n8n/inbound-auth';
import { DataSource } from '@n8n/typeorm';
import type { McpEventsProvider, Workflow } from 'n8n-workflow';
import type { AddressInfo } from 'node:net';
import { v7 as uuidv7 } from 'uuid';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod/v3';

import { TrustedSourceDiscoveryService } from '@/modules/inbound-auth-core/trusted-source-discovery.service';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';
import { OAuthTokenService } from '@/modules/oauth-server/oauth-token.service';
import { createSkill, deleteAllSkills, deleteSkill } from '@/modules/skills/testing';
import { SkillsGate } from '@/modules/skills';
import { createMember } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

/**
 * A real MCP client (the official SDK, streamable HTTP) reads the skills of a custom server with
 * a real token of the n8n sign-in, through the MCP skills extension.
 */
const testServer = setupTestServer({
	modules: ['inbound-auth-core', 'oauth-jwe', 'oauth-server', 'mcp', 'skills', 'mcp-servers'],
	endpointGroups: ['mcp', 'jwks', 'mcp-servers'],
});

const CLIENT_ID = 'claude-code-client';
const SKILLS_EXTENSION_ID = 'io.modelcontextprotocol/skills';

const skillEntry = z
	.object({
		uri: z.string(),
		frontmatter: z.object({ name: z.string(), description: z.string() }),
		digest: z.string(),
		resources: z.array(z.object({ uri: z.string(), digest: z.string(), size: z.number() })),
	})
	.passthrough();
const listResult = z
	.object({
		skills: z.array(skillEntry),
		ttlMs: z.number(),
		cacheScope: z.string(),
		nextCursor: z.string().optional(),
	})
	.passthrough();
const getResult = z
	.object({ skill: skillEntry, ttlMs: z.number(), cacheScope: z.string() })
	.passthrough();

let member: User;
let outsider: User;
let project: Project;
let otherProject: Project;
let serverSlug: string;
let serverId: string;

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
	const client = new Client({ name: 'skills-test', version: '1.0.0' });
	const transport = new StreamableHTTPClientTransport(runtimeUrl(slug), {
		requestInit: { headers: { Authorization: `Bearer ${await tokenFor(user, slug)}` } },
	});
	await client.connect(transport);
	return client;
}

// The client SDK types only the standard methods. The skills extension adds its own.
const listSkills = async (client: Client, params: Record<string, unknown> = {}) =>
	await client.request({ method: 'skills/list', params } as never, listResult);
const getSkill = async (client: Client, uri: string) =>
	await client.request({ method: 'skills/get', params: { uri } } as never, getResult);

const MODERN_PROTOCOL_VERSION = '2026-07-28';

/** One request of protocol revision 2026-07-28, which carries the client capabilities. */
async function modernRequest(
	user: User,
	method: string,
	params: Record<string, unknown>,
	capabilities: Record<string, unknown>,
) {
	const response = await fetch(runtimeUrl(serverSlug), {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${await tokenFor(user)}`,
			'Content-Type': 'application/json',
			Accept: 'application/json, text/event-stream',
			'MCP-Protocol-Version': MODERN_PROTOCOL_VERSION,
			'Mcp-Method': method,
			...(typeof params.name === 'string' && { 'Mcp-Name': params.name }),
		},
		body: JSON.stringify({
			jsonrpc: '2.0',
			id: 1,
			method,
			params: {
				...params,
				_meta: {
					'io.modelcontextprotocol/protocolVersion': MODERN_PROTOCOL_VERSION,
					'io.modelcontextprotocol/clientInfo': { name: 'skills-test', version: '1.0.0' },
					'io.modelcontextprotocol/clientCapabilities': capabilities,
				},
			},
		}),
	});
	return (await response.json()) as {
		result?: {
			tools?: Array<{ name: string }>;
			content?: unknown;
			capabilities?: Record<string, unknown>;
			skills?: Array<{ uri: string }>;
			cursor?: string;
		};
		error?: { code: number };
	};
}

async function createServer() {
	const id = uuidv7();
	const slug = `sales-tools-${id.slice(-8)}`;
	await createMcpServer({ id, projectId: project.id, name: 'Sales tools', slug, description: '' });
	return { id, slug };
}

async function addSkillRow(skillId: string, position: number, onServer = serverId) {
	await createMcpServerTool({
		id: uuidv7(),
		serverId: onServer,
		kind: 'skill',
		targetId: skillId,
		toolName: `skill:${skillId}`,
		description: '',
		draftSource: 'defaults',
		toolData: { skillName: 'Stored name' },
		position,
	});
}

beforeAll(async () => {
	await Container.get(CacheService).init();
	member = await createMember();
	outsider = await createMember();
	await Container.get(DataSource)
		.getRepository(OAuthClient)
		.save({
			id: CLIENT_ID,
			name: 'Claude Code',
			redirectUris: ['https://example.com/callback'],
			grantTypes: ['authorization_code'],
			tokenEndpointAuthMethod: 'none',
		});

	// Discovery normally runs as a system task: run it once, in process, never over HTTP.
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
	await deleteAllSkills();
	await testDb.truncate(['RefreshToken']);
	project = await createTeamProject('Sales');
	otherProject = await createTeamProject('Finance');
	await linkUserToProject(member, project, 'project:viewer');
	// Skills are on while agents, the Assistant or instance MCP access is on.
	vi.spyOn(Container.get(SkillsGate), 'isEnabled', 'get').mockReturnValue(true);
	const postHog = Container.get(PostHogClient);
	vi.mocked(postHog.getFeatureFlagForInstance).mockResolvedValue('test');
	vi.mocked(postHog.getFeatureFlags).mockResolvedValue({
		[CUSTOM_MCP_SERVERS_FLAG]: CUSTOM_MCP_SERVERS_FLAG_VARIANT,
	});
	({ id: serverId, slug: serverSlug } = await createServer());
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('Events of a custom MCP server', () => {
	const name = 'incident.opened';
	const extension = { extensions: { 'io.modelcontextprotocol/events': {} } };
	const poll = async (params: Record<string, unknown>) =>
		await modernRequest(member, 'events/poll', { name, ...params }, extension);

	async function publishEvent(filters: McpServerEventDefinition['filters'] = ['severity']) {
		const admin = await createMember();
		await linkUserToProject(admin, project, 'project:admin');
		const agent = testServer.authAgentFor(admin);
		const path = `/projects/${project.id}/mcp-servers/${serverId}`;
		const current = await agent.get(path).expect(200);
		const draft = await agent
			.patch(path)
			.send({
				draftVersionId: current.body.data.draftVersionId,
				events: [{ name, description: 'An incident opened', filters }],
			})
			.expect(200);
		await agent
			.post(`${path}/publish`)
			.send({
				draftVersionId: draft.body.data.draftVersionId,
				versionName: 'Add incidents',
			})
			.expect(200);
	}

	it('starts at the current position and resumes after matching and skipped rows', async () => {
		await publishEvent();
		const provider = Container.get(ModuleRegistry).context.get('mcp-servers')
			?.mcpEventsProvider as McpEventsProvider;
		const send = async (severity: string) =>
			await provider.send(
				mock<Workflow>({ id: 'wf' }),
				{ serverId, eventName: name, data: { severity } },
				{ projectId: project.id },
			);
		const args = { arguments: { severity: 'critical' }, maxEvents: 1 };
		await send('critical');
		const start = await poll({ ...args, cursor: null });
		expect(start.result).toMatchObject({
			events: [],
			cursor: expect.any(String),
			nextPollMs: 30000,
			truncated: false,
		});
		await send('warning');
		const first = await send('critical');
		const second = await send('critical');
		const page = await poll({ ...args, cursor: start.result?.cursor });
		expect(page.result).toMatchObject({
			events: [{ name, eventId: first.eventId, data: { severity: 'critical' } }],
			hasMore: true,
		});
		const next = await poll({ ...args, cursor: page.result?.cursor });
		expect(next.result).toMatchObject({ events: [{ eventId: second.eventId }], hasMore: false });
		const idle = await poll({ ...args, cursor: next.result?.cursor });
		expect(idle.result).toMatchObject({
			events: [],
			cursor: next.result?.cursor,
			truncated: false,
		});
	});

	it('matches any listed value per field and requires all fields to match without coercion', async () => {
		await publishEvent([
			{ name: 'severity', type: 'string', allowedValues: ['critical', 'high', 'warning'] },
			'service',
			{ name: 'production', type: 'boolean' },
			{ name: 'retries', type: 'number', allowedValues: [0, 3] },
		]);
		const provider = Container.get(ModuleRegistry).context.get('mcp-servers')
			?.mcpEventsProvider as McpEventsProvider;
		const listed = await modernRequest(member, 'events/list', {}, extension);
		const severity = { type: 'string', enum: ['critical', 'high', 'warning'] };
		expect(listed.result).toMatchObject({
			events: [
				{
					inputSchema: {
						properties: {
							severity: {
								anyOf: [severity, { type: 'array', items: severity }, { type: 'object' }],
							},
						},
					},
				},
			],
		});
		const args = {
			severity: ['high', 'critical'],
			service: ['checkout', 'payments'],
			production: false,
			retries: 0,
		};
		const start = await poll({ arguments: args });
		expect(start.result?.cursor).toEqual(expect.any(String));
		const first = { severity: 'high', service: 'checkout', production: false, retries: 0 };
		const last = { ...first, severity: 'critical', service: 'payments' };
		for (const data of [
			first,
			{ ...first, production: 'false' },
			{ ...first, retries: '0' },
			{ ...first, severity: 'warning' },
			{ ...first, service: 'other' },
			last,
		]) {
			await provider.send(
				mock<Workflow>({ id: 'wf' }),
				{ serverId, eventName: name, data },
				{ projectId: project.id },
			);
		}
		const page = await poll({ arguments: args, cursor: start.result?.cursor });
		expect(page.result).toMatchObject({ events: [{ data: first }, { data: last }] });
		for (const invalid of [
			{ severity: ['high', 'urgent'] },
			{ service: [] },
			{ production: 'false' },
			{ retries: [0, '3'] },
			{ retries: 1 },
		]) {
			expect((await poll({ arguments: invalid })).error?.code).toBe(-32602);
		}
	});

	it('leaves out excluded values, also when they come as a list', async () => {
		await publishEvent(['room', 'from']);
		const provider = Container.get(ModuleRegistry).context.get('mcp-servers')
			?.mcpEventsProvider as McpEventsProvider;
		const listed = await modernRequest(member, 'events/list', {}, extension);
		expect(listed.result).toMatchObject({
			events: [
				{
					inputSchema: {
						properties: {
							from: { anyOf: [{}, {}, { properties: { not: expect.any(Object) } }] },
						},
					},
				},
			],
		});
		const args = { room: 'lobby', from: { not: 'ada' } };
		const start = await poll({ arguments: args });
		const messages = [
			{ room: 'lobby', from: 'ada' },
			{ room: 'lobby', from: 'linus' },
			{ room: 'other', from: 'grace' },
			{ room: 'lobby' },
		];
		for (const data of messages) {
			await provider.send(
				mock<Workflow>({ id: 'wf' }),
				{ serverId, eventName: name, data },
				{ projectId: project.id },
			);
		}
		const page = await poll({ arguments: args, cursor: start.result?.cursor });
		expect(page.result).toMatchObject({ events: [{ data: messages[1] }, { data: messages[3] }] });
		const list = await poll({
			arguments: { from: { not: ['ada', 'linus'] } },
			cursor: start.result?.cursor,
		});
		expect(list.result).toMatchObject({ events: [{ data: messages[2] }, { data: messages[3] }] });
		for (const invalid of [{ from: { not: [] } }, { from: { not: 1 } }, { from: { is: 'ada' } }]) {
			expect((await poll({ arguments: invalid })).error?.code).toBe(-32602);
		}
	});

	it('rejects an unknown filter, definition, or cursor rather than widening a subscription', async () => {
		await publishEvent();
		expect((await poll({ arguments: { typo: 'critical' } })).error?.code).toBe(-32602);
		expect((await poll({ name: 'unknown' })).error?.code).toBe(-32023);
		expect((await poll({ cursor: `${uuidv7()}:0` })).error?.code).toBe(-32602);
	});

	it('advertises only polling alongside the skills extension', async () => {
		await publishEvent();
		const skill = await createSkill({ projectId: project.id });
		await addSkillRow(skill.id, 0);
		const discovered = await modernRequest(member, 'server/discover', {}, extension);
		expect(discovered.result?.capabilities).toMatchObject({
			extensions: { ...extension.extensions, [SKILLS_EXTENSION_ID]: {} },
		});
		const listed = await modernRequest(member, 'events/list', {}, extension);
		expect(listed.result).toMatchObject({
			events: [
				{
					name,
					description: 'An incident opened',
					delivery: ['poll'],
					inputSchema: {
						type: 'object',
						properties: {
							severity: {
								anyOf: [
									{ type: 'string' },
									{ type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20 },
									{ type: 'object', required: ['not'], additionalProperties: false },
								],
							},
						},
						additionalProperties: false,
					},
					payloadSchema: { type: 'object' },
				},
			],
		});
	});
});

describe('Skills of a custom MCP server with a real MCP client', () => {
	it('declares resources and the skills extension only when the server has a working skill', async () => {
		const withoutSkills = await connect(member);
		expect(withoutSkills.getServerCapabilities()).not.toHaveProperty('resources');
		expect(withoutSkills.getServerCapabilities()).not.toHaveProperty('extensions');
		await withoutSkills.close();

		const deleted = await createSkill({ projectId: project.id });
		await addSkillRow(deleted.id, 0);
		await deleteSkill(deleted.id);
		const onlyBroken = await connect(member);
		expect(onlyBroken.getServerCapabilities()).not.toHaveProperty('extensions');
		await onlyBroken.close();

		const skill = await createSkill({ projectId: project.id });
		await addSkillRow(skill.id, 1);
		const withSkill = await connect(member);
		expect(withSkill.getServerCapabilities()).toMatchObject({
			resources: {},
			extensions: { [SKILLS_EXTENSION_ID]: {} },
		});
		await withSkill.close();
	});

	it('serves no skill and no skill tool while skills are off', async () => {
		const skill = await createSkill({ projectId: project.id });
		await addSkillRow(skill.id, 0);
		vi.spyOn(Container.get(SkillsGate), 'isEnabled', 'get').mockReturnValue(false);

		const client = await connect(member);
		const { tools } = await client.listTools();

		expect(client.getServerCapabilities()).not.toHaveProperty('extensions');
		expect(tools.map(({ name }) => name)).not.toContain('list_skills');
		await client.close();
	});

	// Claude Code opens with server/discover and sends skills/list only when that answer declares
	// the extension. It does not declare the extension itself.
	it('declares the skills extension to a 2026 client and lists the skills', async () => {
		const skill = await createSkill({ projectId: project.id, content: { name: 'Brand voice' } });
		await addSkillRow(skill.id, 0);

		const discovered = await modernRequest(member, 'server/discover', {}, {});
		const listed = await modernRequest(member, 'skills/list', {}, {});

		expect(discovered.error).toBeUndefined();
		expect(discovered.result?.capabilities).toMatchObject({
			resources: {},
			extensions: { [SKILLS_EXTENSION_ID]: {} },
		});
		expect(listed.result?.skills?.map(({ uri }) => uri)).toEqual([
			`skill://${skill.id}/brand-voice/SKILL.md`,
		]);
	});

	it('lists the working skills of the server, private and with a time to live', async () => {
		const brand = await createSkill({
			projectId: project.id,
			content: { name: 'Brand voice', description: 'Write in our voice' },
		});
		const instance = await createSkill({ content: { name: 'Accessibility check' } });
		const moved = await createSkill({ projectId: otherProject.id, content: { name: 'Budget' } });
		await createSkill({ projectId: project.id, content: { name: 'Not on the server' } });
		await addSkillRow(brand.id, 0);
		await addSkillRow(instance.id, 1);
		await addSkillRow(moved.id, 2);
		const client = await connect(member);

		const page = await listSkills(client);

		expect(page.ttlMs).toBe(60_000);
		expect(page.cacheScope).toBe('private');
		expect(page.nextCursor).toBeUndefined();
		expect(page.skills.map((skill) => skill.uri)).toEqual([
			`skill://${brand.id}/brand-voice/SKILL.md`,
			`skill://${instance.id}/accessibility-check/SKILL.md`,
		]);
		expect(page.skills[0].frontmatter).toEqual({
			name: 'brand-voice',
			description: 'Write in our voice',
		});
		// A 2025 client gets the skill tools too, because its requests do not say what it supports.
		expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual([
			'list_skills',
			'read_skill',
		]);
		await client.close();
	});

	it('gets one skill of the server and refuses any other skill with -32602', async () => {
		const brand = await createSkill({ projectId: project.id, content: { name: 'Brand voice' } });
		const other = await createSkill({ projectId: project.id, content: { name: 'Other' } });
		await addSkillRow(brand.id, 0);
		const client = await connect(member);

		const { skill, cacheScope } = await getSkill(
			client,
			`skill://${brand.id}/brand-voice/SKILL.md`,
		);

		expect(skill.uri).toBe(`skill://${brand.id}/brand-voice/SKILL.md`);
		expect(cacheScope).toBe('private');
		await expect(getSkill(client, `skill://${other.id}/other/SKILL.md`)).rejects.toMatchObject({
			code: -32602,
		});
		await client.close();
	});

	it('serves the files of a skill of the server, tracks a SKILL.md read, and refuses all other skills', async () => {
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const brand = await createSkill({
			projectId: project.id,
			content: {
				name: 'Brand voice',
				description: 'Write in our voice',
				instructions: 'Read references/tone.md first.',
				files: [{ path: 'references/tone.md', content: '# Tone' }],
			},
		});
		const other = await createSkill({ projectId: project.id, content: { name: 'Other' } });
		await addSkillRow(brand.id, 0);
		const client = await connect(member);

		const skillMd = await client.readResource({ uri: `skill://${brand.id}/brand-voice/SKILL.md` });
		const reference = await client.readResource({
			uri: `skill://${brand.id}/brand-voice/references/tone.md`,
		});

		expect(skillMd.contents).toEqual([
			expect.objectContaining({
				mimeType: 'text/markdown',
				text: expect.stringContaining('Read references/tone.md first.'),
			}),
		]);
		expect(reference.contents).toEqual([expect.objectContaining({ text: '# Tone' })]);
		expect(emit).toHaveBeenCalledWith('mcp-server-skill-read', {
			serverId,
			userId: member.id,
			clientName: 'Claude Code',
			skillId: brand.id,
		});
		expect(emit.mock.calls.filter(([event]) => event === 'mcp-server-skill-read')).toHaveLength(1);
		await expect(
			client.readResource({ uri: `skill://${other.id}/other/SKILL.md` }),
		).rejects.toThrow();
		await client.close();
	});

	it('reads the skills through tools for a 2025 client', async () => {
		const brand = await createSkill({
			projectId: project.id,
			content: {
				name: 'Brand voice',
				description: 'Write in our voice',
				instructions: 'Read references/tone.md first.',
				files: [{ path: 'references/tone.md', content: '# Tone' }],
			},
		});
		const other = await createSkill({ projectId: project.id, content: { name: 'Other' } });
		await addSkillRow(brand.id, 0);
		const client = await connect(member);

		const listed = await client.callTool({ name: 'list_skills', arguments: {} });
		const skillMd = await client.callTool({
			name: 'read_skill',
			arguments: { uri: `skill://${brand.id}/brand-voice/SKILL.md` },
		});
		const reference = await client.callTool({
			name: 'read_skill',
			arguments: { uri: `skill://${brand.id}/brand-voice/references/tone.md` },
		});
		const refused = await client.callTool({
			name: 'read_skill',
			arguments: { uri: `skill://${other.id}/other/SKILL.md` },
		});

		expect(listed.structuredContent).toEqual({
			skills: [
				{
					name: 'brand-voice',
					description: 'Write in our voice',
					uri: `skill://${brand.id}/brand-voice/SKILL.md`,
					files: [`skill://${brand.id}/brand-voice/references/tone.md`],
				},
			],
		});
		expect(skillMd.content).toEqual([
			{ type: 'text', text: expect.stringContaining('Read references/tone.md first.') },
		]);
		expect(reference.content).toEqual([{ type: 'text', text: '# Tone' }]);
		expect(refused.isError).toBe(true);
		await client.close();
	});

	it('tracks one read_skill of a SKILL.md, refuses a call without a uri, and names a binary file', async () => {
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const brand = await createSkill({
			projectId: project.id,
			content: {
				name: 'Brand voice',
				files: [
					{ path: 'references/tone.md', content: '# Tone' },
					{ path: 'assets/logo.png', content: 'iVBORw0KGgo=', isBinary: true },
				],
			},
		});
		await addSkillRow(brand.id, 0);
		const client = await connect(member);
		const base = `skill://${brand.id}/brand-voice`;

		await client.callTool({ name: 'read_skill', arguments: { uri: `${base}/SKILL.md` } });
		await client.callTool({ name: 'read_skill', arguments: { uri: `${base}/references/tone.md` } });
		const noUri = await client.callTool({ name: 'read_skill', arguments: {} });
		const binary = await client.callTool({
			name: 'read_skill',
			arguments: { uri: `${base}/assets/logo.png` },
		});

		const reads = emit.mock.calls.filter(([event]) => event === 'mcp-server-skill-read');
		expect(reads).toEqual([
			[
				'mcp-server-skill-read',
				{ serverId, userId: member.id, clientName: 'Claude Code', skillId: brand.id },
			],
		]);
		expect(noUri.isError).toBe(true);
		expect(noUri.content).toEqual([
			{ type: 'text', text: expect.stringContaining('Send the "uri" of a skill file') },
		]);
		expect(binary.isError).toBeFalsy();
		expect(binary.content).toEqual([
			{
				type: 'text',
				text: expect.stringContaining(`The file ${base}/assets/logo.png is binary`),
			},
		]);
		await client.close();
	});

	it('has no skill tools on a server without a working skill', async () => {
		const client = await connect(member);

		expect((await client.listTools()).tools).toEqual([]);
		await expect(client.callTool({ name: 'list_skills', arguments: {} })).rejects.toMatchObject({
			code: -32602,
		});
		await client.close();
	});

	it('gives the skill tools to a 2026 client only when it does not support the skills extension', async () => {
		const brand = await createSkill({ projectId: project.id, content: { name: 'Brand voice' } });
		await addSkillRow(brand.id, 0);

		const withExtension = { extensions: { [SKILLS_EXTENSION_ID]: {} } };
		const listedWith = await modernRequest(member, 'tools/list', {}, withExtension);
		const listedWithout = await modernRequest(member, 'tools/list', {}, {});
		const calledWith = await modernRequest(
			member,
			'tools/call',
			{ name: 'list_skills', arguments: {} },
			withExtension,
		);

		expect(listedWith.result?.tools).toEqual([]);
		expect(listedWithout.result?.tools?.map((tool) => tool.name)).toEqual([
			'list_skills',
			'read_skill',
		]);
		expect(calledWith.error?.code).toBe(-32602);
	});

	it('checks the access of each skill request, as for tools', async () => {
		const brand = await createSkill({ projectId: project.id, content: { name: 'Brand voice' } });
		await addSkillRow(brand.id, 0);

		await expect(connect(outsider)).rejects.toThrow();

		const client = await connect(member);
		await expect(listSkills(client)).resolves.toBeDefined();
		await createMcpServerBlock({
			serverId,
			userId: member.id,
			blockedById: null,
			blockedAt: new Date(),
		});
		await expect(listSkills(client)).rejects.toThrow();
		await client.close();
	});
});
