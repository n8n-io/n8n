import type { Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import { mockLogger } from '@n8n/backend-test-utils';
import type { GlobalConfig, WorkflowHistoryCompactionConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import type { WorkflowHistoryRepository } from '@n8n/db';
import { SKIP_RULES } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import {
	disposableRules,
	disposableSkipRules,
	WorkflowHistoryCompactionService,
} from '../workflow-history-compaction.service';

describe('WorkflowHistoryCompactionService', () => {
	const config = mock<WorkflowHistoryCompactionConfig>({
		batchDelayMs: 1000,
		batchSize: 1000,
		optimizingMinimumAgeHours: 24,
		optimizingTimeWindowHours: 2,
		trimmingMinimumAgeDays: 7,
		trimmingTimeWindowDays: 2,
	});
	const globalConfig = mock<GlobalConfig>({
		generic: { timezone: 'Europe/Berlin' },
		workflowHistory: {
			pruneTime: -1,
		},
	});

	beforeEach(() => {
		// The window tests compare exact dates derived from `Date.now()`.
		vi.setSystemTime(new Date(2026, 10, 10, 1, 0, 0));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	describe('compactHistories', () => {
		const createService = (workflowHistoryRepository: WorkflowHistoryRepository) => {
			const eventService = mock<EventService>();
			const compactingService = new WorkflowHistoryCompactionService(
				config,
				globalConfig,
				mockLogger(),
				workflowHistoryRepository,
				eventService,
			);
			return { compactingService, eventService };
		};

		it('should optimize over the window between optimizingMinimumAge and the time window', async () => {
			const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
			workflowHistoryRepository.getWorkflowIdsInRange.mockResolvedValue([]);
			const { compactingService } = createService(workflowHistoryRepository);

			await compactingService['optimizeHistories'](new AbortController().signal);

			const now = Date.now();
			expect(workflowHistoryRepository.getWorkflowIdsInRange).toHaveBeenCalledWith(
				new Date(now - 26 * Time.hours.toMilliseconds),
				new Date(now - 24 * Time.hours.toMilliseconds),
			);
		});

		it('should trim over the window between trimmingMinimumAge and the time window, anchored to the start of the day in the instance timezone', async () => {
			// 03:00 UTC on 10 November is 04:00 in Berlin, whose day started at 23:00 UTC the day before.
			vi.setSystemTime(new Date('2026-11-10T03:00:00.000Z'));
			const startOfDay = new Date('2026-11-09T23:00:00.000Z');
			const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
			workflowHistoryRepository.getWorkflowIdsInRange.mockResolvedValue([]);
			const { compactingService } = createService(workflowHistoryRepository);

			await compactingService['trimLongRunningHistories'](new AbortController().signal);

			expect(workflowHistoryRepository.getWorkflowIdsInRange).toHaveBeenCalledWith(
				new Date(startOfDay.getTime() - 9 * Time.days.toMilliseconds),
				new Date(startOfDay.getTime() - 7 * Time.days.toMilliseconds),
			);
		});

		it('should read the same trim window for every pass of one day', async () => {
			const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
			workflowHistoryRepository.getWorkflowIdsInRange.mockResolvedValue([]);
			const { compactingService } = createService(workflowHistoryRepository);

			vi.setSystemTime(new Date('2026-11-10T03:00:00.000Z'));
			await compactingService['trimLongRunningHistories'](new AbortController().signal);
			vi.setSystemTime(new Date('2026-11-10T22:59:59.999Z'));
			await compactingService['trimLongRunningHistories'](new AbortController().signal);

			const [first, second] = workflowHistoryRepository.getWorkflowIdsInRange.mock.calls;
			expect(second).toEqual(first);
		});

		it('should move the trim window by one day at midnight in the instance timezone', async () => {
			const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
			workflowHistoryRepository.getWorkflowIdsInRange.mockResolvedValue([]);
			const { compactingService } = createService(workflowHistoryRepository);

			vi.setSystemTime(new Date('2026-11-10T22:59:59.999Z'));
			await compactingService['trimLongRunningHistories'](new AbortController().signal);
			vi.setSystemTime(new Date('2026-11-10T23:00:00.000Z'));
			await compactingService['trimLongRunningHistories'](new AbortController().signal);

			const [[firstStart, firstEnd], [secondStart, secondEnd]] =
				workflowHistoryRepository.getWorkflowIdsInRange.mock.calls;
			expect(secondStart.getTime() - firstStart.getTime()).toBe(Time.days.toMilliseconds);
			expect(secondEnd.getTime() - firstEnd.getTime()).toBe(Time.days.toMilliseconds);
		});

		it.each([
			// At 03:00 UTC it is still the day before in New York.
			['America/New_York', '2026-11-10T03:00:00.000Z', '2026-11-09T05:00:00.000Z'],
			// 25 October 2026 has 25 hours in Berlin; the day still starts at its own midnight.
			['Europe/Berlin', '2026-10-25T03:00:00.000Z', '2026-10-24T22:00:00.000Z'],
		])(
			'should anchor the trim window to the start of the day in %s',
			async (timezone, now, startOfDay) => {
				vi.setSystemTime(new Date(now));
				const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
				workflowHistoryRepository.getWorkflowIdsInRange.mockResolvedValue([]);
				const compactingService = new WorkflowHistoryCompactionService(
					config,
					mock<GlobalConfig>({ generic: { timezone }, workflowHistory: { pruneTime: -1 } }),
					mockLogger(),
					workflowHistoryRepository,
					mock<EventService>(),
				);

				await compactingService['trimLongRunningHistories'](new AbortController().signal);

				const anchorMs = new Date(startOfDay).getTime();
				expect(workflowHistoryRepository.getWorkflowIdsInRange).toHaveBeenCalledWith(
					new Date(anchorMs - 9 * Time.days.toMilliseconds),
					new Date(anchorMs - 7 * Time.days.toMilliseconds),
				);
			},
		);

		it('should keep the optimize window on the clock while the trim window is anchored', async () => {
			vi.setSystemTime(new Date('2026-11-10T03:00:00.000Z'));
			const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
			workflowHistoryRepository.getWorkflowIdsInRange.mockResolvedValue([]);
			const { compactingService } = createService(workflowHistoryRepository);

			await compactingService['optimizeHistories'](new AbortController().signal);
			await compactingService['trimLongRunningHistories'](new AbortController().signal);

			const [[, optimizeEnd], [, trimEnd]] =
				workflowHistoryRepository.getWorkflowIdsInRange.mock.calls;
			expect(optimizeEnd).toEqual(new Date('2026-11-09T03:00:00.000Z'));
			expect(trimEnd).toEqual(new Date('2026-11-02T23:00:00.000Z'));
		});

		it('should keep versions with different versioned settings apart', async () => {
			const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
			workflowHistoryRepository.getWorkflowIdsInRange.mockResolvedValue(['workflow-id']);
			workflowHistoryRepository.pruneHistory.mockResolvedValue({ seen: 0, deleted: 0 });
			const { compactingService } = createService(workflowHistoryRepository);

			await compactingService['optimizeHistories'](new AbortController().signal);

			const skipRules = workflowHistoryRepository.pruneHistory.mock.calls[0][4];
			expect(skipRules).toContain(SKIP_RULES.skipDifferentVersionedSettings);
		});

		it('should not emit telemetry when no workflows are in range', async () => {
			const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
			workflowHistoryRepository.getWorkflowIdsInRange.mockResolvedValue([]);
			const { compactingService, eventService } = createService(workflowHistoryRepository);

			await compactingService['optimizeHistories'](new AbortController().signal);

			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('should emit telemetry when workflows are in range', async () => {
			const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
			workflowHistoryRepository.getWorkflowIdsInRange.mockResolvedValue(['workflow-id']);
			workflowHistoryRepository.pruneHistory.mockResolvedValue({ seen: 5, deleted: 2 });
			const { compactingService, eventService } = createService(workflowHistoryRepository);

			await compactingService['optimizeHistories'](new AbortController().signal);

			expect(eventService.emit).toHaveBeenCalledWith(
				'history-compacted',
				expect.objectContaining({
					workflowsProcessed: 1,
					totalVersionsSeen: 5,
					totalVersionsDeleted: 2,
					errorCount: 0,
				}),
			);
		});
	});

	describe('abort handling', () => {
		// A batch delay long enough that a pass which ignores the abort would hang
		// the test instead of finishing.
		const abortConfig = { ...config, batchSize: 1, batchDelayMs: 60_000 };

		const setupService = (workflowIds: string[]) => {
			const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
			workflowHistoryRepository.getWorkflowIdsInRange.mockResolvedValue(workflowIds);

			const eventService = mock<EventService>();
			const compactingService = new WorkflowHistoryCompactionService(
				abortConfig,
				globalConfig,
				mockLogger(),
				workflowHistoryRepository,
				eventService,
			);

			return { compactingService, workflowHistoryRepository, eventService };
		};

		it('should stop optimizing at the next workflow once the signal aborts', async () => {
			const { compactingService, workflowHistoryRepository, eventService } = setupService([
				'wf1',
				'wf2',
				'wf3',
			]);
			const abort = new AbortController();
			workflowHistoryRepository.pruneHistory.mockImplementation(async () => {
				abort.abort();
				return { seen: 5, deleted: 1 };
			});

			await compactingService.optimizeHistories(abort.signal);

			expect(workflowHistoryRepository.pruneHistory).toHaveBeenCalledTimes(1);
			expect(eventService.emit).toHaveBeenCalledWith(
				'history-compacted',
				expect.objectContaining({ workflowsProcessed: 1, totalVersionsDeleted: 1 }),
			);
		});

		it('should stop trimming at the next workflow once the signal aborts', async () => {
			const { compactingService, workflowHistoryRepository } = setupService(['wf1', 'wf2']);
			const abort = new AbortController();
			workflowHistoryRepository.pruneHistory.mockImplementation(async () => {
				abort.abort();
				return { seen: 5, deleted: 0 };
			});

			await compactingService.trimLongRunningHistories(abort.signal);

			expect(workflowHistoryRepository.pruneHistory).toHaveBeenCalledTimes(1);
		});

		it('should run every workflow when the signal never aborts', async () => {
			const { compactingService, workflowHistoryRepository, eventService } = setupService([
				'wf1',
				'wf2',
			]);
			// `seen` below `batchSize` keeps the pass off the batch delay.
			workflowHistoryRepository.pruneHistory.mockResolvedValue({ seen: 0, deleted: 0 });

			await compactingService.optimizeHistories(new AbortController().signal);

			expect(workflowHistoryRepository.pruneHistory).toHaveBeenCalledTimes(2);
			expect(eventService.emit).toHaveBeenCalledWith(
				'history-compacted',
				expect.objectContaining({ workflowsProcessed: 2 }),
			);
		});
	});

	describe('compactDisposableVersions', () => {
		// A batch delay long enough that a pass which ignores the abort would hang the test.
		const setupService = (workflowIds: string[], batchDelayMs = 60_000) => {
			const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
			workflowHistoryRepository.findWorkflowIdsWithDisposableVersions.mockResolvedValue(
				workflowIds,
			);
			const scopedLogger = mock<Logger>();
			const eventService = mock<EventService>();
			const compactingService = new WorkflowHistoryCompactionService(
				{ ...config, batchSize: 1, batchDelayMs },
				globalConfig,
				mock<Logger>({ scoped: vi.fn().mockReturnValue(scopedLogger) }),
				workflowHistoryRepository,
				eventService,
			);
			return { compactingService, workflowHistoryRepository, scopedLogger, eventService };
		};

		it('should continue with the next workflow after one workflow throws', async () => {
			const { compactingService, workflowHistoryRepository } = setupService(['wf1', 'wf2'], 0);
			workflowHistoryRepository.compactDisposableVersions
				.mockRejectedValueOnce(new Error('locked'))
				.mockResolvedValueOnce({ seen: 0, deleted: 0 });

			await compactingService.compactDisposableVersions(new AbortController().signal);

			expect(
				workflowHistoryRepository.compactDisposableVersions.mock.calls.map(([id]) => id),
			).toEqual(['wf1', 'wf2']);
		});

		it('should stop at the next workflow once the signal aborts', async () => {
			const { compactingService, workflowHistoryRepository } = setupService(['wf1', 'wf2']);
			const abort = new AbortController();
			workflowHistoryRepository.compactDisposableVersions.mockImplementation(async () => {
				abort.abort();
				return { seen: 5, deleted: 1 };
			});

			await compactingService.compactDisposableVersions(abort.signal);

			expect(workflowHistoryRepository.compactDisposableVersions).toHaveBeenCalledTimes(1);
		});

		it('should skip a run that overlaps a running one', async () => {
			const { compactingService, workflowHistoryRepository } = setupService(['wf1']);
			let finishFirst = () => {};
			workflowHistoryRepository.compactDisposableVersions.mockImplementation(
				async () =>
					await new Promise((resolve) => {
						finishFirst = () => resolve({ seen: 0, deleted: 0 });
					}),
			);

			const first = compactingService.compactDisposableVersions(new AbortController().signal);
			await vi.waitFor(() =>
				expect(workflowHistoryRepository.compactDisposableVersions).toHaveBeenCalled(),
			);
			await compactingService.compactDisposableVersions(new AbortController().signal);
			finishFirst();
			await first;

			expect(workflowHistoryRepository.compactDisposableVersions).toHaveBeenCalledTimes(1);
		});

		it('should pass the minimum age and the disposable rules', async () => {
			const { compactingService, workflowHistoryRepository } = setupService(['wf1']);
			workflowHistoryRepository.compactDisposableVersions.mockResolvedValue({
				seen: 0,
				deleted: 0,
			});
			const { signal } = new AbortController();

			await compactingService.compactDisposableVersions(signal);

			const anHourAgo = new Date(Date.now() - Time.hours.toMilliseconds);
			expect(workflowHistoryRepository.findWorkflowIdsWithDisposableVersions).toHaveBeenCalledWith(
				anHourAgo,
			);
			expect(workflowHistoryRepository.compactDisposableVersions).toHaveBeenCalledWith(
				'wf1',
				anHourAgo,
				disposableRules,
				disposableSkipRules,
				signal,
			);
		});

		it('should log one info line with the counts and emit no event when it deletes a version', async () => {
			const { compactingService, workflowHistoryRepository, scopedLogger, eventService } =
				setupService(['wf1'], 0);
			workflowHistoryRepository.compactDisposableVersions.mockResolvedValue({
				seen: 5,
				deleted: 3,
			});

			await compactingService.compactDisposableVersions(new AbortController().signal);

			expect(scopedLogger.info).toHaveBeenCalledExactlyOnceWith(
				expect.any(String),
				expect.objectContaining({
					workflowsProcessed: 1,
					totalVersionsSeen: 5,
					totalVersionsDeleted: 3,
					errorCount: 0,
					aborted: false,
				}),
			);
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('should not wait between workflows from which it deletes nothing', async () => {
			const { compactingService, workflowHistoryRepository } = setupService(['wf1', 'wf2', 'wf3']);
			workflowHistoryRepository.compactDisposableVersions.mockResolvedValue({
				seen: 1_000,
				deleted: 0,
			});
			const abort = new AbortController();

			const pass = compactingService.compactDisposableVersions(abort.signal);

			await vi.waitFor(
				() => expect(workflowHistoryRepository.compactDisposableVersions).toHaveBeenCalledTimes(3),
				{ timeout: 1_000 },
			);
			abort.abort();
			await pass;
		});

		it('should log no info line when it deletes nothing', async () => {
			const { compactingService, workflowHistoryRepository, scopedLogger } = setupService(
				['wf1'],
				0,
			);
			workflowHistoryRepository.compactDisposableVersions.mockResolvedValue({
				seen: 5,
				deleted: 0,
			});

			await compactingService.compactDisposableVersions(new AbortController().signal);

			expect(scopedLogger.info).not.toHaveBeenCalled();
		});
	});
});
