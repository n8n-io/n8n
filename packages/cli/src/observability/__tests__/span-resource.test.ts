import { resourceFromAttributes } from '@opentelemetry/resources';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-base';
import { mock } from 'vitest-mock-extended';

import { withResource } from '../span-resource';

describe('withResource', () => {
	it("replaces the resource and gives the span's own attributes object", () => {
		const original = mock<ReadableSpan>({ attributes: { 'feature.key': 'search' } });
		const resource = resourceFromAttributes({ 'service.name': 'n8n' });

		const span = withResource(original, resource);

		expect(span.resource).toBe(resource);
		expect(span.attributes).toBe(original.attributes);
	});
});
