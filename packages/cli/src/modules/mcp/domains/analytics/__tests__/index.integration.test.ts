import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { createCompactedInsightsEvent } from '@n8n/backend-module-insights/testing';
import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { DateTime } from 'luxon';

import { analyticsActions } from '../index';
import { Catalog } from '../../../catalog';
import type { Call } from '../../../operation';

import { packagedModules } from '@/modules/modules.manifest';
import { createExecution } from '@test-integration/db/executions';
import { createMember } from '@test-integration/db/users';

describe('execution analytics', () => {
	beforeAll(async () => {
		await testModules.loadModules(['insights'], packagedModules);
		await testDb.init();
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	beforeEach(() => {
		vi.spyOn(Container.get(ModuleRegistry), 'isActive').mockReturnValue(true);
		const license = Container.get(LicenseState);
		vi.spyOn(license, 'isSharingLicensed').mockReturnValue(true);
		vi.spyOn(license, 'isInsightsDashboardLicensed').mockReturnValue(true);
		vi.spyOn(license, 'isInsightsHourlyDataLicensed').mockReturnValue(true);
		vi.spyOn(license, 'getInsightsMaxHistory').mockReturnValue(-1);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	async function setupOverview() {
		vi.setSystemTime(new Date('2026-01-10T12:00:00Z'));
		const user = await createMember();
		const call: Call = {
			user,
			scopes: ['insights:read'],
			ctx: {},
			signal: new AbortController().signal,
		};
		const catalog = new Catalog(analyticsActions());
		const overview = async (input = {}) =>
			await catalog.execute(call, 'read_operation', { name: 'get_instance_overview', input });
		return { user, overview };
	}

	it('ranks visible production failures and compares aggregate totals without saved runs', async () => {
		const { user, overview } = await setupOverview();
		const project = await createTeamProject();
		await linkUserToProject(user, project, 'project:viewer');
		const first = await createWorkflow({ name: 'Import' }, project);
		const second = await createWorkflow({ name: 'Sync' }, project);
		const healthy = await createWorkflow({}, user);
		const hidden = await createWorkflow({}, await createMember());
		const event = { periodUnit: 'day', periodStart: DateTime.utc(2026, 1, 9) } as const;
		for (const [workflow, value] of [
			[first, 4],
			[second, 2],
			[hidden, 100],
		] as const) {
			await createCompactedInsightsEvent(workflow, { ...event, type: 'failure', value });
		}
		await createCompactedInsightsEvent(healthy, { ...event, type: 'success', value: 12000 });
		await createCompactedInsightsEvent(first, {
			...event,
			type: 'failure',
			value: 1,
			periodStart: DateTime.utc(2026, 1, 3),
		});
		await expect(overview()).resolves.toMatchObject({
			from: '2026-01-04T00:00:00.000Z',
			to: '2026-01-10T12:00:00.000Z',
			summary: { total: { value: 12006, deviation: 12005 }, failed: { value: 6, deviation: 5 } },
			series: [{ date: '2026-01-09T00:00:00.000Z', values: { total: 12006, failed: 6 } }],
			topFailingWorkflows: [
				{ workflowId: first.id, workflowName: 'Import', failed: 4 },
				{ workflowId: second.id, workflowName: 'Sync', failed: 2 },
			],
		});
		await expect(overview({ projectId: project.id, limit: 1 })).resolves.toMatchObject({
			summary: { total: { value: 6 } },
			series: [{ values: { total: 6 } }],
			topFailingWorkflows: [{ workflowId: first.id }],
		});
		await expect(overview({ projectId: 'unknown' })).rejects.toThrow('access');
	});

	it('checks hourly and history limits and hides deviations outside the licensed period', async () => {
		const { user, overview } = await setupOverview();
		const license = Container.get(LicenseState);
		vi.spyOn(license, 'isInsightsHourlyDataLicensed').mockReturnValue(false);
		vi.spyOn(license, 'getInsightsMaxHistory').mockReturnValue(7);
		await expect(overview({ window: 'today' })).rejects.toThrow('Hourly data');
		await expect(overview({ window: '30d' })).rejects.toThrow('maximum history');

		const workflow = await createWorkflow({}, user);
		await createCompactedInsightsEvent(workflow, {
			type: 'failure',
			value: 2,
			periodUnit: 'day',
			periodStart: DateTime.utc(2026, 1, 1),
		});
		await expect(overview()).resolves.toMatchObject({
			summary: { total: { value: 0, deviation: null }, failed: { value: 0, deviation: null } },
			series: [],
			topFailingWorkflows: [],
		});
	});

	it('restricts both periods, ranking and examples to visible retained runs in the selected interval', async () => {
		const user = await createMember();
		const visible = await createWorkflow({}, user);
		const hidden = await createWorkflow({}, await createMember());
		const call: Call = {
			user,
			scopes: ['execution:list'],
			ctx: {},
			signal: new AbortController().signal,
		};
		const catalog = new Catalog(analyticsActions());
		const input = {
			from: '2026-01-01T01:00:00+01:00',
			to: '2026-01-01T02:00:00Z',
			bucket: 'hour',
			comparePrevious: true,
			mode: 'webhook',
			metric: 'failures',
			breakdown: 'status',
			examples: 'errors',
		};
		const startedAt = new Date(input.from);
		const run = {
			startedAt,
			stoppedAt: new Date('2026-01-01T00:00:01Z'),
			mode: 'webhook',
			status: 'error',
		} as const;
		const failure = await createExecution({ ...run, data: 'private data' }, visible);
		await createExecution(
			{ ...run, startedAt: new Date('2025-12-31T22:00:00Z'), status: 'success' },
			visible,
		);
		await createExecution({ ...run, startedAt: new Date(input.to) }, visible);
		await createExecution({ ...run, deletedAt: startedAt }, visible);
		await createExecution({ ...run, mode: 'manual' }, visible);
		await createExecution(run, hidden);
		const query = async (filter = {}) =>
			await catalog.execute(call, 'query_execution_trends', { ...input, ...filter });
		const result = await query();
		expect(result).toMatchObject({
			current: {
				totals: { executions: 1, failures: 1, p50LatencyMs: 1000 },
				examples: [{ workflowId: visible.id, executionId: failure.id }],
				series: [
					{ from: '2026-01-01T00:00:00.000Z', failures: 1 },
					{ executions: 0, failureRate: null, p95LatencyMs: null },
				],
			},
			previous: { totals: { executions: 1, failures: 0 }, examples: [] },
			delta: { executions: 0, failures: 1 },
			topWorkflows: [{ workflowId: visible.id, delta: 1 }],
		});
		expect(JSON.stringify(result)).not.toContain('private data');
		await expect(query({ workflowId: hidden.id })).resolves.toMatchObject({
			current: { totals: { executions: 0 }, examples: [] },
			previous: { totals: { executions: 0 } },
			topWorkflows: [],
		});
		await expect(query({ status: 'success' })).resolves.toMatchObject({
			current: { totals: { executions: 0 } },
			previous: { totals: { executions: 1 } },
		});
	});
});
