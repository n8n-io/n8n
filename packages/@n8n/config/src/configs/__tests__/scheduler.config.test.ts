import { Container } from '@n8n/di';

import { GlobalConfig } from '../../index';

describe('SchedulerConfig', () => {
	beforeEach(() => {
		Container.reset();
		vi.unstubAllEnvs();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('defaults', () => {
		it('should be enabled by default', () => {
			const { scheduler } = Container.get(GlobalConfig);

			expect(scheduler.enabled).toBe(true);
		});

		it('should use default tunables', () => {
			const { scheduler } = Container.get(GlobalConfig);

			expect(scheduler.materializationWindowSeconds).toBe(60);
			expect(scheduler.materializationIntervalSeconds).toBe(10);
			expect(scheduler.executorIntervalSeconds).toBe(5);
			expect(scheduler.claimBatchSize).toBe(100);
			expect(scheduler.reaperIntervalSeconds).toBe(30);
			expect(scheduler.reaperBatchSize).toBe(100);
			expect(scheduler.leaseDurationSeconds).toBe(60);
			expect(scheduler.retentionSeconds).toBe(24 * 60 * 60);
			expect(scheduler.failedRetentionSeconds).toBe(7 * 24 * 60 * 60);
			expect(scheduler.retentionIntervalSeconds).toBe(60 * 60);
			expect(scheduler.jitterRatio).toBe(0.1);
			expect(scheduler.materializationTimeoutSeconds).toBe(60);
			expect(scheduler.executorTimeoutSeconds).toBe(60);
			expect(scheduler.reaperTimeoutSeconds).toBe(60);
			expect(scheduler.retentionTimeoutSeconds).toBe(5 * 60);
			expect(scheduler.maxConcurrentPasses).toBe(10);
			expect(scheduler.triggerNodeMode).toBe('new');
			expect(scheduler.maxAttempts).toBe(5);
			expect(scheduler.taskTimeoutSeconds).toBe(300);
			expect(scheduler.enabledForPollTriggers).toBe(true);
			expect(scheduler.durableCursorsEnabled).toBe(true);
			expect(scheduler.pollTimeoutSeconds).toBe(45);
			expect(scheduler.enabledForSystemTasks).toBe(true);
			expect(scheduler.enabledForAgentTasks).toBe(true);
		});
	});

	describe('env overrides', () => {
		it('should disable via env', () => {
			vi.stubEnv('N8N_SCHEDULER_ENABLED', 'false');

			const { scheduler } = Container.get(GlobalConfig);

			expect(scheduler.enabled).toBe(false);
		});

		it('should disable poll triggers via env', () => {
			vi.stubEnv('N8N_SCHEDULER_POLL_TRIGGERS_ENABLED', 'false');

			const { scheduler } = Container.get(GlobalConfig);

			expect(scheduler.enabledForPollTriggers).toBe(false);
		});

		it('should disable system tasks via env', () => {
			vi.stubEnv('N8N_SCHEDULER_SYSTEM_TASKS_ENABLED', 'false');

			const { scheduler } = Container.get(GlobalConfig);

			expect(scheduler.enabledForSystemTasks).toBe(false);
		});

		it('should disable agent tasks via env', () => {
			vi.stubEnv('N8N_SCHEDULER_AGENT_TASKS_ENABLED', 'false');

			const { scheduler } = Container.get(GlobalConfig);

			expect(scheduler.enabledForAgentTasks).toBe(false);
		});

		it('should disable durable cursors via env', () => {
			vi.stubEnv('N8N_POLLER_DURABLE_CURSORS_ENABLED', 'false');

			const { scheduler } = Container.get(GlobalConfig);

			expect(scheduler.durableCursorsEnabled).toBe(false);
		});

		it('should allow the legacy trigger node mode via env', () => {
			vi.stubEnv('N8N_SCHEDULER_TRIGGER_NODE_MODE', 'legacy');

			const { scheduler } = Container.get(GlobalConfig);

			expect(scheduler.triggerNodeMode).toBe('legacy');
		});

		it('should override each tunable from env', () => {
			vi.stubEnv('N8N_SCHEDULER_MATERIALIZATION_WINDOW', '120');
			vi.stubEnv('N8N_SCHEDULER_MATERIALIZATION_INTERVAL', '20');
			vi.stubEnv('N8N_SCHEDULER_EXECUTOR_INTERVAL', '2');
			vi.stubEnv('N8N_SCHEDULER_REAPER_INTERVAL', '45');
			vi.stubEnv('N8N_SCHEDULER_LEASE_DURATION', '90');
			vi.stubEnv('N8N_SCHEDULER_RETENTION', '43200');
			vi.stubEnv('N8N_SCHEDULER_FAILED_RETENTION', '86400');
			vi.stubEnv('N8N_SCHEDULER_RETENTION_INTERVAL', '600');
			vi.stubEnv('N8N_SCHEDULER_JITTER_RATIO', '0.25');
			vi.stubEnv('N8N_SCHEDULER_MATERIALIZATION_TIMEOUT', '30');
			vi.stubEnv('N8N_SCHEDULER_EXECUTOR_TIMEOUT', '15');
			vi.stubEnv('N8N_SCHEDULER_REAPER_TIMEOUT', '45');
			vi.stubEnv('N8N_SCHEDULER_RETENTION_TIMEOUT', '120');
			vi.stubEnv('N8N_SCHEDULER_MAX_CONCURRENT_PASSES', '4');
			vi.stubEnv('N8N_SCHEDULER_MAX_ATTEMPTS', '3');
			vi.stubEnv('N8N_SCHEDULER_TASK_TIMEOUT_SECONDS', '600');
			vi.stubEnv('N8N_SCHEDULER_POLL_TRIGGERS_ENABLED', 'true');
			vi.stubEnv('N8N_SCHEDULER_POLL_TIMEOUT', '30');
			vi.stubEnv('N8N_SCHEDULER_SYSTEM_TASKS_ENABLED', 'true');

			const { scheduler } = Container.get(GlobalConfig);

			expect(scheduler.materializationWindowSeconds).toBe(120);
			expect(scheduler.materializationIntervalSeconds).toBe(20);
			expect(scheduler.executorIntervalSeconds).toBe(2);
			expect(scheduler.reaperIntervalSeconds).toBe(45);
			expect(scheduler.leaseDurationSeconds).toBe(90);
			expect(scheduler.retentionSeconds).toBe(43200);
			expect(scheduler.failedRetentionSeconds).toBe(86400);
			expect(scheduler.retentionIntervalSeconds).toBe(600);
			expect(scheduler.jitterRatio).toBe(0.25);
			expect(scheduler.materializationTimeoutSeconds).toBe(30);
			expect(scheduler.executorTimeoutSeconds).toBe(15);
			expect(scheduler.reaperTimeoutSeconds).toBe(45);
			expect(scheduler.retentionTimeoutSeconds).toBe(120);
			expect(scheduler.maxConcurrentPasses).toBe(4);
			expect(scheduler.maxAttempts).toBe(3);
			expect(scheduler.taskTimeoutSeconds).toBe(600);
			expect(scheduler.enabledForPollTriggers).toBe(true);
			expect(scheduler.pollTimeoutSeconds).toBe(30);
			expect(scheduler.enabledForSystemTasks).toBe(true);
		});

		it('should fall back to the default poll timeout when the value exceeds one day', () => {
			vi.spyOn(console, 'warn').mockImplementation(() => {});
			vi.stubEnv('N8N_SCHEDULER_POLL_TIMEOUT', '86401');

			const { scheduler } = Container.get(GlobalConfig);

			expect(scheduler.pollTimeoutSeconds).toBe(45);
		});

		it('should fall back to the default task timeout when the value exceeds the timer limit', () => {
			vi.spyOn(console, 'warn').mockImplementation(() => {});
			vi.stubEnv('N8N_SCHEDULER_TASK_TIMEOUT_SECONDS', '2147484');

			const { scheduler } = Container.get(GlobalConfig);

			expect(scheduler.taskTimeoutSeconds).toBe(300);
		});
	});
});
