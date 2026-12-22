import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { ResponseError } from '@n8n/rest-api-client';
import { captureException } from '@sentry/vue';
import type {
	IConnections,
	NodeParameterValueType,
	IDataObject,
	INodeTypeDescription,
	INodePropertyOptions,
	INodeParameters,
	INodeProperties,
} from 'n8n-workflow';
import {
	updateDynamicConnections,
	updateParameterByPath,
	nameIsParameter,
	formatAsExpression,
	parseFromExpression,
	setValue,
	shouldSkipParamValidation,
	createCommonNodeSettings,
	collectSettings,
	resolveDisplayMode,
} from './ndv.utils';
import { CUSTOM_API_CALL_KEY, SWITCH_NODE_TYPE } from '@/app/constants';
import type { INodeUi, IUpdateInformation } from '@/Interface';
import { type Ref, ref } from 'vue';
import { runDataDisplayModeRegistry } from '@n8n/frontend-module-sdk';

vi.mock('@sentry/vue', () => ({ captureException: vi.fn() }));

describe('updateDynamicConnections', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	function updateWithError(error: Error) {
		const node = mock<INodeUi>({ name: 'TestNode', type: SWITCH_NODE_TYPE });
		const connections = { TestNode: { main: [] } };
		return updateDynamicConnections(node, connections, {
			name: 'parameters.numberOutputs',
			get value(): never {
				throw error;
			},
		});
	}

	it('returns null without reporting a 404 response', () => {
		const error = new ResponseError('Not Found', { httpStatusCode: 404 });

		expect(updateWithError(error)).toBeNull();
		expect(captureException).not.toHaveBeenCalled();
	});

	it.each([
		new Error('Unexpected connection update failure'),
		new ResponseError('Internal Server Error', { httpStatusCode: 500 }),
	])('returns null and reports $message once', (error) => {
		expect(updateWithError(error)).toBeNull();
		expect(captureException).toHaveBeenCalledExactlyOnceWith(error);
	});

	it('should remove extra outputs when the number of outputs decreases', () => {
		const node = mock<INodeUi>({
			name: 'TestNode',
			type: SWITCH_NODE_TYPE,
			parameters: { numberOutputs: 3 },
		});

		const connections = mock<IConnections>({
			TestNode: {
				main: [[{ node: 'Node1' }], [{ node: 'Node2' }], [{ node: 'Node3' }]],
			},
		});

		const parameterData = mock<IUpdateInformation<number>>({
			name: 'parameters.numberOutputs',
			value: 2,
		});

		const updatedConnections = updateDynamicConnections(node, connections, parameterData);

		expect(updatedConnections?.TestNode.main).toHaveLength(2);
	});

	it('should splice connections when a rule is removed', () => {
		const node = mock<INodeUi>({
			name: 'TestNode',
			type: SWITCH_NODE_TYPE,
			parameters: {
				rules: { values: [{}, {}, {}] },
				options: {},
			},
		});

		const connections = mock<IConnections>({
			TestNode: {
				main: [[{ node: 'Node1' }], [{ node: 'Node2' }], [{ node: 'Node3' }]],
			},
		});

		const parameterData = mock<IUpdateInformation<number>>({
			name: 'parameters.rules.values[1]',
			value: undefined,
		});

		const updatedConnections = updateDynamicConnections(node, connections, parameterData);

		expect(updatedConnections?.TestNode.main).toHaveLength(2);
		expect(updatedConnections?.TestNode.main[1]?.[0].node).toEqual('Node3');
	});

	it('should handle fallbackOutput === "extra" and all rules removed', () => {
		const node = mock<INodeUi>({
			name: 'TestNode',
			type: SWITCH_NODE_TYPE,
			parameters: {
				options: { fallbackOutput: 'extra' },
			},
		});

		const connections = mock<IConnections>({
			TestNode: {
				main: [[{ node: 'Node1' }], [{ node: 'Node2' }], [{ node: 'Node3' }]],
			},
		});

		const parameterData = mock<IUpdateInformation<number>>({
			name: 'parameters.rules.values',
			value: undefined,
		});

		const updatedConnections = updateDynamicConnections(node, connections, parameterData);

		expect(updatedConnections?.TestNode.main).toHaveLength(1);
		expect(updatedConnections?.TestNode.main[0]?.[0].node).toEqual('Node3');
	});

	it('should add a new connection when a rule is added', () => {
		const node = mock<INodeUi>({
			name: 'TestNode',
			type: SWITCH_NODE_TYPE,
			parameters: {
				rules: { values: [{}, {}] },
				options: { fallbackOutput: 'none' },
			},
		});

		const connections = mock<IConnections>({
			TestNode: {
				main: [[{ node: 'Node1' }], [{ node: 'Node2' }]],
			},
		});

		const parameterData = mock<IUpdateInformation<NodeParameterValueType>>({
			name: 'parameters.rules.values',
			value: [{}, {}, {}],
		});

		const updatedConnections = updateDynamicConnections(node, connections, parameterData);

		expect(updatedConnections?.TestNode.main).toHaveLength(3);
		expect(updatedConnections?.TestNode.main[2]).toEqual([]);
	});

	it('should handle extra output when rule is added and fallbackOutput is extra', () => {
		const node = mock<INodeUi>({
			name: 'TestNode',
			type: SWITCH_NODE_TYPE,
			parameters: {
				rules: { values: [{}, {}] },
				options: { fallbackOutput: 'extra' },
			},
		});

		const connections = mock<IConnections>({
			TestNode: {
				main: [[{ node: 'Node1' }], [{ node: 'Node2' }], [{ node: 'Node3' }]],
			},
		});

		const parameterData = mock<IUpdateInformation<NodeParameterValueType>>({
			name: 'parameters.rules.values',
			value: [{}, {}, {}],
		});

		const updatedConnections = updateDynamicConnections(node, connections, parameterData);

		expect(updatedConnections?.TestNode.main).toHaveLength(4);
		expect(updatedConnections?.TestNode.main[2]).toEqual([]);
		expect(updatedConnections?.TestNode.main[3]?.[0].node).toEqual('Node3');
	});

	it('should maintain correct connections after rules are reordered', () => {
		const node = mock<INodeUi>({
			name: 'TestNode',
			type: SWITCH_NODE_TYPE,
			parameters: {
				rules: { values: [{ id: 'rule1' }, { id: 'rule2' }, { id: 'rule3' }] },
				options: { fallbackOutput: 'extra' },
			},
		});

		const connections = mock<IConnections>({
			TestNode: {
				main: [
					[{ node: 'Node1' }],
					[{ node: 'Node2' }],
					[{ node: 'Node3' }],
					[{ node: 'Fallback' }],
				],
			},
		});

		const currentRules = (node.parameters.rules as { values?: IDataObject[] })?.values;
		const reorderedRules = [currentRules?.[2], currentRules?.[0], currentRules?.[1]];

		const parameterData = mock<IUpdateInformation<NodeParameterValueType>>({
			name: 'parameters.rules.values',
			value: reorderedRules,
		});

		const updatedConnections = updateDynamicConnections(node, connections, parameterData);

		expect(updatedConnections?.TestNode.main).toHaveLength(4);
		expect(updatedConnections?.TestNode.main[0]?.[0].node).toEqual('Node3');
		expect(updatedConnections?.TestNode.main[1]?.[0].node).toEqual('Node1');
		expect(updatedConnections?.TestNode.main[2]?.[0].node).toEqual('Node2');
		expect(updatedConnections?.TestNode.main[3]?.[0].node).toEqual('Fallback');
	});
	it('should return null if no conditions are met', () => {
		const node = mock<INodeUi>({
			name: 'TestNode',
			type: 'otherNodeType',
		});

		const connections = mock<IConnections>({
			TestNode: { main: [] },
		});

		const parameterData = mock<IUpdateInformation<number>>({
			name: 'parameters.otherParameter',
			value: 3,
		});

		const result = updateDynamicConnections(node, connections, parameterData);

		expect(result).toBeNull();
	});
});

