import { createCompactedInsightsEvent } from '@n8n/backend-module-insights/testing';
import { createTeamProject, createWorkflow, mockInstance, testDb } from '@n8n/backend-test-utils';
import type { Person, Project } from '@n8n/db';
import { GLOBAL_MEMBER_ROLE, GLOBAL_OWNER_ROLE, WorkflowRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { DateTime } from 'luxon';

import { AssistantUsageEvent } from '@/modules/instance-ai/assistant-usage/database/assistant-usage-event.entity';
import { Telemetry } from '@/telemetry';

import { createCustomRoleWithScopeSlugs } from '../shared/db/roles';
import { createUser } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils';

mockInstance(Telemetry);

const testServer = utils.setupTestServer({
	endpointGroups: ['insights', 'license', 'auth'],
	enabledFeatures: ['feat:insights:viewSummary', 'feat:insights:viewDashboard'],
	quotas: { 'quota:insights:maxHistoryDays': 365 },
	modules: ['insights', 'agents', 'instance-ai'],
});

const timeZone = 'America/New_York';
const today = DateTime.now().setZone(timeZone).startOf('day');
const range = {
	startDate: today.minus({ days: 6 }).toUTC().toISO(),
	endDate: today.endOf('day').toUTC().toISO(),
	timeZone,
};

let owner: Person;
let project: Project;
let ownerAgent: SuperAgentTest;
let memberAgent: SuperAgentTest;
let insightsOnlyAgent: SuperAgentTest;

beforeAll(async () => {
	owner = await createUser({ role: GLOBAL_OWNER_ROLE, firstName: 'Olga', lastName: 'Owner' });
	const insightsOnlyRole = await createCustomRoleWithScopeSlugs(['insights:list'], {
		roleType: 'global',
	});
	ownerAgent = testServer.authAgentFor(owner);
	memberAgent = testServer.authAgentFor(await createUser({ role: GLOBAL_MEMBER_ROLE }));
	insightsOnlyAgent = testServer.authAgentFor(await createUser({ role: insightsOnlyRole }));
	project = await createTeamProject('Support');
});

describe('GET /insights/sources', () => {
	it('lists only the sources that the user can read', async () => {
		const forOwner = await ownerAgent.get('/insights/sources').expect(200);
		const forInsightsOnly = await insightsOnlyAgent.get('/insights/sources').expect(200);

		const ids = (response: { body: { data: { id: string }[] } }) =>
			response.body.data.map(({ id }) => id).sort();
		expect(ids(forOwner)).toEqual(['assistant', 'workflows']);
		expect(forOwner.body.data).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: 'assistant', maxRangeDays: 366 }),
				expect.objectContaining({
					id: 'workflows',
					withoutDashboardLicense: { totals: true, seriesMetrics: ['timeSaved'] },
				}),
			]),
		);
		expect(ids(forInsightsOnly)).toEqual(['workflows']);
		await memberAgent.get('/insights/sources').expect(403);
	});

	it.each(['/insights/sources/assistant', '/insights/sources/assistant/breakdowns/user'])(
		'refuses %s without the Assistant scope or without the dashboard license',
		async (path) => {
			await insightsOnlyAgent.get(path).query(range).expect(403);
			await memberAgent.get(path).query(range).expect(403);

			testServer.license.disable('feat:insights:viewDashboard');
			await ownerAgent.get(path).query(range).expect(403);
		},
	);
});

