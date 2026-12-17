import { z } from 'zod';

import {
	narrowDisplayOptionsByDisabled,
	type NodeProperty,
	type NodeTypeDescription,
} from './generate-types';
import {
	generateConditionalSchemaLine,
	generateResourceIndexSchemaFile,
	generateSingleVersionSchemaFile,
	stripDiscriminatorKeysFromDisplayOptions,
	generateDiscriminatorSchemaFile,
	generateSubnodeConfigSchemaCode,
	isPropertyOptional,
	mapPropertyToZodSchema,
	mergeDisplayOptions,
	extractDefaultsForDisplayOptions,
} from './generate-zod-schemas';
import * as schemaHelpers from '../validation/node-parameter-schema/schema-helpers';

describe('mapPropertyToZodSchema for resourceLocator', () => {
	it('returns resourceLocatorValueSchema when no modes are specified', () => {
		const prop: NodeProperty = {
			name: 'document',
			displayName: 'Document',
			type: 'resourceLocator',
			default: { mode: 'list', value: '' },
		};

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).toBe('resourceLocatorValueSchema');
	});

	it('generates inline schema with single mode literal', () => {
		const prop: NodeProperty = {
			name: 'document',
			displayName: 'Document',
			type: 'resourceLocator',
			default: { mode: 'list', value: '' },
			modes: [{ displayName: 'List', name: 'list', type: 'list' }],
		};

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).toContain("z.literal('list')");
		expect(schema).toContain('z.object({');
		expect(schema).toContain('__rl: z.literal(true)');
		expect(schema).toContain('value: z.union([z.string(), z.number()])');
		expect(schema).toContain('cachedResultName: z.string().optional()');
		expect(schema).toContain('cachedResultUrl: z.string().optional()');
		// Should not use z.union for mode when there's only one mode
		expect(schema).not.toContain('z.union([z.literal');
	});

	it('generates inline schema with multiple modes as union', () => {
		const prop: NodeProperty = {
			name: 'document',
			displayName: 'Document',
			type: 'resourceLocator',
			default: { mode: 'list', value: '' },
			modes: [
				{ displayName: 'List', name: 'list', type: 'list' },
				{ displayName: 'URL', name: 'url', type: 'string' },
				{ displayName: 'ID', name: 'id', type: 'string' },
			],
		};

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).toContain('z.object({');
		expect(schema).toContain('__rl: z.literal(true)');
		// Should use z.union for mode with multiple modes
		expect(schema).toContain("z.union([z.literal('list'), z.literal('url'), z.literal('id')]");
		expect(schema).toContain('value: z.union([z.string(), z.number()])');
	});

	it('generates inline schema with two modes as union', () => {
		const prop: NodeProperty = {
			name: 'channel',
			displayName: 'Channel',
			type: 'resourceLocator',
			default: { mode: 'list', value: '' },
			modes: [
				{ displayName: 'List', name: 'list', type: 'list' },
				{ displayName: 'ID', name: 'id', type: 'string' },
			],
		};

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).toContain("z.union([z.literal('list'), z.literal('id')]");
	});
});

describe('mapPropertyToZodSchema for resourceMapper', () => {
	it('returns resourceMapperValueSchema', () => {
		const prop: NodeProperty = {
			name: 'columns',
			displayName: 'Columns',
			type: 'resourceMapper',
			default: { mappingMode: 'defineBelow', value: null },
		};

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).toBe('resourceMapperValueSchema');
	});
});

describe('mapPropertyToZodSchema for hidden and unknown types', () => {
	// zod 4 rejects a missing z.unknown() key, so these schemas must be optional.
	const hidden: NodeProperty = {
		name: 'internal',
		displayName: 'Internal',
		type: 'hidden',
		default: '',
	};
	const unknownType = { ...hidden, type: 'futureType' } as unknown as NodeProperty;
	const inCollection = (option: NodeProperty): NodeProperty => ({
		name: 'options',
		displayName: 'Options',
		type: 'collection',
		default: {},
		options: [option],
	});
	const toSchema = (prop: NodeProperty) =>
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		new Function('z', `return ${mapPropertyToZodSchema(prop)}`)(z) as z.ZodType;

	it.each([
		['hidden', hidden],
		['unknown type', unknownType],
	])('allows a missing %s field', (_, prop) => {
		expect(z.object({ field: toSchema(prop) }).safeParse({}).success).toBe(true);
	});

	it.each([
		['hidden', hidden],
		['unknown type', unknownType],
	])('allows a missing %s field in a collection', (_, prop) => {
		expect(toSchema(inCollection(prop)).safeParse({}).success).toBe(true);
	});
});

describe('isPropertyOptional', () => {
	// Regression: required: true + default: '' on a `string` field used to be
	// treated as optional, because any defined default short-circuited the
	// check. The runtime required-check (getNodeParametersIssues) rejects an
	// empty string, so the generated schema must match.
	it('treats required string with empty default as required', () => {
		const prop: NodeProperty = {
			name: 'fieldToSplitOut',
			displayName: 'Fields To Split Out',
			type: 'string',
			required: true,
			default: '',
		};

		expect(isPropertyOptional(prop)).toBe(false);
	});

	it.each(['options', 'dateTime'] as const)(
		'treats required %s with empty default as required',
		(type) => {
			const prop: NodeProperty = {
				name: 'field',
				displayName: 'Field',
				type,
				required: true,
				default: '',
			};

			expect(isPropertyOptional(prop)).toBe(false);
		},
	);

	it('treats required multiOptions with empty-array default as required', () => {
		const prop: NodeProperty = {
			name: 'field',
			displayName: 'Field',
			type: 'multiOptions',
			required: true,
			default: [],
		};

		expect(isPropertyOptional(prop)).toBe(false);
	});

	it('treats required string with meaningful default as optional', () => {
		// Expression defaults like '={{ $json.chatInput }}' do satisfy required.
		const prop: NodeProperty = {
			name: 'text',
			displayName: 'Text',
			type: 'string',
			required: true,
			default: '={{ $json.chatInput }}',
		};

		expect(isPropertyOptional(prop)).toBe(true);
	});

	it('treats required string with non-empty literal default as optional', () => {
		const prop: NodeProperty = {
			name: 'method',
			displayName: 'Method',
			type: 'string',
			required: true,
			default: 'GET',
		};

		expect(isPropertyOptional(prop)).toBe(true);
	});

	it('treats non-required string with empty default as optional', () => {
		const prop: NodeProperty = {
			name: 'note',
			displayName: 'Note',
			type: 'string',
			default: '',
		};

		expect(isPropertyOptional(prop)).toBe(true);
	});

	it('emits a non-optional schema line for required string with empty default end-to-end', () => {
		// End-to-end check: the generated .schema.js line for splitOut's
		// fieldToSplitOut (required: true, default: '') must NOT be .optional().
		const node: NodeTypeDescription = {
			name: 'n8n-nodes-base.splitOut',
			displayName: 'Split Out',
			version: 1,
			group: ['transform'],
			inputs: ['main'],
			outputs: ['main'],
			properties: [
				{
					name: 'fieldToSplitOut',
					displayName: 'Fields To Split Out',
					type: 'string',
					required: true,
					default: '',
				},
			],
		};

		const code = generateSingleVersionSchemaFile(node, 1);

		expect(code).toMatch(/fieldToSplitOut:\s*stringOrExpression\s*,/);
		expect(code).not.toMatch(/fieldToSplitOut:\s*stringOrExpression\.optional\(\)/);
	});
});

describe('generateConditionalSchemaLine', () => {
	it('generates resolveSchema call for property with displayOptions.show', () => {
		const prop: NodeProperty = {
			name: 'nodeCredentialType',
			displayName: 'Node Credential Type',
			type: 'string',
			required: true,
			// No default - truly required
			displayOptions: { show: { authentication: ['predefinedCredentialType'] } },
		};

		const line = generateConditionalSchemaLine(prop);

		expect(line).toContain('resolveSchema({');
		expect(line).toContain('parameters');
		expect(line).toContain('schema: stringOrExpression');
		expect(line).toContain('required: true');
		expect(line).toContain('displayOptions:');
		expect(line).toContain('authentication');
	});

	it('generates resolveSchema call with required false when property not required', () => {
		const prop: NodeProperty = {
			name: 'optionalField',
			displayName: 'Optional Field',
			type: 'string',
			displayOptions: { show: { mode: ['advanced'] } },
		};

		const line = generateConditionalSchemaLine(prop);

		expect(line).toContain('required: false');
	});

	it('generates resolveSchema call with required false when property has default value even if required: true', () => {
		const prop: NodeProperty = {
			name: 'text',
			displayName: 'Text',
			type: 'string',
			required: true, // marked required
			default: '={{ $json.chatInput }}', // but has a default
			displayOptions: { show: { promptType: ['auto'] } },
		};

		const line = generateConditionalSchemaLine(prop);

		// Should be required: false because it has a default value
		expect(line).toContain('required: false');
		expect(line).not.toContain('required: true');
	});

	it('generates resolveSchema call with hide displayOptions', () => {
		const prop: NodeProperty = {
			name: 'hiddenWhenNone',
			displayName: 'Hidden When None',
			type: 'boolean',
			default: false,
			displayOptions: { hide: { authentication: ['none'] } },
		};

		const line = generateConditionalSchemaLine(prop);

		expect(line).toContain('displayOptions:');
		expect(line).toContain('hide');
		expect(line).toContain('none');
	});

	it('includes defaults for properties referenced in displayOptions', () => {
		const prop: NodeProperty = {
			name: 'httpMethod',
			displayName: 'HTTP Method',
			type: 'options',
			default: 'GET',
			options: [{ name: 'GET', value: 'GET' }],
			displayOptions: { show: { multipleMethods: [false, true] } },
		};

		const allProperties: NodeProperty[] = [
			{
				name: 'multipleMethods',
				displayName: 'Multiple Methods',
				type: 'boolean',
				default: false, // This default should be extracted
			},
			prop,
		];

		const line = generateConditionalSchemaLine(prop, allProperties);

		expect(line).toContain('defaults:');
		expect(line).toContain('"multipleMethods":false');
	});

	it('does not include defaults when no referenced properties have defaults', () => {
		const prop: NodeProperty = {
			name: 'conditionalField',
			displayName: 'Conditional Field',
			type: 'string',
			default: '',
			displayOptions: { show: { someProperty: ['value'] } },
		};

		const allProperties: NodeProperty[] = [
			{
				name: 'someProperty',
				displayName: 'Some Property',
				type: 'string',
				// No default value
			},
			prop,
		];

		const line = generateConditionalSchemaLine(prop, allProperties);

		expect(line).not.toContain('defaults:');
	});
});

