import { catalogV1Schema } from '../catalog-v1.schema';

const catalogWith = (model: Record<string, unknown>) => ({
	schemaVersion: 1,
	revision: '0123456789abcdef',
	notice: 'Test notice',
	providers: { openai: { name: 'OpenAI', models: { 'gpt-x': model } } },
});

const accepts = (input: unknown) => catalogV1Schema.safeParse(input).success;

describe('catalogV1Schema', () => {
	it('accepts a catalog with no hosts', () => {
		expect(accepts({ ...catalogWith({}), providers: {} })).toBe(true);
	});

	it('accepts a model with every known field', () => {
		const model = {
			name: 'GPT X',
			capabilities: {
				inputModalities: { text: true, image: false },
				outputModalities: { text: true },
				fileInput: { supported: true, mimeTypes: { 'application/pdf': true } },
				toolCalling: { supported: true, parallelCalls: false },
				providerTools: { webSearch: true },
				computerUse: false,
				reasoning: { supported: true, modes: [], effortLevels: ['low', 'high'] },
				streaming: true,
				realtime: { input: { audio: true } },
			},
			capabilityVariants: [{ when: { endpoint: 'responses' }, capabilities: { streaming: false } }],
			contextWindowTokens: 128000,
			pricing: {
				input: 0,
				output: 4,
				cache: { read: 0.1 },
				contextTiers: [{ aboveInputTokens: 200000, input: 2 }],
				serviceTiers: { batch: { input: 0.5 } },
				units: [{ unit: 'image', price: 0.04, dimensions: { size: '1024x1024' } }],
			},
			releaseDate: '2026-05',
			status: 'deprecated',
			deprecationDate: '2026-11-01',
			retirementDate: '2027-01-01T12:00:00Z',
		};

		expect(catalogV1Schema.parse(catalogWith(model)).providers.openai.models['gpt-x']).toEqual(
			model,
		);
	});

	describe('tolerance for contract additions', () => {
		it('drops fields that it does not know', () => {
			const result = catalogV1Schema.parse({
				...catalogWith({ name: 'GPT X', newField: 1 }),
				newTopLevel: true,
			});

			expect(result.providers.openai.models['gpt-x']).toEqual({ name: 'GPT X' });
			expect(result).not.toHaveProperty('newTopLevel');
		});

		it('keeps an unknown variant condition, so that a reader does not apply the variant', () => {
			const result = catalogV1Schema.parse(
				catalogWith({
					capabilityVariants: [{ when: { region: 'eu' }, capabilities: { streaming: true } }],
				}),
			);

			expect(result.providers.openai.models['gpt-x'].capabilityVariants?.[0].when).toEqual({
				region: 'eu',
			});
		});

		it('accepts a price unit that it does not know', () => {
			expect(accepts(catalogWith({ pricing: { units: [{ unit: 'newUnit', price: 1 }] } }))).toBe(
				true,
			);
		});

		it('reads a status that it does not know as unknown', () => {
			const result = catalogV1Schema.parse(catalogWith({ name: 'GPT X', status: 'preview' }));

			expect(result.providers.openai.models['gpt-x'].status).toBeUndefined();
			expect(result.providers.openai.models['gpt-x'].name).toBe('GPT X');
		});
	});

	it.each([
		['another schema version', { schemaVersion: 2 }],
		['no notice', { notice: undefined }],
		['a revision that is not 16 hex characters', { revision: 'abc' }],
		['an upper-case revision', { revision: '0123456789ABCDEF' }],
		['a revision with path characters', { revision: '../../etc/passwd' }],
		['an empty host ID', { providers: { '': { models: {} } } }],
	])('rejects a catalog with %s', (_name, override) => {
		expect(accepts({ ...catalogWith({}), ...override })).toBe(false);
	});

	it.each([
		['null for a known field', { name: null }],
		['a negative price', { pricing: { input: -1 } }],
		['a fractional context window', { contextWindowTokens: 1.5 }],
		['a context window above the safe integer range', { contextWindowTokens: 2 ** 53 }],
		['a status that is not a string', { status: 1 }],
		['a lifecycle date that does not exist', { retirementDate: '2026-02-30' }],
		['a lifecycle time without Z', { retirementDate: '2026-02-01T12:00:00' }],
		['a release date with a month that does not exist', { releaseDate: '2026-13' }],
		['a variant without a condition', { capabilityVariants: [{ when: {}, capabilities: {} }] }],
	])('rejects a model with %s', (_name, model) => {
		expect(accepts(catalogWith(model))).toBe(false);
	});
});
