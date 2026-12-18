import { createTeamProject, testDb } from '@n8n/backend-test-utils';
import { InstanceAiConfig } from '@n8n/config';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { DateTime, Settings } from 'luxon';

import {
	createAdminWithApiKey,
	createMemberWithApiKey,
	createOwnerWithApiKey,
} from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

const config = Container.get(InstanceAiConfig);
config.assistantAgentEnabled = false;
config.enabled = true;
const testServer = setupTestServer({
	endpointGroups: ['publicApi'],
	modules: ['instance-ai'],
	quotas: { 'quota:insights:maxHistoryDays': 30 },
});

const summary = '/insights/assistant/summary';
const byTime = '/insights/assistant/by-time';
const byUser = '/insights/assistant/by-user';
const byProject = '/insights/assistant/by-project';
const credits = '/assistant/credits';
const insights = [summary, byTime, byUser, byProject];
const events = () => Container.get(DataSource).getRepository('AssistantUsageEvent');
const today = DateTime.utc().startOf('day');
const firstDay = today.minus({ days: 2 });
const secondDay = today.minus({ days: 1 });
const range = { startDate: firstDay.toISO(), endDate: secondDay.endOf('day').toISO() };

let owner: User;
let admin: User;
let member: User;

beforeAll(async () => {
	await testDb.truncate(['User', 'Settings']);
	owner = await createOwnerWithApiKey({ scopes: ['instanceAi:viewUsage'] });
	admin = await createAdminWithApiKey({ scopes: ['workflow:read'] });
	member = await createMemberWithApiKey({ scopes: ['instanceAi:viewUsage'] });
});

beforeEach(() => {
	testServer.license.enable('feat:insights:viewDashboard');
});

describe.each([...insights, credits])('GET %s', (endpoint) => {
	it('requires authentication', async () => {
		await testServer.publicApiAgentWithoutApiKey().get(endpoint).expect(401);
	});

	it('rejects an API key without instanceAi:viewUsage', async () => {
		await testServer.publicApiAgentFor(admin).get(endpoint).expect(403, { message: 'Forbidden' });
	});

	it('rejects a member even if the API key has instanceAi:viewUsage', async () => {
		await testServer.publicApiAgentFor(member).get(endpoint).expect(403, { message: 'Forbidden' });
	});
});

describe.each(insights)('GET %s range and license', (endpoint) => {
	it('requires the Insights dashboard license', async () => {
		testServer.license.disable('feat:insights:viewDashboard');
		await testServer.publicApiAgentFor(owner).get(endpoint).query(range).expect(403);
	});

	it('rejects a start date outside the licensed history', async () => {
		await testServer
			.publicApiAgentFor(owner)
			.get(endpoint)
			.query({ ...range, startDate: today.minus({ days: 35 }).toISO() })
			.expect(403);
	});

	it('rejects a reversed date range', async () => {
		await testServer
			.publicApiAgentFor(owner)
			.get(endpoint)
			.query({ startDate: range.endDate, endDate: range.startDate })
			.expect(400);
	});
});

it('keeps the default range within seven licensed days after the spring clock change', async () => {
	const previousZone = Settings.defaultZone;
	try {
		Settings.defaultZone = 'Europe/Berlin';
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-03-30T00:30:00+02:00'));
		testServer.license.setQuota('quota:insights:maxHistoryDays', 7);

		await testServer.publicApiAgentFor(owner).get(summary).expect(200);
	} finally {
		testServer.license.setQuota('quota:insights:maxHistoryDays', 30);
		vi.useRealTimers();
		Settings.defaultZone = previousZone;
	}
});

it('rejects credit requests when the AI proxy is not available', async () => {
	const response = await testServer.publicApiAgentFor(owner).get(credits).expect(403);
	expect(response.body.message).toContain('not metered');
});