describe('duplicate property declarations with mutually-exclusive displayOptions', () => {
	const baseNode = {
		group: ['transform'] as string[],
		inputs: ['main'] as string[],
		outputs: ['main'] as string[],
	};

	it('emits resolveOneOfSchemas for same-name top-level conditional variants', () => {
		const node: NodeTypeDescription = {
			...baseNode,
			name: 'n8n-nodes-base.promptFork',
			displayName: 'Prompt Fork',
			version: 1,
			properties: [
				{
					displayName: 'Prompt Type',
					name: 'promptType',
					type: 'options',
					default: 'auto',
					options: [
						{ name: 'Connected Chat Trigger Node', value: 'auto' },
						{ name: 'Define below', value: 'define' },
					],
				},
				{
					displayName: 'Prompt',
					name: 'text',
					type: 'string',
					required: true,
					default: '={{ $json.chatInput }}',
					displayOptions: { show: { promptType: ['auto'] } },
				},
				{
					displayName: 'Prompt',
					name: 'text',
					type: 'string',
					required: true,
					default: '',
					displayOptions: { show: { promptType: ['define'] } },
				},
			],
		};

		const code = generateSingleVersionSchemaFile(node, 1);

		expect(code).toContain('resolveOneOfSchemas({');
		expect(code.match(/\btext:/g)).toHaveLength(1);
		expect(code).toContain('"promptType":["auto"]');
		expect(code).toContain('"promptType":["define"]');
	});

	// Mirrors the Summarize node: `fieldsToSplitBy` is declared twice so it can
	// carry a different label in each output mode. The two declarations are OR
	// alternatives — the field is visible when EITHER matches — so merging their
	// show/hide into a single condition produces a self-contradicting predicate.
	const dupPropNode: NodeTypeDescription = {
		...baseNode,
		name: 'n8n-nodes-base.dupProp',
		displayName: 'Dup Prop',
		version: 1,
		properties: [
			{
				displayName: 'Fields to Split By',
				name: 'fieldsToSplitBy',
				type: 'string',
				default: '',
				displayOptions: { hide: { '/options.outputFormat': ['singleItem'] } },
			},
			{
				displayName: 'Fields to Group By',
				name: 'fieldsToSplitBy',
				type: 'string',
				default: '',
				displayOptions: { show: { '/options.outputFormat': ['singleItem'] } },
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				default: {},
				options: [
					{
						displayName: 'Output Format',
						name: 'outputFormat',
						type: 'options',
						default: 'separateItems',
						options: [
							{ name: 'Separate Items', value: 'separateItems' },
							{ name: 'Single Item', value: 'singleItem' },
						],
					} as NodeProperty,
				],
			},
		],
	};

	function loadFactory(code: string): (helpers: Record<string, unknown>) => {
		safeParse: (val: unknown) => { success: boolean };
	} {
		const module = { exports: {} as unknown };
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const fn = new Function('module', 'exports', code) as (m: unknown, e: unknown) => void;
		fn(module, module.exports);
		return module.exports as (helpers: Record<string, unknown>) => {
			safeParse: (val: unknown) => { success: boolean };
		};
	}

	it('emits resolveOneOfSchemas instead of a self-contradicting single resolveSchema', () => {
		const code = generateSingleVersionSchemaFile(dupPropNode, 1);

		expect(code).toContain('resolveOneOfSchemas(');
		// The buggy merge combined both declarations into one show+hide on the same key
		expect(code).not.toMatch(
			/"show":\{"\/options\.outputFormat":\["singleItem"\]\},"hide":\{"\/options\.outputFormat":\["singleItem"\]\}/,
		);
	});

	it('uses the surviving declaration displayOptions when another duplicate is fully disabled', () => {
		const node: NodeTypeDescription = {
			...baseNode,
			name: 'n8n-nodes-base.singleActiveDupProp',
			displayName: 'Single Active Dup Prop',
			version: 1,
			properties: [
				{
					displayName: 'Special Field',
					name: 'specialField',
					type: 'string',
					default: '',
					displayOptions: { show: { mode: ['legacy'] } },
					disabledOptions: { show: { mode: ['legacy'] } },
				},
				{
					displayName: 'Special Field',
					name: 'specialField',
					type: 'string',
					default: '',
					displayOptions: { show: { mode: ['modern'] } },
				},
				{
					displayName: 'Mode',
					name: 'mode',
					type: 'options',
					default: 'modern',
					options: [
						{ name: 'Legacy', value: 'legacy' },
						{ name: 'Modern', value: 'modern' },
					],
				},
			],
		};

		const code = generateSingleVersionSchemaFile(node, 1);

		expect(code).not.toContain('resolveOneOfSchemas(');
		expect(code).toContain('displayOptions: {"show":{"mode":["modern"]}}');
		expect(code).not.toContain('displayOptions: {"show":{"mode":["legacy","modern"]}}');

		const factory = loadFactory(code);
		const legacyParameters = { mode: 'legacy', specialField: 'value' };
		const legacySchema = factory({
			...schemaHelpers,
			parameters: legacyParameters,
			resolveSchema: (cfg: Parameters<typeof schemaHelpers.resolveSchema>[0]) =>
				schemaHelpers.resolveSchema(cfg),
			resolveOneOfSchemas: (cfg: Parameters<typeof schemaHelpers.resolveOneOfSchemas>[0]) =>
				schemaHelpers.resolveOneOfSchemas(cfg),
		});

		expect(legacySchema.safeParse({ parameters: legacyParameters }).success).toBe(false);

		const modernParameters = { mode: 'modern', specialField: 'value' };
		const modernSchema = factory({
			...schemaHelpers,
			parameters: modernParameters,
			resolveSchema: (cfg: Parameters<typeof schemaHelpers.resolveSchema>[0]) =>
				schemaHelpers.resolveSchema(cfg),
			resolveOneOfSchemas: (cfg: Parameters<typeof schemaHelpers.resolveOneOfSchemas>[0]) =>
				schemaHelpers.resolveOneOfSchemas(cfg),
		});

		expect(modernSchema.safeParse({ parameters: modernParameters }).success).toBe(true);
	});

	it('validates a default-reliant config that relies on the default output mode', () => {
		const code = generateSingleVersionSchemaFile(dupPropNode, 1);
		const factory = loadFactory(code);

		// `options` is empty, so outputFormat falls back to its default
		// (separateItems) — exactly how a canvas-authored node looks.
		const parameters = { fieldsToSplitBy: 'name', options: {} };
		const schema = factory({
			...schemaHelpers,
			parameters,
			resolveSchema: (cfg: Parameters<typeof schemaHelpers.resolveSchema>[0]) =>
				schemaHelpers.resolveSchema(cfg),
			resolveOneOfSchemas: (cfg: Parameters<typeof schemaHelpers.resolveOneOfSchemas>[0]) =>
				schemaHelpers.resolveOneOfSchemas(cfg),
		});

		const result = schema.safeParse({ parameters });
		expect(result.success).toBe(true);
	});

	describe('root-path show condition', () => {
		// Mirrors the OpenAI Chat Model node: `builtInTools` is shown by
		// `/responsesApiEnabled`, which defaults to true.
		const rootPathNode: NodeTypeDescription = {
			...baseNode,
			name: 'n8n-nodes-base.rootPathShow',
			displayName: 'Root Path Show',
			version: 1,
			properties: [
				{
					displayName: 'Use Responses API',
					name: 'responsesApiEnabled',
					type: 'boolean',
					default: true,
				},
				{
					displayName: 'Built-in Tools',
					name: 'builtInTools',
					type: 'collection',
					default: {},
					options: [
						{
							displayName: 'Code Interpreter',
							name: 'codeInterpreter',
							type: 'boolean',
							default: true,
						} as NodeProperty,
					],
					displayOptions: { show: { '/responsesApiEnabled': [true] } },
				},
			],
		};

		function parse(parameters: Record<string, unknown>): boolean {
			const factory = loadFactory(generateSingleVersionSchemaFile(rootPathNode, 1));
			const schema = factory({
				...schemaHelpers,
				parameters,
				resolveSchema: (cfg: Parameters<typeof schemaHelpers.resolveSchema>[0]) =>
					schemaHelpers.resolveSchema(cfg),
				resolveOneOfSchemas: (cfg: Parameters<typeof schemaHelpers.resolveOneOfSchemas>[0]) =>
					schemaHelpers.resolveOneOfSchemas(cfg),
			});
			return schema.safeParse({ parameters }).success;
		}

		it('accepts the field when the root-path property is unset and its default shows it', () => {
			expect(parse({ builtInTools: { codeInterpreter: true } })).toBe(true);
		});

		it('rejects the field when the root-path property is set to a value that hides it', () => {
			expect(parse({ responsesApiEnabled: false, builtInTools: { codeInterpreter: true } })).toBe(
				false,
			);
		});
	});
});