describe('updateParameterByPath', () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	it('should update a parameter value by path', () => {
		const nodeParameters = {
			rules: { values: [{ id: 'rule1' }, { id: 'rule2' }] },
		};

		const nodeType = mock<INodeTypeDescription>({
			properties: [],
		});

		const parameterPath = 'parameters.rules.values[1].id';
		const newValue = 'updatedRule2';

		const updatedPath = updateParameterByPath(parameterPath, newValue, nodeParameters, nodeType, 1);

		expect(updatedPath).toBe('rules.values[1].id');
		expect(nodeParameters.rules.values[1].id).toBe('updatedRule2');
	});

	it('should remove a parameter value if newValue is undefined', () => {
		const nodeParameters = {
			rules: { values: [{ id: 'rule1' }, { id: 'rule2' }] },
		};

		const nodeType = mock<INodeTypeDescription>({
			properties: [],
		});

		const parameterPath = 'parameters.rules.values[1]';
		const newValue = undefined;

		const updatedPath = updateParameterByPath(parameterPath, newValue, nodeParameters, nodeType, 1);

		expect(updatedPath).toBe('rules.values[1]');
		expect(nodeParameters.rules.values).toHaveLength(1);
		expect(nodeParameters.rules.values[0].id).toBe('rule1');
	});

	it('should add a new parameter value if path does not exist', () => {
		const nodeParameters = {
			rules: { values: [{ id: 'rule1' }] },
		};

		const nodeType = mock<INodeTypeDescription>({
			properties: [],
		});

		const parameterPath = 'parameters.rules.values[1].id';
		const newValue = 'newRule';

		const updatedPath = updateParameterByPath(parameterPath, newValue, nodeParameters, nodeType, 1);

		expect(updatedPath).toBe('rules.values[1].id');
		expect(nodeParameters.rules.values[1].id).toBe('newRule');
	});

	it('should handle array deletion when newValue is undefined and path is an array', () => {
		const nodeParameters = {
			arrayParam: ['value1', 'value2', 'value3'],
		};

		const nodeType = mock<INodeTypeDescription>({
			properties: [],
		});

		const parameterPath = 'parameters.arrayParam[1]';
		const newValue = undefined;

		const updatedPath = updateParameterByPath(parameterPath, newValue, nodeParameters, nodeType, 1);

		expect(updatedPath).toBe('arrayParam[1]');
		expect(nodeParameters.arrayParam).toHaveLength(2);
		expect(nodeParameters.arrayParam).toEqual(['value1', 'value3']);
	});
});

