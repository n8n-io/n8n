import { setN8nVersion } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import { mockLogger } from '@n8n/backend-test-utils';
import type {
	HttpRequestClient,
	HttpRequestClientOptions,
	OutboundHttp,
} from '@n8n/backend-network';
import { Time } from '@n8n/constants';
import type { AgentExecutionStatisticsRepository, LicenseMetricsRepository } from '@n8n/db';
import type { InstanceSettings } from 'n8n-core';
import type { IHttpRequestOptions } from 'n8n-workflow';
import type { Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { License } from '@/license';
import type { InsightsService } from '@n8n/backend-module-insights';
import { InsightsConfig } from '@n8n/backend-module-insights/config';

import type { InstanceMonitoringReport } from '../database/entities/instance-monitoring-report';
import type { InstanceMonitoringReportRepository } from '../database/repositories/instance-monitoring-report.repository';
import type { InstanceReportingSettingsService } from '../instance-reporting-settings.service';
import { InstanceReportingConfig } from '../instance-reporting.config';
import { type DueReportWork, InstanceReportingService } from '../instance-reporting.service';

beforeEach(() => {
	setN8nVersion('1.2.3');
});

interface ReportPayload {
	instanceId: string;
	batchId: string;
	label?: string;
	n8nVersion: string;
	dataPoints: Array<{ kind: string; name: string; value: number; date?: string }>;
	/** Set when no auth token is configured. */
	licenseCert?: string;
	/** Set when an auth token is configured and the instance has a license. */
	consumerId?: string;
}

const REPORT_DATE = '2026-03-25';
const BATCH_ID = 'batch-id-1';
/** Opaque to this module: whatever `License.loadCertStr()` returns is sent as is. */
const LICENSE_CERT = 'base64-license-cert';

const LICENSE_METRICS_MOCK = {
	enabledUsers: 1,
	totalUsers: 1,
	activeWorkflows: 2,
	totalWorkflows: 3,
	totalCredentials: 4,
	productionExecutions: 900,
	productionRootExecutions: 815,
	manualExecutions: 12,
	evaluations: 0,
};

/** Daily execution totals as insights returns them, keyed by `YYYY-MM-DD`. */
function totalsByDay(totals: Record<string, number>): Map<string, number> {
	return new Map(Object.entries(totals));
}

function makeConfig(overrides: Partial<InstanceReportingConfig> = {}): InstanceReportingConfig {
	const config = new InstanceReportingConfig();
	config.instanceReportingBaseUrl = 'https://example.com';
	config.instanceReportingLabel = 'my-instance';
	return Object.assign(config, overrides);
}

function makeReport(overrides: Partial<InstanceMonitoringReport> = {}): InstanceMonitoringReport {
	return {
		id: BATCH_ID,
		dataPoints: [],
		status: 'pending',
		deliveredAt: null,
		attempts: 0,
		lastAttemptAt: null,
		lastError: null,
		...overrides,
	} as InstanceMonitoringReport;
}

interface Harness {
	agentExecutionStatisticsRepository: Mocked<AgentExecutionStatisticsRepository>;
	service: InstanceReportingService;
	reportRepository: Mocked<InstanceMonitoringReportRepository>;
	settingsService: Mocked<InstanceReportingSettingsService>;
	insightsService: Mocked<InsightsService>;
	insightsConfig: InsightsConfig;
	license: Mocked<License>;
	http: HttpRequestClient;
	eventService: Mocked<EventService>;
	clientOptions: HttpRequestClientOptions | undefined;
}

function makeHarness(config: InstanceReportingConfig = makeConfig()): Harness {
	const reportRepository = mock<InstanceMonitoringReportRepository>();
	reportRepository.findPending.mockResolvedValue(null);
	reportRepository.claimForSend.mockImplementation(async () => new Date());
	reportRepository.readDbNow.mockImplementation(async () => new Date());
	reportRepository.markDelivered.mockResolvedValue(true);
	reportRepository.recordFailure.mockResolvedValue(true);
	reportRepository.markSkipped.mockResolvedValue(true);
	// A report already covers the day before the one under test, so the default
	// harness reports exactly one day.
	reportRepository.findLastCoveredDay.mockResolvedValue('2026-03-24');
	reportRepository.createPending.mockImplementation(async (dataPoints) =>
		makeReport({ dataPoints }),
	);

	const settingsService = mock<InstanceReportingSettingsService>();
	settingsService.getReportTime.mockResolvedValue('07:42');

	const insightsService = mock<InsightsService>();
	// The reported day held 42 executions.
	insightsService.getDailyExecutionTotals.mockResolvedValue(totalsByDay({ [REPORT_DATE]: 42 }));
	insightsService.getFirstBillableDay.mockResolvedValue(null);
	insightsService.getDailyBillableExecutions.mockResolvedValue(new Map());
	// No insights data: an instance that has not compacted anything yet.
	insightsService.getEarliestDataDate.mockResolvedValue(null);

	const insightsConfig = new InsightsConfig();

	const licenseMetricsRepository = mock<LicenseMetricsRepository>();
	licenseMetricsRepository.getLicenseRenewalMetrics.mockResolvedValue(LICENSE_METRICS_MOCK);
	const agentExecutionStatisticsRepository = mock<AgentExecutionStatisticsRepository>();
	agentExecutionStatisticsRepository.getDailyAgentExecutions.mockResolvedValue(new Map());
	agentExecutionStatisticsRepository.getFirstAgentExecutionDate.mockResolvedValue(null);

	const license = mock<License>();
	license.loadCertStr.mockResolvedValue(LICENSE_CERT);
	license.getConsumerId.mockReturnValue('consumer-1');

	const http = mock<HttpRequestClient>();
	vi.mocked(http.request).mockResolvedValue({ statusCode: 201, body: '', headers: {} });

	let clientOptions: HttpRequestClientOptions | undefined;
	const outboundHttp = mock<OutboundHttp>({
		requests: vi.fn((options?: HttpRequestClientOptions) => {
			clientOptions = options;
			return http;
		}),
	});

	const eventService = mock<EventService>();

	const service = new InstanceReportingService(
		config,
		reportRepository,
		settingsService,
		insightsService,
		insightsConfig,
		mock<InstanceSettings>({ instanceId: 'abc123' }),
		licenseMetricsRepository,
		license,
		mockLogger(),
		eventService,
		outboundHttp,
		agentExecutionStatisticsRepository,
	);

	return {
		agentExecutionStatisticsRepository,
		service,
		reportRepository,
		settingsService,
		insightsService,
		insightsConfig,
		license,
		http,
		eventService,
		clientOptions,
	};
}

describe('InstanceReportingService', () => {
	describe('findDueWork', () => {
		const BEFORE_SLOT = new Date('2026-03-26T07:41:00.000Z');
		const AT_SLOT = new Date('2026-03-26T07:42:00.000Z');
		const AFTER_SLOT = new Date('2026-03-26T07:43:00.000Z');

		beforeEach(() => {
			vi.useFakeTimers();
			vi.setSystemTime(AFTER_SLOT);
		});

		afterEach(() => vi.useRealTimers());

		it('waits for the configured UTC slot', async () => {
			const { service } = makeHarness();
			expect(await service.findDueWork(BEFORE_SLOT)).toEqual({
				expiredReport: null,
				reportDue: false,
				slot: null,
			});
			expect(await service.findDueWork(AT_SLOT)).toEqual({
				expiredReport: null,
				reportDue: true,
				slot: AT_SLOT,
			});
		});

		it('catches up after the slot and leaves a settled day alone', async () => {
			const { service, reportRepository } = makeHarness();
			expect((await service.findDueWork(AFTER_SLOT)).reportDue).toBe(true);
			reportRepository.hasSettledToday.mockResolvedValue(true);
			expect((await service.findDueWork(AFTER_SLOT)).reportDue).toBe(false);
		});

		it('uses the current report time on every call', async () => {
			const { service, settingsService } = makeHarness();
			settingsService.getReportTime.mockResolvedValueOnce('08:00');
			expect((await service.findDueWork(AFTER_SLOT)).reportDue).toBe(false);
			expect((await service.findDueWork(AFTER_SLOT)).reportDue).toBe(true);
			settingsService.getReportTime.mockResolvedValue('08:00');
			expect((await service.findDueWork(AFTER_SLOT)).reportDue).toBe(false);
		});

		it('waits out the persisted retry delay of a pending report', async () => {
			const { service, reportRepository } = makeHarness();
			reportRepository.findPending.mockResolvedValue(
				makeReport({
					createdAt: AFTER_SLOT,
					lastAttemptAt: new Date(AFTER_SLOT.getTime() - 3 * Time.minutes.toMilliseconds),
				}),
			);
			expect(await service.findDueWork(AFTER_SLOT)).toEqual({
				expiredReport: null,
				reportDue: false,
				slot: AT_SLOT,
			});
			const afterDelay = new Date(AFTER_SLOT.getTime() + 2 * Time.minutes.toMilliseconds);
			vi.setSystemTime(afterDelay);
			expect(await service.findDueWork(afterDelay)).toEqual({
				expiredReport: null,
				reportDue: true,
				slot: AT_SLOT,
			});
			expect(reportRepository.hasSettledToday).not.toHaveBeenCalled();
		});

		it('expires a stale report before applying its retry delay', async () => {
			const { service, reportRepository } = makeHarness();
			const pending = makeReport({
				createdAt: new Date('2026-03-25T07:42:00.000Z'),
				lastAttemptAt: new Date(AFTER_SLOT.getTime() - Time.minutes.toMilliseconds),
			});
			reportRepository.findPending.mockResolvedValue(pending);
			expect(await service.findDueWork(AFTER_SLOT)).toEqual({
				expiredReport: pending,
				reportDue: true,
				slot: AT_SLOT,
			});
		});

		it('keeps a claimed report active across its next slot', async () => {
			const { service, reportRepository } = makeHarness();
			const sending = makeReport({
				status: 'sending',
				createdAt: new Date('2026-03-25T07:42:00.000Z'),
				lastAttemptAt: new Date('2026-03-26T07:41:30.000Z'),
			});
			reportRepository.findPending.mockResolvedValue(sending);

			expect(await service.findDueWork(AFTER_SLOT)).toEqual({
				expiredReport: null,
				reportDue: false,
				slot: null,
			});
			expect(reportRepository.releaseStaleSend).not.toHaveBeenCalled();
		});

		it('releases a claim left by a stopped main', async () => {
			const { service, reportRepository } = makeHarness();
			const startedAt = new Date('2026-03-26T07:40:00.000Z');
			const sending = makeReport({
				status: 'sending',
				createdAt: AFTER_SLOT,
				lastAttemptAt: startedAt,
			});
			reportRepository.findPending
				.mockResolvedValueOnce(sending)
				.mockResolvedValue(makeReport({ createdAt: AFTER_SLOT, lastAttemptAt: startedAt }));

			expect(await service.findDueWork(AFTER_SLOT)).toEqual({
				expiredReport: null,
				reportDue: false,
				slot: AT_SLOT,
			});
			expect(reportRepository.releaseStaleSend).toHaveBeenCalledWith(BATCH_ID, startedAt);
		});

		it('releases a sending row with no claim timestamp', async () => {
			const { service, reportRepository } = makeHarness();
			reportRepository.findPending
				.mockResolvedValueOnce(makeReport({ status: 'sending', lastAttemptAt: null }))
				.mockResolvedValue(makeReport({ createdAt: AFTER_SLOT }));

			expect(await service.findDueWork(AFTER_SLOT)).toEqual({
				expiredReport: null,
				reportDue: true,
				slot: AT_SLOT,
			});
			expect(reportRepository.releaseStaleSend).toHaveBeenCalledWith(BATCH_ID, null);
		});

		it('uses the database clock to check claim age', async () => {
			const { service, reportRepository } = makeHarness();
			reportRepository.findPending.mockResolvedValue(
				makeReport({ status: 'sending', lastAttemptAt: AFTER_SLOT }),
			);
			reportRepository.readDbNow.mockResolvedValue(AFTER_SLOT);

			expect(await service.findDueWork(new Date('2026-03-27T07:43:00.000Z'))).toEqual({
				expiredReport: null,
				reportDue: false,
				slot: null,
			});
			expect(reportRepository.releaseStaleSend).not.toHaveBeenCalled();
		});

		it('uses the database clock to check the retry delay', async () => {
			const { service, reportRepository } = makeHarness();
			const oneMinuteAfterAttempt = new Date(AFTER_SLOT.getTime() + Time.minutes.toMilliseconds);
			const tenMinutesAfterAttempt = new Date(
				AFTER_SLOT.getTime() + 10 * Time.minutes.toMilliseconds,
			);
			reportRepository.findPending.mockResolvedValue(
				makeReport({ createdAt: AFTER_SLOT, lastAttemptAt: AFTER_SLOT }),
			);

			reportRepository.readDbNow.mockResolvedValue(oneMinuteAfterAttempt);
			expect(await service.findDueWork(tenMinutesAfterAttempt)).toEqual({
				expiredReport: null,
				reportDue: false,
				slot: AT_SLOT,
			});

			reportRepository.readDbNow.mockResolvedValue(tenMinutesAfterAttempt);
			expect(await service.findDueWork(oneMinuteAfterAttempt)).toEqual({
				expiredReport: null,
				reportDue: true,
				slot: AT_SLOT,
			});
		});
	});

	describe('findDueWork with a slot late in the UTC day', () => {
		const LATE_SLOT = new Date('2026-03-26T23:50:00.000Z');

		function lateHarness() {
			const harness = makeHarness();
			harness.settingsService.getReportTime.mockResolvedValue('23:50');
			return harness;
		}

		it('sends the slot on the first pass after midnight', async () => {
			const { service, reportRepository } = lateHarness();
			expect((await service.findDueWork(new Date('2026-03-26T23:47:00.000Z'))).reportDue).toBe(
				false,
			);
			const work = await service.findDueWork(new Date('2026-03-27T00:02:00.000Z'));
			expect(work.reportDue).toBe(true);
			expect(work.slot).toEqual(LATE_SLOT);
			expect(reportRepository.hasSettledToday).toHaveBeenCalledWith(LATE_SLOT);
		});

		it('expires a report sent after midnight at the next slot', async () => {
			const { service, reportRepository } = lateHarness();
			const pending = makeReport({
				reportDate: '2026-03-26',
				createdAt: new Date('2026-03-27T00:02:00.000Z'),
			});
			reportRepository.findPending.mockResolvedValue(pending);

			expect((await service.findDueWork(new Date('2026-03-27T23:49:00.000Z'))).expiredReport).toBe(
				null,
			);
			expect((await service.findDueWork(new Date('2026-03-27T23:50:00.000Z'))).expiredReport).toBe(
				pending,
			);
		});

		it('stops waiting for the slot once its grace has passed', async () => {
			const { service } = lateHarness();
			expect((await service.findDueWork(new Date('2026-03-27T00:49:00.000Z'))).reportDue).toBe(
				true,
			);
			expect(await service.findDueWork(new Date('2026-03-27T00:50:00.000Z'))).toEqual({
				expiredReport: null,
				reportDue: false,
				slot: null,
			});
		});
	});

	describe('sendDueReport', () => {
		const NOW = new Date('2026-03-26T07:43:00.000Z');
		const SLOT = new Date('2026-03-26T07:42:00.000Z');

		function setup(work: Omit<DueReportWork, 'slot'>) {
			const harness = makeHarness();
			const findDueWork = vi
				.spyOn(harness.service, 'findDueWork')
				.mockResolvedValue({ ...work, slot: SLOT });
			const sendReport = vi.spyOn(harness.service, 'sendReport').mockResolvedValue();
			return { ...harness, findDueWork, sendReport };
		}

		afterEach(() => vi.restoreAllMocks());

		it('sends the report when one is due', async () => {
			const { service, findDueWork, sendReport } = setup({ expiredReport: null, reportDue: true });
			await service.sendDueReport(NOW);
			expect(findDueWork).toHaveBeenCalledWith(NOW);
			expect(sendReport).toHaveBeenCalledExactlyOnceWith(SLOT);
		});

		it('sends nothing when no report is due', async () => {
			const { service, reportRepository, sendReport } = setup({
				expiredReport: null,
				reportDue: false,
			});
			await service.sendDueReport(NOW);
			expect(reportRepository.markSkipped).not.toHaveBeenCalled();
			expect(sendReport).not.toHaveBeenCalled();
		});

		it('skips an expired report before it sends', async () => {
			const expiredReport = makeReport({ id: 'pending-report', attempts: 1 });
			const { service, reportRepository, sendReport } = setup({ expiredReport, reportDue: true });
			await service.sendDueReport(NOW);
			expect(reportRepository.markSkipped).toHaveBeenCalledWith('pending-report');
			expect(reportRepository.markSkipped.mock.invocationCallOrder[0]).toBeLessThan(
				sendReport.mock.invocationCallOrder[0],
			);
		});

		it('exposes a delivery failure to the caller', async () => {
			const { service, sendReport } = setup({ expiredReport: null, reportDue: true });
			sendReport.mockRejectedValue(new Error('Network error'));
			await expect(service.sendDueReport(NOW)).rejects.toThrow('Network error');
		});

		it('recovers from a failed read of the due work on the next pass', async () => {
			const { service, findDueWork, sendReport } = setup({ expiredReport: null, reportDue: true });
			findDueWork.mockRejectedValueOnce(new Error('DB unavailable'));
			await expect(service.sendDueReport(NOW)).rejects.toThrow('DB unavailable');
			await service.sendDueReport(NOW);
			expect(sendReport).toHaveBeenCalledTimes(1);
		});
	});

	describe('sendReport', () => {
		beforeEach(() => {
			// Pinned so the previous UTC day the service derives is deterministic.
			vi.useFakeTimers();
			vi.setSystemTime(new Date('2026-03-26T07:42:00.000Z'));
		});

		afterEach(() => {
			vi.useRealTimers();
			vi.restoreAllMocks();
		});

		function sentOptions(http: HttpRequestClient, callIndex = 0): IHttpRequestOptions {
			return vi.mocked(http.request).mock.calls[callIndex][0];
		}

		function body(http: HttpRequestClient, callIndex = 0): ReportPayload {
			return sentOptions(http, callIndex).body as unknown as ReportPayload;
		}

		/** The default headers the client was built with, as the transport receives them. */
		function clientHeaders(
			clientOptions: HttpRequestClientOptions | undefined,
		): Record<string, string | undefined> {
			const { headers } = clientOptions ?? {};

			return (typeof headers === 'function' ? headers() : headers) ?? {};
		}

		test('posts the report to the receiver endpoint under the configured base URL', async () => {
			const { service, http, clientOptions } = makeHarness();

			await service.sendReport(new Date());

			expect(clientOptions?.baseURL).toBe('https://example.com');
			expect(sentOptions(http)).toMatchObject({
				url: '/api/v1/instance-reports',
				method: 'POST',
				json: true,
			});
		});

		test('does not double up the slash when the base URL has a trailing one', () => {
			const { clientOptions } = makeHarness(
				makeConfig({ instanceReportingBaseUrl: 'https://example.com/' }),
			);

			expect(clientOptions?.baseURL).toBe('https://example.com');
		});

		test('opts out of SSRF protection, as the receiver is operator-configured', () => {
			const { clientOptions } = makeHarness();

			expect(clientOptions?.useDefaultSsrfPolicy).toBe('unsafe');
		});

		test('bounds the request, so a hung receiver does not hold the delivery open', () => {
			const { clientOptions } = makeHarness();

			expect(clientOptions?.timeout).toBe(30_000);
		});

		test('does not follow redirects, so the credential reaches only the configured host', async () => {
			const { service, http } = makeHarness();

			await service.sendReport(new Date());

			expect(sentOptions(http).disableFollowRedirect).toBe(true);
		});

		test('sends one cumulative and one daily data point, with the row id as batchId', async () => {
			const { service, http } = makeHarness();

			await service.sendReport(new Date());

			expect(body(http)).toMatchObject({
				instanceId: 'abc123',
				batchId: BATCH_ID,
				label: 'my-instance',
				n8nVersion: '1.2.3',
				dataPoints: [
					{ kind: 'cumulative', name: 'billableExecutions', value: 815 },
					{ kind: 'daily', name: 'billableExecutions', value: 42, date: REPORT_DATE },
				],
			});
		});

		test.each([null, '2026-03-01'])(
			'adds agent turns to daily counts with first billable day %s',
			async (firstBillableDay) => {
				const { service, http, insightsService, agentExecutionStatisticsRepository } =
					makeHarness();
				insightsService.getFirstBillableDay.mockResolvedValue(firstBillableDay);
				insightsService.getDailyBillableExecutions.mockResolvedValue(new Map([[REPORT_DATE, 42]]));
				agentExecutionStatisticsRepository.getDailyAgentExecutions.mockResolvedValue(
					new Map([[REPORT_DATE, 3]]),
				);

				await service.sendReport(new Date());

				expect(body(http).dataPoints).toEqual([
					{ kind: 'cumulative', name: 'billableExecutions', value: 815 },
					{ kind: 'daily', name: 'billableExecutions', value: 45, date: REPORT_DATE },
				]);
			},
		);

		test('reports agent history when the instance has no workflow insights', async () => {
			const {
				service,
				http,
				reportRepository,
				insightsService,
				agentExecutionStatisticsRepository,
			} = makeHarness();
			reportRepository.findLastCoveredDay.mockResolvedValue(null);
			insightsService.getDailyExecutionTotals.mockResolvedValue(new Map());
			agentExecutionStatisticsRepository.getFirstAgentExecutionDate.mockResolvedValue(
				new Date('2026-03-24T00:00:00.000Z'),
			);
			agentExecutionStatisticsRepository.getDailyAgentExecutions.mockResolvedValue(
				new Map([['2026-03-24', 2]]),
			);

			await service.sendReport(new Date());

			expect(body(http).dataPoints).toEqual([
				{ kind: 'cumulative', name: 'billableExecutions', value: 815 },
				{ kind: 'daily', name: 'billableExecutions', value: 2, date: '2026-03-24' },
				{ kind: 'daily', name: 'billableExecutions', value: 0, date: REPORT_DATE },
			]);
		});

		test.each([
			{ insightsStart: '2026-03-23', agentStart: '2026-03-24' },
			{ insightsStart: '2026-03-24', agentStart: '2026-03-23' },
		])(
			'reports from the earlier date when insights start at $insightsStart and agents start at $agentStart',
			async ({ insightsStart, agentStart }) => {
				const {
					service,
					http,
					reportRepository,
					insightsService,
					agentExecutionStatisticsRepository,
				} = makeHarness();
				reportRepository.findLastCoveredDay.mockResolvedValue(null);
				insightsService.getEarliestDataDate.mockResolvedValue(
					new Date(`${insightsStart}T00:00:00.000Z`),
				);
				agentExecutionStatisticsRepository.getFirstAgentExecutionDate.mockResolvedValue(
					new Date(`${agentStart}T00:00:00.000Z`),
				);

				await service.sendReport(new Date());

				expect(
					body(http)
						.dataPoints.filter(({ kind }) => kind === 'daily')
						.map(({ date }) => date),
				).toEqual(['2026-03-23', '2026-03-24', REPORT_DATE]);
			},
		);

		test('omits label when no label is configured', async () => {
			const { service, http } = makeHarness(makeConfig({ instanceReportingLabel: '' }));

			await service.sendReport(new Date());

			expect(body(http)).not.toHaveProperty('label');
		});

		test('sends the license certificate in the body as the credential', async () => {
			const { service, http, clientOptions } = makeHarness();

			await service.sendReport(new Date());

			expect(body(http).licenseCert).toBe(LICENSE_CERT);
			// No token: the certificate is the whole credential, and an `undefined`
			// default header is dropped before the request goes out.
			expect(clientHeaders(clientOptions).authorization).toBeUndefined();
		});

		test('reads the certificate fresh for every report, so a renewed license is sent', async () => {
			const { service, license, http, reportRepository } = makeHarness();

			await service.sendReport(new Date());
			license.loadCertStr.mockResolvedValue('renewed-license-cert');
			reportRepository.findLastCoveredDay.mockResolvedValue('2026-03-23');

			await service.sendReport(new Date());

			expect(body(http, 1).licenseCert).toBe('renewed-license-cert');
		});

		// The receiver reads the consumer ID from the certificate itself.
		test('does not send the consumer ID next to the certificate', async () => {
			const { service, http } = makeHarness();

			await service.sendReport(new Date());

			expect(body(http)).not.toHaveProperty('consumerId');
		});

		test('sends nothing and measures nothing without a license certificate', async () => {
			const { service, license, http, reportRepository, insightsService } = makeHarness();
			license.loadCertStr.mockResolvedValue('');

			// Resolves rather than throws: this is not a delivery failure to retry.
			await expect(service.sendReport(new Date())).resolves.toBeUndefined();

			expect(http.request).not.toHaveBeenCalled();
			expect(insightsService.getDailyExecutionTotals).not.toHaveBeenCalled();
			expect(reportRepository.createPending).not.toHaveBeenCalled();
		});

		describe('with an auth token configured', () => {
			const tokenConfig = () => makeConfig({ instanceReportingAuthToken: 'secret-token' });

			test('sends the token as a bearer token', () => {
				const { clientOptions } = makeHarness(tokenConfig());

				expect(clientHeaders(clientOptions).authorization).toBe('Bearer secret-token');
			});

			test('does not send or read the license certificate', async () => {
				const { service, http, license } = makeHarness(tokenConfig());

				await service.sendReport(new Date());

				expect(body(http)).not.toHaveProperty('licenseCert');
				expect(license.loadCertStr).not.toHaveBeenCalled();
			});

			test('sends the consumer ID of the license', async () => {
				const { service, http } = makeHarness(tokenConfig());

				await service.sendReport(new Date());

				expect(body(http).consumerId).toBe('consumer-1');
			});

			test('reads the consumer ID fresh for every report', async () => {
				const { service, license, http, reportRepository } = makeHarness(tokenConfig());
				await service.sendReport(new Date());
				license.getConsumerId.mockReturnValue('consumer-2');
				reportRepository.findLastCoveredDay.mockResolvedValue('2026-03-23');

				await service.sendReport(new Date());

				expect(body(http, 1).consumerId).toBe('consumer-2');
			});

			test('omits the consumer ID when the instance has no license', async () => {
				const { service, http, license } = makeHarness(tokenConfig());
				license.getConsumerId.mockReturnValue('unknown');

				await service.sendReport(new Date());

				expect(body(http)).not.toHaveProperty('consumerId');
			});

			// The token is the whole credential, so an unlicensed instance still reports.
			test('reports without a license certificate', async () => {
				const { service, http, license } = makeHarness(tokenConfig());
				license.loadCertStr.mockResolvedValue('');

				await service.sendReport(new Date());

				expect(http.request).toHaveBeenCalledTimes(1);
			});
		});

		test('reads the daily execution totals for the reported UTC day', async () => {
			const { service, insightsService } = makeHarness();

			await service.sendReport(new Date());

			expect(insightsService.getDailyExecutionTotals).toHaveBeenCalledWith({
				startDate: new Date('2026-03-25T00:00:00.000Z'),
				endDate: new Date('2026-03-25T00:00:00.000Z'),
			});
		});

		test('records the measurement before sending, then marks the report delivered', async () => {
			const { service, reportRepository } = makeHarness();

			await service.sendReport(new Date());

			expect(reportRepository.createPending).toHaveBeenCalledWith(
				[
					{ kind: 'cumulative', name: 'billableExecutions', value: 815 },
					{ kind: 'daily', name: 'billableExecutions', value: 42, date: REPORT_DATE },
				],
				new Date('2026-03-26T07:42:00.000Z'),
			);
			expect(reportRepository.markDelivered).toHaveBeenCalledWith(BATCH_ID, expect.any(Date));
		});

		test('dates a report sent after midnight by its slot', async () => {
			const { service, reportRepository } = makeHarness();
			vi.setSystemTime(new Date('2026-03-27T00:02:00.000Z'));
			const slot = new Date('2026-03-26T23:50:00.000Z');

			await service.sendReport(slot);

			expect(reportRepository.createPending).toHaveBeenCalledWith(
				[
					{ kind: 'cumulative', name: 'billableExecutions', value: 815 },
					{ kind: 'daily', name: 'billableExecutions', value: 42, date: REPORT_DATE },
				],
				slot,
			);
		});

		test('sends nothing when another process already created the report for today', async () => {
			const { service, reportRepository, http } = makeHarness();
			reportRepository.createPending.mockResolvedValue(null);

			await expect(service.sendReport(new Date())).resolves.toBeUndefined();

			expect(http.request).not.toHaveBeenCalled();
			expect(reportRepository.recordFailure).not.toHaveBeenCalled();
			expect(reportRepository.markDelivered).not.toHaveBeenCalled();
		});

		test('records the failure and rethrows when the request fails', async () => {
			const { service, reportRepository, http } = makeHarness();
			vi.mocked(http.request).mockRejectedValue(new Error('Network error'));

			await expect(service.sendReport(new Date())).rejects.toThrow('Network error');

			expect(reportRepository.recordFailure).toHaveBeenCalledWith(
				BATCH_ID,
				expect.any(Date),
				'Network error',
				expect.any(Date),
			);
			expect(reportRepository.markDelivered).not.toHaveBeenCalled();
		});

		test('treats a 2xx other than 201 as a failure', async () => {
			const { service, reportRepository, http } = makeHarness();
			vi.mocked(http.request).mockResolvedValue({ statusCode: 200, body: '', headers: {} });

			await expect(service.sendReport(new Date())).rejects.toThrow('200');

			expect(reportRepository.recordFailure).toHaveBeenCalledWith(
				BATCH_ID,
				expect.any(Date),
				expect.stringContaining('200'),
				expect.any(Date),
			);
			expect(reportRepository.markDelivered).not.toHaveBeenCalled();
		});

		test('treats an error response as a failure', async () => {
			const { service, reportRepository, http } = makeHarness();
			vi.mocked(http.request).mockResolvedValue({ statusCode: 500, body: '', headers: {} });

			await expect(service.sendReport(new Date())).rejects.toThrow('500');

			expect(reportRepository.recordFailure).toHaveBeenCalledWith(
				BATCH_ID,
				expect.any(Date),
				expect.stringContaining('500'),
				expect.any(Date),
			);
			expect(reportRepository.markDelivered).not.toHaveBeenCalled();
		});

		test('treats a redirect as a failure, as redirects are not followed', async () => {
			const { service, reportRepository, http } = makeHarness();
			vi.mocked(http.request).mockResolvedValue({ statusCode: 301, body: '', headers: {} });

			await expect(service.sendReport(new Date())).rejects.toThrow('301');

			expect(reportRepository.markDelivered).not.toHaveBeenCalled();
		});

		test('emits a delivered event once the report is delivered', async () => {
			const { service, eventService } = makeHarness();

			await service.sendReport(new Date());

			expect(eventService.emit).toHaveBeenCalledWith('instance-report-delivered');
			expect(eventService.emit).not.toHaveBeenCalledWith('instance-report-failed');
		});

		test('does not emit another delivery event for an already delivered report', async () => {
			const { service, reportRepository, eventService } = makeHarness();
			reportRepository.markDelivered.mockResolvedValue(false);

			await service.sendReport(new Date());

			expect(eventService.emit).not.toHaveBeenCalled();
		});

		test('does not settle a rejected report after losing the claim', async () => {
			const { service, reportRepository, eventService, http } = makeHarness();
			vi.mocked(http.request).mockResolvedValue({ statusCode: 413, body: '', headers: {} });
			reportRepository.recordFailure.mockResolvedValue(false);

			await service.sendReport(new Date());

			expect(reportRepository.markSkipped).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		test('emits a failed event when a delivery attempt fails', async () => {
			const { service, eventService, http } = makeHarness();
			vi.mocked(http.request).mockRejectedValue(new Error('Network error'));

			await expect(service.sendReport(new Date())).rejects.toThrow('Network error');

			expect(eventService.emit).toHaveBeenCalledWith('instance-report-failed');
			expect(eventService.emit).not.toHaveBeenCalledWith('instance-report-delivered');
		});

		test('marks a report the receiver already holds as delivered, without retrying', async () => {
			const { service, reportRepository, http } = makeHarness();
			vi.mocked(http.request).mockResolvedValue({ statusCode: 409, body: '', headers: {} });

			// Resolving is what stops the retry: the scheduler waits for the next slot.
			await expect(service.sendReport(new Date())).resolves.toBeUndefined();

			expect(reportRepository.markDelivered).toHaveBeenCalledWith(BATCH_ID, expect.any(Date));
			expect(reportRepository.recordFailure).not.toHaveBeenCalled();
		});

		test.each([400, 413])(
			'gives up on the report at once on %i, since a resend carries the same payload',
			async (statusCode) => {
				const { service, reportRepository, http } = makeHarness();
				vi.mocked(http.request).mockResolvedValue({ statusCode, body: '', headers: {} });

				await expect(service.sendReport(new Date())).resolves.toBeUndefined();

				expect(reportRepository.markSkipped).toHaveBeenCalledWith(BATCH_ID);
			},
		);

		test.each([401, 500, 503])('keeps the report pending for a retry on %i', async (statusCode) => {
			const { service, reportRepository, http } = makeHarness();
			vi.mocked(http.request).mockResolvedValue({ statusCode, body: '', headers: {} });

			await expect(service.sendReport(new Date())).rejects.toThrow();

			expect(reportRepository.markSkipped).not.toHaveBeenCalled();
		});

		test('reuses the same batchId when an undelivered report is retried', async () => {
			const { service, reportRepository, http } = makeHarness();
			vi.mocked(http.request).mockRejectedValueOnce(new Error('Network error'));

			await expect(service.sendReport(new Date())).rejects.toThrow();
			// The retry picks up the still-undelivered row the first attempt created.
			reportRepository.findPending.mockResolvedValue(makeReport({ attempts: 1 }));
			await service.sendReport(new Date());

			expect(body(http, 1).batchId).toBe(BATCH_ID);
		});

		test('resends a pending report as measured, without taking fresh numbers', async () => {
			const { service, reportRepository, insightsService, http } = makeHarness();
			// Measured at this instance's report time on an earlier attempt today.
			const measured = [
				{ kind: 'cumulative', name: 'billableExecutions', value: 800 },
				{ kind: 'daily', name: 'billableExecutions', value: 40, date: REPORT_DATE },
			] as InstanceMonitoringReport['dataPoints'];
			reportRepository.findPending.mockResolvedValue(makeReport({ dataPoints: measured }));

			await service.sendReport(new Date());

			// Re-measuring would sample the cumulative total at a different point in
			// the day and stretch its interval past 24 hours.
			expect(body(http).dataPoints).toEqual(measured);
			expect(insightsService.getDailyExecutionTotals).not.toHaveBeenCalled();
			expect(reportRepository.createPending).not.toHaveBeenCalled();
		});
	});

	describe('retry budget', () => {
		beforeEach(() => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date('2026-03-26T07:42:00.000Z'));
		});

		afterEach(() => {
			vi.useRealTimers();
			vi.restoreAllMocks();
		});

		test('leaves the report pending while attempts remain', async () => {
			const { service, reportRepository, http } = makeHarness();
			vi.mocked(http.request).mockRejectedValue(new Error('Network error'));
			reportRepository.findPending.mockResolvedValue(makeReport({ attempts: 1 }));

			await expect(service.sendReport(new Date())).rejects.toThrow();

			expect(reportRepository.markSkipped).not.toHaveBeenCalled();
		});

		test('skips the report once the third attempt fails', async () => {
			const { service, reportRepository, http } = makeHarness();
			vi.mocked(http.request).mockRejectedValue(new Error('Network error'));
			// Two attempts already recorded on the row, so this one is the last.
			reportRepository.findPending.mockResolvedValue(makeReport({ attempts: 2 }));

			await expect(service.sendReport(new Date())).rejects.toThrow();

			expect(reportRepository.markSkipped).toHaveBeenCalledWith(BATCH_ID);
		});

		test('skips an exhausted row without attempting again', async () => {
			const { service, reportRepository, http } = makeHarness();
			// A crash between the failure record and the skip leaves this row pending.
			reportRepository.findPending.mockResolvedValue(makeReport({ attempts: 3 }));

			await expect(service.sendReport(new Date())).resolves.toBeUndefined();

			expect(http.request).not.toHaveBeenCalled();
			expect(reportRepository.recordFailure).not.toHaveBeenCalled();
			expect(reportRepository.markSkipped).toHaveBeenCalledWith(BATCH_ID);
		});
	});

	describe('missed days', () => {
		beforeEach(() => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date('2026-03-26T07:42:00.000Z'));
		});

		afterEach(() => {
			vi.useRealTimers();
			vi.restoreAllMocks();
		});

		function points(http: HttpRequestClient) {
			return (vi.mocked(http.request).mock.calls[0][0].body as unknown as ReportPayload).dataPoints;
		}

		function dailyPoints(http: HttpRequestClient) {
			return points(http)
				.filter((point) => point.kind === 'daily')
				.map(({ value, date }) => ({ value, date }));
		}

		test('carries a daily point for every day since the last delivered report', async () => {
			const { service, reportRepository, insightsService, http } = makeHarness();
			reportRepository.findLastCoveredDay.mockResolvedValue('2026-03-22');
			insightsService.getDailyExecutionTotals.mockResolvedValue(
				totalsByDay({ '2026-03-23': 5, '2026-03-24': 7, '2026-03-25': 9 }),
			);

			await service.sendReport(new Date());

			expect(dailyPoints(http)).toEqual([
				{ value: 5, date: '2026-03-23' },
				{ value: 7, date: '2026-03-24' },
				{ value: 9, date: '2026-03-25' },
			]);
			// One range query covers the gap, and the cumulative point stays single.
			expect(insightsService.getDailyExecutionTotals).toHaveBeenCalledWith({
				startDate: new Date('2026-03-23T00:00:00.000Z'),
				endDate: new Date('2026-03-25T00:00:00.000Z'),
			});
			expect(points(http).filter((point) => point.kind === 'cumulative')).toHaveLength(1);
		});

		test('reports a day with no executions as 0 rather than leaving it out', async () => {
			const { service, reportRepository, insightsService, http } = makeHarness();
			reportRepository.findLastCoveredDay.mockResolvedValue('2026-03-23');
			// Insights returns no row for a day that saw nothing.
			insightsService.getDailyExecutionTotals.mockResolvedValue(totalsByDay({ '2026-03-25': 9 }));

			await service.sendReport(new Date());

			expect(dailyPoints(http)).toEqual([
				{ value: 0, date: '2026-03-24' },
				{ value: 9, date: '2026-03-25' },
			]);
		});

		describe('choice between the billable number and the total number', () => {
			describe('when insights has no billable data', () => {
				test('uses only the total number for every day in the report', async () => {
					const { service, reportRepository, insightsService, http } = makeHarness();
					reportRepository.findLastCoveredDay.mockResolvedValue('2026-03-23');
					insightsService.getDailyExecutionTotals.mockResolvedValue(
						totalsByDay({ '2026-03-24': 5, '2026-03-25': 6 }),
					);

					await service.sendReport(new Date());

					expect(insightsService.getDailyExecutionTotals).toHaveBeenCalledExactlyOnceWith({
						startDate: new Date('2026-03-24T00:00:00.000Z'),
						endDate: new Date('2026-03-25T00:00:00.000Z'),
					});
					expect(insightsService.getDailyBillableExecutions).not.toHaveBeenCalled();
					expect(dailyPoints(http)).toEqual([
						{ value: 5, date: '2026-03-24' },
						{ value: 6, date: '2026-03-25' },
					]);
				});
			});

			describe('when the first day with billable data is in the report', () => {
				test('uses the total number for that day and earlier days, and the billable number for later days', async () => {
					const { service, reportRepository, insightsService, http } = makeHarness();
					reportRepository.findLastCoveredDay.mockResolvedValue('2026-03-21');
					insightsService.getFirstBillableDay.mockResolvedValue('2026-03-23');
					insightsService.getDailyExecutionTotals.mockResolvedValue(
						totalsByDay({ '2026-03-22': 5, '2026-03-23': 7 }),
					);
					insightsService.getDailyBillableExecutions.mockResolvedValue(
						totalsByDay({ '2026-03-24': 3, '2026-03-25': 4 }),
					);

					await service.sendReport(new Date());

					expect(insightsService.getDailyExecutionTotals).toHaveBeenCalledExactlyOnceWith({
						startDate: new Date('2026-03-22T00:00:00.000Z'),
						endDate: new Date('2026-03-23T00:00:00.000Z'),
					});
					expect(insightsService.getDailyBillableExecutions).toHaveBeenCalledExactlyOnceWith({
						startDate: new Date('2026-03-24T00:00:00.000Z'),
						endDate: new Date('2026-03-25T00:00:00.000Z'),
					});
					expect(dailyPoints(http)).toEqual([
						{ value: 5, date: '2026-03-22' },
						{ value: 7, date: '2026-03-23' },
						{ value: 3, date: '2026-03-24' },
						{ value: 4, date: '2026-03-25' },
					]);
				});
			});

			describe('when the first day with billable data is before the report', () => {
				test('uses only the billable number for every day in the report', async () => {
					const { service, reportRepository, insightsService, http } = makeHarness();
					reportRepository.findLastCoveredDay.mockResolvedValue('2026-03-23');
					insightsService.getFirstBillableDay.mockResolvedValue('2026-03-01');
					insightsService.getDailyBillableExecutions.mockResolvedValue(
						totalsByDay({ '2026-03-24': 3, '2026-03-25': 4 }),
					);

					await service.sendReport(new Date());

					expect(insightsService.getDailyBillableExecutions).toHaveBeenCalledExactlyOnceWith({
						startDate: new Date('2026-03-24T00:00:00.000Z'),
						endDate: new Date('2026-03-25T00:00:00.000Z'),
					});
					expect(insightsService.getDailyExecutionTotals).not.toHaveBeenCalled();
					expect(dailyPoints(http)).toEqual([
						{ value: 3, date: '2026-03-24' },
						{ value: 4, date: '2026-03-25' },
					]);
				});
			});

			describe('when a day after the first day with billable data has no billable executions', () => {
				test('uses 0 for that day', async () => {
					const { service, reportRepository, insightsService, http } = makeHarness();
					reportRepository.findLastCoveredDay.mockResolvedValue('2026-03-23');
					insightsService.getFirstBillableDay.mockResolvedValue('2026-03-20');
					insightsService.getDailyExecutionTotals.mockResolvedValue(
						totalsByDay({ '2026-03-24': 5, '2026-03-25': 6 }),
					);
					insightsService.getDailyBillableExecutions.mockResolvedValue(
						totalsByDay({ '2026-03-25': 4 }),
					);

					await service.sendReport(new Date());

					expect(dailyPoints(http)).toEqual([
						{ value: 0, date: '2026-03-24' },
						{ value: 4, date: '2026-03-25' },
					]);
				});
			});
		});

		describe('on the first report', () => {
			test('carries every day of insights history, oldest first, and one cumulative point', async () => {
				const { service, reportRepository, insightsService, http } = makeHarness();
				reportRepository.findLastCoveredDay.mockResolvedValue(null);
				insightsService.getEarliestDataDate.mockResolvedValue(new Date('2026-01-01T00:00:00.000Z'));

				await service.sendReport(new Date());

				const daily = dailyPoints(http);
				expect(daily).toHaveLength(84);
				expect(daily.at(0)?.date).toBe('2026-01-01');
				expect(daily.at(-1)).toEqual({ value: 42, date: REPORT_DATE });
				expect(daily.map(({ date }) => date)).toEqual(daily.map(({ date }) => date).sort());
				expect(points(http).filter((point) => point.kind === 'cumulative')).toEqual([
					{ kind: 'cumulative', name: 'billableExecutions', value: 815 },
				]);
			});

			test('starts at the first day with data and sends no zeros before it', async () => {
				const { service, reportRepository, insightsService, http } = makeHarness();
				reportRepository.findLastCoveredDay.mockResolvedValue(null);
				insightsService.getEarliestDataDate.mockResolvedValue(new Date('2026-03-20T00:00:00.000Z'));
				insightsService.getDailyExecutionTotals.mockResolvedValue(
					totalsByDay({ '2026-03-20': 4, [REPORT_DATE]: 42 }),
				);

				await service.sendReport(new Date());

				// Inside the window, a day without data saw no executions.
				expect(dailyPoints(http)).toEqual([
					{ value: 4, date: '2026-03-20' },
					{ value: 0, date: '2026-03-21' },
					{ value: 0, date: '2026-03-22' },
					{ value: 0, date: '2026-03-23' },
					{ value: 0, date: '2026-03-24' },
					{ value: 42, date: REPORT_DATE },
				]);
			});

			test('reports yesterday as 0 on a new instance without insights data', async () => {
				const { service, reportRepository, insightsService, http } = makeHarness();
				reportRepository.findLastCoveredDay.mockResolvedValue(null);
				insightsService.getDailyExecutionTotals.mockResolvedValue(new Map());

				await service.sendReport(new Date());

				expect(points(http)).toEqual([
					{ kind: 'cumulative', name: 'billableExecutions', value: 815 },
					{ kind: 'daily', name: 'billableExecutions', value: 0, date: REPORT_DATE },
				]);
			});

			test('reports yesterday as 0 when the first insights data is from today', async () => {
				const { service, reportRepository, insightsService, http } = makeHarness();
				reportRepository.findLastCoveredDay.mockResolvedValue(null);
				insightsService.getEarliestDataDate.mockResolvedValue(new Date('2026-03-26T00:00:00.000Z'));
				insightsService.getDailyExecutionTotals.mockResolvedValue(new Map());

				await service.sendReport(new Date());

				expect(dailyPoints(http)).toEqual([{ value: 0, date: REPORT_DATE }]);
			});

			test('still starts at the first day with data after earlier reports were skipped', async () => {
				const { service, reportRepository, insightsService, http } = makeHarness();
				// Skipped reports never count as delivered, so no day is covered yet.
				reportRepository.findPending.mockResolvedValue(null);
				reportRepository.findLastCoveredDay.mockResolvedValue(null);
				insightsService.getEarliestDataDate.mockResolvedValue(new Date('2026-03-22T00:00:00.000Z'));

				await service.sendReport(new Date());

				expect(dailyPoints(http).map(({ date }) => date)).toEqual([
					'2026-03-22',
					'2026-03-23',
					'2026-03-24',
					REPORT_DATE,
				]);
			});

			test('resends a pending first report as measured, without reading the history again', async () => {
				const { service, reportRepository, insightsService, http } = makeHarness();
				reportRepository.findLastCoveredDay.mockResolvedValue(null);
				const measured = [
					{ kind: 'cumulative', name: 'billableExecutions', value: 800 },
					{ kind: 'daily', name: 'billableExecutions', value: 3, date: '2026-03-20' },
					{ kind: 'daily', name: 'billableExecutions', value: 40, date: REPORT_DATE },
				] as InstanceMonitoringReport['dataPoints'];
				reportRepository.findPending.mockResolvedValue(
					makeReport({ dataPoints: measured, attempts: 1 }),
				);

				await service.sendReport(new Date());

				expect(points(http)).toEqual(measured);
				expect(insightsService.getEarliestDataDate).not.toHaveBeenCalled();
				expect(insightsService.getDailyExecutionTotals).not.toHaveBeenCalled();
			});
		});

		test('backfills a gap longer than 30 days, reporting days without data as 0', async () => {
			const { service, reportRepository, insightsService, http } = makeHarness();
			reportRepository.findLastCoveredDay.mockResolvedValue('2026-01-01');
			insightsService.getEarliestDataDate.mockResolvedValue(new Date('2025-10-01T00:00:00.000Z'));

			await service.sendReport(new Date());

			const daily = dailyPoints(http);
			expect(daily).toHaveLength(83);
			expect(daily.at(0)).toEqual({ value: 0, date: '2026-01-02' });
			expect(daily.at(-1)).toEqual({ value: 42, date: REPORT_DATE });
		});

		test('starts a gap no earlier than the first insights data', async () => {
			const { service, reportRepository, insightsService, http } = makeHarness();
			reportRepository.findLastCoveredDay.mockResolvedValue('2025-12-30');
			insightsService.getEarliestDataDate.mockResolvedValue(new Date('2026-01-10T00:00:00.000Z'));

			await service.sendReport(new Date());

			expect(dailyPoints(http).at(0)).toEqual({ value: 0, date: '2026-01-10' });
		});

		test('reads the whole window in one day-bucketed read', async () => {
			const { service, reportRepository, insightsService, http } = makeHarness();
			reportRepository.findLastCoveredDay.mockResolvedValue(null);
			insightsService.getEarliestDataDate.mockResolvedValue(new Date('2026-01-01T00:00:00.000Z'));

			await service.sendReport(new Date());

			expect(insightsService.getDailyExecutionTotals).toHaveBeenCalledTimes(1);
			expect(insightsService.getDailyExecutionTotals).toHaveBeenCalledWith({
				startDate: new Date('2026-01-01T00:00:00.000Z'),
				endDate: new Date('2026-03-25T00:00:00.000Z'),
			});
			expect(dailyPoints(http)).toHaveLength(84);
		});

		test('carries no day older than the hourly compaction threshold, minus one day of margin', async () => {
			const { service, reportRepository, insightsService, insightsConfig, http } = makeHarness();
			insightsConfig.compactionHourlyToDailyThresholdDays = 30;
			reportRepository.findLastCoveredDay.mockResolvedValue(null);
			insightsService.getEarliestDataDate.mockResolvedValue(new Date('2023-01-01T00:00:00.000Z'));

			await service.sendReport(new Date());

			const daily = dailyPoints(http);
			expect(daily).toHaveLength(29);
			expect(daily.at(0)?.date).toBe('2026-02-25');
			expect(daily.at(-1)?.date).toBe(REPORT_DATE);
		});

		test('does not read the insights history when only yesterday is owed', async () => {
			const { service, insightsService } = makeHarness();

			await service.sendReport(new Date());

			expect(insightsService.getEarliestDataDate).not.toHaveBeenCalled();
		});

		test('sends nothing when yesterday is already reported', async () => {
			const { service, reportRepository, http } = makeHarness();
			reportRepository.findLastCoveredDay.mockResolvedValue(REPORT_DATE);

			await service.sendReport(new Date());

			expect(reportRepository.createPending).not.toHaveBeenCalled();
			expect(http.request).not.toHaveBeenCalled();
		});
	});
});