describe('extractDefaultsForDisplayOptions', () => {
	it('extracts defaults for properties referenced in show conditions', () => {
		const displayOptions = { show: { multipleMethods: [false, true] } };
		const allProperties: NodeProperty[] = [
			{
				name: 'multipleMethods',
				displayName: 'Multiple Methods',
				type: 'boolean',
				default: false,
			},
		];

		const defaults = extractDefaultsForDisplayOptions(displayOptions, allProperties);

		expect(defaults).toEqual({ multipleMethods: false });
	});

	it('extracts defaults for properties referenced in hide conditions', () => {
		const displayOptions = { hide: { mode: ['simple'] } };
		const allProperties: NodeProperty[] = [
			{
				name: 'mode',
				displayName: 'Mode',
				type: 'options',
				default: 'advanced',
				options: [
					{ name: 'Simple', value: 'simple' },
					{ name: 'Advanced', value: 'advanced' },
				],
			},
		];

		const defaults = extractDefaultsForDisplayOptions(displayOptions, allProperties);

		expect(defaults).toEqual({ mode: 'advanced' });
	});

	it('extracts defaults for multiple referenced properties', () => {
		const displayOptions = {
			show: { multipleMethods: [true], authentication: ['predefined'] },
		};
		const allProperties: NodeProperty[] = [
			{
				name: 'multipleMethods',
				displayName: 'Multiple Methods',
				type: 'boolean',
				default: false,
			},
			{
				name: 'authentication',
				displayName: 'Authentication',
				type: 'options',
				default: 'none',
				options: [
					{ name: 'None', value: 'none' },
					{ name: 'Predefined', value: 'predefined' },
				],
			},
		];

		const defaults = extractDefaultsForDisplayOptions(displayOptions, allProperties);

		expect(defaults).toEqual({ multipleMethods: false, authentication: 'none' });
	});

	it('skips properties without defaults', () => {
		const displayOptions = { show: { propWithDefault: [true], propWithoutDefault: ['value'] } };
		const allProperties: NodeProperty[] = [
			{
				name: 'propWithDefault',
				displayName: 'With Default',
				type: 'boolean',
				default: true,
			},
			{
				name: 'propWithoutDefault',
				displayName: 'Without Default',
				type: 'string',
				// No default
			},
		];

		const defaults = extractDefaultsForDisplayOptions(displayOptions, allProperties);

		expect(defaults).toEqual({ propWithDefault: true });
		expect(defaults).not.toHaveProperty('propWithoutDefault');
	});

	it('skips @version meta-property', () => {
		const displayOptions = { show: { '@version': [1, 2], mode: ['advanced'] } };
		const allProperties: NodeProperty[] = [
			{
				name: 'mode',
				displayName: 'Mode',
				type: 'string',
				default: 'simple',
			},
		];

		const defaults = extractDefaultsForDisplayOptions(displayOptions, allProperties);

		expect(defaults).toEqual({ mode: 'simple' });
		expect(defaults).not.toHaveProperty('@version');
	});

	it('extracts defaults for root path references (/ prefix) without the prefix', () => {
		const displayOptions = { show: { '/globalSetting': ['enabled'], mode: ['advanced'] } };
		const allProperties: NodeProperty[] = [
			{
				name: 'mode',
				displayName: 'Mode',
				type: 'string',
				default: 'simple',
			},
			{
				name: 'globalSetting',
				displayName: 'Global Setting',
				type: 'string',
				default: 'enabled',
			},
		];

		const defaults = extractDefaultsForDisplayOptions(displayOptions, allProperties);

		expect(defaults).toEqual({ mode: 'simple', globalSetting: 'enabled' });
	});

	it('handles nested property paths by extracting base property', () => {
		const displayOptions = { show: { 'options.format': ['json'] } };
		const allProperties: NodeProperty[] = [
			{
				name: 'options',
				displayName: 'Options',
				type: 'collection',
				default: { format: 'text' },
				options: [],
			},
		];

		const defaults = extractDefaultsForDisplayOptions(displayOptions, allProperties);

		expect(defaults).toEqual({ options: { format: 'text' } });
	});

	it('returns empty object when no properties have defaults', () => {
		const displayOptions = { show: { propA: ['value'], propB: ['value'] } };
		const allProperties: NodeProperty[] = [
			{
				name: 'propA',
				displayName: 'Property A',
				type: 'string',
				// No default
			},
			{
				name: 'propB',
				displayName: 'Property B',
				type: 'string',
				// No default
			},
		];

		const defaults = extractDefaultsForDisplayOptions(displayOptions, allProperties);

		expect(defaults).toEqual({});
	});

	it('returns empty object for empty displayOptions', () => {
		const defaults = extractDefaultsForDisplayOptions({}, []);
		expect(defaults).toEqual({});
	});
});

describe('mapPropertyToZodSchema for multipleValues', () => {
	it('wraps repeatable string fields in an array schema', () => {
		const prop: NodeProperty = {
			name: 'attendees',
			displayName: 'Attendees',
			type: 'string',
			default: '',
			typeOptions: {
				multipleValues: true,
			},
		};

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).toBe('z.array(stringOrExpression)');
	});

	it('applies noDataExpression to repeatable fields before wrapping the array schema', () => {
		const prop: NodeProperty = {
			name: 'resource',
			displayName: 'Resource',
			type: 'string',
			default: '',
			noDataExpression: true,
			typeOptions: {
				multipleValues: true,
			},
		};

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).toBe('z.array(z.string())');
	});

	it('wraps nested repeatable string fields in an array schema', () => {
		const prop: NodeProperty = {
			name: 'attendeesUi',
			displayName: 'Attendees',
			type: 'fixedCollection',
			default: {},
			options: [
				{
					name: 'values',
					displayName: 'Values',
					values: [
						{
							name: 'attendees',
							displayName: 'Attendees',
							type: 'string',
							default: '',
							typeOptions: {
								multipleValues: true,
							},
						},
					],
				},
			],
		};

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).toContain('attendees: z.array(stringOrExpression).optional()');
	});
});

describe('stripDiscriminatorKeysFromDisplayOptions', () => {
	it('removes discriminator keys from show conditions', () => {
		const result = stripDiscriminatorKeysFromDisplayOptions(
			{ show: { resource: ['task'], operation: ['create'], mode: ['advanced'] } },
			['resource', 'operation'],
		);
		expect(result).toEqual({ show: { mode: ['advanced'] } });
	});

	it('returns undefined when all conditions are discriminator keys', () => {
		const result = stripDiscriminatorKeysFromDisplayOptions(
			{ show: { resource: ['task'], operation: ['create'] } },
			['resource', 'operation'],
		);
		expect(result).toBeUndefined();
	});

	it('removes discriminator keys from hide conditions', () => {
		const result = stripDiscriminatorKeysFromDisplayOptions(
			{ hide: { resource: ['task'], advanced: ['false'] } },
			['resource'],
		);
		expect(result).toEqual({ hide: { advanced: ['false'] } });
	});

	it('handles both show and hide conditions', () => {
		const result = stripDiscriminatorKeysFromDisplayOptions(
			{
				show: { resource: ['task'], mode: ['advanced'] },
				hide: { operation: ['delete'], status: ['disabled'] },
			},
			['resource', 'operation'],
		);
		expect(result).toEqual({
			show: { mode: ['advanced'] },
			hide: { status: ['disabled'] },
		});
	});

	it('handles empty displayOptions', () => {
		const result = stripDiscriminatorKeysFromDisplayOptions({}, ['resource']);
		expect(result).toBeUndefined();
	});

	it('strips @version along with other discriminator keys', () => {
		const result = stripDiscriminatorKeysFromDisplayOptions(
			{ show: { '@version': [1, 1.1], resource: ['task'], someOther: ['value'] } },
			['resource', 'operation', '@version'],
		);
		expect(result).toEqual({ show: { someOther: ['value'] } });
	});

	it('returns undefined when only @version remains after stripping other discriminators', () => {
		const result = stripDiscriminatorKeysFromDisplayOptions(
			{ show: { '@version': [1, 1.1], resource: ['task'] } },
			['resource', '@version'],
		);
		expect(result).toBeUndefined();
	});
});