describe('nameIsParameter', () => {
	it.each([
		['', false],
		['parameters', false],
		['parameters.', true],
		['parameters.path.to.some', true],
		['', false],
	])('%s should be %s', (input, expected) => {
		const result = nameIsParameter({ name: input } as never);
		expect(result).toBe(expected);
	});

	it('should reject path on other input', () => {
		const result = nameIsParameter({
			name: 'aName',
			value: 'parameters.path.to.parameters',
		} as never);
		expect(result).toBe(false);
	});
});

describe('formatAsExpression', () => {
	it('wraps string value with "="', () => {
		expect(formatAsExpression('foo', 'string')).toBe('=foo');
	});

	it('wraps number value with "={{ }}"', () => {
		expect(formatAsExpression(42, 'number')).toBe('={{ 42 }}');
	});

	it('wraps boolean value with "={{ }}"', () => {
		expect(formatAsExpression(true, 'boolean')).toBe('={{ true }}');
	});

	it('wraps multiOptions value with "={{ }}" and stringifies', () => {
		expect(formatAsExpression(['a', 'b'], 'multiOptions')).toBe('={{ ["a","b"] }}');
	});

	it('returns "={{ 0 }}" for number with empty value', () => {
		expect(formatAsExpression('', 'number')).toBe('={{ 0 }}');
		expect(formatAsExpression('[Object: null]', 'number')).toBe('={{ 0 }}');
	});

	it('wraps non-string, non-number, non-boolean value with "={{ }}"', () => {
		expect(formatAsExpression({ foo: 'bar' }, 'string')).toBe('={{ [object Object] }}');
	});

	it('handles resourceLocator value', () => {
		const value = { __rl: true, value: 'abc', mode: 'url' };
		expect(formatAsExpression(value, 'resourceLocator')).toEqual({
			__rl: true,
			value: '=abc',
			mode: 'url',
		});
	});

	it('handles resourceLocator value as string', () => {
		expect(formatAsExpression('abc', 'resourceLocator')).toEqual({
			__rl: true,
			value: '=abc',
			mode: '',
		});
	});
});