describe('workflows source', () => {
	it('returns the same numbers as the workflow endpoints of Insights', async () => {
		const workflow = await createWorkflow({ name: 'Invoices' }, project);
		const event = {
			periodUnit: 'day' as const,
			periodStart: today.minus({ days: 2 }).plus({ hours: 5 }),
		};
		await createCompactedInsightsEvent(workflow, { type: 'success', value: 8, ...event });
		await createCompactedInsightsEvent(workflow, { type: 'failure', value: 2, ...event });
		await createCompactedInsightsEvent(workflow, { type: 'runtime_ms', value: 500, ...event });

		const [report, breakdown, summary, byTime] = await Promise.all([
			ownerAgent.get('/insights/sources/workflows').query(range).expect(200),
			ownerAgent.get('/insights/sources/workflows/breakdowns/workflow').query(range).expect(200),
			ownerAgent.get('/insights/summary').query(range).expect(200),
			ownerAgent.get('/insights/by-time').query(range).expect(200),
		]);

		expect(report.body.data.totals).toMatchObject({
			total: { value: 10 },
			succeeded: { value: 8 },
			failed: { value: 2 },
			failureRate: { value: 0.2 },
			averageRunTime: { value: 50 },
		});
		for (const id of ['total', 'failed', 'failureRate', 'averageRunTime', 'timeSaved']) {
			expect(report.body.data.totals[id]).toEqual({
				value: summary.body.data[id].value,
				deviation: summary.body.data[id].deviation,
			});
		}
		expect(report.body.data.series).toHaveLength(1);
		expect(report.body.data.series).toEqual(byTime.body.data);
		expect(breakdown.body.data).toEqual({
			count: 1,
			data: [
				{
					id: workflow.id,
					attributes: {
						workflowName: 'Invoices',
						hasReadAccess: true,
						projectId: project.id,
						projectName: 'Support',
					},
					values: {
						total: 10,
						succeeded: 8,
						failed: 2,
						failureRate: 0.2,
						averageRunTime: 50,
						timeSaved: 0,
					},
				},
			],
		});
	});

	it('keeps the summary and the time saved without the dashboard license, and nothing else', async () => {
		testServer.license.disable('feat:insights:viewDashboard');
		const unlicensedProject = await createTeamProject('Unlicensed');
		const workflow = await createWorkflow({ name: 'Unlicensed' }, unlicensedProject);
		const event = { periodUnit: 'day' as const, periodStart: today.minus({ days: 1 }) };
		await createCompactedInsightsEvent(workflow, { type: 'success', value: 3, ...event });
		await createCompactedInsightsEvent(workflow, { type: 'time_saved_min', value: 45, ...event });

		const path = '/insights/sources/workflows';
		const query = { ...range, projectId: unlicensedProject.id };
		const timeSaved = { ...query, part: 'series', metrics: 'timeSaved' };
		const [totals, series, summary, byTime] = await Promise.all([
			ownerAgent
				.get(path)
				.query({ ...query, part: 'totals' })
				.expect(200),
			ownerAgent.get(path).query(timeSaved).expect(200),
			ownerAgent.get('/insights/summary').query(query).expect(200),
			ownerAgent.get('/insights/by-time/time-saved').query(query).expect(200),
		]);

		expect(totals.body.data.series).toEqual([]);
		expect(totals.body.data.totals.total.value).toBe(3);
		expect(summary.body.data.total.value).toBe(3);
		expect(series.body.data.totals).toEqual({});
		expect(series.body.data.series).toMatchObject([{ values: { timeSaved: 45 } }]);
		expect(series.body.data.series).toEqual(byTime.body.data);

		await ownerAgent.get(path).query(range).expect(403);
		await ownerAgent
			.get(path)
			.query({ ...range, part: 'series' })
			.expect(403);
		await ownerAgent
			.get(path)
			.query({ ...timeSaved, metrics: 'timeSaved,total' })
			.expect(403);
		await ownerAgent.get(`${path}/breakdowns/workflow`).query(range).expect(403);
		await memberAgent.get(path).query({ part: 'totals' }).expect(403);
	});

	it('reads the same 7 days as the summary endpoint when the query has no range', async () => {
		const workflow = await createWorkflow({ name: 'Weekly' }, project);
		const now = DateTime.utc();
		for (const days of [0, 3, 7, 8, 20]) {
			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 1 + days,
				periodUnit: 'day',
				periodStart: now.startOf('day').minus({ days }),
			});
		}

		const [report, summary] = await Promise.all([
			ownerAgent.get('/insights/sources/workflows').query({ part: 'totals' }).expect(200),
			ownerAgent.get('/insights/summary').expect(200),
		]);

		expect(report.body.data.totals.total).toEqual({
			value: summary.body.data.total.value,
			deviation: summary.body.data.total.deviation,
		});
		expect(report.body.data.totals.total.deviation).not.toBeNull();
	});

	it('gives a deleted workflow no ID and no link', async () => {
		const workflow = await createWorkflow({ name: 'Deleted' }, project);
		await createCompactedInsightsEvent(workflow, {
			type: 'success',
			value: 1000,
			periodUnit: 'day',
			periodStart: today.minus({ days: 1 }),
		});
		await Container.get(WorkflowRepository).delete({ id: workflow.id });

		const { body } = await ownerAgent
			.get('/insights/sources/workflows/breakdowns/workflow')
			.query({ ...range, sortBy: 'total:desc', take: 1 })
			.expect(200);

		expect(body.data.data[0]).toMatchObject({
			id: null,
			attributes: { workflowName: 'Deleted', hasReadAccess: false },
		});
	});
});