describe('mergeDisplayOptions', () => {
	it('merges show conditions with same key', () => {
		const result = mergeDisplayOptions(
			{ show: { promptType: ['guardrails'] } },
			{ show: { promptType: ['auto'] } },
		);
		expect(result).toEqual({ show: { promptType: ['guardrails', 'auto'] } });
	});

	it('merges show conditions with different keys', () => {
		const result = mergeDisplayOptions(
			{ show: { promptType: ['guardrails'] } },
			{ show: { mode: ['advanced'] } },
		);
		expect(result).toEqual({
			show: { promptType: ['guardrails'], mode: ['advanced'] },
		});
	});

	it('merges hide conditions with same key', () => {
		const result = mergeDisplayOptions(
			{ hide: { resource: ['task'] } },
			{ hide: { resource: ['project'] } },
		);
		expect(result).toEqual({ hide: { resource: ['task', 'project'] } });
	});

	it('merges both show and hide conditions', () => {
		const result = mergeDisplayOptions(
			{ show: { promptType: ['guardrails'] }, hide: { mode: ['simple'] } },
			{ show: { promptType: ['auto'] }, hide: { mode: ['advanced'] } },
		);
		expect(result).toEqual({
			show: { promptType: ['guardrails', 'auto'] },
			hide: { mode: ['simple', 'advanced'] },
		});
	});

	it('adds incoming show conditions when existing has none', () => {
		const result = mergeDisplayOptions({}, { show: { promptType: ['auto'] } });
		expect(result).toEqual({ show: { promptType: ['auto'] } });
	});

	it('adds incoming hide conditions when existing has none', () => {
		const result = mergeDisplayOptions(
			{ show: { promptType: ['guardrails'] } },
			{ hide: { mode: ['advanced'] } },
		);
		expect(result).toEqual({
			show: { promptType: ['guardrails'] },
			hide: { mode: ['advanced'] },
		});
	});

	it('avoids duplicate values when merging', () => {
		const result = mergeDisplayOptions(
			{ show: { promptType: ['guardrails', 'auto'] } },
			{ show: { promptType: ['auto', 'define'] } },
		);
		expect(result).toEqual({
			show: { promptType: ['guardrails', 'auto', 'define'] },
		});
	});

	it('handles object values using JSON comparison', () => {
		const result = mergeDisplayOptions(
			{ show: { complexKey: [{ _cnd: { eq: 'value1' } }] } },
			{ show: { complexKey: [{ _cnd: { eq: 'value2' } }, { _cnd: { eq: 'value1' } }] } },
		);
		expect(result).toEqual({
			show: { complexKey: [{ _cnd: { eq: 'value1' } }, { _cnd: { eq: 'value2' } }] },
		});
	});

	it('preserves existing when incoming is empty', () => {
		const result = mergeDisplayOptions({ show: { promptType: ['guardrails'] } }, {});
		expect(result).toEqual({ show: { promptType: ['guardrails'] } });
	});

	it('handles three-way merge for Agent text field scenario', () => {
		// Simulates the real-world scenario: Agent node has 3 text fields
		let merged: { show?: Record<string, unknown[]>; hide?: Record<string, unknown[]> } = {
			show: { promptType: ['guardrails'] },
		};
		merged = mergeDisplayOptions(merged, { show: { promptType: ['auto'] } });
		merged = mergeDisplayOptions(merged, { show: { promptType: ['define'] } });

		expect(merged).toEqual({
			show: { promptType: ['guardrails', 'auto', 'define'] },
		});
	});
});

describe('generateDiscriminatorSchemaFile with displayOptions', () => {
	const baseNodeProps = {
		group: ['transform'] as string[],
		inputs: ['main'] as string[],
		outputs: ['main'] as string[],
	};

	it('imports resolveSchema when properties have remaining displayOptions', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.testNode',
			displayName: 'Test Node',
			version: 1,
			properties: [],
		};

		const props: NodeProperty[] = [
			{
				name: 'conditionalField',
				displayName: 'Conditional',
				type: 'string',
				default: '',
				displayOptions: { show: { resource: ['task'], mode: ['advanced'] } },
			},
		];

		const code = generateDiscriminatorSchemaFile(
			node,
			1,
			{ resource: 'task', operation: 'create' },
			props,
			5,
			[],
		);

		// CommonJS: resolveSchema is included in the require destructure
		expect(code).toContain('resolveSchema, resolveOneOfSchemas }');
	});

	it('uses resolveSchema for properties with remaining displayOptions', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.testNode',
			displayName: 'Test Node',
			version: 1,
			properties: [],
		};

		const props: NodeProperty[] = [
			{
				name: 'conditionalField',
				displayName: 'Conditional',
				type: 'string',
				default: '',
				displayOptions: { show: { resource: ['task'], mode: ['advanced'] } },
			},
		];

		const code = generateDiscriminatorSchemaFile(
			node,
			1,
			{ resource: 'task', operation: 'create' },
			props,
			5,
			[],
		);

		expect(code).toContain('resolveSchema({');
		expect(code).toContain('"mode"'); // Remaining condition preserved
	});

	it('uses resolveOneOfSchemas for duplicate properties with different displayOptions', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.testNode',
			displayName: 'Test Node',
			version: 1,
			properties: [],
		};

		const props: NodeProperty[] = [
			{
				name: 'body',
				displayName: 'Body',
				type: 'string',
				default: '',
				displayOptions: { show: { sendBody: [true], specifyBody: ['string'] } },
			},
			{
				name: 'body',
				displayName: 'Body',
				type: 'string',
				default: '',
				displayOptions: { show: { sendBody: [true], contentType: ['raw'] } },
			},
		];

		const code = generateDiscriminatorSchemaFile(node, 1, {}, props, 5, []);

		expect(code).toContain('resolveOneOfSchemas');
		expect(code).toContain('body: resolveOneOfSchemas({');
		expect(code).toContain('"specifyBody":["string"]');
		expect(code).toContain('"contentType":["raw"]');
		expect(code).not.toContain('"specifyBody":["string"],"contentType":["raw"]');
	});

	it('uses static property schema when displayOptions only contain discriminator keys', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.testNode',
			displayName: 'Test Node',
			version: 1,
			properties: [],
		};

		const props: NodeProperty[] = [
			{
				name: 'simpleField',
				displayName: 'Simple',
				type: 'string',
				default: '',
				displayOptions: { show: { resource: ['task'], operation: ['create'] } },
			},
		];

		const code = generateDiscriminatorSchemaFile(
			node,
			1,
			{ resource: 'task', operation: 'create' },
			props,
			5,
			[],
		);

		// All discriminated schemas export factory functions via CommonJS module.exports
		expect(code).toContain('module.exports = function getSchema');
		// But the property uses static schema (no resolveSchema call in body)
		expect(code).toContain('simpleField: stringOrExpression');
		expect(code).not.toMatch(/simpleField:.*resolveSchema/);
	});

	it('always exports factory function for discriminated schemas', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.testNode',
			displayName: 'Test Node',
			version: 1,
			properties: [],
		};

		const props: NodeProperty[] = [
			{
				name: 'conditionalField',
				displayName: 'Conditional',
				type: 'string',
				default: '',
				displayOptions: { show: { mode: ['advanced'] } },
			},
		];

		const code = generateDiscriminatorSchemaFile(
			node,
			1,
			{ resource: 'task', operation: 'create' },
			props,
			5,
			[],
		);

		// CommonJS module.exports for factory function with all helpers as parameters
		expect(code).toContain('module.exports = function getSchema({ parameters, z,');
		expect(code).toContain('resolveSchema, resolveOneOfSchemas }');
		expect(code).toContain('return z.object({');
	});

	it('does not import resolveSchema when no properties need dynamic resolution', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.testNode',
			displayName: 'Test Node',
			version: 1,
			properties: [],
		};

		const props: NodeProperty[] = [
			{
				name: 'simpleField',
				displayName: 'Simple',
				type: 'string',
				default: '',
			},
		];

		const code = generateDiscriminatorSchemaFile(
			node,
			1,
			{ resource: 'task', operation: 'create' },
			props,
			5,
			[],
		);

		// Factory function always has resolveSchema in signature (CommonJS)
		expect(code).toContain('module.exports = function getSchema');
		// But should not import resolveSchema from base.schema if not used in body
		// Check that resolveSchema is not in the require import (not in the function signature)
		expect(code).not.toMatch(/require\([^)]+\).*resolveSchema/);
	});

	it('strips @version from displayOptions along with resource/operation', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.testNode',
			displayName: 'Test Node',
			version: 1,
			properties: [],
		};

		const props: NodeProperty[] = [
			{
				name: 'conditionalField',
				displayName: 'Conditional',
				type: 'string',
				default: '',
				// displayOptions with @version - should be stripped since version is implicit in file path
				displayOptions: { show: { '@version': [1, 1.1], resource: ['task'], mode: ['advanced'] } },
			},
		];

		const code = generateDiscriminatorSchemaFile(
			node,
			1,
			{ resource: 'task', operation: 'create' },
			props,
			5,
			[],
		);

		// Should contain resolveSchema call since mode remains
		expect(code).toContain('resolveSchema({');
		// Should contain mode condition (not stripped)
		expect(code).toContain('"mode"');
		// Should NOT contain @version in the displayOptions (it's redundant)
		expect(code).not.toContain('"@version"');
	});

	it('converts to static property when @version is the only remaining condition', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.testNode',
			displayName: 'Test Node',
			version: 1,
			properties: [],
		};

		const props: NodeProperty[] = [
			{
				name: 'versionOnlyField',
				displayName: 'Version Only',
				type: 'string',
				default: '',
				// displayOptions with only @version and discriminators - all should be stripped
				displayOptions: { show: { '@version': [1], resource: ['task'], operation: ['create'] } },
			},
		];

		const code = generateDiscriminatorSchemaFile(
			node,
			1,
			{ resource: 'task', operation: 'create' },
			props,
			5,
			[],
		);

		// Should NOT use resolveSchema (no remaining conditions)
		expect(code).not.toMatch(/versionOnlyField:.*resolveSchema/);
		// Should use static schema instead
		expect(code).toContain('versionOnlyField: stringOrExpression');
	});
});