describe('parseFromExpression', () => {
	it('removes expression from multiOptions string value', () => {
		const options: INodePropertyOptions[] = [
			{ name: 'Option A', value: 'a' },
			{ name: 'Option B', value: 'b' },
			{ name: 'Option C', value: 'c' },
		];
		expect(parseFromExpression('', 'a,b,c', 'multiOptions', [], options)).toEqual(['a', 'b', 'c']);
		expect(parseFromExpression('', 'a,x', 'multiOptions', [], options)).toEqual(['a']);
	});

	it('removes expression from resourceLocator value', () => {
		const modelValue = { __rl: true, value: '=abc', mode: 'url' };
		expect(parseFromExpression(modelValue, 'abc', 'resourceLocator', '', [])).toEqual({
			__rl: true,
			value: 'abc',
			mode: 'url',
		});
	});

	it('removes leading "=" from string parameter', () => {
		expect(parseFromExpression('=foo', undefined, 'string', '', [])).toBe('foo');
		expect(parseFromExpression('==bar', undefined, 'string', '', [])).toBe('bar');
		expect(parseFromExpression('', undefined, 'string', '', [])).toBeNull();
	});

	it('returns value if defined and not string/resourceLocator/multiOptions', () => {
		expect(parseFromExpression(123, 456, 'number', 0, [])).toBe(456);
		expect(parseFromExpression(true, false, 'boolean', true, [])).toBe(false);
	});

	it('returns defaultValue for number/boolean if value is undefined', () => {
		expect(parseFromExpression(123, undefined, 'number', 0, [])).toBe(0);
		expect(parseFromExpression(true, undefined, 'boolean', false, [])).toBe(false);
	});

	it('returns defaultValue for number/boolean when expression resolves to null', () => {
		// Unresolvable $fromAI() expressions resolve to null in the editor; falling back to
		// the default (instead of null) is what lets the Fixed tab clear the expression.
		expect(
			parseFromExpression('={{ $fromAI("x", "", "boolean") }}', null, 'boolean', false, []),
		).toBe(false);
		expect(parseFromExpression('={{ $fromAI("x", "", "number") }}', null, 'number', 0, [])).toBe(0);
	});

	it('returns null for other types if value is undefined', () => {
		expect(parseFromExpression({}, undefined, 'json', null, [])).toBeNull();
	});

	// Repro for ADO-5517 (GH #33046): the HTTP Request node's "JSON Body" field is
	// a `json` parameter. Toggling it into Expression mode and back to Fixed mode must
	// drop n8n's internal "=" expression marker, otherwise the stored value stays
	// `={...}` and later fails JSON.parse() with "not valid JSON". This is hit when the
	// expression cannot be evaluated (e.g. it contains template variables and there is
	// no input data), so the evaluated value is undefined and the raw value must be kept
	// verbatim minus the leading "=".
	it('removes leading "=" from json parameter when switching back to fixed mode', () => {
		const stored = '={"msgtype": "markdown", "markdown": {"content": "test"}}';
		expect(parseFromExpression(stored, undefined, 'json', null, [])).toBe(
			'{"msgtype": "markdown", "markdown": {"content": "test"}}',
		);
	});

	it('strips only the leading "=" run from a json parameter, leaving inner "=" intact', () => {
		// Anchored, greedy strip: every leading "=" goes, but an "=" inside the JSON
		// (e.g. inside a query-string value) must be preserved.
		expect(parseFromExpression('=={"url": "a=b"}', undefined, 'json', null, [])).toBe(
			'{"url": "a=b"}',
		);
	});

	it('leaves a json parameter with no leading "=" untouched even if it contains "="', () => {
		// A fixed-mode value that was never an expression must be returned verbatim;
		// the strip is anchored to the start, so an inner "=" is not touched.
		expect(parseFromExpression('{"url": "a=b"}', undefined, 'json', null, [])).toBe(
			'{"url": "a=b"}',
		);
	});

	it('returns null for an empty json parameter', () => {
		expect(parseFromExpression('', undefined, 'json', null, [])).toBeNull();
	});

	it('does not strip string values for non-json parameter types', () => {
		// The "=" strip must be gated on the `json` type, so a stray string value on a
		// number field still falls through to the default rather than being returned raw.
		expect(parseFromExpression('=5', undefined, 'number', 0, [])).toBe(0);
	});
});

