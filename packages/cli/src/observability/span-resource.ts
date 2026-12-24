import type { Attributes } from '@opentelemetry/api';
import type { Resource } from '@opentelemetry/resources';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-base';

export function withResource(span: ReadableSpan, resource: Resource): ReadableSpan {
	return withProperties(span, { resource });
}

export function withResourceAndAttributes(
	span: ReadableSpan,
	resource: Resource,
	extraAttributes: Attributes,
): ReadableSpan {
	const attributes = { ...span.attributes, ...extraAttributes };
	return withProperties(span, { resource, attributes });
}

function withProperties(
	span: ReadableSpan,
	properties: Partial<Pick<ReadableSpan, 'resource' | 'attributes'>>,
): ReadableSpan {
	return new Proxy(span, {
		get: (target, property, receiver) =>
			Reflect.get(property in properties ? properties : target, property, receiver),
	});
}