const count = (value: number) => ({ value, unit: 'count' });
const tokens = (value: number) => ({ value, unit: 'token' });
const ownerMetrics = {
	messages: count(2),
	conversations: count(1),
	workflowsCreated: count(1),
	agentsCreated: count(1),
	dataTablesCreated: count(1),
	inputTokens: tokens(100),
	cacheReadTokens: tokens(20),
	cacheWriteTokens: tokens(5),
	uncachedInputTokens: tokens(75),
	outputTokens: tokens(12),
};
const memberMetrics = {
	messages: count(1),
	conversations: count(1),
	workflowsCreated: count(0),
	agentsCreated: count(0),
	dataTablesCreated: count(0),
	inputTokens: tokens(0),
	cacheReadTokens: tokens(0),
	cacheWriteTokens: tokens(0),
	uncachedInputTokens: tokens(0),
	outputTokens: tokens(0),
};

describe('Assistant usage', () => {
	let project: Project;
	let other: Project;
	const lastMessage = firstDay.endOf('day');

	beforeEach(async () => {
		project = await createTeamProject();
		other = await createTeamProject();
		const thread = {
			userId: owner.id,
			projectId: project.id,
			threadId: 'first',
			createdAt: firstDay.toJSDate(),
		};
		await events().insert([
			{ ...thread, type: 'message-sent' },
			{ ...thread, type: 'message-sent', createdAt: lastMessage.toJSDate() },
			...['workflow', 'agent', 'data-table'].map((resourceType) => ({
				...thread,
				type: 'resource-created',
				resourceType,
				resourceId: 'resource-1',
			})),
			{
				...thread,
				type: 'tokens-used',
				inputTokens: 100,
				cacheReadTokens: 20,
				cacheWriteTokens: 5,
				outputTokens: 12,
			},
			{
				type: 'message-sent',
				userId: member.id,
				projectId: other.id,
				threadId: 'second',
				createdAt: secondDay.toJSDate(),
			},
			{ ...thread, type: 'message-sent', createdAt: today.toJSDate() },
		]);
	});

	afterEach(async () => {
		await events().clear();
	});

	it('counts distinct users and conversations and separates cached input from other input', async () => {
		const response = await testServer
			.publicApiAgentFor(owner)
			.get(summary)
			.query(range)
			.expect(200);
		expect(response.body).toEqual({
			...ownerMetrics,
			messages: count(3),
			conversations: count(2),
			activeUsers: count(2),
		});
	});

	it('limits the summary to one project', async () => {
		const response = await testServer
			.publicApiAgentFor(owner)
			.get(summary)
			.query({ ...range, projectId: other.id })
			.expect(200);
		expect(response.body).toEqual({ ...memberMetrics, activeUsers: count(1) });
	});

	it('groups messages on opposite sides of midnight into separate UTC days by default', async () => {
		const response = await testServer.publicApiAgentFor(owner).get(byTime).query(range).expect(200);
		expect(response.body).toEqual({
			data: [
				{ date: firstDay.toISODate(), ...ownerMetrics, activeUsers: count(1) },
				{ date: secondDay.toISODate(), ...memberMetrics, activeUsers: count(1) },
			],
		});
	});

	it.each([byUser, byProject])('omits names and emails from pages of %s', async (endpoint) => {
		const agent = testServer.publicApiAgentFor(owner);
		const first = await agent
			.get(endpoint)
			.query({ ...range, limit: 1 })
			.expect(200);
		expect(first.body.data).toHaveLength(1);
		expect(first.body.nextCursor).toEqual(expect.any(String));
		const second = await agent
			.get(endpoint)
			.query({ ...range, cursor: first.body.nextCursor })
			.expect(200);
		expect(second.body.nextCursor).toBeNull();
		const rows = [...first.body.data, ...second.body.data];
		expect(rows).toHaveLength(2);
		const expected =
			endpoint === byUser
				? [
						{ userId: owner.id, lastUsedAt: lastMessage.toISO(), ...ownerMetrics },
						{ userId: member.id, lastUsedAt: secondDay.toISO(), ...memberMetrics },
					]
				: [
						{ projectId: project.id, ...ownerMetrics, activeUsers: count(1) },
						{ projectId: other.id, ...memberMetrics, activeUsers: count(1) },
					];
		for (const row of expected) {
			expect(rows).toContainEqual(row);
		}
	});
});
