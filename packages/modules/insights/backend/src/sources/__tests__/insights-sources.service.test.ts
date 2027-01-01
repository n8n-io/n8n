import type { LicenseState, Logger } from '@n8n/backend-common';
import { InsightsSourceRegistry, type InsightsSource } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { BadRequestError, ForbiddenError, NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { InsightsService } from '../../insights.service';
import { InsightsSourcesService } from '../insights-sources.service';

const userWith = (...scopes: string[]) =>
	({ id: 'user-1', role: { scopes: scopes.map((slug) => ({ slug })) } }) as unknown as User;

const admin = userWith('insights:list', 'instanceAi:viewUsage');

function setup({ maxHistory = -1, hourly = false, dashboard = true } = {}) {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const licenseState = mock<LicenseState>();
	licenseState.getInsightsMaxHistory.mockReturnValue(maxHistory);
	licenseState.isInsightsHourlyDataLicensed.mockReturnValue(hourly);
	licenseState.isInsightsDashboardLicensed.mockReturnValue(dashboard);
	const insightsService = new InsightsService(mock(), licenseState, mock(), logger, mock(), mock());
	const registry = new InsightsSourceRegistry();

	const addSource = (overrides: Partial<InsightsSource> = {}) => {
		const source = {
			id: 'daily',
			readScope: 'instanceAi:viewUsage' as const,
			granularities: ['day' as const],
			metrics: [{ id: 'messages', unit: 'count' as const, additive: true, inSeries: true }],
			breakdowns: [{ dimension: 'user', metrics: ['messages'], sortOptions: ['messages:desc'] }],
			getReport: vi.fn().mockResolvedValue({ totals: {}, series: [] }),
			getBreakdown: vi.fn().mockResolvedValue({ count: 0, data: [] }),
			...overrides,
		};
		registry.register(source);
		return source;
	};

	const service = new InsightsSourcesService(registry, insightsService, licenseState);
	return { registry, addSource, service };
}

describe('InsightsSourcesService', () => {
	beforeEach(() => {
		// Local dates, because the license counts whole days in the time zone of the server.
		vi.useFakeTimers({ now: new Date(2026, 10, 30, 12) });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	const lastWeek = () => ({ startDate: new Date(2026, 10, 23), endDate: new Date() });
	const page = { skip: 0, take: 10 };

	it('hides and refuses a source when the user does not have its scope', async () => {
		const { service, addSource } = setup();
		const restricted = addSource();
		addSource({ id: 'open', readScope: 'insights:list' });
		const user = userWith('insights:list');

		expect(service.list(user).map(({ id }) => id)).toEqual(['open']);
		await expect(service.getReport(user, 'daily', lastWeek())).rejects.toThrow(ForbiddenError);
		await expect(
			service.getBreakdown(user, 'daily', 'user', { ...lastWeek(), ...page }),
		).rejects.toThrow(ForbiddenError);
		expect(restricted.getReport).not.toHaveBeenCalled();
		expect(restricted.getBreakdown).not.toHaveBeenCalled();
	});

	it('describes a source without its scope and its functions', () => {
		const { service, addSource } = setup();
		addSource({
			maxRangeDays: 30,
			withoutDashboardLicense: { totals: true, seriesMetrics: ['messages'] },
		});

		expect(service.list(admin)).toEqual([
			{
				id: 'daily',
				granularities: ['day'],
				metrics: [{ id: 'messages', unit: 'count', additive: true, inSeries: true }],
				breakdowns: [{ dimension: 'user', metrics: ['messages'], sortOptions: ['messages:desc'] }],
				maxRangeDays: 30,
				withoutDashboardLicense: { totals: true, seriesMetrics: ['messages'] },
			},
		]);
	});

	it('refuses an unknown source, an unknown breakdown and an unsupported sort', async () => {
		const { service, addSource } = setup();
		const source = addSource();
		const query = { ...lastWeek(), ...page };

		await expect(service.getReport(admin, 'other', lastWeek())).rejects.toThrow(NotFoundError);
		await expect(service.getBreakdown(admin, 'daily', 'workflow', query)).rejects.toThrow(
			NotFoundError,
		);
		await expect(
			service.getBreakdown(admin, 'daily', 'user', { ...query, sortBy: 'email:asc' }),
		).rejects.toThrow('sortBy must be one of: messages:desc');
		expect(source.getBreakdown).not.toHaveBeenCalled();
	});

	it('serves a range of some hours by day for a source with daily data only, without the hourly license', async () => {
		const { service, addSource } = setup({ hourly: false });
		const source = addSource();
		const today = { startDate: new Date(2026, 10, 30), endDate: new Date() };

		await expect(service.getReport(admin, 'daily', today)).resolves.toEqual({
			granularity: 'day',
			timeZone: 'UTC',
			totals: {},
			series: [],
		});
		expect(source.getReport).toHaveBeenCalledWith({
			user: admin,
			...today,
			projectId: undefined,
			timeZone: 'UTC',
			granularity: 'day',
		});
	});

	it('refuses a range of some hours without the hourly license when the source has hourly data', async () => {
		const { service, addSource } = setup({ hourly: false });
		addSource({ granularities: ['day', 'hour'] });
		const today = { startDate: new Date(2026, 10, 30), endDate: new Date() };

		await expect(service.getReport(admin, 'daily', today)).rejects.toThrow(ForbiddenError);
	});

	it('reads the last 7 days when the query has no range', async () => {
		const { service, addSource } = setup({ maxHistory: 7 });
		const source = addSource();

		await service.getReport(admin, 'daily', {});

		expect(source.getReport).toHaveBeenCalledWith(
			expect.objectContaining({
				startDate: new Date(2026, 10, 23, 12),
				endDate: new Date(2026, 10, 30, 12),
			}),
		);
	});

	describe('part and metrics of a report', () => {
		const metric = (id: string) => ({ id, unit: 'count' as const, additive: true, inSeries: true });
		// A source that ignores `part` and `metrics`, and always returns all of its data.
		const fullSource = {
			metrics: [metric('messages'), metric('saved')],
			getReport: vi.fn().mockResolvedValue({
				totals: { messages: { value: 5, deviation: 1 }, saved: { value: 2, deviation: null } },
				series: [{ date: '2026-11-29T00:00:00.000Z', values: { messages: 5, saved: 2 } }],
			}),
		};
		const totals = {
			messages: { value: 5, deviation: 1 },
			saved: { value: 2, deviation: null },
		};
		const savedSeries = [{ date: '2026-11-29T00:00:00.000Z', values: { saved: 2 } }];

		it('returns only what the query asks for, also when the source returns more', async () => {
			const { service, addSource } = setup();
			addSource(fullSource);

			await expect(
				service.getReport(admin, 'daily', { ...lastWeek(), part: 'totals' }),
			).resolves.toMatchObject({ totals, series: [] });
			await expect(
				service.getReport(admin, 'daily', { ...lastWeek(), metrics: ['saved'] }),
			).resolves.toEqual({
				granularity: 'day',
				timeZone: 'UTC',
				totals: { saved: { value: 2, deviation: null } },
				series: savedSeries,
			});
		});

		it('refuses a metric that the source does not have', async () => {
			const { service, addSource } = setup();
			addSource(fullSource);

			await expect(
				service.getReport(admin, 'daily', { ...lastWeek(), metrics: ['saved', 'cost'] }),
			).rejects.toThrow('metrics must be some of: messages, saved');
		});

		it('serves only the data that the source opens without the dashboard license', async () => {
			const { service, addSource } = setup({ dashboard: false });
			addSource({
				...fullSource,
				withoutDashboardLicense: { totals: true, seriesMetrics: ['saved'] },
			});
			const read = async (query: { part?: 'totals' | 'series'; metrics?: string[] }) =>
				await service.getReport(admin, 'daily', { ...lastWeek(), ...query });

			await expect(read({ part: 'totals' })).resolves.toMatchObject({ totals, series: [] });
			await expect(read({ part: 'series', metrics: ['saved'] })).resolves.toEqual({
				granularity: 'day',
				timeZone: 'UTC',
				totals: {},
				series: savedSeries,
			});
			await expect(read({})).rejects.toThrow(ForbiddenError);
			await expect(read({ part: 'series' })).rejects.toThrow(ForbiddenError);
			await expect(read({ part: 'series', metrics: ['saved', 'messages'] })).rejects.toThrow(
				ForbiddenError,
			);
		});

		it('refuses each report without the dashboard license when the source opens nothing', async () => {
			const { service, addSource } = setup({ dashboard: false });
			addSource(fullSource);

			for (const part of ['totals', 'series'] as const) {
				await expect(
					service.getReport(admin, 'daily', { ...lastWeek(), part, metrics: ['saved'] }),
				).rejects.toThrow(ForbiddenError);
			}
		});
	});

	it('accepts a range of any length when the source has no limit', async () => {
		const { service, addSource } = setup();
		const source = addSource();

		await service.getReport(admin, 'daily', {
			startDate: new Date(2024, 0, 1),
			endDate: new Date(),
		});
		expect(source.getReport).toHaveBeenCalledTimes(1);
	});

	it.each([
		['a start after the end', new Date(2026, 10, 30), new Date(2026, 10, 1)],
		['a range longer than the limit of the source', new Date(2025, 0, 1), new Date(2026, 10, 30)],
	])('refuses %s', async (_, startDate, endDate) => {
		const { service, addSource } = setup();
		const source = addSource({ maxRangeDays: 366 });

		await expect(service.getReport(admin, 'daily', { startDate, endDate })).rejects.toThrow(
			BadRequestError,
		);
		await expect(
			service.getBreakdown(admin, 'daily', 'user', { startDate, endDate, ...page }),
		).rejects.toThrow(BadRequestError);
		expect(source.getReport).not.toHaveBeenCalled();
		expect(source.getBreakdown).not.toHaveBeenCalled();
	});

	it('accepts a start on the first day of the licensed history, and refuses the day before', async () => {
		const { service, addSource } = setup({ maxHistory: 30 });
		const source = addSource();
		const endDate = new Date();

		await service.getReport(admin, 'daily', { startDate: new Date(2026, 9, 31), endDate });
		expect(source.getReport).toHaveBeenCalledTimes(1);

		const tooOld = { startDate: new Date(2026, 9, 30, 23, 59), endDate };
		await expect(service.getReport(admin, 'daily', tooOld)).rejects.toThrow(ForbiddenError);
		await expect(
			service.getBreakdown(admin, 'daily', 'user', { ...tooOld, ...page }),
		).rejects.toThrow(ForbiddenError);
		expect(source.getReport).toHaveBeenCalledTimes(1);
		expect(source.getBreakdown).not.toHaveBeenCalled();
	});

	it('refuses a second source with the same ID', () => {
		const { registry, addSource } = setup();
		const source = addSource();

		expect(() => addSource()).toThrow('already registered');
		expect(registry.get('daily')).toBe(source);
	});
});
