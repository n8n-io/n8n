import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CUSTOM_MCP_SERVERS_FLAG, CUSTOM_MCP_SERVERS_FLAG_VARIANT } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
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
import type { AddressInfo } from 'node:net';
import { v7 as uuidv7 } from 'uuid';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod';

import { TrustedSourceDiscoveryService } from '@/modules/inbound-auth-core/trusted-source-discovery.service';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';
import { OAuthTokenService } from '@/modules/oauth-server/oauth-token.service';
import { createSkill, deleteAllSkills, deleteSkill } from '@/modules/skills/testing';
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
		// The skills of a server are not tools.
		expect((await client.listTools()).tools).toEqual([]);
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
