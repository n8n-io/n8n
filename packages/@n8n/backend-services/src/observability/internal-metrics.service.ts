import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import type { SpanContext } from '@opentelemetry/api';

export type MetricAttributes = Record<string, string | number | boolean>;

export interface DistributionOptions {
	unit: 'millisecond' | 'byte';
	/** Do not add message content or user data. */
	attributes: MetricAttributes;
	/** The span that the value belongs to, so that an engineer can go from the metric to its trace. */
	spanContext?: SpanContext;
}

export type CountOptions = Pick<DistributionOptions, 'attributes'>;

/** The place that metrics go to. Only the implementation knows the vendor. */
export interface InternalMetricsSink {
	distribution(name: string, value: number, options: DistributionOptions): void;
	/** Adds one to a counter. */
	count(name: string, options: CountOptions): void;
}

/** Metrics about n8n's own features, for n8n engineers. Without a sink, it does nothing. */
@Service()
export class InternalMetrics {
	private sink?: InternalMetricsSink;

	constructor(private readonly logger: Logger) {}

	setSink(sink: InternalMetricsSink | undefined): void {
		this.sink = sink;
	}

	get hasSink(): boolean {
		return this.sink !== undefined;
	}

	distribution(name: string, value: number, options: DistributionOptions): void {
		this.send(name, (sink) => sink.distribution(name, value, options));
	}

	count(name: string, options: CountOptions): void {
		this.send(name, (sink) => sink.count(name, options));
	}

	/** A metric must never fail the work that it measures. */
	private send(name: string, record: (sink: InternalMetricsSink) => void): void {
		if (!this.sink) return;
		try {
			record(this.sink);
		} catch (error) {
			this.logger.warn('Could not record an internal metric', {
				metric: name,
				error: getErrorMessage(error),
			});
		}
	}
}