describe('shouldSkipParamValidation', () => {
	describe('CUSTOM_API_CALL_KEY detection', () => {
		it('should skip validation when value is CUSTOM_API_CALL_KEY', () => {
			const parameter: INodeProperties = {
				name: 'testParam',
				displayName: 'Test Parameter',
				type: 'string',
				default: '',
			};

			const result = shouldSkipParamValidation(parameter, CUSTOM_API_CALL_KEY);
			expect(result).toBe(true);
		});

		it('should skip validation when value is a string containing CUSTOM_API_CALL_KEY', () => {
			const parameter: INodeProperties = {
				name: 'testParam',
				displayName: 'Test Parameter',
				type: 'string',
				default: '',
			};

			const valueWithKey = `some prefix ${CUSTOM_API_CALL_KEY} some suffix`;
			const result = shouldSkipParamValidation(parameter, valueWithKey);
			expect(result).toBe(true);
		});

		it('should not skip validation when value is a string not containing CUSTOM_API_CALL_KEY', () => {
			const parameter: INodeProperties = {
				name: 'testParam',
				displayName: 'Test Parameter',
				type: 'string',
				default: '',
			};

			const result = shouldSkipParamValidation(parameter, 'regular string value');
			expect(result).toBe(false);
		});
	});

	describe('options parameter type with allowArbitraryValues', () => {
		it('should skip validation for options parameter with allowArbitraryValues=true', () => {
			const parameter: INodeProperties = {
				name: 'optionsParam',
				displayName: 'Options Parameter',
				type: 'options',
				options: [
					{ name: 'Option 1', value: 'option1' },
					{ name: 'Option 2', value: 'option2' },
				],
				allowArbitraryValues: true,
				default: '',
			};

			const result = shouldSkipParamValidation(parameter, 'arbitrary_value');
			expect(result).toBe(true);
		});

		it('should not skip validation for options parameter with allowArbitraryValues=false', () => {
			const parameter: INodeProperties = {
				name: 'optionsParam',
				displayName: 'Options Parameter',
				type: 'options',
				options: [
					{ name: 'Option 1', value: 'option1' },
					{ name: 'Option 2', value: 'option2' },
				],
				allowArbitraryValues: false,
				default: '',
			};

			const result = shouldSkipParamValidation(parameter, 'arbitrary_value');
			expect(result).toBe(false);
		});

		it('should not skip validation for options parameter with allowArbitraryValues=undefined', () => {
			const parameter: INodeProperties = {
				name: 'optionsParam',
				displayName: 'Options Parameter',
				type: 'options',
				options: [
					{ name: 'Option 1', value: 'option1' },
					{ name: 'Option 2', value: 'option2' },
				],
				default: '',
			};

			const result = shouldSkipParamValidation(parameter, 'arbitrary_value');
			expect(result).toBe(false);
		});
	});

	describe('multiOptions parameter type with allowArbitraryValues', () => {
		it('should skip validation for multiOptions parameter with allowArbitraryValues=true', () => {
			const parameter: INodeProperties = {
				name: 'multiOptionsParam',
				displayName: 'Multi Options Parameter',
				type: 'multiOptions',
				options: [
					{ name: 'Option 1', value: 'option1' },
					{ name: 'Option 2', value: 'option2' },
				],
				allowArbitraryValues: true,
				default: [],
			};

			const result = shouldSkipParamValidation(parameter, ['arbitrary_value']);
			expect(result).toBe(true);
		});

		it('should not skip validation for multiOptions parameter with allowArbitraryValues=false', () => {
			const parameter: INodeProperties = {
				name: 'multiOptionsParam',
				displayName: 'Multi Options Parameter',
				type: 'multiOptions',
				options: [
					{ name: 'Option 1', value: 'option1' },
					{ name: 'Option 2', value: 'option2' },
				],
				allowArbitraryValues: false,
				default: [],
			};

			const result = shouldSkipParamValidation(parameter, ['arbitrary_value']);
			expect(result).toBe(false);
		});
	});

	describe('non-options parameter types', () => {
		const nonOptionsParameterTypes = [
			'string',
			'number',
			'boolean',
			'json',
			'dateTime',
			'color',
		] as Array<INodeProperties['type']>;

		nonOptionsParameterTypes.forEach((type) => {
			it(`should not skip validation for ${type} parameter type regardless of allowArbitraryValues`, () => {
				const parameter: INodeProperties = {
					name: 'testParam',
					displayName: 'Test Parameter',
					type,
					allowArbitraryValues: true,
					default: '',
				};

				const result = shouldSkipParamValidation(parameter, 'test_value');
				expect(result).toBe(false);
			});
		});
	});
});

