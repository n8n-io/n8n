import { DURATION_BUCKETS_SECONDS } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { PrometheusMetricsConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import type {
	PrometheusMetricsCollector,
	PrometheusMetricsCollectorOptions,
} from '@n8n/decorators';
import { Service } from '@n8n/di';

@Service()
export class PrometheusCodeSandboxMetricsService implements PrometheusMetricsCollector {
	readonly enabled = true;

	constructor(
		private readonly config: PrometheusMetricsConfig,
		private readonly eventService: EventService,
	) {}

	init({ promClient }: PrometheusMetricsCollectorOptions) {
		const prefix = `${this.config.prefix}code_sandbox_`;
		const tasks = new promClient.Counter({
			name: `${prefix}tasks_total`,
			help: 'Total number of completed code sandbox tasks by final outcome.',
			labelNames: ['outcome'],
		});
		const errors = new promClient.Counter({
			name: `${prefix}task_errors_total`,
			help: 'Total number of failed code sandbox tasks by error code.',
			labelNames: ['code'],
		});
		const duration = new promClient.Histogram({
			name: `${prefix}task_duration_seconds`,
			help: 'Duration of a code sandbox task in seconds, including retries and result handling.',
			buckets: DURATION_BUCKETS_SECONDS,
		});
		const phaseDuration = new promClient.Histogram({
			name: `${prefix}task_phase_duration_seconds`,
			help: 'Time in seconds that a code sandbox task spent in each phase across all attempts.',
			labelNames: ['phase'],
			buckets: DURATION_BUCKETS_SECONDS,
		});
		const inputs = new promClient.Counter({
			name: `${prefix}task_inputs_total`,
			help: 'Task inputs by fallback reason and size limit rejection.',
			labelNames: ['fallback_reason', 'rejected'],
		});
		const inputBytes = new promClient.Histogram({
			name: `${prefix}task_input_bytes`,
			help: 'Serialized task input size in bytes before submission, including measured rejections.',
			// Bucket limits: 1 KiB, 16 KiB, 256 KiB, 1 MiB, 4 MiB, 16 MiB, 32 MiB, 64 MiB.
			buckets: [1024, 16384, 262144, 1048576, 4194304, 16777216, 33554432, 67108864],
		});
		const retries = new promClient.Histogram({
			name: `${prefix}task_429_retries`,
			help: 'Number of resubmissions per code sandbox task after HTTP 429 responses.',
			buckets: [0, 1, 2, 3, 5, 10, 20, 50, 100],
		});

		this.eventService.on('code-sandbox-task-finished', (task) => {
			tasks.inc({ outcome: task.outcome });
			if (task.input) {
				inputs.inc({
					fallback_reason: task.input.fallbackReason,
					rejected: String(task.input.rejected),
				});
				if (task.input.bytes !== undefined) inputBytes.observe(task.input.bytes);
			}
			if (task.outcome === 'user_error' || task.outcome === 'system_error') {
				errors.inc({ code: task.errorCode });
			}
			duration.observe(task.durationMs / Time.seconds.toMilliseconds);
			retries.observe(task.retries);
			for (const [phase, ms] of Object.entries(task.phasesMs)) {
				phaseDuration.observe({ phase }, ms / Time.seconds.toMilliseconds);
			}
		});
	}
}
