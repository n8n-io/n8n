import type { INodeProperties, INodeTypeDescription } from 'n8n-workflow';
import { MASK } from '@/app/utils/maskSecret';
import {
	buildVersionChangeAssistantMessage,
	collectPasswordNames,
	formatVersionChangeValue,
	getNewParameterPaths,
	isNewParameterPath,
	getNodeVersionChoices,
	getVisibleSetAside,
} from './nodeVersionPicker.utils';

const hides =
	(...hidden: number[]) =>
	(version: number) =>
		hidden.includes(version);
const deprecates = hides;
const notDeprecated = hides();

describe('getNodeVersionChoices', () => {
	it('sorts the versions numerically, highest first', () => {
		expect(
			getNodeVersionChoices([1, 4.5, 3, 4.1, 2], hides(), notDeprecated, 3, 4.5).listed,
		).toEqual([4.5, 4.1, 3, 2, 1]);
	});

	it('drops a hidden version', () => {
		expect(getNodeVersionChoices([1, 2, 3], hides(2), notDeprecated, 1, 3).listed).toEqual([3, 1]);
	});

	it('keeps a hidden version when it is the current version', () => {
		expect(getNodeVersionChoices([1, 2, 3], hides(2), notDeprecated, 2, 3).listed).toEqual([
			3, 2, 1,
		]);
	});

	it('drops a version above the latest version', () => {
		expect(getNodeVersionChoices([1, 2, 3], hides(), notDeprecated, 1, 2).listed).toEqual([2, 1]);
	});

	it('keeps a version above the latest version when it is the current version', () => {
		expect(getNodeVersionChoices([1, 2, 3], hides(), notDeprecated, 3, 2).listed).toEqual([
			3, 2, 1,
		]);
	});

	it('uses the default version as latest', () => {
		expect(getNodeVersionChoices([1, 2, 3], hides(), notDeprecated, 1, 2).latest).toBe(2);
	});

	it('falls back to the highest listed version when the default version is hidden', () => {
		expect(getNodeVersionChoices([1, 2, 3], hides(3), notDeprecated, 1, 3).latest).toBe(2);
	});

	it('falls back to the highest listed version when there is no default version', () => {
		expect(getNodeVersionChoices([1, 3, 2], hides(), notDeprecated, 1, undefined).latest).toBe(3);
	});

	it('does not use a hidden current version as latest', () => {
		expect(getNodeVersionChoices([1, 2, 3], hides(3), notDeprecated, 3, undefined)).toEqual({
			latest: 2,
			listed: [3, 2, 1],
			deprecated: [],
		});
	});

	it('returns no choices for no versions', () => {
		expect(getNodeVersionChoices([], hides(), notDeprecated, 1, 1)).toEqual({
			latest: undefined,
			listed: [],
			deprecated: [],
		});
	});

	it('uses the highest supported version as latest when the default version is deprecated', () => {
		expect(getNodeVersionChoices([1, 2, 3], hides(), deprecates(3), 1, 3)).toEqual({
			latest: 2,
			listed: [3, 2, 1],
			deprecated: [3],
		});
	});

	it('keeps a supported default version as latest when a deprecated version is above it', () => {
		expect(getNodeVersionChoices([1.5, 2, 3], hides(), deprecates(2), 2, 1.5)).toEqual({
			latest: 1.5,
			listed: [2, 1.5],
			deprecated: [2],
		});
	});

	it('has no latest when every version is deprecated, and lists every visible version', () => {
		expect(getNodeVersionChoices([1, 2, 3], hides(2), deprecates(1, 2, 3), 1, 3)).toEqual({
			latest: undefined,
			listed: [3, 1],
			deprecated: [3, 1],
		});
	});

	it('drops a hidden version above the latest version', () => {
		expect(getNodeVersionChoices([1, 2, 3], hides(3), deprecates(1), 1, 2).listed).toEqual([2, 1]);
	});
});