describe('createCommonNodeSettings', () => {
	const mockT = (key: string) => key;

	it('should include retry, executeOnce, and alwaysOutputData settings when isToolOrModelNode is false', () => {
		const settings = createCommonNodeSettings(false, mockT);
		const names = settings.map((s) => s.name);

		expect(names).toContain('retryOnFail');
		expect(names).toContain('maxTries');
		expect(names).toContain('waitBetweenTries');
		expect(names).toContain('executeOnce');
		expect(names).toContain('alwaysOutputData');
		expect(names).toContain('onError');
	});

	it('should exclude retry, executeOnce, and alwaysOutputData settings when isToolOrModelNode is true', () => {
		const settings = createCommonNodeSettings(true, mockT);
		const names = settings.map((s) => s.name);

		expect(names).not.toContain('retryOnFail');
		expect(names).not.toContain('maxTries');
		expect(names).not.toContain('waitBetweenTries');
		expect(names).not.toContain('executeOnce');
		expect(names).not.toContain('alwaysOutputData');
		expect(names).not.toContain('onError');
	});

	it('should always include notes and notesInFlow settings', () => {
		const regularSettings = createCommonNodeSettings(false, mockT);
		const toolSettings = createCommonNodeSettings(true, mockT);

		for (const settings of [regularSettings, toolSettings]) {
			const names = settings.map((s) => s.name);
			expect(names).toContain('notes');
			expect(names).toContain('notesInFlow');
		}
	});

	it('should not include customTelemetryTags when canUseOtelCustomSpanAttributes is false', () => {
		const regularSettings = createCommonNodeSettings(false, mockT, false);
		const toolSettings = createCommonNodeSettings(true, mockT, false);

		expect(regularSettings.map((s) => s.name)).not.toContain('customTelemetryTags');
		expect(toolSettings.map((s) => s.name)).not.toContain('customTelemetryTags');
	});

	it('should not include customTelemetryTags when canUseOtelCustomSpanAttributes is omitted', () => {
		const settings = createCommonNodeSettings(false, mockT);
		expect(settings.map((s) => s.name)).not.toContain('customTelemetryTags');
	});

	it('should include customTelemetryTags as the last setting when canUseOtelCustomSpanAttributes is true', () => {
		const regularSettings = createCommonNodeSettings(false, mockT, true);
		const toolSettings = createCommonNodeSettings(true, mockT, true);

		for (const settings of [regularSettings, toolSettings]) {
			expect(settings[settings.length - 1].name).toBe('customTelemetryTags');
		}
	});

	it('should configure customTelemetryTags with non-expression key and expression-capable value', () => {
		const settings = createCommonNodeSettings(false, mockT, true);
		const tagsSetting = settings.find((s) => s.name === 'customTelemetryTags');

		expect(tagsSetting).toBeDefined();
		expect(tagsSetting?.type).toBe('fixedCollection');
		expect(tagsSetting?.typeOptions).toEqual({ multipleValues: true, sortable: true });
		expect(tagsSetting?.isNodeSetting).toBe(true);

		const tagOption = (tagsSetting?.options as INodeProperties[] | undefined)?.[0] as
			| { name: string; values: INodeProperties[] }
			| undefined;
		expect(tagOption?.name).toBe('tag');

		const keyField = tagOption?.values.find((v) => v.name === 'key');
		const valueField = tagOption?.values.find((v) => v.name === 'value');

		expect(keyField?.noDataExpression).toBe(true);
		expect(valueField?.noDataExpression).toBeUndefined();
	});
});

describe('collectSettings', () => {
	const customTelemetryTags = {
		tag: [
			{ key: 'environment', value: 'production' },
			{ key: 'team', value: '={{ $json.team }}' },
		],
	};

	it('should round-trip customTelemetryTags from the node object', () => {
		const node = { customTelemetryTags } as INodeUi;

		const result = collectSettings(node, []);

		expect(result.customTelemetryTags).toEqual(customTelemetryTags);
		expect(result.customTelemetryTags).not.toBe(customTelemetryTags);
		expect((result.customTelemetryTags as typeof customTelemetryTags).tag).not.toBe(
			customTelemetryTags.tag,
		);
	});

	it('should fall back to an empty customTelemetryTags object when the node has none', () => {
		const node = mock<INodeUi>({ customTelemetryTags: undefined });

		const result = collectSettings(node, []);

		expect(result.customTelemetryTags).toEqual({});
	});
});

