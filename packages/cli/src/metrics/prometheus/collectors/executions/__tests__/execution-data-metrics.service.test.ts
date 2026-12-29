import type { EventService } from '@n8n/backend-services';
import type { Mock } from 'vitest';
import { mockInstance } from '@n8n/backend-test-utils';
import { PrometheusMetricsConfig } from '@n8n/config';
import { mock } from 'vitest-mock-extended';
import type { StorageConfig } from 'n8n-core';
import promClient from 'prom-client';

import { DURATION_BUCKETS_SECONDS, SIZE_BUCKETS_BYTES } from '@/metrics/prometheus/constant';

import { PrometheusExecutionDataMetricsService } from '../execution-data-metrics.service';

vi.mock('prom-client');

describe('PrometheusExecutionDataMetricsService', () => {
	const config = mockInstance(PrometheusMetricsConfig, {
		prefix: 'n8n_',
		includeExecutionDataMetrics: true,
		includeWorkflowIdLabel: false,
	});
	const eventService = mock<EventService>();
	const storageConfig = mock<StorageConfig>({ modeTag: 'db' });
	let service: PrometheusExecutionDataMetricsService;
	let mockCounterInc: Mock;
	let mockGaugeSet: Mock;
	let mockHistogramObserve: Mock;

	function getEventHandler(eventName: string) {
		return eventService.on.mock.calls.find((c) => c[0] === eventName)?.[1];
	}

	beforeEach(() => {
		Object.assign(config, {
			prefix: 'n8n_',
			includeExecutionDataMetrics: true,
			includeWorkflowIdLabel: false,
		});
		Object.assign(storageConfig, { modeTag: 'db' });
		service = new PrometheusExecutionDataMetricsService(config, eventService, storageConfig);
		mockCounterInc = vi.fn();
		promClient.Counter.prototype.inc = mockCounterInc;
		mockGaugeSet = vi.fn();
		promClient.Gauge.prototype.set = mockGaugeSet;
		mockHistogramObserve = vi.fn();
		promClient.Histogram.prototype.observe = mockHistogramObserve;
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	describe('enabled', () => {
		it('should be true when includeExecutionDataMetrics is true', () => {
			config.includeExecutionDataMetrics = true;
			expect(service.enabled).toBe(true);
		});

		it('should be false when includeExecutionDataMetrics is false', () => {
			config.includeExecutionDataMetrics = false;
			expect(service.enabled).toBe(false);
		});
	});

	describe('init', () => {
		it('should create execution_data_reads_total counter', () => {
			service.init();

			expect(promClient.Counter).toHaveBeenCalledWith({
				name: 'n8n_execution_data_reads_total',
				help: 'Total number of execution data reads.',
				labelNames: ['mode', 'result'],
			});
		});

		it('should create execution_data_writes_total counter', () => {
			service.init();

			expect(promClient.Counter).toHaveBeenCalledWith({
				name: 'n8n_execution_data_writes_total',
				help: 'Total number of execution data writes.',
				labelNames: ['mode', 'result'],
			});
		});

		it('should create execution_data_unreadable_bundles_total counter', () => {
			service.init();

			expect(promClient.Counter).toHaveBeenCalledWith({
				name: 'n8n_execution_data_unreadable_bundles_total',
				help: 'Total number of execution data bundles that were missing or corrupt on read.',
				labelNames: ['mode'],
			});
		});

		it('should create execution_data_read_duration_seconds histogram with DURATION_BUCKETS_SECONDS', () => {
			service.init();

			expect(promClient.Histogram).toHaveBeenCalledWith({
				name: 'n8n_execution_data_read_duration_seconds',
				help: 'Execution data read duration in seconds (fetch + deserialize).',
				labelNames: ['mode'],
				buckets: DURATION_BUCKETS_SECONDS,
			});
		});

		it('should create execution_data_write_duration_seconds histogram with DURATION_BUCKETS_SECONDS', () => {
			service.init();

			expect(promClient.Histogram).toHaveBeenCalledWith({
				name: 'n8n_execution_data_write_duration_seconds',
				help: 'Execution data write duration in seconds.',
				labelNames: ['mode'],
				buckets: DURATION_BUCKETS_SECONDS,
			});
		});

		it('should create execution_data_write_size_bytes histogram with SIZE_BUCKETS_BYTES', () => {
			service.init();

			expect(promClient.Histogram).toHaveBeenCalledWith({
				name: 'n8n_execution_data_write_size_bytes',
				help: 'Logical byte size of the JSON execution data bundle written (excludes binary data).',
				labelNames: ['mode'],
				buckets: SIZE_BUCKETS_BYTES,
			});
		});

		it('should create execution_data_write_bytes_total counter with only the mode label by default', () => {
			service.init();

			expect(promClient.Counter).toHaveBeenCalledWith({
				name: 'n8n_execution_data_write_bytes_total',
				help: 'Total execution data bytes written, by storage mode.',
				labelNames: ['mode'],
			});
		});

		it('should create execution_data_write_bytes_total counter with workflow_id label when includeWorkflowIdLabel is true', () => {
			config.includeWorkflowIdLabel = true;
			service.init();

			expect(promClient.Counter).toHaveBeenCalledWith({
				name: 'n8n_execution_data_write_bytes_total',
				help: 'Total execution data bytes written, by storage mode.',
				labelNames: ['mode', 'workflow_id'],
			});
		});

		it('should create execution_data_storage_mode gauge', () => {
			service.init();

			expect(promClient.Gauge).toHaveBeenCalledWith({
				name: 'n8n_execution_data_storage_mode',
				help: 'Configured execution data storage mode (1 for the active mode, 0 otherwise).',
				labelNames: ['mode'],
			});
		});

		it('should seed reads and writes counters with all mode+result combinations at 0', () => {
			service.init();

			expect(mockCounterInc).toHaveBeenCalledWith({ mode: 'db', result: 'success' }, 0);
			expect(mockCounterInc).toHaveBeenCalledWith({ mode: 'db', result: 'failure' }, 0);
			expect(mockCounterInc).toHaveBeenCalledWith({ mode: 'fs', result: 'success' }, 0);
			expect(mockCounterInc).toHaveBeenCalledWith({ mode: 'fs', result: 'failure' }, 0);
			expect(mockCounterInc).toHaveBeenCalledWith({ mode: 's3', result: 'success' }, 0);
			expect(mockCounterInc).toHaveBeenCalledWith({ mode: 's3', result: 'failure' }, 0);
		});

		it('should seed unreadable bundles counter for each mode at 0', () => {
			service.init();

			expect(mockCounterInc).toHaveBeenCalledWith({ mode: 'db' }, 0);
			expect(mockCounterInc).toHaveBeenCalledWith({ mode: 'fs' }, 0);
			expect(mockCounterInc).toHaveBeenCalledWith({ mode: 's3' }, 0);
		});

		it('should set storage mode gauge with db=0, fs=0, s3=0, and configured modeTag=1', () => {
			Object.assign(storageConfig, { modeTag: 'db' });
			service.init();

			expect(mockGaugeSet).toHaveBeenCalledWith({ mode: 'db' }, 0);
			expect(mockGaugeSet).toHaveBeenCalledWith({ mode: 'fs' }, 0);
			expect(mockGaugeSet).toHaveBeenCalledWith({ mode: 's3' }, 0);
			expect(mockGaugeSet).toHaveBeenCalledWith({ mode: 'db' }, 1);
		});

		it('should set storage mode gauge with fs=1 when modeTag is fs', () => {
			Object.assign(storageConfig, { modeTag: 'fs' });
			service.init();

			expect(mockGaugeSet).toHaveBeenCalledWith({ mode: 'db' }, 0);
			expect(mockGaugeSet).toHaveBeenCalledWith({ mode: 'fs' }, 0);
			expect(mockGaugeSet).toHaveBeenCalledWith({ mode: 'fs' }, 1);
		});

		it('should set storage mode gauge with s3=1 when modeTag is s3', () => {
			Object.assign(storageConfig, { modeTag: 's3' });
			service.init();

			expect(mockGaugeSet).toHaveBeenCalledWith({ mode: 'db' }, 0);
			expect(mockGaugeSet).toHaveBeenCalledWith({ mode: 'fs' }, 0);
			expect(mockGaugeSet).toHaveBeenCalledWith({ mode: 's3' }, 0);
			expect(mockGaugeSet).toHaveBeenCalledWith({ mode: 's3' }, 1);
		});
	});

	describe('execution-data-read event handler', () => {
		it('should increment reads counter with mode and result:success on success', () => {
			service.init();
			const handler = getEventHandler('execution-data-read');

			expect(handler).toBeDefined();

			handler!({ mode: 'db', durationMs: 200, success: true, unreadableBundles: 0 });

			expect(mockCounterInc).toHaveBeenCalledWith({ mode: 'db', result: 'success' }, 1);
		});

		it('should observe read histogram with duration in seconds on success', () => {
			service.init();
			const handler = getEventHandler('execution-data-read');

			expect(handler).toBeDefined();

			handler!({ mode: 'db', durationMs: 200, success: true, unreadableBundles: 0 });

			expect(mockHistogramObserve).toHaveBeenCalledWith({ mode: 'db' }, 0.2);
		});

		it('should increment reads counter with result:failure on failure', () => {
			service.init();
			const handler = getEventHandler('execution-data-read');

			expect(handler).toBeDefined();

			handler!({ mode: 'fs', durationMs: 50, success: false, unreadableBundles: 0 });

			expect(mockCounterInc).toHaveBeenCalledWith({ mode: 'fs', result: 'failure' }, 1);
		});

		it('should NOT observe read histogram on failure', () => {
			service.init();
			const handler = getEventHandler('execution-data-read');

			expect(handler).toBeDefined();

			handler!({ mode: 'db', durationMs: 50, success: false, unreadableBundles: 0 });

			expect(mockHistogramObserve).not.toHaveBeenCalled();
		});

		it('should increment unreadable bundles counter when unreadableBundles > 0', () => {
			service.init();
			const handler = getEventHandler('execution-data-read');

			expect(handler).toBeDefined();

			handler!({ mode: 'fs', durationMs: 5, success: true, unreadableBundles: 3 });

			expect(mockCounterInc).toHaveBeenCalledWith({ mode: 'fs' }, 3);
		});

		it('should NOT increment unreadable bundles counter when unreadableBundles == 0', () => {
			service.init();
			// Capture the handler before clearing mocks
			const handler = getEventHandler('execution-data-read');
			// Reset after seeding to isolate event handler behavior from seeding calls
			vi.clearAllMocks();

			expect(handler).toBeDefined();

			handler!({ mode: 'db', durationMs: 5, success: true, unreadableBundles: 0 });

			// The unreadable bundles counter inc uses a single {mode} label (no 'result').
			// It should NOT be called when unreadableBundles == 0.
			const incCalls = mockCounterInc.mock.calls as Array<
				[Record<string, unknown> | null, number?]
			>;
			const unreadableCalls = incCalls.filter(
				(c) =>
					c[0] !== null &&
					typeof c[0] === 'object' &&
					Object.keys(c[0]).length === 1 &&
					'mode' in c[0],
			);
			expect(unreadableCalls).toHaveLength(0);
		});
	});

	describe('execution-data-write event handler', () => {
		it('should increment writes counter with mode and result:success on success', () => {
			service.init();
			const handler = getEventHandler('execution-data-write');

			expect(handler).toBeDefined();

			handler!({
				mode: 'db',
				workflowId: 'wf-1',
				durationMs: 100,
				success: true,
				jsonSizeBytes: 2048,
			});

			expect(mockCounterInc).toHaveBeenCalledWith({ mode: 'db', result: 'success' }, 1);
		});

		it('should observe write histogram with duration in seconds on success', () => {
			service.init();
			const handler = getEventHandler('execution-data-write');

			expect(handler).toBeDefined();

			handler!({
				mode: 'db',
				workflowId: 'wf-1',
				durationMs: 100,
				success: true,
				jsonSizeBytes: 2048,
			});

			expect(mockHistogramObserve).toHaveBeenCalledWith({ mode: 'db' }, 0.1);
		});

		it('should observe write size histogram with jsonSizeBytes on success', () => {
			service.init();
			const handler = getEventHandler('execution-data-write');

			expect(handler).toBeDefined();

			handler!({
				mode: 'db',
				workflowId: 'wf-1',
				durationMs: 100,
				success: true,
				jsonSizeBytes: 2048,
			});

			expect(mockHistogramObserve).toHaveBeenCalledWith({ mode: 'db' }, 2048);
		});

		it('should increment write bytes counter by jsonSizeBytes with only the mode label by default', () => {
			service.init();
			const handler = getEventHandler('execution-data-write');

			expect(handler).toBeDefined();

			handler!({
				mode: 'db',
				workflowId: 'wf-1',
				durationMs: 100,
				success: true,
				jsonSizeBytes: 2048,
			});

			expect(mockCounterInc).toHaveBeenCalledWith({ mode: 'db' }, 2048);
			expect(mockCounterInc).not.toHaveBeenCalledWith(
				expect.objectContaining({ workflow_id: expect.anything() }),
				expect.anything(),
			);
		});

		it('should increment write bytes counter with workflow_id label when includeWorkflowIdLabel is true', () => {
			config.includeWorkflowIdLabel = true;
			service.init();
			const handler = getEventHandler('execution-data-write');

			expect(handler).toBeDefined();

			handler!({
				mode: 'fs',
				workflowId: 'wf-1',
				durationMs: 100,
				success: true,
				jsonSizeBytes: 4096,
			});

			expect(mockCounterInc).toHaveBeenCalledWith({ mode: 'fs', workflow_id: 'wf-1' }, 4096);
		});

		it('should increment writes counter with result:failure on failure', () => {
			service.init();
			const handler = getEventHandler('execution-data-write');

			expect(handler).toBeDefined();

			handler!({
				mode: 'fs',
				workflowId: 'wf-1',
				durationMs: 10,
				success: false,
				jsonSizeBytes: 0,
			});

			expect(mockCounterInc).toHaveBeenCalledWith({ mode: 'fs', result: 'failure' }, 1);
		});

		it('should NOT observe write histogram on failure', () => {
			service.init();
			const handler = getEventHandler('execution-data-write');

			expect(handler).toBeDefined();

			handler!({
				mode: 'db',
				workflowId: 'wf-1',
				durationMs: 10,
				success: false,
				jsonSizeBytes: 0,
			});

			expect(mockHistogramObserve).not.toHaveBeenCalled();
		});

		it('should NOT increment write bytes counter on failure', () => {
			service.init();
			// Capture the handler before clearing mocks
			const handler = getEventHandler('execution-data-write');
			// Reset after seeding to isolate event handler behavior from seeding calls
			vi.clearAllMocks();

			expect(handler).toBeDefined();

			handler!({
				mode: 'fs',
				workflowId: 'wf-1',
				durationMs: 10,
				success: false,
				jsonSizeBytes: 0,
			});

			// Only the writes counter (mode + result) increments; the bytes counter stays untouched.
			expect(mockCounterInc).toHaveBeenCalledTimes(1);
			expect(mockCounterInc).toHaveBeenCalledWith({ mode: 'fs', result: 'failure' }, 1);
		});
	});
});