describe('generateSingleVersionSchemaFile', () => {
	const baseNodeProps = {
		group: ['transform'] as string[],
		inputs: ['main'] as string[],
		outputs: ['main'] as string[],
	};

	it('generates factory function when node has properties with displayOptions', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.testNode',
			displayName: 'Test Node',
			version: 1,
			properties: [
				{ name: 'url', displayName: 'URL', type: 'string', required: true, default: '' },
				{
					name: 'conditionalField',
					displayName: 'Conditional Field',
					type: 'string',
					required: true,
					default: '',
					displayOptions: { show: { mode: ['advanced'] } },
				},
			],
		};

		const code = generateSingleVersionSchemaFile(node, 1);

		// Should generate a factory function with all helpers as parameters (CommonJS)
		expect(code).toContain('module.exports = function getSchema({ parameters, z,');
		expect(code).toContain('resolveSchema, resolveOneOfSchemas }');
		expect(code).toContain('return z.object({');
	});

	it('generates static schema when node has no properties with displayOptions', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.simpleNode',
			displayName: 'Simple Node',
			version: 1,
			properties: [
				{ name: 'url', displayName: 'URL', type: 'string', required: true, default: '' },
				{ name: 'method', displayName: 'Method', type: 'string', default: 'GET' },
			],
		};

		const code = generateSingleVersionSchemaFile(node, 1);

		// Should generate factory function - CommonJS format with helpers from parameters
		expect(code).toContain('module.exports = function getSchema({ parameters, z,');
		expect(code).toContain('const parametersSchema = z.object({');
	});

	it('imports resolveSchema helper when generating factory function', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.testNode',
			displayName: 'Test Node',
			version: 1,
			properties: [
				{
					name: 'conditionalField',
					displayName: 'Conditional Field',
					type: 'string',
					default: '',
					displayOptions: { show: { mode: ['advanced'] } },
				},
			],
		};

		const code = generateSingleVersionSchemaFile(node, 1);

		// Should import resolveSchema from base.schema
		expect(code).toContain('resolveSchema');
	});

	it('strips @version from displayOptions since version is implicit in file path', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.testNode',
			displayName: 'Test Node',
			version: 1,
			properties: [
				{
					name: 'conditionalField',
					displayName: 'Conditional Field',
					type: 'string',
					default: '',
					// @version should be stripped, mode should remain
					displayOptions: { show: { '@version': [1, 1.1], mode: ['advanced'] } },
				},
			],
		};

		const code = generateSingleVersionSchemaFile(node, 1);

		// Should contain resolveSchema call since mode remains
		expect(code).toContain('resolveSchema({');
		// Should contain mode condition
		expect(code).toContain('"mode"');
		// Should NOT contain @version in the displayOptions
		expect(code).not.toContain('"@version"');
	});

	it('generates static schema when @version is the only displayOption', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.simpleNode',
			displayName: 'Simple Node',
			version: 1,
			properties: [
				{
					name: 'versionField',
					displayName: 'Version Field',
					type: 'string',
					default: '',
					// Only @version in displayOptions - should be fully stripped
					displayOptions: { show: { '@version': [1] } },
				},
			],
		};

		const code = generateSingleVersionSchemaFile(node, 1);

		// Should generate factory function - CommonJS format with helpers from parameters
		expect(code).toContain('module.exports = function getSchema({ parameters, z,');
		// Should NOT contain @version anywhere
		expect(code).not.toContain('@version');
		// Should NOT need resolveSchema since @version displayOptions are stripped
		expect(code).not.toContain('resolveSchema');
	});

	it('generates static schema for multi-version node where @version is the only displayOption', () => {
		// This tests the calTrigger scenario: multi-version node with version-conditional properties
		// The actual calTrigger has TWO version properties - one for each @version
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.calTrigger',
			displayName: 'Cal.com Trigger',
			version: [1, 2], // Multi-version node - this is key!
			properties: [
				{
					name: 'events',
					displayName: 'Events',
					type: 'multiOptions',
					options: [{ name: 'Created', value: 'CREATED' }],
					default: [],
					required: true,
				},
				// First version property - for v1
				{
					name: 'version',
					displayName: 'API Version',
					type: 'options',
					options: [
						{ name: 'v1', value: 1 },
						{ name: 'v2', value: 2 },
					],
					default: 1,
					displayOptions: { show: { '@version': [1] } },
				},
				// Second version property - for v2 (should be filtered out for v1 schema)
				{
					name: 'version',
					displayName: 'API Version',
					type: 'options',
					options: [
						{ name: 'v1', value: 1 },
						{ name: 'v2', value: 2 },
					],
					default: 2,
					displayOptions: { show: { '@version': [2] } },
				},
			],
		};

		const code = generateSingleVersionSchemaFile(node, 1);

		// Should generate factory function - CommonJS format with helpers from parameters
		expect(code).toContain('module.exports = function getSchema({ parameters, z,');
		// Should NOT contain @version anywhere
		expect(code).not.toContain('@version');
		// Should NOT need resolveSchema since @version displayOptions are stripped
		expect(code).not.toContain('resolveSchema');
	});
});

describe('collection sub-fields with typeOptions.multipleValues', () => {
	const baseNodeProps = {
		group: ['transform'] as string[],
		inputs: ['main'] as string[],
		outputs: ['main'] as string[],
	};

	it('generates z.array(stringOrExpression) for a string sub-field with multipleValues: true', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.testNode',
			displayName: 'Test Node',
			version: 1,
			properties: [
				{
					name: 'additionalFields',
					displayName: 'Additional Fields',
					type: 'collection',
					default: {},
					options: [
						{
							name: 'attendees',
							displayName: 'Attendees',
							type: 'string',
							default: '',
							typeOptions: { multipleValues: true },
						} as NodeProperty,
					],
				},
			],
		};

		const code = generateSingleVersionSchemaFile(node, 1);

		expect(code).toContain('z.array(stringOrExpression)');
		// Should NOT just be a plain stringOrExpression for attendees
		expect(code).not.toMatch(/attendees:\s*stringOrExpression[^)]/);
	});

	it('generates stringOrExpression (no array) for a string sub-field without multipleValues', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.testNode',
			displayName: 'Test Node',
			version: 1,
			properties: [
				{
					name: 'additionalFields',
					displayName: 'Additional Fields',
					type: 'collection',
					default: {},
					options: [
						{
							name: 'description',
							displayName: 'Description',
							type: 'string',
							default: '',
						} as NodeProperty,
					],
				},
			],
		};

		const code = generateSingleVersionSchemaFile(node, 1);

		expect(code).toContain('description: stringOrExpression');
		expect(code).not.toContain('z.array(stringOrExpression)');
	});

	it('generates z.array(numberOrExpression) for a number sub-field with multipleValues: true', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.testNode',
			displayName: 'Test Node',
			version: 1,
			properties: [
				{
					name: 'config',
					displayName: 'Config',
					type: 'collection',
					default: {},
					options: [
						{
							name: 'ports',
							displayName: 'Ports',
							type: 'number',
							default: 0,
							typeOptions: { multipleValues: true },
						} as NodeProperty,
					],
				},
			],
		};

		const code = generateSingleVersionSchemaFile(node, 1);

		expect(code).toContain('z.array(numberOrExpression)');
	});

	it('generates z.array(...) for an options sub-field with multipleValues: true', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.testNode',
			displayName: 'Test Node',
			version: 1,
			properties: [
				{
					name: 'additionalFields',
					displayName: 'Additional Fields',
					type: 'collection',
					default: {},
					options: [
						{
							name: 'labels',
							displayName: 'Labels',
							type: 'options',
							default: '',
							typeOptions: { multipleValues: true },
							options: [
								{ name: 'Personal', value: 'personal' },
								{ name: 'Work', value: 'work' },
							],
						} as NodeProperty,
					],
				},
			],
		};

		const code = generateSingleVersionSchemaFile(node, 1);

		expect(code).toContain('z.array(');
	});

	it('generates z.array(z.string()) for a string sub-field with multipleValues: true and noDataExpression: true', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.testNode',
			displayName: 'Test Node',
			version: 1,
			properties: [
				{
					name: 'additionalFields',
					displayName: 'Additional Fields',
					type: 'collection',
					default: {},
					options: [
						{
							name: 'attendees',
							displayName: 'Attendees',
							type: 'string',
							default: '',
							noDataExpression: true,
							typeOptions: { multipleValues: true },
						} as NodeProperty,
					],
				},
			],
		};

		const code = generateSingleVersionSchemaFile(node, 1);

		expect(code).toContain('z.array(z.string())');
		// Should not use stringOrExpression inside the array (the bug)
		expect(code).not.toContain('z.array(stringOrExpression)');
	});

	it('generates z.array(z.number()) for a number sub-field with multipleValues: true and noDataExpression: true', () => {
		const node: NodeTypeDescription = {
			...baseNodeProps,
			name: 'n8n-nodes-base.testNode',
			displayName: 'Test Node',
			version: 1,
			properties: [
				{
					name: 'config',
					displayName: 'Config',
					type: 'collection',
					default: {},
					options: [
						{
							name: 'ports',
							displayName: 'Ports',
							type: 'number',
							default: 0,
							noDataExpression: true,
							typeOptions: { multipleValues: true },
						} as NodeProperty,
					],
				},
			],
		};

		const code = generateSingleVersionSchemaFile(node, 1);

		expect(code).toContain('z.array(z.number())');
		// Should not use numberOrExpression inside the array (the bug)
		expect(code).not.toContain('z.array(numberOrExpression)');
	});
});

