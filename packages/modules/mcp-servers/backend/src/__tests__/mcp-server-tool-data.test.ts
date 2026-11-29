import type { McpServerToolFieldType } from '@n8n/api-types';

import type { WorkflowToolInputSchema } from '../utils/workflow-tool-input-schema';
import {
	applyFixedInputs,
	applyInputSettings,
	declaredInputType,
	invalidFixedInputs,
	isValidFixedInputValue,
	missingRequiredInputs,
	readInputSettings,
	withInputSettings,
	writeInputSettings,
} from '../utils/mcp-server-tool-data';

const SCHEMA: WorkflowToolInputSchema = {
	type: 'object',
	properties: {
		campaign_id: { description: 'campaign_id', type: ['string', 'null'] },
		days: { description: 'days', anyOf: [{ type: 'number' }, { type: 'null' }] },
		filters: { description: 'filters' },
	},
	additionalProperties: false,
};

describe('readInputSettings', () => {
	it.each([
		['null', null],
		['a text', 'broken'],
		['a list', [1, 2]],
		['no inputs', { other: true }],
		['inputs as a list', { inputs: ['campaign_id'] }],
	])('reads %s as no settings', (_case, toolData) => {
		expect(readInputSettings(toolData).size).toBe(0);
	});

	it('drops a stored fixed value that nests too deep, and keeps the other entries', () => {
		const settings = readInputSettings({
			inputs: {
				filters: { mode: 'fixed', value: JSON.parse(`${'['.repeat(5000)}${']'.repeat(5000)}`) },
				days: { mode: 'fixed', value: 30 },
			},
		});

		expect([...settings]).toEqual([['days', { mode: 'fixed', value: 30 }]]);
	});

	it('drops an entry whose parse throws, and keeps the other entries', () => {
		let reads = 0;
		const throwing = {
			mode: 'fixed',
			get value() {
				reads++;
				throw new RangeError('Maximum call stack size exceeded');
			},
		};

		const settings = readInputSettings({
			inputs: { filters: throwing, days: { mode: 'fixed', value: 30 } },
		});

		expect(reads).toBeGreaterThan(0);
		expect([...settings]).toEqual([['days', { mode: 'fixed', value: 30 }]]);
	});

	it('drops keys that this build does not know from stored entries', () => {
		const settings = readInputSettings({
			inputs: {
				region: { mode: 'fixed', value: 'eu', source: 'later-build' },
				campaign_id: { mode: 'ai', description: 'The ID.', required: true, hint: 'later' },
			},
		});

		expect([...settings]).toEqual([
			['region', { mode: 'fixed', value: 'eu' }],
			['campaign_id', { mode: 'ai', description: 'The ID.', required: true }],
		]);
	});

	it('keeps valid AI, legacy AI, and fixed entries, and drops invalid ones', () => {
		const settings = readInputSettings({
			inputs: {
				campaign_id: { description: 'The ID.', required: true },
				region: { mode: 'ai', description: 'The region.', required: false },
				days: { mode: 'fixed', value: 30 },
				broken_ai: { description: 'Missing required.' },
				broken_fixed: { mode: 'fixed' },
				expression: { mode: 'expression', value: '=foo' },
				filters: 'broken',
			},
		});

		expect([...settings]).toEqual([
			['campaign_id', { mode: 'ai', description: 'The ID.', required: true }],
			['region', { mode: 'ai', description: 'The region.', required: false }],
			['days', { mode: 'fixed', value: 30 }],
		]);
	});

	it('writes what it reads', () => {
		const toolData = writeInputSettings(
			new Map([
				['campaign_id', { mode: 'ai', description: 'The ID.', required: true }],
				['days', { mode: 'fixed', value: 14 }],
			]),
		);

		expect(toolData).toEqual({
			inputs: {
				campaign_id: { mode: 'ai', description: 'The ID.', required: true },
				days: { mode: 'fixed', value: 14 },
			},
		});
		expect([...readInputSettings(toolData)]).toEqual([
			['campaign_id', { mode: 'ai', description: 'The ID.', required: true }],
			['days', { mode: 'fixed', value: 14 }],
		]);
	});
});