describe('collectPasswordNames', () => {
	it('finds password parameters at the top level, in a collection and in a fixed collection', () => {
		const properties: INodeProperties[] = [
			{
				displayName: 'API Key',
				name: 'apiKey',
				type: 'string',
				typeOptions: { password: true },
				default: '',
			},
			{ displayName: 'URL', name: 'url', type: 'string', default: '' },
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				default: {},
				options: [
					{
						displayName: 'Proxy Password',
						name: 'proxyPassword',
						type: 'string',
						typeOptions: { password: true },
						default: '',
					},
				],
			},
			{
				displayName: 'Headers',
				name: 'headers',
				type: 'fixedCollection',
				default: {},
				options: [
					{
						displayName: 'Header',
						name: 'header',
						values: [
							{ displayName: 'Name', name: 'name', type: 'string', default: '' },
							{
								displayName: 'Secret',
								name: 'secret',
								type: 'string',
								typeOptions: { password: true },
								default: '',
							},
						],
					},
				],
			},
		];

		expect(collectPasswordNames(properties)).toEqual(
			new Set(['apiKey', 'proxyPassword', 'secret']),
		);
	});
});

describe('formatVersionChangeValue', () => {
	const methodOptions = (options: Array<{ name: string; value: string }>): INodeProperties => ({
		displayName: 'Method',
		name: 'method',
		type: 'options',
		default: '',
		options,
	});
	const properties = [
		methodOptions([{ name: 'Get It', value: 'get' }]),
		methodOptions([{ name: 'Post It', value: 'post' }]),
	];
	const noPasswords = new Set<string>();

	it.each([
		[0, '0'],
		['', ''],
		[null, 'null'],
		[true, 'true'],
	])('formats %j as %j', (value, expected) => {
		expect(formatVersionChangeValue(value, ['other'], properties, noPasswords)).toBe(expected);
	});

	it('shows the display name of a top-level option', () => {
		expect(formatVersionChangeValue('get', ['method'], properties, noPasswords)).toBe('Get It');
	});

	it('shows the display names of the selected values of a multi-option parameter', () => {
		const scopes: INodeProperties = {
			displayName: 'Scopes',
			name: 'scopes',
			type: 'multiOptions',
			default: [],
			options: [
				{ name: 'Read Files', value: 'read' },
				{ name: 'Write Files', value: 'write' },
			],
		};

		expect(formatVersionChangeValue(['read', 'write'], ['scopes'], [scopes], noPasswords)).toBe(
			'Read Files, Write Files',
		);
		expect(formatVersionChangeValue(['read', 'other'], ['scopes'], [scopes], noPasswords)).toBe(
			'["read","other"]',
		);
		expect(formatVersionChangeValue([], ['scopes'], [scopes], noPasswords)).toBe('[]');
	});

	it('finds the option in a later parameter with the same name', () => {
		expect(formatVersionChangeValue('post', ['method'], properties, noPasswords)).toBe('Post It');
	});

	it('shows the raw value of an unknown option', () => {
		expect(formatVersionChangeValue('patch', ['method'], properties, noPasswords)).toBe('patch');
	});

	it('shows the raw value of a nested option', () => {
		expect(formatVersionChangeValue('get', ['options', 'method'], properties, noPasswords)).toBe(
			'get',
		);
	});

	it('formats an object as JSON', () => {
		expect(
			formatVersionChangeValue({ retries: 3, tags: ['a'] }, ['options'], properties, noPasswords),
		).toBe('{"retries":3,"tags":["a"]}');
	});

	it('masks a nested value whose name is a password parameter', () => {
		expect(
			formatVersionChangeValue(
				'hunter2',
				['headers', 'header', 0, 'secret'],
				properties,
				new Set(['secret']),
			),
		).toBe(MASK);
	});

	it.each([
		['a top-level password parameter', ['apiKey'], 'apiKey'],
		['an item of a password parameter', ['secrets', 0], 'secrets'],
	])('masks %s', (_, path, passwordName) => {
		expect(formatVersionChangeValue('hunter2', path, properties, new Set([passwordName]))).toBe(
			MASK,
		);
	});

	it('masks a password key inside an object value', () => {
		expect(
			formatVersionChangeValue(
				{ header: [{ name: 'X-Key', secret: 'hunter2' }] },
				['headers'],
				properties,
				new Set(['secret']),
			),
		).toBe(`{"header":[{"name":"X-Key","secret":"${MASK}"}]}`);
	});
});