describe('generateSubnodeConfigSchemaCode', () => {
	it('generates static schema when AI inputs have no displayOptions', () => {
		const aiInputTypes = [
			{ type: 'ai_languageModel', required: true },
			{ type: 'ai_tool', required: false },
		];

		const code = generateSubnodeConfigSchemaCode(aiInputTypes, 'TestNode');

		// CommonJS exports
		expect(code).toContain('const TestNodeSubnodeConfigSchema = z.object({');
		expect(code).toContain('exports.TestNodeSubnodeConfigSchema = TestNodeSubnodeConfigSchema;');
		expect(code).toContain('model:');
		expect(code).toContain('tools:');
		expect(code).not.toContain('function get');
		expect(code).not.toContain('resolveSchema');
	});

	it('generates factory function when AI inputs have displayOptions (conditional requirements)', () => {
		const aiInputTypes = [
			{
				type: 'ai_languageModel',
				required: true,
				displayOptions: { show: { autoFix: [true] } },
			},
		];

		const code = generateSubnodeConfigSchemaCode(aiInputTypes, 'TestNode');

		// Should generate factory function, not static schema (CommonJS)
		expect(code).toContain('function getTestNodeSubnodeConfigSchema(');
		expect(code).toContain(
			'exports.getTestNodeSubnodeConfigSchema = getTestNodeSubnodeConfigSchema;',
		);
		expect(code).toContain('{ parameters, resolveSchema }');
		expect(code).toContain('return z.object({');
		// Should use resolveSchema for conditional field
		expect(code).toContain('resolveSchema({');
		expect(code).toContain('"autoFix"'); // displayOptions preserved
		expect(code).toContain('required: true');
	});

	it('makes subnodes optional when all required AI inputs have displayOptions', () => {
		// This is the key test for the fix: when ai_languageModel has displayOptions,
		// it's conditionally required, so subnodes should be optional
		const aiInputTypes = [
			{
				type: 'ai_languageModel',
				required: true, // required but conditional
				displayOptions: { show: { autoFix: [true] } },
			},
		];

		const code = generateSubnodeConfigSchemaCode(aiInputTypes, 'TestNode');

		// Should use resolveSchema to make the field conditionally required
		expect(code).toContain('resolveSchema({');
		expect(code).toContain('required: true');
		expect(code).toContain('displayOptions:');
	});

	it('generates static schema for unconditionally required fields without displayOptions', () => {
		const aiInputTypes = [
			{ type: 'ai_languageModel', required: true }, // no displayOptions = unconditionally required
		];

		const code = generateSubnodeConfigSchemaCode(aiInputTypes, 'TestNode');

		// Should generate static schema (CommonJS)
		expect(code).toContain('const TestNodeSubnodeConfigSchema');
		expect(code).toContain('exports.TestNodeSubnodeConfigSchema = TestNodeSubnodeConfigSchema;');
		expect(code).not.toContain('function get');
		// model should NOT be optional
		expect(code).not.toMatch(/model:.*\.optional\(\)/);
	});

	it('handles mixed conditional and unconditional AI inputs', () => {
		const aiInputTypes = [
			{
				type: 'ai_languageModel',
				required: true,
				displayOptions: { show: { autoFix: [true] } }, // conditional
			},
			{ type: 'ai_tool', required: false }, // unconditional
		];

		const code = generateSubnodeConfigSchemaCode(aiInputTypes, 'TestNode');

		// Should generate factory function because of the conditional field (CommonJS)
		expect(code).toContain('function getTestNodeSubnodeConfigSchema(');
		expect(code).toContain(
			'exports.getTestNodeSubnodeConfigSchema = getTestNodeSubnodeConfigSchema;',
		);
		// model uses resolveSchema
		expect(code).toMatch(/model:.*resolveSchema/);
		// tools is optional (static)
		expect(code).toMatch(/tools:.*\.optional\(\)/);
	});
});

describe('hasRequiredSubnodeFields behavior', () => {
	const baseNodeProps = {
		group: ['transform'] as string[],
		inputs: ['main'] as string[],
		outputs: ['main'] as string[],
	};

	it('makes subnodes optional when all required AI inputs have displayOptions', () => {
		const node = {
			...baseNodeProps,
			name: 'n8n-nodes-langchain.outputParserStructured',
			displayName: 'Structured Output Parser',
			version: 1.3,
			properties: [],
		};

		// This simulates the OutputParserStructured node scenario
		const aiInputTypes = [
			{
				type: 'ai_languageModel',
				required: true, // required: true in builderHint
				displayOptions: { show: { autoFix: [true] } }, // but only when autoFix is true
			},
		];

		const code = generateDiscriminatorSchemaFile(node, 1.3, {}, [], 5, aiInputTypes);

		// The subnodes field should be optional because the model is conditionally required
		expect(code).toMatch(/subnodes:.*\.optional\(\)/);
	});

	it('makes subnodes required when an AI input is unconditionally required', () => {
		const node = {
			...baseNodeProps,
			name: 'n8n-nodes-langchain.agent',
			displayName: 'AI Agent',
			version: 1,
			properties: [],
		};

		const aiInputTypes = [
			{
				type: 'ai_languageModel',
				required: true, // unconditionally required (no displayOptions)
			},
			{
				type: 'ai_tool',
				required: false,
			},
		];

		const code = generateDiscriminatorSchemaFile(node, 1, {}, [], 5, aiInputTypes);

		// The subnodes field should NOT be optional because model is unconditionally required
		expect(code).toContain('subnodes:');
		expect(code).not.toMatch(/subnodes:.*\.optional\(\)/);
	});
});

describe('mapPropertyToZodSchema with noDataExpression', () => {
	it('returns z.string() for string type when noDataExpression is true', () => {
		const prop: NodeProperty = {
			name: 'resource',
			displayName: 'Resource',
			type: 'string',
			default: '',
			noDataExpression: true,
		};
		const schema = mapPropertyToZodSchema(prop);
		expect(schema).toBe('z.string()');
	});

	it('returns z.number() for number type when noDataExpression is true', () => {
		const prop: NodeProperty = {
			name: 'limit',
			displayName: 'Limit',
			type: 'number',
			default: 10,
			noDataExpression: true,
		};
		const schema = mapPropertyToZodSchema(prop);
		expect(schema).toBe('z.number()');
	});

	it('returns z.boolean() for boolean type when noDataExpression is true', () => {
		const prop: NodeProperty = {
			name: 'enabled',
			displayName: 'Enabled',
			type: 'boolean',
			default: false,
			noDataExpression: true,
		};
		const schema = mapPropertyToZodSchema(prop);
		expect(schema).toBe('z.boolean()');
	});

	it('returns option literals without expressionSchema when noDataExpression is true', () => {
		const prop: NodeProperty = {
			name: 'resource',
			displayName: 'Resource',
			type: 'options',
			options: [
				{ name: 'Contact', value: 'contact' },
				{ name: 'Deal', value: 'deal' },
			],
			default: 'contact',
			noDataExpression: true,
		};
		const schema = mapPropertyToZodSchema(prop);
		expect(schema).toContain("z.literal('contact')");
		expect(schema).toContain("z.literal('deal')");
		expect(schema).not.toContain('expressionSchema');
	});

	it('returns z.string() for dateTime type when noDataExpression is true', () => {
		const prop: NodeProperty = {
			name: 'date',
			displayName: 'Date',
			type: 'dateTime',
			default: '',
			noDataExpression: true,
		};
		const schema = mapPropertyToZodSchema(prop);
		expect(schema).toBe('z.string()');
	});

	it('returns z.string() for color type when noDataExpression is true', () => {
		const prop: NodeProperty = {
			name: 'color',
			displayName: 'Color',
			type: 'color',
			default: '#000000',
			noDataExpression: true,
		};
		const schema = mapPropertyToZodSchema(prop);
		expect(schema).toBe('z.string()');
	});

	it('returns z.string() for dynamic options when noDataExpression is true', () => {
		const prop: NodeProperty = {
			name: 'field',
			displayName: 'Field',
			type: 'options',
			default: '',
			noDataExpression: true,
			typeOptions: { loadOptionsMethod: 'getFields' },
		};
		const schema = mapPropertyToZodSchema(prop);
		expect(schema).toBe('z.string()');
	});

	it('still returns stringOrExpression when noDataExpression is false', () => {
		const prop: NodeProperty = {
			name: 'url',
			displayName: 'URL',
			type: 'string',
			default: '',
			noDataExpression: false,
		};
		const schema = mapPropertyToZodSchema(prop);
		expect(schema).toBe('stringOrExpression');
	});

	it('still returns stringOrExpression when noDataExpression is undefined', () => {
		const prop: NodeProperty = {
			name: 'url',
			displayName: 'URL',
			type: 'string',
			default: '',
		};
		const schema = mapPropertyToZodSchema(prop);
		expect(schema).toBe('stringOrExpression');
	});
});

