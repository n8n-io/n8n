import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

import { isRecord } from '@n8n/utils/is-record';

import { resolveDocumentedPublicApiRoutes } from '@/public-api/public-api-route-resolver';

import { isDiscriminator } from '../component-refs';
import { getDecoratorGeneratedOperations } from '../decorator-routes';
import { buildRequestBodyJsonSchema } from '../request-body-json-schema';

/**
 * The build writes a request body schema into the spec. `/discover` builds the same schema at
 * runtime, through `buildRequestBodyJsonSchema`, for a route whose media type is `discoverable`
 * (JSON; not multipart). Nothing else checks that the two agree.
 */
const V1_DIR = path.resolve(__dirname, '../..');

// The build writes one spec file per route and names it after the handler method, so the handler
// name is what links a route to its file.
const SPEC_FILE_BY_HANDLER = new Map(
	getDecoratorGeneratedOperations().map((operation) => [
		operation.config.operationId,
		operation.outputPath,
	]),
);

function readSpecFile(file: string): unknown {
	return parse(fs.readFileSync(file, 'utf8'));
}

// `/discover` inlines the component schemas and keeps only the `propertyName` of a
// `discriminator`, so the spec file gets the same treatment before the comparison.
function resolveFileRefs(node: unknown, dir: string): unknown {
	if (Array.isArray(node)) return node.map((item) => resolveFileRefs(item, dir));
	if (!isRecord(node)) return node;

	if (typeof node.$ref === 'string') {
		const file = path.resolve(dir, node.$ref);
		return resolveFileRefs(readSpecFile(file), path.dirname(file));
	}

	return Object.fromEntries(
		Object.entries(node).map(([key, value]) =>
			key === 'discriminator' && isDiscriminator(value)
				? [key, { propertyName: value.propertyName }]
				: [key, resolveFileRefs(value, dir)],
		),
	);
}

function schemaInSpecFile(handlerName: string, mediaType: string): unknown {
	const specFile = SPEC_FILE_BY_HANDLER.get(handlerName);
	if (!specFile) throw new Error(`The build generated no spec file for ${handlerName}`);

	const fullPath = path.join(V1_DIR, specFile);
	const spec = readSpecFile(fullPath) as {
		requestBody?: { content?: Record<string, { schema?: unknown }> };
	};

	return resolveFileRefs(spec.requestBody?.content?.[mediaType]?.schema, path.dirname(fullPath));
}

describe('buildRequestBodyJsonSchema', () => {
	const discoverableRoutesWithBody = resolveDocumentedPublicApiRoutes().filter(
		(route) => route.requestBodyDto && route.requestBodyHandler?.discoverable,
	);

	it.each(discoverableRoutesWithBody)('$handlerName matches its committed spec file', (route) => {
		assert(route.requestBodyMedia, 'expected a route with a body to have a resolved media type');

		expect(buildRequestBodyJsonSchema(route)).toEqual(
			schemaInSpecFile(route.handlerName, route.requestBodyMedia.mediaType),
		);
	});
});
