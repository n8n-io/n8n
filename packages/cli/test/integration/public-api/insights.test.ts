import { insightsSummarySchema } from '@n8n/api-types';
import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	testDb,
} from '@n8n/backend-test-utils';
import { type Person, type Project, type User } from '@n8n/db';
import { DateTime } from 'luxon';

import { AUTH_COOKIE_NAME } from '@/constants';
import { createCompactedInsightsEvent } from '@n8n/backend-module-insights/testing';

import { createCustomRoleWithScopeSlugs } from '../shared/db/roles';
import { addApiKey, createOwnerWithApiKey, createUser } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils';
import { publicApiEndpoints } from '@test-integration/endpoint-groups/public-api';

const testServer = utils.setupTestServer({
	endpointGroups: [publicApiEndpoints],
	enabledFeatures: ['feat:advancedPermissions', 'feat:insights:viewSummary'],
	quotas: { 'quota:insights:maxHistoryDays': 365 },
	modules: ['insights'],
});

let scopedOwner: User;
let unscopedOwner: User;
let authScopedAgent: SuperAgentTest;
let authUnscopedAgent: SuperAgentTest;

async function createSummaryMetrics(
	workflow: Awaited<ReturnType<typeof createWorkflow>>,
	values: {
		success?: number;
		failure?: number;
		runtimeMs?: number;
		timeSavedMin?: number;
		billable?: number;
	},
) {
	const periodStart = DateTime.utc().minus({ days: 1 });
	const periodUnit = 'day' as const;

	if (values.success !== undefined) {
		await createCompactedInsightsEvent(workflow, {
			type: 'success',
			value: values.success,
			periodStart,
			periodUnit,
		});
	}

	if (values.failure !== undefined) {
		await createCompactedInsightsEvent(workflow, {
			type: 'failure',
			value: values.failure,
			periodStart,
			periodUnit,
		});
	}

	if (values.runtimeMs !== undefined) {
		await createCompactedInsightsEvent(workflow, {
			type: 'runtime_ms',
			value: values.runtimeMs,
			periodStart,
			periodUnit,
		});
	}

	if (values.timeSavedMin !== undefined) {
		await createCompactedInsightsEvent(workflow, {
			type: 'time_saved_min',
			value: values.timeSavedMin,
			periodStart,
			periodUnit,
		});
	}

	if (values.billable !== undefined) {
		await createCompactedInsightsEvent(workflow, {
			type: 'billable',
			value: values.billable,
			periodStart,
			periodUnit,
		});
	}
}

beforeAll(async () => {
	scopedOwner = await createOwnerWithApiKey({ scopes: ['insights:read'] });
	unscopedOwner = await createOwnerWithApiKey({ scopes: ['workflow:list'] });
});

beforeEach(async () => {
	await testDb.truncate(['InsightsByPeriod', 'InsightsMetadata', 'InsightsRaw']);
	authScopedAgent = testServer.publicApiAgentFor(scopedOwner);
	authUnscopedAgent = testServer.publicApiAgentFor(unscopedOwner);
});

