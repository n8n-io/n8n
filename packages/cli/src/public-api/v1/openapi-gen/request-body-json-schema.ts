import './zod-extend';

import { OpenAPIRegistry, OpenApiGeneratorV3 } from '@asteasolutions/zod-to-openapi';
import { isRecord } from '@n8n/utils/is-record';

import type { ResolvedPublicApiRoute } from '@/public-api/public-api-route-resolver';

import { componentNameOf, isDiscriminator } from './component-refs';
import { applySchemaModifiers } from './schema-modifiers';

const REQUEST_BODY_COMPONENT = 'RequestBody';

/**
 * Replaces each `$ref` to a component with a copy of that component, so the schema stands alone.
 * The `discriminator.mapping` targets are component refs too, so the mapping goes. The
 * `propertyName` stays, and it is enough to select the variant.
 */
function inlineComponentRefs(node: unknown, components: Record<string, unknown>): unknown {
	if (Array.isArray(node)) {
		return node.map((item) => inlineComponentRefs(item, components));
	}

	if (!isRecord(node)) return node;

	const name = componentNameOf(node.$ref);
	if (name) return inlineComponentRefs(components[name], components);

	return Object.fromEntries(
		Object.entries(node).map(([key, value]) => {
			if (key === 'discriminator' && isDiscriminator(value)) {
				return [key, { propertyName: value.propertyName }];
			}
			return [key, inlineComponentRefs(value, components)];
		}),
	);
}

/**
 * Converts a route's `@Body` DTO into JSON Schema, using the same conversion the build runs when
 * it writes the OpenAPI files. zod-to-openapi can only convert a schema that a registry holds, so
 * this registers one under a throwaway name and then reads the result back out.
 */
export function buildRequestBodyJsonSchema(
	route: ResolvedPublicApiRoute,
): Record<string, unknown> | undefined {
	if (!route.requestBodyDto) return undefined;

	const registry = new OpenAPIRegistry();
	registry.register(REQUEST_BODY_COMPONENT, route.requestBodyDto.schema);

	const { components } = new OpenApiGeneratorV3(registry.definitions).generateComponents();
	const schemas = components?.schemas ?? {};

	applySchemaModifiers(schemas);

	const schema = inlineComponentRefs(schemas[REQUEST_BODY_COMPONENT], schemas);

	return isRecord(schema) ? schema : undefined;
}
