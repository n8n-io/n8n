import { findUnionDiscriminatorProblems, type GeneratedDocument } from '../union-discriminators';

const webhook = {
	type: 'object',
	properties: { type: { type: 'string', enum: ['webhook'] }, url: { type: 'string' } },
	required: ['type', 'url'],
};
const sentry = {
	type: 'object',
	properties: { type: { type: 'string', enum: ['sentry'] }, dsn: { type: 'string' } },
	required: ['type', 'dsn'],
};

function documentWith(schema: unknown) {
	return {
		openapi: '3.0.0',
		info: { title: 'test', version: '0.0.0' },
		paths: {},
		components: { schemas: { Webhook: webhook, Sentry: sentry, Body: schema } },
	} as GeneratedDocument;
}

describe('findUnionDiscriminatorProblems', () => {
	it('reports a oneOf of inline variants that a required single-value property selects', () => {
		const problems = findUnionDiscriminatorProblems(documentWith({ oneOf: [webhook, sentry] }));

		expect(problems).toEqual([expect.stringMatching(/^#\/components\/schemas\/Body: .*no name/)]);
	});

	it('reports a oneOf that mixes a named variant with an inline one', () => {
		const problems = findUnionDiscriminatorProblems(
			documentWith({ oneOf: [{ $ref: '#/components/schemas/Webhook' }, sentry] }),
		);

		expect(problems).toEqual([
			expect.stringMatching(/^#\/components\/schemas\/Body: the union on `type` .*no name/),
		]);
	});

	it('reports a variant that an enum of several values selects', () => {
		const sentryOrGlitchtip = {
			...sentry,
			properties: { ...sentry.properties, type: { type: 'string', enum: ['sentry', 'glitchtip'] } },
		};

		const problems = findUnionDiscriminatorProblems(
			documentWith({ oneOf: [webhook, sentryOrGlitchtip] }),
		);

		expect(problems).toEqual([
			expect.stringMatching(/^#\/components\/schemas\/Body: the union on `type` .*no name/),
		]);
	});

	it('reports nothing for a discriminator whose mapping points at the matching variants', () => {
		const problems = findUnionDiscriminatorProblems(
			documentWith({
				oneOf: [{ $ref: '#/components/schemas/Webhook' }, { $ref: '#/components/schemas/Sentry' }],
				discriminator: {
					propertyName: 'type',
					mapping: {
						webhook: '#/components/schemas/Webhook',
						sentry: '#/components/schemas/Sentry',
					},
				},
			}),
		);

		expect(problems).toEqual([]);
	});

	it('reports a mapping value that points at the variant of another value', () => {
		const problems = findUnionDiscriminatorProblems(
			documentWith({
				oneOf: [{ $ref: '#/components/schemas/Webhook' }],
				discriminator: {
					propertyName: 'type',
					mapping: {
						webhook: '#/components/schemas/Webhook',
						sentry: '#/components/schemas/Webhook',
					},
				},
			}),
		);

		expect(problems).toEqual([
			expect.stringMatching(/`sentry` maps to #\/components\/schemas\/Webhook, .*same name/),
		]);
	});

	it('reports nothing for a oneOf whose variants no common property selects', () => {
		const problems = findUnionDiscriminatorProblems(
			documentWith({ oneOf: [{ type: 'string' }, { type: 'number' }] }),
		);

		expect(problems).toEqual([]);
	});

	it('reports nothing for a oneOf whose variants share a selector value', () => {
		const problems = findUnionDiscriminatorProblems(
			documentWith({ oneOf: [webhook, { ...sentry, properties: webhook.properties }] }),
		);

		expect(problems).toEqual([]);
	});

	it('does not check example data', () => {
		const problems = findUnionDiscriminatorProblems(
			documentWith({ type: 'object', example: { oneOf: [webhook, sentry] } }),
		);

		expect(problems).toEqual([]);
	});
});
