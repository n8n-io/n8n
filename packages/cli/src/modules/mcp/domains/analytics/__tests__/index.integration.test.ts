import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { createWorkflow, testDb } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';

import { analyticsActions } from '../index';
import { Catalog } from '../../../catalog';
import type { Call } from '../../../operation';

import { createExecution } from '@test-integration/db/executions';
import { createMember } from '@test-integration/db/users';

describe('query_execution_trends', () => {
	beforeAll(async () => {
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
