import type { Attributes } from '@opentelemetry/api';
import type { Resource } from '@opentelemetry/resources';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-base';

export function withResource(
	span: ReadableSpan,
	resource: Resource,
	extraAttributes: Attributes = {},
): ReadableSpan {
	return new Proxy(span, {
		get: (target, property, receiver) => {
			if (property === 'resource') return resource;
			if (property === 'attributes') return { ...target.attributes, ...extraAttributes };
			return Reflect.get(target, property, receiver);
		},
	});
}
