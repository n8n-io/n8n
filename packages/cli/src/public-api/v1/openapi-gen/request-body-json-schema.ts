import { OpenApiGeneratorV3 } from '@asteasolutions/zod-to-openapi';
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
 * it writes the OpenAPI files. zod-to-openapi can only convert a schema that it can name, so
 * this names one with a throwaway id and then reads the result back out.
 */
export function buildRequestBodyJsonSchema(
	route: ResolvedPublicApiRoute,
): Record<string, unknown> | undefined {
	if (!route.requestBodyDto) return undefined;

	const { components } = new OpenApiGeneratorV3([
		{ type: 'schema', schema: route.requestBodyDto.schema.meta({ id: REQUEST_BODY_COMPONENT }) },
	]).generateComponents();
	const schemas = components?.schemas ?? {};

	applySchemaModifiers(schemas);

	const schema = inlineComponentRefs(schemas[REQUEST_BODY_COMPONENT], schemas);

	return isRecord(schema) ? schema : undefined;
}