describe('buildVersionChangeAssistantMessage', () => {
	it('leaves out a section that has no rows', () => {
		const summary = {
			nodeName: 'HTTP Request',
			fromVersion: 1,
			toVersion: 4.2,
			needsAttention: [],
		};
		const updated = 'I updated the "HTTP Request" node from version 1 to version 4.2.';
		const intro = `${updated} Help me decide what to do with the values that did not carry over.`;
		const setAside = [
			{ name: 'legacyField', label: 'Legacy Field', value: 'line 1\n- Fake (row): "x"' },
			{ name: 'rules.values[0].kind', label: 'rules.values[0].kind', value: 'x' },
			{ name: 'a\n- Fake: "x"', label: 'a\n- Fake: "x"', value: 'y' },
		];
		const changedDefaults = [{ label: 'Mode', oldValue: 'Alpha', newValue: 'Beta' }];

		expect(buildVersionChangeAssistantMessage({ ...summary, setAside, changedDefaults })).toBe(
			[
				intro,
				'',
				'Values that did not carry over:',
				'- Legacy Field ("legacyField"): "line 1\\n- Fake (row): \\"x\\""',
				'- "rules.values[0].kind": "x"',
				'- "a\\n- Fake: \\"x\\"": "y"',
				'',
				'Defaults that changed:',
				'- Mode: "Alpha" -> "Beta"',
			].join('\n'),
		);
		expect(buildVersionChangeAssistantMessage({ ...summary, setAside: [], changedDefaults })).toBe(
			[intro, '', 'Defaults that changed:', '- Mode: "Alpha" -> "Beta"'].join('\n'),
		);
		expect(
			buildVersionChangeAssistantMessage({ ...summary, setAside: [], changedDefaults: [] }),
		).toBe(intro);
		expect(
			buildVersionChangeAssistantMessage({
				...summary,
				needsAttention: ['Send Message To'],
				setAside: [],
				changedDefaults: [],
			}),
		).toBe(
			[
				`${updated} Help me set the parameters that still need a value.`,
				'',
				'Fields that still need a value:',
				'- Send Message To',
			].join('\n'),
		);
	});
});

describe('getNewParameterPaths', () => {
	it('returns a path for a new parameter and `path=value` for a new dropdown value', () => {
		const resource = (values: string[]): INodeProperties => ({
			displayName: 'Resource',
			name: 'resource',
			type: 'options',
			default: values[0],
			options: values.map((value) => ({ name: value, value })),
		});
		const added: INodeProperties = {
			displayName: 'Added',
			name: 'added',
			type: 'string',
			default: '',
		};
		const oldType = { name: 'test', properties: [resource(['a'])] } as INodeTypeDescription;
		const newType = {
			name: 'test',
			properties: [resource(['a', 'b']), added],
		} as INodeTypeDescription;

		expect(getNewParameterPaths(oldType, 1, newType, 2)).toEqual(['resource=b', 'added']);
	});
});

describe('isNewParameterPath', () => {
	const newPaths = new Set(['parameters.rows.timeout', 'parameters.rows']);

	it('matches the option of a repeated collection by its path without the index', () => {
		expect(isNewParameterPath(newPaths, 'parameters.rows[2].timeout')).toBe(true);
	});

	it('keeps a plain path and does not match the repeated item itself', () => {
		expect(isNewParameterPath(newPaths, 'parameters.rows.timeout')).toBe(true);
		expect(isNewParameterPath(newPaths, 'parameters.rows[0]')).toBe(false);
		expect(isNewParameterPath(newPaths, 'parameters.other.timeout')).toBe(false);
	});

	it('matches a dropdown value of a repeated dropdown, and keeps an index inside the value', () => {
		const values = new Set(['parameters.values=foo', 'parameters.mode=a[0].b']);
		expect(isNewParameterPath(values, 'parameters.values[0]=foo')).toBe(true);
		expect(isNewParameterPath(values, 'parameters.mode=a[0].b')).toBe(true);
		expect(isNewParameterPath(values, 'parameters.mode=a.b')).toBe(false);
	});
});

describe('getVisibleSetAside', () => {
	it('drops the blank values and keeps the rest', () => {
		const kept = [{ value: 0 }, { value: false }, { value: 'text' }];
		const dropped = [
			{ value: '' },
			{ value: null },
			{ value: undefined },
			{ value: {} },
			{ value: [] },
		];

		expect(getVisibleSetAside([...dropped, ...kept])).toEqual(kept);
	});
});