describe('isValidFixedInputValue', () => {
	it.each<[McpServerToolFieldType, unknown, boolean]>([
		['string', 'acme', true],
		['string', '', true],
		['string', null, true],
		['string', 42, false],
		['number', 30, true],
		['number', 0, true],
		['number', -3.5, true],
		['number', null, true],
		['number', Number.NaN, false],
		['number', Number.POSITIVE_INFINITY, false],
		['number', '30', false],
		['boolean', true, true],
		['boolean', false, true],
		['boolean', null, true],
		['boolean', 'true', false],
		['array', ['a', 1], true],
		['array', [], true],
		['array', null, true],
		['array', [Number.POSITIVE_INFINITY], false],
		['array', [{ nested: Number.NaN }], false],
		['array', { a: 1 }, false],
		['object', { env: 'prod' }, true],
		['object', {}, true],
		['object', null, true],
		['object', { limit: Number.POSITIVE_INFINITY }, false],
		['object', ['a'], false],
		['any', 'text', true],
		['any', 42, true],
		['any', true, true],
		['any', null, true],
		['any', [1, 2], true],
		['any', { a: 1 }, true],
		['any', Number.POSITIVE_INFINITY, false],
		['any', { nested: [Number.NEGATIVE_INFINITY] }, false],
	])('validates %s with %j -> %s', (type, value, expected) => {
		expect(isValidFixedInputValue(value, type)).toBe(expected);
	});
});

describe('declaredInputType', () => {
	it.each<[unknown, McpServerToolFieldType]>([
		[{ type: 'string' }, 'string'],
		[{ type: ['string', 'null'] }, 'string'],
		[{ type: ['number', 'null'] }, 'number'],
		[{ type: 'integer' }, 'number'],
		[{ type: ['boolean', 'null'] }, 'boolean'],
		[{ anyOf: [{ type: 'array', items: {} }, { type: 'null' }] }, 'array'],
		[{ anyOf: [{ type: 'object', additionalProperties: {} }, { type: 'null' }] }, 'object'],
		[{ anyOf: [{ description: 'anything' }, { type: 'null' }] }, 'any'],
		[{ description: 'unconstrained' }, 'any'],
		[{ type: ['string', 'number'] }, 'any'],
		[null, 'any'],
	])('reads %j as %s', (property, expected) => {
		expect(declaredInputType(property)).toBe(expected);
	});
});

describe('invalidFixedInputs', () => {
	const typedSchema: WorkflowToolInputSchema = {
		type: 'object',
		properties: {
			campaign_id: { description: 'campaign_id', type: ['string', 'null'] },
			days: { description: 'days', type: ['number', 'null'] },
			active: { description: 'active', type: ['boolean', 'null'] },
			tags: { description: 'tags', anyOf: [{ type: 'array', items: {} }, { type: 'null' }] },
			filters: {
				description: 'filters',
				anyOf: [{ type: 'object', additionalProperties: {} }, { type: 'null' }],
			},
			extra: { description: 'extra', anyOf: [{ description: 'extra' }, { type: 'null' }] },
		},
		additionalProperties: false,
	};

	it('returns empty when every declared fixed input matches its current type', () => {
		const settings = new Map([
			['campaign_id', { mode: 'ai' as const, description: 'The ID.', required: true }],
			['days', { mode: 'fixed' as const, value: 30 }],
			['active', { mode: 'fixed' as const, value: false }],
			['tags', { mode: 'fixed' as const, value: ['q4'] }],
			['filters', { mode: 'fixed' as const, value: { tier: 1 } }],
			['extra', { mode: 'fixed' as const, value: 'anything' }],
			['removed', { mode: 'fixed' as const, value: 'ignored' }],
		]);

		expect(invalidFixedInputs(typedSchema, settings)).toEqual([]);
	});

	it('returns declared inputs whose fixed value no longer matches the schema type', () => {
		const settings = new Map([
			['campaign_id', { mode: 'fixed' as const, value: 123 }],
			['days', { mode: 'fixed' as const, value: 'thirty' }],
			['active', { mode: 'fixed' as const, value: 1 }],
			['tags', { mode: 'fixed' as const, value: { not: 'array' } }],
			['filters', { mode: 'fixed' as const, value: ['not', 'object'] }],
			['extra', { mode: 'fixed' as const, value: null }],
		]);

		expect(invalidFixedInputs(typedSchema, settings)).toEqual([
			'campaign_id',
			'days',
			'active',
			'tags',
			'filters',
		]);
	});

	it('returns empty for a passthrough schema without properties', () => {
		const settings = new Map([['days', { mode: 'fixed' as const, value: 30 }]]);

		expect(invalidFixedInputs({ type: 'object', additionalProperties: true }, settings)).toEqual(
			[],
		);
	});
});

describe('withInputSettings', () => {
	it('adds AI and fixed settings to the trigger inputs, and leaves out settings of lost inputs', () => {
		const settings = readInputSettings({
			inputs: {
				campaign_id: { mode: 'ai', description: 'The ID.', required: true },
				region: { mode: 'fixed', value: 'eu' },
				removed: { mode: 'ai', description: 'Gone.', required: true },
			},
		});

		expect(
			withInputSettings(
				[
					{ name: 'campaign_id', type: 'string' },
					{ name: 'days', type: 'number' },
					{ name: 'region', type: 'string' },
				],
				settings,
			),
		).toEqual([
			{ name: 'campaign_id', type: 'string', mode: 'ai', description: 'The ID.', required: true },
			{ name: 'days', type: 'number', mode: 'ai', description: '', required: false },
			{ name: 'region', type: 'string', mode: 'fixed', value: 'eu' },
		]);
	});
});

