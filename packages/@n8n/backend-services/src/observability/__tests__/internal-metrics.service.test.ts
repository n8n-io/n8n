import type { Logger } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import { InternalMetrics } from '../internal-metrics.service';

describe('InternalMetrics', () => {
	const options = { unit: 'millisecond', attributes: { kind: 'workflow' } } as const;

	it('does nothing without a sink', () => {
		const logger = mock<Logger>();

		new InternalMetrics(logger).distribution('mcp.tool.duration', 12, options);

		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('does not fail the caller when the sink throws', () => {
		const logger = mock<Logger>();
		const metrics = new InternalMetrics(logger);
		metrics.setSink({
			distribution: () => {
				throw new Error('no connection');
			},
			count: () => {},
		});

		expect(() => metrics.distribution('mcp.tool.duration', 12, options)).not.toThrow();
		expect(logger.warn).toHaveBeenCalledWith('Could not record an internal metric', {
			metric: 'mcp.tool.duration',
			error: 'no connection',
		});
	});
});