describe('assistant source', () => {
	beforeAll(async () => {
		const day = (daysAgo: number) => today.minus({ days: daysAgo }).plus({ hours: 1 }).toJSDate();
		const base = { userId: owner.id, projectId: project.id, threadId: 'thread-1' };
		await Container.get(DataSource)
			.getRepository(AssistantUsageEvent)
			.insert([
				// One conversation on two days.
				{ ...base, type: 'message-sent', createdAt: day(2) },
				{ ...base, type: 'message-sent', createdAt: day(1) },
				{ ...base, type: 'tokens-used', inputTokens: 100, outputTokens: 20, createdAt: day(2) },
				{ ...base, type: 'tokens-used', inputTokens: 50, outputTokens: 5, createdAt: day(1) },
			]);
	});

	it('returns the totals and each day of the range in the time zone', async () => {
		const response = await ownerAgent.get('/insights/sources/assistant').query(range).expect(200);
		const { granularity, totals, series } = response.body.data;

		expect(granularity).toBe('day');
		expect(series.map(({ date }: { date: string }) => date)).toEqual(
			[6, 5, 4, 3, 2, 1, 0].map((days) => today.minus({ days }).toUTC().toISO()),
		);
		expect(series.map(({ values }: { values: { messages: number } }) => values.messages)).toEqual([
			0, 0, 0, 0, 1, 1, 0,
		]);
		expect(totals).toMatchObject({
			// Not the sum of the days, which is 2.
			conversations: { value: 1, deviation: null },
			messages: { value: 2, deviation: null },
			activeUsers: { value: 1, deviation: null },
			inputTokens: { value: 150, deviation: null },
			outputTokens: { value: 25, deviation: null },
		});
	});

	it('returns the users and the projects, and refuses a sort of the other breakdown', async () => {
		const path = '/insights/sources/assistant/breakdowns';
		const values = {
			conversations: 1,
			messages: 2,
			workflowsCreated: 0,
			agentsCreated: 0,
			dataTablesCreated: 0,
			inputTokens: 150,
			outputTokens: 25,
		};

		const users = await ownerAgent
			.get(`${path}/user`)
			.query({ ...range, sortBy: 'lastUsedAt:desc' })
			.expect(200);
		expect(users.body.data).toEqual({
			count: 1,
			data: [
				{
					id: owner.id,
					attributes: {
						firstName: 'Olga',
						lastName: 'Owner',
						email: owner.email,
						lastUsedAt: today.minus({ days: 1 }).plus({ hours: 1 }).toUTC().toISO(),
					},
					values,
				},
			],
		});

		const projects = await ownerAgent.get(`${path}/project`).query(range).expect(200);
		expect(projects.body.data).toEqual({
			count: 1,
			data: [{ id: project.id, attributes: { name: 'Support', type: 'team' }, values }],
		});

		await ownerAgent
			.get(`${path}/project`)
			.query({ ...range, sortBy: 'lastUsedAt:desc' })
			.expect(400);
		await ownerAgent
			.get(`${path}/project`)
			.query({ ...range, projectId: project.id })
			.expect(400);
	});
});

afterAll(async () => {
	await testDb.truncate(['InsightsByPeriod', 'InsightsMetadata']);
});