describe('applyInputSettings', () => {
	it('gives the schema back when no settings exist', () => {
		expect(applyInputSettings(SCHEMA, new Map())).toBe(SCHEMA);
	});

	it('adds AI descriptions and required flags without null, and omits fixed inputs from the schema', () => {
		const schema = applyInputSettings(
			SCHEMA,
			new Map([
				['campaign_id', { mode: 'ai', description: 'The ID of the campaign.', required: true }],
				['days', { mode: 'fixed', value: 30 }],
				['filters', { mode: 'ai', description: 'Extra filters.', required: false }],
				['removed', { mode: 'ai', description: 'Gone.', required: true }],
			]),
		);

		expect(schema).toEqual({
			type: 'object',
			properties: {
				campaign_id: { description: 'The ID of the campaign.', type: 'string' },
				filters: { description: 'Extra filters.' },
			},
			required: ['campaign_id'],
			additionalProperties: false,
		});
	});

	it('removes a fixed input from existing schema required entries and leaves out required when empty', () => {
		const schemaWithRequired: WorkflowToolInputSchema = {
			...SCHEMA,
			required: ['days'],
		};
		const schema = applyInputSettings(
			schemaWithRequired,
			new Map([
				['campaign_id', { mode: 'fixed', value: 'c1' }],
				['days', { mode: 'fixed', value: 30 }],
				['filters', { mode: 'fixed', value: { active: true } }],
			]),
		);

		expect(schema).toEqual({
			type: 'object',
			properties: {},
			additionalProperties: false,
		});
		expect(schema).not.toHaveProperty('required');
	});

	it('leaves out `required` when no AI input is required', () => {
		const schema = applyInputSettings(
			SCHEMA,
			new Map([['campaign_id', { mode: 'ai', description: 'The ID.', required: false }]]),
		);

		expect(schema).not.toHaveProperty('required');
	});
});

describe('missingRequiredInputs', () => {
	const settings = new Map([
		['campaign_id', { mode: 'ai' as const, description: '', required: true }],
		['days', { mode: 'ai' as const, description: '', required: true }],
		['region', { mode: 'fixed' as const, value: 'eu' }],
		['filters', { mode: 'ai' as const, description: '', required: false }],
		['removed', { mode: 'ai' as const, description: '', required: true }],
	]);
	const names = ['campaign_id', 'days', 'region', 'filters'];

	it.each([
		['every required AI input', { campaign_id: 'c1', days: 0 }, []],
		['a missing AI input', { campaign_id: 'c1' }, ['days']],
		['a null AI input', { campaign_id: null, days: false }, ['campaign_id']],
		['no object', 'text', ['campaign_id', 'days']],
		['nothing', undefined, ['campaign_id', 'days']],
	])('finds the missing inputs of a call with %s', (_case, input, missing) => {
		expect(missingRequiredInputs(input, settings, names)).toEqual(missing);
	});
});

describe('applyFixedInputs', () => {
	const settings = new Map([
		['campaign_id', { mode: 'ai' as const, description: 'The ID.', required: true }],
		['days', { mode: 'fixed' as const, value: 30 }],
		['region', { mode: 'fixed' as const, value: 'eu' }],
		['removed', { mode: 'fixed' as const, value: 'stale' }],
	]);
	const names = ['campaign_id', 'days', 'region'];

	it('injects fixed values for declared inputs and ignores removed inputs', () => {
		expect(applyFixedInputs({ campaign_id: 'c1' }, settings, names)).toEqual({
			campaign_id: 'c1',
			days: 30,
			region: 'eu',
		});
	});

	it('overrides client-supplied values for fixed inputs', () => {
		expect(
			applyFixedInputs({ campaign_id: 'c1', days: 999, region: 'us' }, settings, names),
		).toEqual({
			campaign_id: 'c1',
			days: 30,
			region: 'eu',
		});
	});

	it('returns non-object input unchanged', () => {
		expect(applyFixedInputs('not-an-object', settings, names)).toBe('not-an-object');
	});

	it('defines __proto__ as an own property without mutating the prototype', () => {
		const protoSettings = new Map([['__proto__', { mode: 'fixed' as const, value: 'safe' }]]);
		const merged = applyFixedInputs({ ok: true }, protoSettings, ['__proto__']) as Record<
			string,
			unknown
		>;

		expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
		expect(Object.getOwnPropertyDescriptor(merged, '__proto__')?.value).toBe('safe');
	});
});