describe('narrowDisplayOptionsByDisabled', () => {
	it('returns inputs unchanged when the property has no disabledOptions', () => {
		const prop: NodeProperty = {
			name: 'sessionKey',
			displayName: 'Session Key',
			type: 'string',
			default: '',
			displayOptions: { show: { sessionIdType: ['customKey'] } },
		};

		const result = narrowDisplayOptionsByDisabled(prop);

		expect(result.fullyDisabled).toBe(false);
		expect(result.displayOptions).toEqual({ show: { sessionIdType: ['customKey'] } });
	});

	it('flags the property as fully disabled when all visible states are disabled', () => {
		const prop: NodeProperty = {
			name: 'sessionKey',
			displayName: 'Session Key',
			type: 'string',
			default: '={{ $json.sessionId }}',
			displayOptions: { show: { sessionIdType: ['fromInput'] } },
			disabledOptions: { show: { sessionIdType: ['fromInput'] } },
		};

		const result = narrowDisplayOptionsByDisabled(prop);

		expect(result.fullyDisabled).toBe(true);
		expect(result.displayOptions).toBeUndefined();
	});

	it('removes only the disabled values and keeps the remaining visible states', () => {
		const prop: NodeProperty = {
			name: 'text',
			displayName: 'Text',
			type: 'string',
			default: '',
			displayOptions: { show: { promptType: ['auto', 'define', 'guardrails'] } },
			disabledOptions: { show: { promptType: ['auto', 'guardrails'] } },
		};

		const result = narrowDisplayOptionsByDisabled(prop);

		expect(result.fullyDisabled).toBe(false);
		expect(result.displayOptions).toEqual({ show: { promptType: ['define'] } });
	});

	it('converts disabledOptions on keys absent from displayOptions.show into hide constraints', () => {
		const prop: NodeProperty = {
			name: 'field',
			displayName: 'Field',
			type: 'string',
			default: '',
			displayOptions: { show: { mode: ['a'] } },
			disabledOptions: { show: { otherField: ['x'] } },
		};

		const result = narrowDisplayOptionsByDisabled(prop);

		expect(result.fullyDisabled).toBe(false);
		expect(result.displayOptions).toEqual({
			show: { mode: ['a'] },
			hide: { otherField: ['x'] },
		});
	});

	it('converts disabledOptions into hide when the property has no displayOptions.show', () => {
		const prop: NodeProperty = {
			name: 'inputType',
			displayName: 'Input Type',
			type: 'options',
			default: 'binary',
			disabledOptions: { show: { 'options.batch': [true] } },
		};

		const result = narrowDisplayOptionsByDisabled(prop);

		expect(result.fullyDisabled).toBe(false);
		expect(result.displayOptions).toEqual({ hide: { 'options.batch': [true] } });
	});

	it('merges disabledOptions into an existing displayOptions.hide for the same key', () => {
		const prop: NodeProperty = {
			name: 'field',
			displayName: 'Field',
			type: 'string',
			default: '',
			displayOptions: { hide: { mode: ['x'] } },
			disabledOptions: { show: { mode: ['y'] } },
		};

		const result = narrowDisplayOptionsByDisabled(prop);

		expect(result.fullyDisabled).toBe(false);
		expect(result.displayOptions).toEqual({ hide: { mode: ['x', 'y'] } });
	});

	it('does not mutate the original displayOptions.hide when merging', () => {
		const originalHide = { mode: ['x'] };
		const prop: NodeProperty = {
			name: 'field',
			displayName: 'Field',
			type: 'string',
			default: '',
			displayOptions: { hide: originalHide },
			disabledOptions: { show: { mode: ['y'] } },
		};

		narrowDisplayOptionsByDisabled(prop);

		expect(originalHide).toEqual({ mode: ['x'] });
	});
});

describe('mapPropertyToZodSchema for fixedCollection with field-count constraints', () => {
	const buildFilters = (typeOptions: NodeProperty['typeOptions']): NodeProperty => ({
		name: 'filters',
		displayName: 'Filters',
		type: 'fixedCollection',
		default: {},
		typeOptions,
		options: [
			{
				name: 'conditions',
				displayName: 'Conditions',
				values: [{ name: 'keyName', displayName: 'Key', type: 'string', default: '' }],
			},
		],
	});

	it('applies .min() to the array when multipleValues and minRequiredFields are set', () => {
		const schema = mapPropertyToZodSchema(
			buildFilters({ multipleValues: true, minRequiredFields: 1 }),
		);
		expect(schema).toContain('conditions: z.array(');
		expect(schema).toContain(').min(1)');
	});

	it('applies .max() to the array when multipleValues and maxAllowedFields are set', () => {
		const schema = mapPropertyToZodSchema(
			buildFilters({ multipleValues: true, maxAllowedFields: 3 }),
		);
		expect(schema).toContain(').max(3)');
	});

	it('combines .min() and .max() when both constraints are set', () => {
		const schema = mapPropertyToZodSchema(
			buildFilters({ multipleValues: true, minRequiredFields: 1, maxAllowedFields: 5 }),
		);
		expect(schema).toContain('.min(1).max(5)');
	});

	it('omits .min() when minRequiredFields is 0', () => {
		const schema = mapPropertyToZodSchema(
			buildFilters({ multipleValues: true, minRequiredFields: 0 }),
		);
		expect(schema).not.toContain('.min(');
	});

	it('does not apply .min() when multipleValues is false', () => {
		const schema = mapPropertyToZodSchema(buildFilters({ minRequiredFields: 1 }));
		expect(schema).not.toContain('z.array(');
		expect(schema).not.toContain('.min(');
	});
});

describe('mapPropertyToZodSchema for duplicate nested collection fields', () => {
	it('unions same-name fixedCollection fields instead of emitting duplicate object keys', () => {
		const prop: NodeProperty = {
			name: 'actionsUi',
			displayName: 'Actions',
			type: 'fixedCollection',
			default: {},
			typeOptions: { multipleValues: true },
			options: [
				{
					name: 'actionFields',
					displayName: 'Action Fields',
					values: [
						{
							displayName: 'Action',
							name: 'action',
							type: 'options',
							default: '',
							options: [
								{ name: 'Find and Replace Text', value: 'replaceAll' },
								{ name: 'Insert', value: 'insert' },
							],
							displayOptions: { show: { object: ['text'] } },
						},
						{
							displayName: 'Action',
							name: 'action',
							type: 'options',
							default: '',
							options: [{ name: 'Delete', value: 'delete' }],
							displayOptions: { show: { object: ['positionedObject'] } },
						},
					],
				},
			],
		};

		const schema = mapPropertyToZodSchema(prop);

		expect(schema.match(/\baction:/g)).toHaveLength(1);
		expect(schema).toContain("z.literal('replaceAll')");
		expect(schema).toContain("z.literal('insert')");
		expect(schema).toContain("z.literal('delete')");
	});

	it('unions same-name collection fields instead of emitting duplicate object keys', () => {
		const prop: NodeProperty = {
			name: 'options',
			displayName: 'Options',
			type: 'collection',
			default: {},
			options: [
				{
					displayName: 'Mode',
					name: 'mode',
					type: 'options',
					default: '',
					options: [{ name: 'List', value: 'list' }],
					displayOptions: { show: { resource: ['file'] } },
				},
				{
					displayName: 'Mode',
					name: 'mode',
					type: 'options',
					default: '',
					options: [{ name: 'Search', value: 'search' }],
					displayOptions: { show: { resource: ['folder'] } },
				},
			],
		};

		const schema = mapPropertyToZodSchema(prop);

		expect(schema.match(/\bmode:/g)).toHaveLength(1);
		expect(schema).toContain("z.literal('list')");
		expect(schema).toContain("z.literal('search')");
	});
});

describe('mapPropertyToZodSchema recursion for nested collection/fixedCollection', () => {
	const stringLeaf: NodeProperty = {
		name: 'leaf',
		displayName: 'Leaf',
		type: 'string',
		default: '',
	};

	const typeOptionsField: NodeProperty = {
		name: 'type',
		displayName: 'Type',
		type: 'options',
		default: 'qs',
		options: [
			{ name: 'Body', value: 'body' },
			{ name: 'Header', value: 'headers' },
			{ name: 'Query', value: 'qs' },
		],
	};

	it('walks into a fixedCollection nested inside another fixedCollection', () => {
		const prop: NodeProperty = {
			name: 'outer',
			displayName: 'Outer',
			type: 'fixedCollection',
			default: {},
			options: [
				{
					name: 'group',
					displayName: 'Group',
					values: [
						{
							name: 'inner',
							displayName: 'Inner',
							type: 'fixedCollection',
							default: {},
							options: [
								{
									name: 'innerGroup',
									displayName: 'Inner Group',
									values: [stringLeaf],
								},
							],
						},
					],
				},
			],
		};

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).not.toContain('z.unknown()');
		expect(schema).toContain('inner: z.object({');
		expect(schema).toContain('innerGroup: z.object({');
		expect(schema).toContain('leaf: stringOrExpression.optional()');
	});

	it('walks into a fixedCollection nested inside a collection (HTTP pagination shape)', () => {
		const nestedPagination: NodeProperty = {
			name: 'pagination',
			displayName: 'Pagination',
			type: 'fixedCollection',
			default: {},
			options: [
				{
					name: 'pagination',
					displayName: 'Pagination',
					values: [
						{
							name: 'parameters',
							displayName: 'Parameters',
							type: 'fixedCollection',
							default: {},
							typeOptions: { multipleValues: true },
							options: [
								{
									name: 'parameters',
									displayName: 'Parameter',
									values: [typeOptionsField],
								},
							],
						},
					],
				},
			],
		};
		const prop = {
			name: 'options',
			displayName: 'Options',
			type: 'collection',
			default: {},
			options: [nestedPagination],
		} as unknown as NodeProperty;

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).not.toContain('z.unknown()');
		expect(schema).toContain("z.literal('body')");
		expect(schema).toContain("z.literal('headers')");
		expect(schema).toContain("z.literal('qs')");
		expect(schema).toContain('expressionSchema');
	});

	it('walks into a collection nested inside a fixedCollection', () => {
		const prop: NodeProperty = {
			name: 'outer',
			displayName: 'Outer',
			type: 'fixedCollection',
			default: {},
			options: [
				{
					name: 'group',
					displayName: 'Group',
					values: [
						{
							name: 'inner',
							displayName: 'Inner',
							type: 'collection',
							default: {},
							options: [stringLeaf],
						},
					],
				},
			],
		};

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).not.toContain('z.unknown()');
		expect(schema).toContain('inner: z.object({');
		expect(schema).toContain('leaf: stringOrExpression.optional()');
	});
});

