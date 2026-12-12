import { z } from 'zod';

import type { ResolvedPublicApiRoute } from '@/public-api/public-api-route-resolver';

import { buildRequestBodyJsonSchema } from '../request-body-json-schema';

function routeWithBody(schema: z.ZodTypeAny) {
	return { requestBodyDto: { schema } } as unknown as ResolvedPublicApiRoute;
}

describe('buildRequestBodyJsonSchema', () => {
	it('inlines the named variants of a discriminated union and keeps only its propertyName', () => {
		const schema = buildRequestBodyJsonSchema(
			routeWithBody(
				z.discriminatedUnion('type', [
					z.object({ type: z.literal('webhook'), url: z.string() }).openapi('WebhookDestination'),
					z.object({ type: z.literal('sentry'), dsn: z.string() }).openapi('SentryDestination'),
				]),
			),
		);

		expect(schema).toEqual({
			type: 'object',
			oneOf: [
				{
					type: 'object',
					properties: { type: { type: 'string', enum: ['webhook'] }, url: { type: 'string' } },
					required: ['type', 'url'],
				},
				{
					type: 'object',
					properties: { type: { type: 'string', enum: ['sentry'] }, dsn: { type: 'string' } },
					required: ['type', 'dsn'],
				},
			],
			discriminator: { propertyName: 'type' },
		});
	});

	it('inlines a named schema nested in the body', () => {
		const tag = z.object({ name: z.string() }).openapi('Tag');

		const schema = buildRequestBodyJsonSchema(routeWithBody(z.object({ tags: z.array(tag) })));

		expect(schema).toEqual({
			type: 'object',
			properties: {
				tags: {
					type: 'array',
					items: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
				},
			},
			required: ['tags'],
		});
	});
});