describe('setValue', () => {
	let nodeValues: Ref<INodeParameters>;
	beforeEach(() => {
		nodeValues = ref({
			color: '#ff0000',
			alwaysOutputData: false,
			executeOnce: false,
			notesInFlow: false,
			onError: 'stopWorkflow',
			retryOnFail: false,
			maxTries: 3,
			waitBetweenTries: 1000,
			notes: '',
			parameters: {},
		});
	});

	it('mutates nodeValues as expected', () => {
		setValue(nodeValues, 'color', '#ffffff');

		expect(nodeValues.value.color).toBe('#ffffff');
		expect(nodeValues.value.parameters).toEqual({});

		setValue(nodeValues, 'parameters.key', 3);

		expect(nodeValues.value.parameters).toEqual({ key: 3 });

		nodeValues.value = { parameters: { some: { nested: {} } } };
		setValue(nodeValues, 'parameters.some.nested.key', true);

		expect(nodeValues.value.parameters).toEqual({
			some: { nested: { key: true } },
		});

		setValue(nodeValues, 'parameters', null);

		expect(nodeValues.value.parameters).toBe(undefined);

		setValue(nodeValues, 'newProperty', 'newValue');

		expect(nodeValues.value.newProperty).toBe('newValue');
	});

	it('deletes array items from nested values', () => {
		nodeValues.value = {
			parameters: {},
			customTelemetryTags: {
				tag: [
					{ key: 'environment', value: 'production' },
					{ key: 'team', value: 'engineering' },
				],
			},
		};

		setValue(nodeValues, 'customTelemetryTags.tag[0]', null);

		expect(nodeValues.value.customTelemetryTags).toEqual({
			tag: [{ key: 'team', value: 'engineering' }],
		});

		setValue(nodeValues, 'customTelemetryTags.tag[0]', null);

		expect(nodeValues.value.customTelemetryTags).toEqual({});
	});
});

describe('setValue with dot-notation paths that name inherited members', () => {
	// Guard the shared prototype so a regression in one test cannot cascade to others.
	const hadOwnCall = Object.prototype.hasOwnProperty.call(Object.prototype.toString, 'call');

	afterEach(() => {
		if (!hadOwnCall) {
			delete (Object.prototype.toString as unknown as { call?: unknown }).call;
		}
	});

	it('keeps built-in object prototypes intact when a path names an inherited member', () => {
		const nodeValues: Ref<INodeParameters> = ref({ parameters: {} });

		setValue(nodeValues, 'parameters.toString.call', 'x');

		expect(Object.prototype.hasOwnProperty.call(Object.prototype.toString, 'call')).toBe(false);
		expect(Object.prototype.toString.call([])).toBe('[object Array]');
		// The value lands as a plain own property on the parameters object.
		expect((nodeValues.value.parameters as { toString?: { call?: unknown } }).toString?.call).toBe(
			'x',
		);
	});

	it('keeps built-in object prototypes intact for a nested inherited key', () => {
		const nodeValues: Ref<INodeParameters> = ref({ parameters: {} });

		setValue(nodeValues, 'parameters.a.toString.call', 'y');

		expect(Object.prototype.hasOwnProperty.call(Object.prototype.toString, 'call')).toBe(false);
		expect(Object.prototype.toString.call({})).toBe('[object Object]');
		expect(
			(nodeValues.value.parameters as { a?: { toString?: { call?: unknown } } }).a?.toString?.call,
		).toBe('y');
	});
});

describe('resolveDisplayMode', () => {
	beforeEach(() => {
		runDataDisplayModeRegistry.clear();
	});

	it('returns a built-in mode', () => {
		expect(resolveDisplayMode('json', 'input')).toBe('json');
	});

	it('returns a registered mode, even if it cannot render the current data', () => {
		runDataDisplayModeRegistry.register({
			id: 'map',
			label: () => 'Map',
			icon: 'globe',
			component: { render: () => null },
			canRender: () => false,
		});

		expect(resolveDisplayMode('map', 'output')).toBe('map');
	});

	it('returns the pane default for an unknown mode', () => {
		expect(resolveDisplayMode('map', 'input')).toBe('schema');
		expect(resolveDisplayMode('map', 'output')).toBe('table');
	});
});