describe('mapPropertyToZodSchema for display-only callout property', () => {
	it('returns empty string for top-level callout property', () => {
		const prop = {
			name: 'info',
			displayName: 'Info',
			type: 'callout',
			default: '',
		} as unknown as NodeProperty;

		expect(mapPropertyToZodSchema(prop)).toBe('');
	});

	it('skips callout properties nested inside a fixedCollection', () => {
		const prop = {
			name: 'outer',
			displayName: 'Outer',
			type: 'fixedCollection',
			default: {},
			options: [
				{
					name: 'group',
					displayName: 'Group',
					values: [
						{
							name: 'info',
							displayName: 'Info',
							type: 'callout',
							default: '',
						},
						{
							name: 'keep',
							displayName: 'Keep',
							type: 'string',
							default: '',
						},
					],
				},
			],
		} as unknown as NodeProperty;

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).not.toContain('z.unknown()');
		expect(schema).not.toContain('info');
		expect(schema).toContain('keep: stringOrExpression.optional()');
	});

	it('skips callout properties nested inside a collection', () => {
		const prop = {
			name: 'options',
			displayName: 'Options',
			type: 'collection',
			default: {},
			options: [
				{
					name: 'info',
					displayName: 'Info',
					type: 'callout',
					default: '',
				},
				{
					name: 'keep',
					displayName: 'Keep',
					type: 'string',
					default: '',
				},
			],
		} as unknown as NodeProperty;

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).not.toContain('z.unknown()');
		expect(schema).not.toContain('info');
		expect(schema).toContain('keep: stringOrExpression.optional()');
	});
});

describe('mapPropertyToZodSchema for data-carrying button and icon types', () => {
	it('maps a top-level button property to stringOrExpression (covers AiTransform instructions)', () => {
		const prop = {
			name: 'instructions',
			displayName: 'Instructions',
			type: 'button',
			default: '',
			typeOptions: { buttonConfig: { hasInputField: true } },
		} as unknown as NodeProperty;

		expect(mapPropertyToZodSchema(prop)).toBe('stringOrExpression');
	});

	it('maps a button nested inside a collection to stringOrExpression', () => {
		const prop = {
			name: 'options',
			displayName: 'Options',
			type: 'collection',
			default: {},
			options: [
				{
					name: 'instructions',
					displayName: 'Instructions',
					type: 'button',
					default: '',
				},
			],
		} as unknown as NodeProperty;

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).not.toContain('z.unknown()');
		expect(schema).toContain('instructions: stringOrExpression.optional()');
	});

	it('maps a top-level icon property to a { type, value } object schema (covers ChatTrigger)', () => {
		const prop = {
			name: 'agentIcon',
			displayName: 'Agent Icon',
			type: 'icon',
			default: { type: 'icon', value: 'bot' },
			noDataExpression: true,
		} as unknown as NodeProperty;

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).not.toContain('z.unknown()');
		expect(schema).toContain("z.literal('icon')");
		expect(schema).toContain("z.literal('emoji')");
		expect(schema).toContain('value: z.string()');
	});

	it('maps an icon nested inside a fixedCollection to a { type, value } object schema', () => {
		const prop = {
			name: 'outer',
			displayName: 'Outer',
			type: 'fixedCollection',
			default: {},
			options: [
				{
					name: 'group',
					displayName: 'Group',
					values: [
						{
							name: 'icon',
							displayName: 'Icon',
							type: 'icon',
							default: { type: 'icon', value: 'comment' },
						},
					],
				},
			],
		} as unknown as NodeProperty;

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).not.toContain('z.unknown()');
		expect(schema).toContain("z.literal('icon')");
		expect(schema).toContain("z.literal('emoji')");
		expect(schema).toContain('value: z.string()');
	});
});

describe('mapPropertyToZodSchema for workflowSelector', () => {
	it('emits a resource-locator-shaped union with list/id modes for a top-level property', () => {
		const prop = {
			name: 'workflowId',
			displayName: 'Workflow',
			type: 'workflowSelector',
			default: '',
			required: true,
		} as unknown as NodeProperty;

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).not.toContain('z.unknown()');
		expect(schema).toContain('__rl: z.literal(true)');
		expect(schema).toContain("z.literal('list')");
		expect(schema).toContain("z.literal('id')");
		expect(schema).toContain('value: z.union([z.string(), z.number()])');
		expect(schema).toContain('cachedResultName: z.string().optional()');
		expect(schema).toContain('expressionSchema');
	});

	it('emits the same schema for a workflowSelector nested inside a collection', () => {
		const prop = {
			name: 'options',
			displayName: 'Options',
			type: 'collection',
			default: {},
			options: [
				{
					name: 'workflowId',
					displayName: 'Workflow',
					type: 'workflowSelector',
					default: '',
				},
			],
		} as unknown as NodeProperty;

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).not.toContain('z.unknown()');
		expect(schema).toContain('__rl: z.literal(true)');
		expect(schema).toContain("z.literal('list')");
		expect(schema).toContain("z.literal('id')");
	});
});

describe('mapPropertyToZodSchema for agentSelector', () => {
	it('emits a resource-locator-shaped union (not z.unknown) like workflowSelector', () => {
		const prop = {
			name: 'agentId',
			displayName: 'Agent',
			type: 'agentSelector',
			default: { mode: 'list', value: '' },
			required: true,
		} as unknown as NodeProperty;

		const schema = mapPropertyToZodSchema(prop);

		expect(schema).not.toContain('z.unknown()');
		expect(schema).toContain('__rl: z.literal(true)');
		expect(schema).toContain("z.literal('list')");
		expect(schema).toContain("z.literal('id')");
		expect(schema).toContain('value: z.union([z.string(), z.number()])');
		expect(schema).toContain('cachedResultName: z.string().optional()');
		expect(schema).toContain('expressionSchema');
	});
});

describe('per-resource operation defaults', () => {
	// Mirrors nodes like Salesforce that declare one `operation` property per
	// resource, each gated by displayOptions and carrying its own default.
	const multiResourceNode: NodeTypeDescription = {
		group: ['transform'],
		inputs: ['main'],
		outputs: ['main'],
		name: 'n8n-nodes-base.testNode',
		displayName: 'Test Node',
		version: 1,
		properties: [
			{
				name: 'resource',
				displayName: 'Resource',
				type: 'options',
				options: [
					{ name: 'Lead', value: 'lead' },
					{ name: 'Search', value: 'search' },
				],
				default: 'lead',
			},
			{
				name: 'operation',
				displayName: 'Operation',
				type: 'options',
				displayOptions: { show: { resource: ['lead'] } },
				options: [
					{ name: 'Create', value: 'create' },
					{ name: 'Get', value: 'get' },
				],
				default: 'create',
			},
			{
				name: 'operation',
				displayName: 'Operation',
				type: 'options',
				displayOptions: { show: { resource: ['search'] } },
				options: [{ name: 'Query', value: 'query' }],
				default: 'query',
			},
		],
	};

	it('applies the default of the operation property scoped to the resource', () => {
		const code = generateResourceIndexSchemaFile(multiResourceNode, 1, 'search', ['query']);

		expect(code).toContain("operation: 'query'");
	});

	it('does not apply another resource’s operation default', () => {
		const code = generateResourceIndexSchemaFile(multiResourceNode, 1, 'search', ['query']);

		expect(code).not.toContain("operation: 'create'");
	});

	it('still applies the default for the first resource', () => {
		const code = generateResourceIndexSchemaFile(multiResourceNode, 1, 'lead', ['create', 'get']);

		expect(code).toContain("operation: 'create'");
	});

	// The editor omits `operation` when it equals the resource's default, so the
	// leaf schema has to accept it as absent.
	it('makes the operation literal defaultable when it is the resource default', () => {
		const code = generateDiscriminatorSchemaFile(
			multiResourceNode,
			1,
			{ resource: 'search', operation: 'query' },
			[],
			5,
			[],
		);

		expect(code).toContain("operation: z.literal('query').default('query')");
	});

	it('keeps the operation literal required when it is not the resource default', () => {
		const code = generateDiscriminatorSchemaFile(
			multiResourceNode,
			1,
			{ resource: 'lead', operation: 'get' },
			[],
			5,
			[],
		);

		expect(code).toContain("operation: z.literal('get'),");
	});

	it('makes the operation literal defaultable for the first resource default', () => {
		const code = generateDiscriminatorSchemaFile(
			multiResourceNode,
			1,
			{ resource: 'lead', operation: 'create' },
			[],
			5,
			[],
		);

		expect(code).toContain("operation: z.literal('create').default('create')");
	});
});