describe('GET /insights/summary', () => {
	test('returns 401 without API key', async () => {
		const response = await testServer
			.publicApiAgentWithoutApiKey()
			.get('/insights/summary')
			.expect(401);

		expect(response.body).toEqual({ message: 'Unauthorized' });
	});

	test('returns data via session cookie, without an API key', async () => {
		const project = await createTeamProject();
		const workflow = await createWorkflow({}, project);

		await createSummaryMetrics(workflow, {
			success: 3,
			failure: 1,
			runtimeMs: 400,
			timeSavedMin: 20,
			billable: 3,
		});

		const response = await testServer
			.publicApiAgentWithCookie(scopedOwner)
			.get('/insights/summary')
			.query({
				startDate: DateTime.utc().minus({ days: 2 }).toISO(),
				endDate: DateTime.utc().plus({ days: 1 }).toISO(),
			})
			.expect(200);

		expect(response.body.total.value).toBe(4);
		expect(response.body.failed.value).toBe(1);
		expect(response.body).not.toHaveProperty('billable');
	});

	test('returns 401 with an invalid session cookie', async () => {
		const agent = testServer.publicApiAgentWithoutApiKey();
		agent.jar.setCookie(`${AUTH_COOKIE_NAME}=invalid`);

		const response = await agent.get('/insights/summary').expect(401);

		expect(response.body).toEqual({ message: 'Unauthorized' });
	});

	test('returns 403 without insights:read scope', async () => {
		const response = await authUnscopedAgent.get('/insights/summary').expect(403);

		expect(response.body).toEqual({ message: 'Forbidden' });
	});

	test('returns 400 for a malformed startDate', async () => {
		const response = await authScopedAgent
			.get('/insights/summary')
			.query({ startDate: 'not-a-date' })
			.expect(400);

		expect(response.body.message).toContain('request/query/startDate');
	});

	test('returns 400 for a date-time without a timezone', async () => {
		await authScopedAgent
			.get('/insights/summary')
			.query({ startDate: '2024-01-01T00:00:00' })
			.expect(400);
	});

	test('returns 400 for a date-time with an out-of-range offset', async () => {
		const response = await authScopedAgent
			.get('/insights/summary')
			.query({ startDate: '2024-01-01T00:00:00+99:99' })
			.expect(400);

		expect(response.body.message).toContain('request/query/startDate');
	});

	test('returns 403 when startDate is older than the licensed history', async () => {
		const response = await authScopedAgent
			.get('/insights/summary')
			.query({ startDate: DateTime.utc().minus({ days: 366 }).toISO() })
			.expect(403);

		expect(response.body).toEqual({
			message: 'The selected date range exceeds the maximum history allowed by your license',
		});
	});

	test('returns 400 when endDate is before startDate', async () => {
		const response = await authScopedAgent
			.get('/insights/summary')
			.query({
				startDate: DateTime.utc().minus({ days: 1 }).toISO(),
				endDate: DateTime.utc().minus({ days: 2 }).toISO(),
			})
			.expect(400);

		expect(response.body).toEqual({
			message: 'endDate must be the same as or after startDate',
		});
	});

	test('returns data matching InsightsSummary schema', async () => {
		const project = await createTeamProject();
		const workflow = await createWorkflow({}, project);

		await createSummaryMetrics(workflow, {
			success: 3,
			failure: 1,
			runtimeMs: 400,
			timeSavedMin: 20,
			billable: 3,
		});

		const response = await authScopedAgent
			.get('/insights/summary')
			.query({
				startDate: DateTime.utc().minus({ days: 2 }).toISO(),
				endDate: DateTime.utc().plus({ days: 1 }).toISO(),
			})
			.expect(200);

		const parsed = insightsSummarySchema.safeParse(response.body);
		expect(parsed.success).toBe(true);
		expect(response.body).toStrictEqual({
			total: { value: 4, deviation: null, unit: 'count' },
			failed: { value: 1, deviation: null, unit: 'count' },
			failureRate: { value: 0.25, deviation: null, unit: 'ratio' },
			timeSaved: { value: 20, deviation: null, unit: 'minute' },
			averageRunTime: { value: 100, deviation: null, unit: 'millisecond' },
		});
	});

	test('respects startDate and endDate filters', async () => {
		const project = await createTeamProject();
		const workflow = await createWorkflow({}, project);

		await createCompactedInsightsEvent(workflow, {
			type: 'success',
			value: 2,
			periodUnit: 'day',
			periodStart: DateTime.utc().minus({ days: 1 }),
		});

		await createCompactedInsightsEvent(workflow, {
			type: 'success',
			value: 9,
			periodUnit: 'day',
			periodStart: DateTime.utc().minus({ days: 10 }),
		});

		const response = await authScopedAgent
			.get('/insights/summary')
			.query({
				startDate: DateTime.utc().minus({ days: 2 }).toISO(),
				endDate: DateTime.utc().plus({ days: 1 }).toISO(),
			})
			.expect(200);

		expect(response.body.total.value).toBe(2);
	});

	test('does not expose stored billable rows on the summary', async () => {
		const project = await createTeamProject();
		const workflow = await createWorkflow({}, project);

		await createSummaryMetrics(workflow, {
			success: 10,
			failure: 2,
			billable: 9,
		});

		const response = await authScopedAgent
			.get('/insights/summary')
			.query({
				startDate: DateTime.utc().minus({ days: 2 }).toISO(),
				endDate: DateTime.utc().plus({ days: 1 }).toISO(),
			})
			.expect(200);

		expect(response.body.total.value).toBe(12);
		expect(response.body).not.toHaveProperty('billable');
	});

	test('does not count billable rows toward total', async () => {
		const project = await createTeamProject();
		const workflow = await createWorkflow({}, project);

		await createSummaryMetrics(workflow, { billable: 7 });

		const response = await authScopedAgent
			.get('/insights/summary')
			.query({
				startDate: DateTime.utc().minus({ days: 2 }).toISO(),
				endDate: DateTime.utc().plus({ days: 1 }).toISO(),
			})
			.expect(200);

		expect(response.body.total.value).toBe(0);
		expect(response.body).not.toHaveProperty('billable');
	});

	test('respects projectId filter', async () => {
		const [firstProject, secondProject] = await Promise.all([
			createTeamProject(),
			createTeamProject(),
		]);
		const [firstWorkflow, secondWorkflow] = await Promise.all([
			createWorkflow({}, firstProject),
			createWorkflow({}, secondProject),
		]);

		await createSummaryMetrics(firstWorkflow, {
			success: 3,
			failure: 1,
			runtimeMs: 400,
			timeSavedMin: 20,
			billable: 3,
		});
		await createSummaryMetrics(secondWorkflow, {
			success: 5,
			failure: 0,
			runtimeMs: 500,
			timeSavedMin: 25,
			billable: 5,
		});

		const response = await authScopedAgent
			.get('/insights/summary')
			.query({
				projectId: firstProject.id,
				startDate: DateTime.utc().minus({ days: 2 }).toISO(),
				endDate: DateTime.utc().plus({ days: 1 }).toISO(),
			})
			.expect(200);

		expect(response.body.total.value).toBe(4);
		expect(response.body.failed.value).toBe(1);
		expect(response.body).not.toHaveProperty('billable');
	});

	describe('project access', () => {
		let viewer: Person;
		let viewerAgent: SuperAgentTest;
		let accessibleProject: Project;
		let inaccessibleProject: Project;
		let accessibleWorkflow: Awaited<ReturnType<typeof createWorkflow>>;
		let inaccessibleWorkflow: Awaited<ReturnType<typeof createWorkflow>>;

		beforeAll(async () => {
			// A global role granting only the insights view scopes, and no workflow access
			const insightsRole = await createCustomRoleWithScopeSlugs(
				['insights:list', 'insights:read'],
				{
					roleType: 'global',
				},
			);
			viewer = await createUser({ role: insightsRole });
			viewer.apiKeys = [await addApiKey(viewer, { scopes: ['insights:read'] })];

			accessibleProject = await createTeamProject();
			inaccessibleProject = await createTeamProject();
			await linkUserToProject(viewer, accessibleProject, 'project:viewer');
			accessibleWorkflow = await createWorkflow({}, accessibleProject);
			inaccessibleWorkflow = await createWorkflow({}, inaccessibleProject);
		});

		beforeEach(() => {
			viewerAgent = testServer.publicApiAgentFor(viewer);
		});

		test('returns 403 for a project the API key holder cannot read', async () => {
			await viewerAgent
				.get('/insights/summary')
				.query({ projectId: inaccessibleProject.id })
				.expect(403);
		});

		test('returns the summary for a project the API key holder can read', async () => {
			await viewerAgent
				.get('/insights/summary')
				.query({ projectId: accessibleProject.id })
				.expect(200);
		});

		test('aggregates only accessible projects when no project is requested', async () => {
			const accessibleSuccessfulExecutions = 3;
			const inaccessibleSuccessfulExecutions = 5;

			await createSummaryMetrics(accessibleWorkflow, { success: accessibleSuccessfulExecutions });
			await createSummaryMetrics(inaccessibleWorkflow, {
				success: inaccessibleSuccessfulExecutions,
			});

			const response = await viewerAgent
				.get('/insights/summary')
				.query({
					startDate: DateTime.utc().minus({ days: 2 }).toISO(),
					endDate: DateTime.utc().plus({ days: 1 }).toISO(),
				})
				.expect(200);

			expect(response.body.total.value).toBe(accessibleSuccessfulExecutions);
		});
	});
});
