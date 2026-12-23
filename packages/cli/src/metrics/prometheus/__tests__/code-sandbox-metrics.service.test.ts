import { EventService } from '@n8n/backend-services';
import { CodeExecutionConfig, PrometheusMetricsConfig } from '@n8n/config';
import promClient from 'prom-client';

import { PrometheusCodeSandboxMetricsService } from '../code-sandbox-metrics.service';

describe('PrometheusCodeSandboxMetricsService', () => {
	let eventService: EventService;
	let codeExecution: CodeExecutionConfig;
	let service: PrometheusCodeSandboxMetricsService;

	beforeEach(() => {
		eventService = new EventService();
		codeExecution = new CodeExecutionConfig();
		codeExecution.backend = 'sandbox';
		const config = new PrometheusMetricsConfig();
		config.prefix = 'test_';
		service = new PrometheusCodeSandboxMetricsService(config, codeExecution, eventService);
	});

	afterEach(() => {
		promClient.register.clear();
	});

	it('only enables the collector for the sandbox backend', () => {
		expect(service.enabled).toBe(true);
		codeExecution.backend = 'task-runners';
		expect(service.enabled).toBe(false);
	});

	it('counts a task that recovers after retries once and exports measured phases in seconds', async () => {
		service.init();
		eventService.emit('code-sandbox-task-finished', {
			outcome: 'success',
			durationMs: 1250,
			phasesMs: { send: 250, wait: 0, run: 1000 },
			retries: 2,
			input: { selection: 'selected', bytes: 1024, rejected: false },
		});

		const metrics = await promClient.register.metrics();
		expect(metrics).toContain('test_code_sandbox_tasks_total{outcome="success"} 1');
		expect(metrics).not.toContain('test_code_sandbox_task_errors_total{');
		expect(metrics).toContain('test_code_sandbox_task_duration_seconds_sum 1.25');
		expect(metrics).toContain(
			'test_code_sandbox_task_phase_duration_seconds_sum{phase="send"} 0.25',
		);
		expect(metrics).toContain(
			'test_code_sandbox_task_phase_duration_seconds_count{phase="wait"} 1',
		);
		expect(metrics).not.toContain('phase="outputs"');
		expect(metrics).toContain('test_code_sandbox_task_429_retries_count 1');
		expect(metrics).toContain('test_code_sandbox_task_429_retries_sum 2');
		expect(metrics).toContain('test_code_sandbox_task_input_bytes_count 1');
		expect(metrics).toContain('test_code_sandbox_task_input_bytes_sum 1024');
		expect(metrics).toContain(
			'test_code_sandbox_task_inputs_total{selection="selected",rejected="false"} 1',
		);
	});

	it('counts rejected inputs without a known size but does not report zero bytes', async () => {
		service.init();
		eventService.emit('code-sandbox-task-finished', {
			outcome: 'user_error',
			errorCode: 'user_error',
			durationMs: 1,
			phasesMs: {},
			retries: 0,
			input: { selection: 'parse_error', rejected: true },
		});
		const metrics = await promClient.register.metrics();
		expect(metrics).toContain(
			'test_code_sandbox_task_inputs_total{selection="parse_error",rejected="true"} 1',
		);
		expect(metrics).toContain('test_code_sandbox_task_input_bytes_count 0');
	});

	it('counts failures by code but excludes cancellations and records zero retries', async () => {
		service.init();
		const timings = { durationMs: 100, phasesMs: {}, retries: 0 };
		eventService.emit('code-sandbox-task-finished', {
			...timings,
			outcome: 'user_error',
			errorCode: 'user_error',
		});
		eventService.emit('code-sandbox-task-finished', {
			...timings,
			outcome: 'system_error',
			errorCode: 'crashed',
		});
		eventService.emit('code-sandbox-task-finished', { ...timings, outcome: 'cancelled' });

		const metrics = await promClient.register.metrics();
		expect(metrics).toContain('test_code_sandbox_tasks_total{outcome="cancelled"} 1');
		const errors = metrics
			.split('\n')
			.filter((line) => line.startsWith('test_code_sandbox_task_errors_total{'));
		expect(errors).toEqual([
			'test_code_sandbox_task_errors_total{code="user_error"} 1',
			'test_code_sandbox_task_errors_total{code="crashed"} 1',
		]);
		expect(metrics).toContain('test_code_sandbox_task_429_retries_bucket{le="0"} 3');
	});
});
