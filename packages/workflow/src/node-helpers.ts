/* eslint-disable @typescript-eslint/no-unsafe-argument */

/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable @typescript-eslint/prefer-nullish-coalescing */
import { isRecord } from '@n8n/utils/is-record';
import get from 'lodash/get';
import has from 'lodash/has';
import isEqual from 'lodash/isEqual';
import unset from 'lodash/unset';
import { v4 as uuid } from 'uuid';

import {
	EXECUTE_WORKFLOW_NODE_TYPE,
	RETRIEVER_WORKFLOW_LANGCHAIN_NODE_TYPE,
	WORKFLOW_TOOL_LANGCHAIN_NODE_TYPE,
} from './constants';
import { BaseError, OperationalError, UnexpectedError, UserError } from './errors';
import { isExpression } from './expressions/expression-helpers';
import { isFromAIOnlyExpression } from './from-ai-parse-utils';
import { NodeConnectionTypes } from './interfaces';
import { safeRegex } from './safe-regex';
import type {
	FieldType,
	IConnection,
	IConnections,
	IContextObject,
	ICredentialsDisplayOptions,
	IDisplayOptions,
	INode,
	INodeCredentialDescription,
	INodeIssueObjectProperty,
	INodeIssues,
	INodeParameterResourceLocator,
	INodeParameters,
	INodeProperties,
	INodePropertyCollection,
	INodePropertyMode,
	INodePropertyModeValidation,
	INodePropertyOptions,
	INodePropertyRegexValidation,
	INodeType,
	IParameterDependencies,
	IVersionedNodeType,
	NodeParameterValue,
	NodeParameterValueType,
	NodeParametersCarryOver,
	NodeVersionAddition,
	ResourceMapperValue,
	INodeTypeDescription,
	NodePropertyTypes,
	INodeOutputConfiguration,
	INodeInputConfiguration,
	GenericValue,
	DisplayCondition,
	NodeConnectionType,
	ICredentialDataDecryptedObject,
	FeatureCondition,
	NodeFeaturesDefinition,
	NodeFeatures,
} from './interfaces';
import { validateFilterParameter } from './node-parameters/filter-parameter';
import type { IRunExecutionData } from './run-execution-data/run-execution-data';
import {
	isFilterValue,
	isINodeProperties,
	isINodePropertiesList,
	isINodePropertyOptions,
	isINodePropertyCollection,
	isINodePropertyCollectionList,
	isINodePropertyOptionsList,
	isNodeConnectionType,
	isResourceLocatorValue,
	isResourceMapperValue,
	isValidResourceLocatorParameterValue,
} from './type-guards';
import { validateFieldType } from './type-validation';
import { deepCopy } from './utils';
import type { Workflow } from '.';

// To facilitate frontend refactoring, make some helper functions work without full workflow object
type WorkflowForNodeHelpers = Pick<Workflow, 'expression'>;

export const cronNodeOptions: INodePropertyCollection[] = [
	{
		name: 'item',
		displayName: 'Item',
		values: [
			{
				displayName: 'Mode',
				name: 'mode',
				type: 'options',
				options: [
					{
						name: 'Every Minute',
						value: 'everyMinute',
					},
					{
						name: 'Every Hour',
						value: 'everyHour',
					},
					{
						name: 'Every Day',
						value: 'everyDay',
					},
					{
						name: 'Every Week',
						value: 'everyWeek',
					},
					{
						name: 'Every Month',
						value: 'everyMonth',
					},
					{
						name: 'Every X',
						value: 'everyX',
					},
					{
						name: 'Custom',
						value: 'custom',
					},
				],
				default: 'everyDay',
				description: 'How often to trigger.',
			},
			{
				displayName: 'Hour',
				name: 'hour',
				type: 'number',
				typeOptions: {
					minValue: 0,
					maxValue: 23,
				},
				displayOptions: {
					hide: {
						mode: ['custom', 'everyHour', 'everyMinute', 'everyX'],
					},
				},
				default: 14,
				description: 'The hour of the day to trigger (24h format)',
			},
			{
				displayName: 'Minute',
				name: 'minute',
				type: 'number',
				typeOptions: {
					minValue: 0,
					maxValue: 59,
				},
				displayOptions: {
					hide: {
						mode: ['custom', 'everyMinute', 'everyX'],
					},
				},
				default: 0,
				description: 'The minute past the hour to trigger (0-59)',
			},
			{
				displayName: 'Day of Month',
				name: 'dayOfMonth',
				type: 'number',
				displayOptions: {
					show: {
						mode: ['everyMonth'],
					},
				},
				typeOptions: {
					minValue: 1,
					maxValue: 31,
				},
				default: 1,
				description: 'The day of the month to trigger',
			},
			{
				displayName: 'Weekday',
				name: 'weekday',
				type: 'options',
				displayOptions: {
					show: {
						mode: ['everyWeek'],
					},
				},
				options: [
					{
						name: 'Monday',
						value: '1',
					},
					{
						name: 'Tuesday',
						value: '2',
					},
					{
						name: 'Wednesday',
						value: '3',
					},
					{
						name: 'Thursday',
						value: '4',
					},
					{
						name: 'Friday',
						value: '5',
					},
					{
						name: 'Saturday',
						value: '6',
					},
					{
						name: 'Sunday',
						value: '0',
					},
				],
				default: '1',
				description: 'The weekday to trigger',
			},
			{
				displayName: 'Cron Expression',
				name: 'cronExpression',
				type: 'string',
				displayOptions: {
					show: {
						mode: ['custom'],
					},
				},
				default: '* * * * * *',
				description:
					'Use custom cron expression. Values and ranges as follows:<ul><li>Seconds: 0-59</li><li>Minutes: 0 - 59</li><li>Hours: 0 - 23</li><li>Day of Month: 1 - 31</li><li>Months: 0 - 11 (Jan - Dec)</li><li>Day of Week: 0 - 6 (Sun - Sat)</li></ul>',
			},
			{
				displayName: 'Value',
				name: 'value',
				type: 'number',
				typeOptions: {
					minValue: 0,
					maxValue: 1000,
				},
				displayOptions: {
					show: {
						mode: ['everyX'],
					},
				},
				default: 2,
				description: 'All how many X minutes/hours it should trigger',
			},
			{
				displayName: 'Unit',
				name: 'unit',
				type: 'options',
				displayOptions: {
					show: {
						mode: ['everyX'],
					},
				},
				options: [
					{
						name: 'Minutes',
						value: 'minutes',
					},
					{
						name: 'Hours',
						value: 'hours',
					},
				],
				default: 'hours',
				description: 'If it should trigger all X minutes or hours',
			},
		],
	},
];

/**
 * Determines if the provided node type has any output types other than the main connection type.
 * @param typeDescription The node's type description to check.
 */
export function isSubNodeType(
	typeDescription: Pick<INodeTypeDescription, 'outputs'> | null,
): boolean {
	if (!typeDescription?.outputs || typeof typeDescription.outputs === 'string') {
		return false;
	}
	const outputTypes = getConnectionTypes(typeDescription.outputs);
	return outputTypes
		? outputTypes.filter((output) => output !== NodeConnectionTypes.Main).length > 0
		: false;
}

/**
 * Evaluates a feature condition against a node version.
 * @param featureDef The feature condition definition
 * @param nodeVersion The node version to evaluate against
 * @returns true if the feature is enabled, false otherwise
 */
function evaluateFeature(featureDef: FeatureCondition, nodeVersion: number): boolean {
	return checkConditions(featureDef['@version'], [nodeVersion]);
}

/**
 * Evaluates all feature definitions for a node type and returns the computed features.
 * @param featuresDef The feature definitions from the node type description
 * @param nodeVersion The node version to evaluate against
 * @returns A record of feature names to their enabled state
 */
export function getNodeFeatures(
	featuresDef: NodeFeaturesDefinition | undefined,
	nodeVersion: number,
): NodeFeatures {
	if (!featuresDef) {
		return {};
	}

	const features: NodeFeatures = {};
	for (const [featureName, condition] of Object.entries(featuresDef)) {
		features[featureName] = evaluateFeature(condition, nodeVersion);
	}
	return features;
}

export const getPropertyValues = (
	nodeValues: INodeParameters | ICredentialDataDecryptedObject,
	propertyName: string,
	node: Pick<INode, 'typeVersion'> | null,
	nodeTypeDescription: INodeTypeDescription | null,
	nodeValuesRoot: INodeParameters | ICredentialDataDecryptedObject,
) => {
	let value;
	if (propertyName.charAt(0) === '/') {
		// Get the value from the root of the node
		value = get(nodeValuesRoot, propertyName.slice(1));
	} else if (propertyName === '@version') {
		value = node?.typeVersion || 0;
	} else if (propertyName === '@tool') {
		value = nodeTypeDescription?.name.endsWith('Tool') ?? false;
	} else if (propertyName === '@feature') {
		if (!nodeTypeDescription?.features || !node?.typeVersion) {
			return [];
		}

		const features = getNodeFeatures(nodeTypeDescription.features, node.typeVersion);
		return Object.entries(features)
			.filter(([_, enabled]) => enabled)
			.map(([name]) => name);
	} else {
		// Get the value from current level
		value = get(nodeValues, propertyName);
	}

	if (value && typeof value === 'object' && '__rl' in value && value.__rl) {
		value = value.value;
	}

	if (!Array.isArray(value)) {
		return [value as NodeParameterValue];
	} else {
		return value as NodeParameterValue[];
	}
};

export const checkConditions = (
	conditions: Array<NodeParameterValue | DisplayCondition>,
	actualValues: NodeParameterValue[],
) => {
	return conditions.some((condition) => {
		if (
			condition &&
			typeof condition === 'object' &&
			condition._cnd &&
			Object.keys(condition).length === 1
		) {
			const [key, targetValue] = Object.entries(condition._cnd)[0];

			// Special case: empty array handling
			if (actualValues.length === 0) {
				if (key === 'not') return true; // Value is not present, so 'not' is true
				return false; // For all other keys, empty array means condition is not met
			}

			return actualValues.every((propertyValue) => {
				if (key === 'eq') {
					return isEqual(propertyValue, targetValue);
				}
				if (key === 'not') {
					return !isEqual(propertyValue, targetValue);
				}
				if (key === 'gte') {
					return (propertyValue as number) >= targetValue;
				}
				if (key === 'lte') {
					return (propertyValue as number) <= targetValue;
				}
				if (key === 'gt') {
					return (propertyValue as number) > targetValue;
				}
				if (key === 'lt') {
					return (propertyValue as number) < targetValue;
				}
				if (key === 'between') {
					const { from, to } = targetValue as { from: number; to: number };
					return (propertyValue as number) >= from && (propertyValue as number) <= to;
				}
				if (key === 'includes') {
					return typeof propertyValue === 'string' && propertyValue.includes(targetValue as string);
				}
				if (key === 'startsWith') {
					return (
						typeof propertyValue === 'string' && propertyValue.startsWith(targetValue as string)
					);
				}
				if (key === 'endsWith') {
					return typeof propertyValue === 'string' && propertyValue.endsWith(targetValue as string);
				}
				if (key === 'regex') {
					return (
						typeof propertyValue === 'string' &&
						safeRegex.test(targetValue as string, propertyValue)
					);
				}
				if (key === 'exists') {
					return propertyValue !== null && propertyValue !== undefined && propertyValue !== '';
				}
				return false;
			});
		}

		return actualValues.includes(condition as NodeParameterValue);
	});
};

/**
 * Returns if the parameter should be displayed or not
 *
 * @param {INodeParameters} nodeValues The data on the node which decides if the parameter
 *                                    should be displayed
 * @param {(INodeProperties | INodeCredentialDescription)} parameter The parameter to check if it should be displayed
 * @param {INodeParameters} [nodeValuesRoot] The root node-parameter-data
 */
export function displayParameter(
	nodeValues: INodeParameters | ICredentialDataDecryptedObject,
	parameter: INodeProperties | INodeCredentialDescription | INodePropertyOptions,
	node: Pick<INode, 'typeVersion'> | null, // Allow null as it does also get used by credentials and they do not have versioning yet
	nodeTypeDescription: INodeTypeDescription | null,
	nodeValuesRoot?: INodeParameters | ICredentialDataDecryptedObject,
	displayKey: 'displayOptions' | 'disabledOptions' = 'displayOptions',
) {
	if (!parameter[displayKey]) {
		return true;
	}

	const { show, hide } = parameter[displayKey];

	nodeValuesRoot = nodeValuesRoot || nodeValues;

	if (show) {
		// All the defined rules have to match to display parameter
		for (const propertyName of Object.keys(show)) {
			const values = getPropertyValues(
				nodeValues,
				propertyName,
				node,
				nodeTypeDescription,
				nodeValuesRoot,
			);

			if (values.some((v) => typeof v === 'string' && v.charAt(0) === '=')) {
				return true;
			}

			if (!checkConditions(show[propertyName]!, values)) {
				return false;
			}
		}
	}

	if (hide) {
		// Any of the defined hide rules have to match to hide the parameter
		for (const propertyName of Object.keys(hide)) {
			const values = getPropertyValues(
				nodeValues,
				propertyName,
				node,
				nodeTypeDescription,
				nodeValuesRoot,
			);

			if (values.length !== 0 && checkConditions(hide[propertyName]!, values)) {
				return false;
			}
		}
	}

	return true;
}

/**
 * Returns if the given parameter should be displayed or not considering the path
 * to the properties
 *
 * @param {INodeParameters} nodeValues The data on the node which decides if the parameter
 *                                    should be displayed
 * @param {(INodeProperties | INodeCredentialDescription)} parameter The parameter to check if it should be displayed
 * @param {string} path The path to the property
 */
export function displayParameterPath(
	nodeValues: INodeParameters,
	parameter: INodeProperties | INodeCredentialDescription | INodePropertyOptions,
	path: string,
	node: Pick<INode, 'typeVersion'> | null,
	nodeTypeDescription: INodeTypeDescription | null,
	displayKey: 'displayOptions' | 'disabledOptions' = 'displayOptions',
) {
	let resolvedNodeValues = nodeValues;
	if (path !== '') {
		resolvedNodeValues = get(nodeValues, path) as INodeParameters;
	}

	// Get the root parameter data
	let nodeValuesRoot = nodeValues;
	if (path && path.split('.').indexOf('parameters') === 0) {
		nodeValuesRoot = get(nodeValues, 'parameters') as INodeParameters;
	}

	return displayParameter(
		resolvedNodeValues,
		parameter,
		node,
		nodeTypeDescription,
		nodeValuesRoot,
		displayKey,
	);
}

const DISPLAY_METADATA_KEYS = new Set(['@version', '@tool', '@feature']);

const DECLARED_VALUE_TYPES: Partial<Record<NodePropertyTypes, string>> = {
	boolean: 'boolean',
	number: 'number',
	string: 'string',
};

function hasExpectedDisplayValueType(
	value: unknown,
	expectedTypes: Set<string>,
	allowArray: boolean,
	allowResourceLocator: boolean,
): boolean {
	if (value === undefined) return true;
	if (Array.isArray(value)) {
		return (
			allowArray &&
			value.every((item) => hasExpectedDisplayValueType(item, expectedTypes, false, false))
		);
	}
	if (isResourceLocatorValue(value) && value.__rl) {
		return (
			allowResourceLocator && hasExpectedDisplayValueType(value.value, expectedTypes, false, false)
		);
	}
	return value !== null && expectedTypes.has(typeof value);
}

/**
 * Returns true when a value tested by the display options has a type that the
 * strict match in `displayParameter` cannot compare reliably.
 */
function hasUnexpectedDisplayValueType(
	parameters: INodeParameters,
	parameter: INodeProperties | INodeCredentialDescription,
	nodeTypeDescription: INodeTypeDescription,
): boolean {
	const { show, hide } = parameter.displayOptions ?? {};

	for (const rules of [show, hide]) {
		for (const [propertyName, conditions] of Object.entries(rules ?? {})) {
			if (DISPLAY_METADATA_KEYS.has(propertyName) || !conditions) continue;

			const conditionTypes = new Set<string>(conditions.map((condition) => typeof condition));
			if (conditionTypes.has('object')) return true;

			const propertyPath = propertyName.startsWith('/') ? propertyName.slice(1) : propertyName;
			const declared = (nodeTypeDescription.properties ?? []).filter(
				(property) => property.name === propertyPath,
			);
			const declaredTypes = declared.map((property) => DECLARED_VALUE_TYPES[property.type]);
			const expectedTypes =
				declared.length > 0 && declaredTypes.every((type) => type !== undefined)
					? new Set([...conditionTypes].filter((type) => declaredTypes.includes(type)))
					: conditionTypes;
			const allowArray = declared.some((property) => property.type === 'multiOptions');
			const allowResourceLocator = declared.some((property) => property.type === 'resourceLocator');

			const value = get(parameters, propertyPath);

			if (!hasExpectedDisplayValueType(value, expectedTypes, allowArray, allowResourceLocator)) {
				return true;
			}
		}
	}

	return false;
}

function isCredentialSlotActive(
	parameters: INodeParameters,
	parameter: INodeProperties | INodeCredentialDescription,
	node: INode,
	nodeTypeDescription: INodeTypeDescription,
): boolean {
	return (
		displayParameter(parameters, parameter, node, nodeTypeDescription) ||
		hasUnexpectedDisplayValueType(parameters, parameter, nodeTypeDescription)
	);
}

/**
 * Returns the credential types a node actively uses given its current configuration,
 * or `null` when the active set cannot be determined statically. A credential type is
 * active when:
 * - its description in the node type is currently displayed (its `displayOptions` match),
 * - a value its `displayOptions` test does not have the type of the condition values, or
 * - it is referenced by the `nodeCredentialType` / `genericAuthType` parameters — nodes like
 *   HTTP Request select credential types dynamically through these parameters instead of
 *   declaring them in the node type description.
 *
 * Returns `null` when the node type description is unavailable, a credential-type
 * parameter is an expression or non-string value, or evaluating the configuration
 * throws. Callers must fall back conservatively for their use case: treat all
 * referenced credentials as active when validating, and clean nothing when removing
 * stale entries.
 */
export function getActiveCredentialTypes(
	node: INode,
	nodeTypeDescription: INodeTypeDescription | null,
): Set<string> | null {
	if (!nodeTypeDescription) {
		return null;
	}

	try {
		// Saved nodes drop parameters that hold their default value, but the Workflow
		// constructor restores those defaults before a node reads its credentials.
		// Resolve the same defaults here so the credential display options evaluate
		// what execution evaluates. Resolved values win — this keeps nested defaults
		// and stripped expression prefixes in step with execution — and raw values
		// fill in only the parameters the node type does not declare.
		const resolved =
			getNodeParameters(
				nodeTypeDescription.properties ?? [],
				node.parameters,
				true,
				true,
				node,
				nodeTypeDescription,
			) ?? {};
		const declaredNames = new Set((nodeTypeDescription.properties ?? []).map((p) => p.name));
		const parameters: INodeParameters = { ...resolved };
		for (const name of Object.keys(node.parameters)) {
			if (!declaredNames.has(name)) parameters[name] = node.parameters[name];
		}

		const activeTypes = new Set<string>();

		for (const credentialDescription of nodeTypeDescription.credentials ?? []) {
			if (isCredentialSlotActive(parameters, credentialDescription, node, nodeTypeDescription)) {
				activeTypes.add(credentialDescription.name);
			}
		}

		const { nodeCredentialType, genericAuthType } = parameters;
		for (const paramName of ['nodeCredentialType', 'genericAuthType'] as const) {
			const paramValue = paramName === 'nodeCredentialType' ? nodeCredentialType : genericAuthType;
			if (paramValue === undefined || paramValue === null || paramValue === '') {
				continue;
			}

			// These parameters select the credential type dynamically, so their own
			// displayOptions (e.g. shown only for a given `authentication` value) decide
			// whether the value they hold is actually in use. A stale value left over from
			// a previous selection must not be reported as active just because it's
			// non-empty. Node types that don't declare the property at all (e.g. tests)
			// keep the previous, unconditional behaviour.
			const paramDescription = (nodeTypeDescription.properties ?? []).find(
				(p) => p.name === paramName,
			);
			if (
				paramDescription &&
				!isCredentialSlotActive(parameters, paramDescription, node, nodeTypeDescription)
			) {
				continue;
			}

			// Checked after the hidden check: a hidden parameter holds no active value,
			// expression or not, so a leftover expression or non-string value must not
			// make the whole node indeterminable and block cleanup.
			if (typeof paramValue !== 'string' || isExpression(paramValue)) {
				return null;
			}

			activeTypes.add(paramValue);
		}

		return activeTypes;
	} catch {
		// Malformed display options must not break callers that never evaluated them before
		return null;
	}
}

const CREDENTIAL_TYPE_PARAMETERS = ['nodeCredentialType', 'genericAuthType'] as const;

export function getRequestedCredentialTypes(
	node: INode,
	getNodeTypeDescription: () => INodeTypeDescription | null,
): string[] {
	const types = new Set(Object.keys(node.credentials ?? {}));

	const named = CREDENTIAL_TYPE_PARAMETERS.map((name) => node.parameters?.[name]).filter(
		(value): value is string => typeof value === 'string' && value !== '',
	);
	if (named.length > 0) {
		const active = getActiveCredentialTypes(node, getNodeTypeDescription());
		for (const type of named) if (active?.has(type)) types.add(type);
	}

	if (node.extendsCredential) types.add(node.extendsCredential);

	return [...types];
}

/**
 * Returns the context data
 *
 * @param {IRunExecutionData} runExecutionData The run execution data
 * @param {string} type The data type. "node"/"flow"
 * @param {INode} [node] If type "node" is set the node to return the context of has to be supplied
 */
export function getContext(
	runExecutionData: IRunExecutionData,
	type: string,
	node?: INode,
): IContextObject {
	if (runExecutionData.executionData === undefined) {
		// TODO: Should not happen leave it for test now
		throw new UnexpectedError('`executionData` is not initialized');
	}

	let key: string;
	if (type === 'flow') {
		key = 'flow';
	} else if (type === 'node') {
		if (node === undefined) {
			// @TODO: What does this mean?
			throw new UnexpectedError(
				'The request data of context type "node" the node parameter has to be set!',
			);
		}
		key = `node:${node.name}`;
	} else {
		throw new UnexpectedError('Unknown context type. Only `flow` and `node` are supported.', {
			extra: { contextType: type },
		});
	}

	if (runExecutionData.executionData.contextData[key] === undefined) {
		runExecutionData.executionData.contextData[key] = {};
	}

	return runExecutionData.executionData.contextData[key];
}

/**
 * Returns which parameters are dependent on which
 */
function getParameterDependencies(nodePropertiesArray: INodeProperties[]): IParameterDependencies {
	const dependencies: IParameterDependencies = {};

	for (const nodeProperties of nodePropertiesArray) {
		const { name, displayOptions } = nodeProperties;

		if (!dependencies[name]) {
			dependencies[name] = [];
		}

		if (!displayOptions) {
			// Does not have any dependencies
			continue;
		}

		for (const displayRule of Object.values(displayOptions)) {
			if (typeof displayRule !== 'object' || displayRule === null) {
				continue;
			}

			for (const parameterName of Object.keys(displayRule)) {
				if (!dependencies[name].includes(parameterName)) {
					if (parameterName.charAt(0) === '@') {
						// Is a special parameter so can be skipped
						continue;
					}
					dependencies[name].push(parameterName);
				}
			}
		}
	}

	return dependencies;
}

/**
 * Returns in which order the parameters should be resolved
 * to have the parameters available they depend on
 */
function getParameterResolveOrder(
	nodePropertiesArray: INodeProperties[],
	parameterDependencies: IParameterDependencies,
): number[] {
	const executionOrder: number[] = [];
	const indexToResolve = Array.from({ length: nodePropertiesArray.length }, (_, k) => k);
	const resolvedParameters: string[] = [];

	let index: number;
	let property: INodeProperties;

	let lastIndexLength = indexToResolve.length;
	let lastIndexReduction = -1;

	let iterations = 0;

	while (indexToResolve.length !== 0) {
		iterations += 1;

		index = indexToResolve.shift() as number;
		property = nodePropertiesArray[index];

		if (parameterDependencies[property.name].length === 0) {
			// Does not have any dependencies so simply add
			executionOrder.push(index);
			resolvedParameters.push(property.name);
			continue;
		}

		// Parameter has dependencies
		for (const dependency of parameterDependencies[property.name]) {
			if (!resolvedParameters.includes(dependency)) {
				if (!Object.hasOwn(parameterDependencies, dependency)) {
					// Not a parameter of this level (e.g. a `/root.path`), so it cannot be
					// resolved here. `displayParameter` looks the value up later and hides
					// the parameter if it is missing.
					continue;
				}
				// Dependencies for that parameter are still missing so
				// try to add again later
				indexToResolve.push(index);
				continue;
			}
		}

		// All dependencies got found so add
		executionOrder.push(index);
		resolvedParameters.push(property.name);

		if (indexToResolve.length < lastIndexLength) {
			lastIndexReduction = iterations;
		}

		if (iterations > lastIndexReduction + nodePropertiesArray.length) {
			throw new UserError(
				'Could not resolve parameter dependencies. Max iterations reached! Hint: If `displayOptions` are specified in any child parameter of a parent `collection` or `fixedCollection`, remove the `displayOptions` from the child parameter.',
			);
		}
		lastIndexLength = indexToResolve.length;
	}

	return executionOrder;
}

type ParameterResolution = {
	order: number[];
	duplicateNames: Set<string>;
};

function getParameterResolution(
	properties: INodeProperties[],
	dependencies = getParameterDependencies(properties),
): ParameterResolution {
	const seen = new Set<string>();
	const duplicateNames = new Set<string>();
	for (const { name } of properties) {
		if (seen.has(name)) duplicateNames.add(name);
		seen.add(name);
	}
	return { order: getParameterResolveOrder(properties, dependencies), duplicateNames };
}

/** Reuse the property order within one workflow. Resolve the values for each node. */
export function createNodeDefaultsResolver() {
	const resolutions = new Map<INodeProperties[], ParameterResolution>();
	return (node: Pick<INode, 'typeVersion' | 'parameters'>, description: INodeTypeDescription) => {
		const { properties } = description;
		let resolution = resolutions.get(properties);
		if (!resolution) {
			resolution = getParameterResolution(properties);
			resolutions.set(properties, resolution);
		}
		return (
			getNodeParameters(properties, node.parameters, true, false, node, description, {
				resolution,
			}) ?? {}
		);
	};
}

type GetNodeParametersOptions = {
	onlySimpleTypes?: boolean;
	dataIsResolved?: boolean; // If nodeValues are already fully resolved (so that all default values got added already)
	nodeValuesRoot?: INodeParameters;
	parentType?: string;
	parameterDependencies?: IParameterDependencies;
	resolution?: ParameterResolution;
};

/**
 * Returns the node parameter values. Depending on the settings it either just returns the none
 * default values or it applies all the default values.
 *
 * @param {INodeProperties[]} nodePropertiesArray The properties which exist and their settings
 * @param {INodeParameters} nodeValues The node parameter data
 * @param {boolean} returnDefaults If default values get added or only none default values returned
 * @param {boolean} returnNoneDisplayed If also values which should not be displayed should be returned
 * @param {GetNodeParametersOptions} options Optional properties
 */
// eslint-disable-next-line complexity
export function getNodeParameters(
	nodePropertiesArray: INodeProperties[],
	nodeValues: INodeParameters | null,
	returnDefaults: boolean,
	returnNoneDisplayed: boolean,
	node: Pick<INode, 'typeVersion'> | null,
	nodeTypeDescription: INodeTypeDescription | null,
	options?: GetNodeParametersOptions,
): INodeParameters | null {
	let { nodeValuesRoot } = options ?? {};
	const { onlySimpleTypes = false, dataIsResolved = false, parentType } = options ?? {};
	const resolution =
		options?.resolution ??
		getParameterResolution(nodePropertiesArray, options?.parameterDependencies);

	const nodeParameters: INodeParameters = {};
	const nodeParametersFull: INodeParameters = {};

	let nodeValuesDisplayCheck = nodeParametersFull;
	if (!dataIsResolved && !returnNoneDisplayed) {
		nodeValuesDisplayCheck = getNodeParameters(
			nodePropertiesArray,
			nodeValues,
			true,
			true,
			node,
			nodeTypeDescription,
			{
				onlySimpleTypes: true,
				dataIsResolved: true,
				nodeValuesRoot,
				parentType,
				resolution,
			},
		) as INodeParameters;
	}

	nodeValuesRoot = nodeValuesRoot || nodeValuesDisplayCheck;

	// Go through the parameters in order of their dependencies
	for (const parameterIndex of resolution.order) {
		const nodeProperties = nodePropertiesArray[parameterIndex];
		if (
			!nodeValues ||
			(nodeValues[nodeProperties.name] === undefined &&
				(!returnDefaults || parentType === 'collection'))
		) {
			// The value is not defined so go to the next
			continue;
		}

		if (
			!returnNoneDisplayed &&
			!displayParameter(
				nodeValuesDisplayCheck,
				nodeProperties,
				node,
				nodeTypeDescription,
				nodeValuesRoot,
			)
		) {
			if (!returnNoneDisplayed || !returnDefaults) {
				continue;
			}
		}

		if (!['collection', 'fixedCollection'].includes(nodeProperties.type)) {
			// Is a simple property so can be set as it is

			if (resolution.duplicateNames.has(nodeProperties.name)) {
				if (
					!displayParameter(
						nodeValuesDisplayCheck,
						nodeProperties,
						node,
						nodeTypeDescription,
						nodeValuesRoot,
					)
				) {
					continue;
				}
			}

			if (returnDefaults) {
				// Set also when it has the default value
				if (['boolean', 'number', 'options'].includes(nodeProperties.type)) {
					// Boolean, numbers and options are special as false and 0 are valid values
					// and should not be replaced with default value
					nodeParameters[nodeProperties.name] =
						nodeValues[nodeProperties.name] !== undefined
							? deepCopy(nodeValues[nodeProperties.name])
							: nodeProperties.default;
				} else if (
					nodeProperties.type === 'resourceLocator' &&
					typeof nodeProperties.default === 'object'
				) {
					nodeParameters[nodeProperties.name] =
						nodeValues[nodeProperties.name] !== undefined
							? deepCopy(nodeValues[nodeProperties.name])
							: { __rl: true, ...nodeProperties.default };
				} else if (
					// Filter parameters may be missing "combinator" or "options" and
					// still be considered valid (e.g. happens when generated by AI).
					// this patches in the same way the UI does in FilterConditions.vue
					nodeProperties.type === 'filter' &&
					nodeValues[nodeProperties.name] !== undefined &&
					typeof nodeValues[nodeProperties.name] === 'object' &&
					nodeValues[nodeProperties.name] !== null
				) {
					const defaultOptions = {
						caseSensitive: true,
						leftValue: '',
						typeValidation: 'strict',
						version: 1,
					};
					const filter = deepCopy(nodeValues[nodeProperties.name]) as Record<string, unknown>;
					filter.combinator ??= 'and';
					filter.options = { ...defaultOptions, ...(filter.options as object) };
					nodeParameters[nodeProperties.name] = filter as unknown as NodeParameterValue;
				} else {
					nodeParameters[nodeProperties.name] =
						deepCopy(nodeValues[nodeProperties.name]) ?? nodeProperties.default;
				}
				nodeParametersFull[nodeProperties.name] = nodeParameters[nodeProperties.name];
			} else if (
				(nodeValues[nodeProperties.name] !== nodeProperties.default &&
					typeof nodeValues[nodeProperties.name] !== 'object') ||
				(typeof nodeValues[nodeProperties.name] === 'object' &&
					!isEqual(nodeValues[nodeProperties.name], nodeProperties.default)) ||
				(nodeValues[nodeProperties.name] !== undefined && parentType === 'collection')
			) {
				// Set only if it is different to the default value
				nodeParameters[nodeProperties.name] = deepCopy(nodeValues[nodeProperties.name]);
				nodeParametersFull[nodeProperties.name] = nodeParameters[nodeProperties.name];
				continue;
			}

			// Strip expression prefix if noDataExpression is true
			if (nodeProperties.noDataExpression && nodeParameters[nodeProperties.name] !== undefined) {
				const value = nodeParameters[nodeProperties.name];
				// A lone $fromAI() placeholder must keep its "=" or the AI tool call never resolves it (#30531)
				if (isExpression(value) && !isFromAIOnlyExpression(value)) {
					nodeParameters[nodeProperties.name] = value.slice(1);
					nodeParametersFull[nodeProperties.name] = nodeParameters[nodeProperties.name];
				}
			}
		}

		if (onlySimpleTypes) {
			// It is only supposed to resolve the simple types. So continue.
			continue;
		}

		// Is a complex property so check lower levels
		let tempValue: INodeParameters | null;
		if (nodeProperties.type === 'collection') {
			// Is collection

			if (
				nodeProperties.typeOptions !== undefined &&
				nodeProperties.typeOptions.multipleValues === true
			) {
				// Multiple can be set so will be an array

				// Return directly the values like they are
				if (nodeValues[nodeProperties.name] !== undefined) {
					nodeParameters[nodeProperties.name] = deepCopy(nodeValues[nodeProperties.name]);
				} else if (returnDefaults) {
					// Does not have values defined but defaults should be returned
					if (Array.isArray(nodeProperties.default)) {
						nodeParameters[nodeProperties.name] = deepCopy(nodeProperties.default);
					} else {
						// As it is probably wrong for many nodes, do we keep on returning an empty array if
						// anything else than an array is set as default
						nodeParameters[nodeProperties.name] = [];
					}
				}
				nodeParametersFull[nodeProperties.name] = nodeParameters[nodeProperties.name];
			} else if (nodeValues[nodeProperties.name] !== undefined) {
				// Has values defined so get them
				const tempNodeParameters = getNodeParameters(
					nodeProperties.options as INodeProperties[],
					nodeValues[nodeProperties.name] as INodeParameters,
					returnDefaults,
					returnNoneDisplayed,
					node,
					nodeTypeDescription,
					{
						onlySimpleTypes: false,
						dataIsResolved: false,
						nodeValuesRoot,
						parentType: nodeProperties.type,
					},
				);

				if (tempNodeParameters !== null) {
					nodeParameters[nodeProperties.name] = tempNodeParameters;
					nodeParametersFull[nodeProperties.name] = nodeParameters[nodeProperties.name];
				}
			} else if (returnDefaults) {
				// Does not have values defined but defaults should be returned
				nodeParameters[nodeProperties.name] = deepCopy(nodeProperties.default);
				nodeParametersFull[nodeProperties.name] = nodeParameters[nodeProperties.name];
			}
		} else if (nodeProperties.type === 'fixedCollection') {
			// Is fixedCollection

			const collectionValues: INodeParameters = {};
			let tempNodeParameters: INodeParameters;
			let tempNodePropertiesArray: INodeProperties[];
			let nodePropertyOptions: INodePropertyCollection | undefined;

			let propertyValues = deepCopy(nodeValues[nodeProperties.name]);
			if (returnDefaults) {
				if (propertyValues === undefined) {
					propertyValues = deepCopy(nodeProperties.default);
				}
			}

			if (
				!returnDefaults &&
				nodeProperties.typeOptions?.multipleValues === false &&
				propertyValues &&
				Object.keys(propertyValues).length === 0
			) {
				// For fixedCollections, which only allow one value, it is important to still return
				// the empty object which indicates that a value got added, even if it does not have
				// anything set. If that is not done, the value would get lost.
				return deepCopy(nodeValues);
			}

			// Track if any visible fields were processed across all collection items
			let hadAnyVisibleFields = false;

			// Iterate over all collections
			for (const itemName of Object.keys(propertyValues || {})) {
				if (
					nodeProperties.typeOptions !== undefined &&
					nodeProperties.typeOptions.multipleValues === true
				) {
					// Multiple can be set so will be an array

					const tempArrayValue: INodeParameters[] = [];
					// Collection values should always be an object
					if (typeof propertyValues !== 'object' || Array.isArray(propertyValues)) {
						continue;
					}

					nodePropertyOptions = nodeProperties.options!.find(
						(nodePropertyOptions) => nodePropertyOptions.name === itemName,
					) as INodePropertyCollection;

					if (nodePropertyOptions === undefined) {
						continue;
					}

					const groupValue = (propertyValues as INodeParameters)[itemName];
					// A group that is not a list of items has no items to resolve.
					if (!Array.isArray(groupValue)) {
						continue;
					}

					// Iterate over all items as it contains multiple ones
					for (const nodeValue of groupValue as INodeParameters[]) {
						tempNodePropertiesArray = nodePropertyOptions.values!;
						tempValue = getNodeParameters(
							tempNodePropertiesArray,
							nodeValue,
							returnDefaults,
							returnNoneDisplayed,
							node,
							nodeTypeDescription,
							{
								onlySimpleTypes: false,
								dataIsResolved: false,
								nodeValuesRoot,
								parentType: nodeProperties.type,
							},
						);
						if (tempValue !== null) {
							tempArrayValue.push(tempValue);
						}
					}
					collectionValues[itemName] = tempArrayValue;
				} else {
					// Only one can be set so is an object of objects
					tempNodeParameters = {};
					let hadVisibleFields = false;

					// Get the options of the current item

					const nodePropertyOptions = nodeProperties.options!.find(
						(data) => data.name === itemName,
					);

					if (nodePropertyOptions !== undefined) {
						tempNodePropertiesArray = (nodePropertyOptions as INodePropertyCollection).values!;
						const itemNodeValues = (nodeValues[nodeProperties.name] as INodeParameters)[
							itemName
						] as INodeParameters;
						tempValue = getNodeParameters(
							tempNodePropertiesArray,
							itemNodeValues,
							returnDefaults,
							returnNoneDisplayed,
							node,
							nodeTypeDescription,
							{
								onlySimpleTypes: false,
								dataIsResolved: false,
								nodeValuesRoot,
								parentType: nodeProperties.type,
							},
						);
						if (tempValue !== null) {
							Object.assign(tempNodeParameters, tempValue);
							if (Object.keys(tempValue).length > 0) {
								// tempValue has content, so fields are visible
								hadVisibleFields = true;
								hadAnyVisibleFields = true;
							} else {
								// tempValue is empty. Check if user provided non-default values that got filtered
								const hasNonDefaultValues =
									itemNodeValues &&
									Object.keys(itemNodeValues).some((key) => {
										const field = tempNodePropertiesArray.find((f) => f.name === key);
										return field && !isEqual(itemNodeValues[key], field.default);
									});

								if (!hasNonDefaultValues) {
									// All values are defaults, so the collection is explicitly added with default values
									// We should preserve this (GitHub case)
									hadVisibleFields = true;
									hadAnyVisibleFields = true;
								}
								// If hasNonDefaultValues is true, values were filtered by displayOptions (test case)
								// So we don't set hadVisibleFields
							}
						}
					}

					if (Object.keys(tempNodeParameters).length !== 0) {
						collectionValues[itemName] = tempNodeParameters;
					} else if (
						!returnDefaults &&
						hadVisibleFields &&
						propertyValues &&
						(propertyValues as INodeParameters)[itemName] !== undefined
					) {
						// Preserve explicitly set empty collections when the user added an option
						// that contains only default values. Only preserve if there were visible fields
						// (hadVisibleFields), otherwise the collection is empty because all fields
						// are hidden by displayOptions.
						collectionValues[itemName] = tempNodeParameters;
					}
				}
			}

			if (
				!returnDefaults &&
				hadAnyVisibleFields &&
				nodeProperties.typeOptions?.multipleValues === false &&
				collectionValues &&
				Object.keys(collectionValues).length === 0 &&
				propertyValues &&
				propertyValues?.constructor.name === 'Object' &&
				Object.keys(propertyValues).length !== 0
			) {
				// For fixedCollections, which only allow one value, it is important to still return
				// the object with an empty collection property which indicates that a value got added
				// which contains all default values. Only preserve if there were visible fields,
				// otherwise the collection is empty because all fields are hidden by displayOptions.
				const returnValue = {} as INodeParameters;
				Object.keys(propertyValues || {}).forEach((value) => {
					returnValue[value] = {};
				});
				nodeParameters[nodeProperties.name] = returnValue;
			}

			if (Object.keys(collectionValues).length !== 0 || returnDefaults) {
				// Set only if value got found
				if (returnDefaults) {
					// Set also when it has the default value
					if (collectionValues === undefined) {
						nodeParameters[nodeProperties.name] = deepCopy(nodeProperties.default);
					} else {
						nodeParameters[nodeProperties.name] = collectionValues;
					}
					nodeParametersFull[nodeProperties.name] = nodeParameters[nodeProperties.name];
				} else if (collectionValues !== nodeProperties.default) {
					// Set only if values got found and it is not the default
					nodeParameters[nodeProperties.name] = collectionValues;
					nodeParametersFull[nodeProperties.name] = nodeParameters[nodeProperties.name];
				}
			}
		}
	}
	return nodeParameters;
}

/**
 * Returns the webhook path
 */
export function getNodeWebhookPath(
	workflowId: string,
	node: INode,
	path: string,
	isFullPath?: boolean,
	restartWebhook?: boolean,
) {
	let webhookPath = '';

	if (restartWebhook === true) {
		return path;
	}

	if (node.webhookId === undefined) {
		const nodeName = encodeURIComponent(node.name.toLowerCase());

		webhookPath = `${workflowId}/${nodeName}/${path}`;
	} else {
		if (isFullPath === true) {
			return path || node.webhookId;
		}

		webhookPath = `${node.webhookId}/${path}`;
	}
	return webhookPath;
}

/**
 * Returns the webhook URL
 */
export function getNodeWebhookUrl(
	baseUrl: string,
	workflowId: string,
	node: INode,
	path: string,
	isFullPath?: boolean,
): string {
	if ((path.startsWith(':') || path.includes('/:')) && node.webhookId) {
		// setting this to false to prefix the webhookId
		isFullPath = false;
	}
	if (path.startsWith('/')) {
		path = path.slice(1);
	}
	return `${baseUrl}/${getNodeWebhookPath(workflowId, node, path, isFullPath)}`;
}

/**
 * Assigns a webhookId to a node if its type has webhook definitions
 * and the node doesn't already have one.
 */
export function resolveNodeWebhookId(
	node: Pick<INode, 'webhookId'>,
	nodeTypeDescription: Pick<INodeTypeDescription, 'webhooks'>,
): void {
	if (nodeTypeDescription.webhooks?.length && !node.webhookId) {
		node.webhookId = uuid();
	}
}

export function getConnectionTypes(
	connections: Array<NodeConnectionType | INodeInputConfiguration | INodeOutputConfiguration>,
): NodeConnectionType[] {
	return connections
		.map((connection) => {
			if (typeof connection === 'string') {
				return connection;
			}
			return connection.type;
		})
		.filter((connection) => connection !== undefined);
}

export function getNodeInputs(
	workflow: WorkflowForNodeHelpers,
	node: INode,
	nodeTypeData: INodeTypeDescription,
	options: {
		/**
		 * Surface a broken `inputs` expression instead of reporting no inputs.
		 * Swallowing suits rendering; a caller judging validity wants the error.
		 *
		 * Only a thrown error counts. An expression that evaluates but yields a
		 * non-list is left alone. This result usually means that the node is not
		 * configured. The engine reads the same case as "no inputs" and runs.
		 * Failing here would block a workflow that the runtime can run.
		 */
		throwOnExpressionError?: boolean;
	} = {},
): Array<NodeConnectionType | INodeInputConfiguration> {
	if (Array.isArray(nodeTypeData?.inputs)) {
		return nodeTypeData.inputs;
	}

	// Calculate the outputs dynamically
	try {
		return (workflow.expression.getSimpleParameterValue(
			node,
			nodeTypeData.inputs,
			'internal',
			{},
		) || []) as NodeConnectionType[];
	} catch (e) {
		if (options.throwOnExpressionError) throw e;
		console.warn('Could not calculate inputs dynamically for node: ', node.name);
		return [];
	}
}

export function getNodeOutputs(
	workflow: WorkflowForNodeHelpers,
	node: INode,
	nodeTypeData: INodeTypeDescription,
): Array<NodeConnectionType | INodeOutputConfiguration> {
	let outputs: Array<NodeConnectionType | INodeOutputConfiguration> = [];

	if (!nodeTypeData) {
		return [];
	}

	if (Array.isArray(nodeTypeData.outputs)) {
		outputs = nodeTypeData.outputs;
	} else {
		// Calculate the outputs dynamically
		try {
			const result = workflow.expression.getSimpleParameterValue(
				node,
				nodeTypeData.outputs,
				'internal',
				{},
			);
			outputs = Array.isArray(result)
				? (result as Array<NodeConnectionType | INodeOutputConfiguration>)
				: [];
		} catch (e) {
			console.warn('Could not calculate outputs dynamically for node: ', node.name);
		}
	}

	if (node.onError === 'continueErrorOutput') {
		// Copy the data to make sure that we do not change the data of the
		// node type and so change the displayNames for all nodes in the flow
		outputs = deepCopy(outputs);
		if (outputs.length === 1) {
			// Set the displayName to "Success"
			if (typeof outputs[0] === 'string') {
				outputs[0] = {
					type: outputs[0],
				};
			}
			outputs[0].displayName = 'Success';
		}
		return [
			...outputs,
			{
				category: 'error',
				type: NodeConnectionTypes.Main,
				displayName: 'Error',
			},
		];
	}

	return outputs;
}

/**
 * Returns all the parameter-issues of the node
 *
 * @param {INodeProperties[]} nodePropertiesArray The properties of the node
 * @param {INode} node The data of the node
 */
export function getNodeParametersIssues(
	nodePropertiesArray: INodeProperties[],
	node: INode,
	nodeTypeDescription: INodeTypeDescription | null,
	pinDataNodeNames?: string[],
): INodeIssues | null {
	const foundIssues: INodeIssues = {};
	let propertyIssues: INodeIssues;

	if (node.disabled === true || pinDataNodeNames?.includes(node.name)) {
		// Ignore issues on disabled and pindata nodes
		return null;
	}

	for (const nodeProperty of nodePropertiesArray) {
		propertyIssues = getParameterIssues(
			nodeProperty,
			node.parameters,
			'',
			node,
			nodeTypeDescription,
		);
		mergeIssues(foundIssues, propertyIssues);
	}

	if (Object.keys(foundIssues).length === 0) {
		return null;
	}

	return foundIssues;
}

type ParameterPath = Array<string | number>;

const isParameterRecord = (value: unknown): value is INodeParameters => isRecord(value);

/** Checks the entries of an `options` or `multiOptions` value against the options on display. */
function isOfferedOptionValue(
	property: INodeProperties,
	value: unknown,
	displayValues: INodeParameters,
	root: INodeParameters,
	node: INode,
	nodeType: INodeTypeDescription,
): boolean {
	const { type, options, typeOptions } = property;
	// A dynamic list is not known here.
	if (
		property.allowArbitraryValues ||
		typeOptions?.loadOptionsMethod ||
		typeOptions?.loadOptions ||
		!isINodePropertyOptionsList(options) ||
		!options.length
	) {
		return true;
	}
	const offered = options.filter((option) =>
		displayParameter(displayValues, option, node, nodeType, root),
	);
	const chosen = type === 'multiOptions' ? value : [value];
	return (
		Array.isArray(chosen) &&
		chosen.every((entry) => offered.some((option) => option.value === entry))
	);
}

/** Checks a value that is not an expression against a parameter that is not a collection or a list. */
function isValidParameterValue(property: INodeProperties, value: unknown): boolean {
	const { type, modes } = property;

	if (type === 'boolean' || type === 'number') return typeof value === type;
	// A saved string parameter can hold a number or a boolean, but not a structured value.
	if (type === 'string' || type === 'color' || type === 'dateTime') {
		return typeof value !== 'object' || value === null;
	}
	if (type === 'resourceLocator') {
		return (
			isResourceLocatorValue(value) &&
			(!modes?.length || modes.some((mode) => mode.name === value.mode))
		);
	}
	if (type === 'filter') return isFilterValue(value) && Array.isArray(value.conditions);
	if (type === 'resourceMapper') {
		// A saved value can omit `schema`, for example in the auto-map mode.
		return (
			isRecord(value) &&
			typeof value.mappingMode === 'string' &&
			(value.schema === undefined || (Array.isArray(value.schema) && value.schema.every(isRecord)))
		);
	}
	if (type === 'assignmentCollection') {
		// A saved assignment can omit `id`, so the check is not `isAssignmentCollectionValue`.
		return isRecord(value) && Array.isArray(value.assignments) && value.assignments.every(isRecord);
	}

	return true;
}

/** Returns the paths in `value` that one definition of the parameter rejects. */
function getInvalidParameterPaths(
	property: INodeProperties,
	value: unknown,
	path: ParameterPath,
	displayValues: INodeParameters,
	root: INodeParameters,
	node: INode,
	nodeType: INodeTypeDescription,
	saved: INodeParameters,
): ParameterPath[] {
	const { type, options, typeOptions } = property;

	if (type === 'collection') {
		if (!isINodePropertiesList(options)) return [];
		if (!typeOptions?.multipleValues) {
			return findInvalidParameterPaths(options, value, path, root, node, nodeType, saved);
		}
		// An item cannot be removed by its index, so one bad item rejects the list.
		if (!Array.isArray(value) || !value.every(isParameterRecord)) return [path];
		// `getNodeParameters` returns these items as saved, so a key without a definition is still here.
		return value.flatMap((item, index) => [
			...Object.keys(item)
				.filter((key) => !options.some((option) => option.name === key))
				.map((key) => [...path, index, key]),
			...findInvalidParameterPaths(options, item, [...path, index], root, node, nodeType, saved),
		]);
	}

	if (type === 'fixedCollection') {
		if (!isParameterRecord(value)) return [path];
		if (!isINodePropertyCollectionList(options)) return [];
		const invalid: ParameterPath[] = [];
		for (const group of options) {
			const groupValue = value[group.name];
			// A group holds one item, or an array of items if `multipleValues` is set.
			const items: Array<[unknown, ParameterPath]> = Array.isArray(groupValue)
				? groupValue.map((item, index) => [item, [...path, group.name, index]])
				: [[groupValue, [...path, group.name]]];
			for (const [item, itemPath] of items) {
				invalid.push(
					...findInvalidParameterPaths(group.values, item, itemPath, root, node, nodeType, saved),
				);
			}
		}
		return invalid;
	}

	// `getNodeParameters` removes the `=` here, so read the saved value.
	const savedValue: unknown = get(saved, path);
	if (
		property.noDataExpression &&
		isExpression(savedValue) &&
		!isFromAIOnlyExpression(savedValue)
	) {
		return [path];
	}
	if (isExpression(value)) return [];

	// With `multipleValues`, the value is a list. One bad entry rejects the list, as for a collection.
	const entries = typeOptions?.multipleValues ? value : [value];
	const valid =
		Array.isArray(entries) &&
		entries.every((entry) =>
			isExpression(entry)
				? !property.noDataExpression || isFromAIOnlyExpression(entry)
				: type === 'options' || type === 'multiOptions'
					? isOfferedOptionValue(property, entry, displayValues, root, node, nodeType)
					: isValidParameterValue(property, entry),
		);
	return valid ? [] : [path];
}

/** Returns the paths of the values that no displayed definition of their parameter accepts. */
function findInvalidParameterPaths(
	properties: INodeProperties[],
	values: unknown,
	path: ParameterPath,
	root: INodeParameters,
	node: INode,
	nodeType: INodeTypeDescription,
	saved: INodeParameters,
): ParameterPath[] {
	if (!isParameterRecord(values)) return [];

	// A hidden parameter can control the display of another one, as in `getNodeParameters`.
	const savedValues: unknown = path.length ? get(saved, path) : saved;
	const displayValues =
		getNodeParameters(
			properties,
			isParameterRecord(savedValues) ? savedValues : values,
			true,
			true,
			node,
			nodeType,
			{
				onlySimpleTypes: true,
				dataIsResolved: true,
				nodeValuesRoot: path.length ? root : undefined,
			},
		) ?? values;
	const displayRoot = path.length ? root : displayValues;

	const invalid = Object.entries(values).flatMap(([name, value]) => {
		// An expression on a controlling parameter can display more than one definition.
		const results = properties
			.filter(
				(property) =>
					property.name === name &&
					displayParameter(displayValues, property, node, nodeType, displayRoot),
			)
			.map((property) =>
				getInvalidParameterPaths(
					property,
					value,
					[...path, name],
					displayValues,
					displayRoot,
					node,
					nodeType,
					saved,
				),
			);
		return results.length > 0 && results.every((result) => result.length > 0) ? results[0] : [];
	});

	// A value that depends on a removed value was chosen for it, so remove that value too.
	// This finds dependents at the same level only, not a `/name` reference from a nested level.
	const removedNames = new Set(
		invalid.filter((item) => item.length === path.length + 1).map((item) => item[path.length]),
	);
	for (let found = removedNames.size > 0; found; ) {
		found = false;
		for (const { name } of properties) {
			if (removedNames.has(name)) continue;
			// A definition that does not depend on a removed value can still accept the value.
			const dependent = properties
				.filter((property) => property.name === name)
				.every(({ displayOptions }) =>
					Object.keys({ ...displayOptions?.show, ...displayOptions?.hide }).some((controller) =>
						removedNames.has(controller),
					),
				);
			if (!dependent) continue;
			removedNames.add(name);
			invalid.push([...path, name]);
			found = true;
		}
	}
	return invalid;
}

/** Collects the old values that are not in `newValue`. Does not descend into a removed path. */
function collectSetAside(
	oldValue: NodeParameterValueType,
	newValue: NodeParameterValueType,
	path: ParameterPath,
	removed: Set<string>,
	entries: Array<{ path: ParameterPath; value: NodeParameterValueType }>,
) {
	if (isEqual(oldValue, newValue)) return;

	const descend = !removed.has(JSON.stringify(path));
	// A type guard on the union type does not narrow to `INodeParameters`.
	const oldRecord: unknown = oldValue;
	const newRecord: unknown = newValue;
	if (descend && isParameterRecord(oldRecord) && isParameterRecord(newRecord)) {
		for (const key of Object.keys(oldRecord)) {
			collectSetAside(
				oldRecord[key],
				Object.hasOwn(newRecord, key) ? newRecord[key] : undefined,
				[...path, key],
				removed,
				entries,
			);
		}
	} else if (
		descend &&
		Array.isArray(oldValue) &&
		Array.isArray(newValue) &&
		oldValue.every(isRecord)
	) {
		for (const [index, item] of oldValue.entries()) {
			collectSetAside(item, newValue[index], [...path, index], removed, entries);
		}
	} else {
		entries.push({ path, value: deepCopy(oldValue) });
	}
}

const formatParameterPath = (path: ParameterPath) =>
	path
		.map((segment, index) =>
			typeof segment === 'number' ? `[${segment}]` : index ? `.${segment}` : segment,
		)
		.join('');

type ParameterDefinition = INodePropertyOptions | INodeProperties | INodePropertyCollection;

/**
 * Returns the labels of a path joined with ` > `, for example `Headers > Header 2 > Name`.
 * A level without a label shows its internal name.
 * Not `findDisplayedProperty`: each level is checked against the values at its parent path,
 * item index included, which a lookup by string path cannot do.
 */
function formatParameterLabel(
	path: ParameterPath,
	properties: INodeProperties[],
	isDisplayed: (definition: ParameterDefinition, parentPath: ParameterPath) => boolean,
) {
	let candidates: ParameterDefinition[] = properties;
	let hasLabel = false;
	const levels: string[] = [];
	path.forEach((segment, index) => {
		if (typeof segment === 'number') {
			// An item number follows a label. An internal name keeps its index.
			levels[levels.length - 1] += hasLabel ? ` ${segment + 1}` : `[${segment}]`;
			return;
		}
		const named = candidates.filter((candidate) => candidate.name === segment);
		const parentPath = path.slice(0, index);
		const property = named.find((candidate) => isDisplayed(candidate, parentPath)) ?? named[0];
		// A dropdown option has no display name, and a community node can leave it out.
		const label: unknown = property && 'displayName' in property ? property.displayName : '';
		const text = typeof label === 'string' ? label.replace(/\s+/g, ' ').trim() : '';
		hasLabel = text !== '';
		levels.push(text || segment.replace(/\s+/g, ' '));
		candidates = !property
			? []
			: 'values' in property
				? property.values
				: 'options' in property
					? (property.options ?? [])
					: [];
	});
	return levels.join(' > ');
}

/**
 * Returns the parameters of a node for a different version of its node type.
 * A value that the target version does not accept is set aside and not converted.
 * Does not change `node`.
 *
 * @param targetVersion The typeVersion to set. A description can cover more than one version.
 */
export function carryOverNodeParameters(
	node: INode,
	currentNodeType: INodeTypeDescription,
	targetNodeType: INodeTypeDescription,
	targetVersion: number,
): NodeParametersCarryOver {
	// `getNodeParametersIssues` returns null for a disabled node.
	const targetNode: INode = { ...node, typeVersion: targetVersion, disabled: false };
	const resolve = (params: INodeParameters, returnDefaults: boolean) =>
		getNodeParameters(
			targetNodeType.properties,
			params,
			returnDefaults,
			false,
			targetNode,
			targetNodeType,
		) ?? {};

	const oldFull =
		getNodeParameters(
			currentNodeType.properties,
			node.parameters,
			true,
			false,
			node,
			currentNodeType,
		) ?? {};

	// A removed value can change which definition of a parameter is displayed, so check again.
	let parameters = deepCopy(node.parameters);
	const removed = new Set<string>();
	const removedPaths: ParameterPath[] = [];
	// Each invalid path ends in a property name, so each pass removes a saved value and the loop ends.
	while (true) {
		const resolved = resolve(parameters, true);
		const invalid = findInvalidParameterPaths(
			targetNodeType.properties,
			resolved,
			[],
			resolved,
			targetNode,
			targetNodeType,
			parameters,
		).filter((path) => has(parameters, path));
		if (invalid.length === 0) break;
		for (const path of invalid) {
			unset(parameters, path);
			removed.add(JSON.stringify(path));
			removedPaths.push(path);
		}
	}

	parameters = resolve(parameters, false);
	const full = resolve(parameters, true);

	const entries: Array<{ path: ParameterPath; value: NodeParameterValueType }> = [];
	collectSetAside(node.parameters, full, [], removed, entries);
	// A removed dependent value can be equal to the new default, so list it here.
	for (const path of removedPaths) {
		const listed = entries.some((entry) => isEqual(entry.path, path.slice(0, entry.path.length)));
		if (!listed) entries.push({ path, value: deepCopy(get(node.parameters, path)) });
	}
	// The saved form can keep raw values, so remove each set-aside value here.
	for (const { path } of entries) unset(parameters, path);
	// A level is checked against the old values at its parent, as in `getNodeParameters`.
	// The old values leave out a hidden field, so its saved value is used for that field.
	const isDisplayed = (definition: ParameterDefinition, parentPath: ParameterPath) =>
		displayParameter(
			{
				...(parentPath.length ? get(node.parameters, parentPath) : node.parameters),
				...(parentPath.length ? get(oldFull, parentPath) : oldFull),
			} as INodeParameters,
			definition,
			node,
			currentNodeType,
			oldFull,
		);
	const labelled = entries.map(({ path, value }) => ({
		name: formatParameterPath(path),
		path,
		displayName: formatParameterLabel(path, currentNodeType.properties, isDisplayed),
		value,
	}));
	// Two nested values can have the same label, so those rows show the internal name.
	const labelCounts = new Map<string, number>();
	for (const { displayName } of labelled) {
		labelCounts.set(displayName, (labelCounts.get(displayName) ?? 0) + 1);
	}
	const setAside = labelled.map((entry) =>
		entry.path.length > 1 && (labelCounts.get(entry.displayName) ?? 0) > 1
			? { ...entry, displayName: entry.name }
			: entry,
	);

	const changedDefaults = Object.keys(full)
		.filter(
			(name) =>
				!Object.hasOwn(node.parameters, name) &&
				Object.hasOwn(oldFull, name) &&
				!isEqual(oldFull[name], full[name]),
		)
		.map((name) => ({
			name,
			displayName:
				targetNodeType.properties.find(
					(property) =>
						property.name === name && displayParameter(full, property, targetNode, targetNodeType),
				)?.displayName ?? name,
			oldDefault: deepCopy(oldFull[name]),
			newDefault: deepCopy(full[name]),
		}));

	const issues = getNodeParametersIssues(
		targetNodeType.properties,
		{ ...targetNode, parameters: full },
		targetNodeType,
	);

	// A credential that the current version did not use is not a result of this change.
	// When the types that the current version uses are not known, the type is reported.
	const oldActive = getActiveCredentialTypes(node, currentNodeType);
	const newActive = getActiveCredentialTypes({ ...targetNode, parameters }, targetNodeType);
	const droppedCredentials = newActive
		? Object.keys(node.credentials ?? {}).filter(
				(type) => !newActive.has(type) && oldActive?.has(type) !== false,
			)
		: [];

	return { parameters, setAside, changedDefaults, issues, droppedCredentials };
}

/** Returns the name of every password parameter, at any depth. */
export function collectPasswordNames(
	properties: Array<INodeProperties | INodePropertyOptions | INodePropertyCollection>,
	names = new Set<string>(),
): Set<string> {
	for (const property of properties) {
		if (isINodePropertyCollection(property)) {
			collectPasswordNames(property.values, names);
		} else if (
			// Stryker disable next-line ConditionalExpression: the check is for typing, an option has no password flag and no options
			isINodeProperties(property)
		) {
			if (property.typeOptions?.password) names.add(property.name);
			if (property.options) collectPasswordNames(property.options, names);
		}
	}

	return names;
}

/**
 * Returns the connections of a node that do not fit its ports.
 * A connection does not fit when its port index is out of range, or when the port filter excludes the node on the other end.
 * With `previousOutputs`, a connection also does not fit when its output changed between a normal output and the error output.
 * Each entry is a `[source, target]` pair. The pair holds copies, not the objects in `connectionsBySourceNode`.
 *
 * @param inputs The resolved inputs of the node, from `getNodeInputs`.
 * @param outputs The resolved outputs of the node, from `getNodeOutputs`.
 * @param getNodeType Gives the type name of a node. Without it, port filters are not checked.
 * @param previousOutputs The resolved outputs of the node before the change.
 */
export function getUnfitNodeConnections(
	nodeName: string,
	connectionsBySourceNode: IConnections,
	inputs: Array<NodeConnectionType | INodeInputConfiguration>,
	outputs: Array<NodeConnectionType | INodeOutputConfiguration>,
	getNodeType?: (name: string) => string | undefined,
	previousOutputs?: Array<NodeConnectionType | INodeOutputConfiguration>,
): Array<[IConnection, IConnection]> {
	const portsOfType = <
		T extends NodeConnectionType | INodeInputConfiguration | INodeOutputConfiguration,
	>(
		ports: T[],
		type: NodeConnectionType,
	) => ports.filter((port) => (typeof port === 'string' ? port : port.type) === type);
	const isExcluded = (
		port: NodeConnectionType | INodeInputConfiguration | INodeOutputConfiguration | undefined,
		otherNodeName: string,
	) => {
		const filter = typeof port === 'object' ? port.filter : undefined;
		const otherType = getNodeType?.(otherNodeName);
		if (!filter || otherType === undefined) return false;
		return (
			(!!filter.nodes?.length && !filter.nodes.includes(otherType)) ||
			(!!filter.excludedNodes?.length && filter.excludedNodes.includes(otherType))
		);
	};

	const category = (port: NodeConnectionType | INodeOutputConfiguration) =>
		typeof port === 'object' ? port.category : undefined;

	const unfit: Array<[IConnection, IConnection]> = [];
	for (const [source, connectionsByType] of Object.entries(connectionsBySourceNode)) {
		for (const [type, slots] of Object.entries(connectionsByType)) {
			if (!isNodeConnectionType(type)) continue;
			slots.forEach((slot, index) => {
				for (const target of slot ?? []) {
					const outputsOfType = portsOfType(outputs, type);
					const inputsOfType = portsOfType(inputs, target.type);
					const previousOutput = previousOutputs && portsOfType(previousOutputs, type)[index];
					if (
						(source === nodeName &&
							(index >= outputsOfType.length ||
								isExcluded(outputsOfType[index], target.node) ||
								(previousOutput !== undefined &&
									category(previousOutput) !== category(outputsOfType[index])))) ||
						(target.node === nodeName &&
							(target.index >= inputsOfType.length ||
								isExcluded(inputsOfType[target.index], source)))
					) {
						unfit.push([{ node: source, type, index }, { ...target }]);
					}
				}
			});
		}
	}
	return unfit;
}

/**
 * Returns the node's issues as a flat list of human-readable strings,
 * covering parameter/credential/input issues and unknown node types.
 */
export function nodeIssuesToString(issues: INodeIssues, node?: INode): string[] {
	const messages: string[] = [];

	for (const propertyIssues of [issues.parameters, issues.credentials, issues.input]) {
		if (propertyIssues === undefined) continue;
		for (const parameterName of Object.keys(propertyIssues)) {
			messages.push(...propertyIssues[parameterName]);
		}
	}

	if (issues.typeUnknown !== undefined) {
		messages.push(
			node !== undefined ? `Node Type "${node.type}" is not known.` : 'Node Type is not known.',
		);
	}

	return messages;
}

/*
 * Validates resource locator node parameters based on validation ruled defined in each parameter mode
 */
const validateResourceLocatorParameter = (
	value: INodeParameterResourceLocator,
	parameterMode: INodePropertyMode,
): string[] => {
	const valueToValidate = value?.value?.toString() || '';
	if (valueToValidate.startsWith('=')) {
		return [];
	}

	const validationErrors: string[] = [];
	// Each mode can have multiple validations specified
	if (parameterMode.validation) {
		for (const validation of parameterMode.validation) {
			if (validation && (validation as INodePropertyModeValidation).type === 'regex') {
				const regexValidation = validation as INodePropertyRegexValidation;

				if (!safeRegex.test(`^${regexValidation.properties.regex}$`, valueToValidate)) {
					validationErrors.push(regexValidation.properties.errorMessage);
				}
			}
		}
	}

	return validationErrors;
};

/*
 * Validates resource mapper values based on service schema
 */
const validateResourceMapperParameter = (
	nodeProperties: INodeProperties,
	value: ResourceMapperValue,
	skipRequiredCheck = false,
): Record<string, string[]> => {
	// No issues to raise in automatic mapping mode, no user input to validate
	if (value.mappingMode === 'autoMapInputData') {
		return {};
	}

	const issues: Record<string, string[]> = {};
	let fieldWordSingular =
		nodeProperties.typeOptions?.resourceMapper?.fieldWords?.singular || 'Field';
	fieldWordSingular = fieldWordSingular.charAt(0).toUpperCase() + fieldWordSingular.slice(1);
	value.schema.forEach((field) => {
		const fieldValue = value.value ? value.value[field.id] : null;
		const key = `${nodeProperties.name}.${field.id}`;
		const fieldErrors: string[] = [];
		if (field.required && !skipRequiredCheck) {
			if (value.value === null || fieldValue === undefined) {
				const error = `${fieldWordSingular} "${field.id}" is required`;
				fieldErrors.push(error);
			}
		}
		if (!fieldValue?.toString().startsWith('=') && field.type) {
			const validationResult = validateFieldType(field.id, fieldValue, field.type, {
				valueOptions: field.options,
			});
			if (!validationResult.valid && validationResult.errorMessage) {
				fieldErrors.push(validationResult.errorMessage);
			}
		}
		if (fieldErrors.length > 0) {
			issues[key] = fieldErrors;
		}
	});
	return issues;
};

const validateParameter = (
	nodeProperties: INodeProperties,
	value: GenericValue,
	type: FieldType,
): string | undefined => {
	const nodeName = nodeProperties.name;
	const options = type === 'options' ? nodeProperties.options : undefined;

	if (!value?.toString().startsWith('=')) {
		const validationResult = validateFieldType(nodeName, value, type, {
			valueOptions: options as INodePropertyOptions[],
		});

		if (!validationResult.valid && validationResult.errorMessage) {
			return validationResult.errorMessage;
		}
	}

	return undefined;
};

/**
 * Adds an issue if the parameter is not defined
 *
 * @param {INodeIssues} foundIssues The already found issues
 * @param {INodeProperties} nodeProperties The properties of the node
 * @param {NodeParameterValue} value The value of the parameter
 */
function addToIssuesIfMissing(
	foundIssues: INodeIssues,
	nodeProperties: INodeProperties,
	value: NodeParameterValue | INodeParameterResourceLocator,
) {
	// TODO: Check what it really has when undefined
	if (
		(nodeProperties.type === 'string' && (value === '' || value === undefined)) ||
		(nodeProperties.type === 'multiOptions' && Array.isArray(value) && value.length === 0) ||
		(nodeProperties.type === 'dateTime' && (value === '' || value === undefined)) ||
		(nodeProperties.type === 'options' && (value === '' || value === undefined)) ||
		((nodeProperties.type === 'resourceLocator' ||
			nodeProperties.type === 'workflowSelector' ||
			nodeProperties.type === 'agentSelector') &&
			!isValidResourceLocatorParameterValue(value as INodeParameterResourceLocator))
	) {
		// Parameter is required but empty
		if (foundIssues.parameters === undefined) {
			foundIssues.parameters = {};
		}
		if (foundIssues.parameters[nodeProperties.name] === undefined) {
			foundIssues.parameters[nodeProperties.name] = [];
		}

		foundIssues.parameters[nodeProperties.name].push(
			`Parameter "${nodeProperties.displayName}" is required.`,
		);
	}
}

/**
 * Returns the parameter value
 *
 * @param {INodeParameters} nodeValues The values of the node
 * @param {string} parameterName The name of the parameter to return the value of
 * @param {string} path The path to the properties
 */
export function getParameterValueByPath(
	nodeValues: INodeParameters,
	parameterName: string,
	path: string,
) {
	return get(nodeValues, path ? `${path}.${parameterName}` : parameterName);
}

/**
 * Resolves the property definition for a parameter path, honoring `displayOptions` so that
 * duplicate-named variants resolve to the one shown for the given node values (e.g. version- or
 * source-gated parameters). Descends into `collection`/`fixedCollection`; the leading
 * `parameters.` prefix and array indices in the path are ignored. Returns `undefined` when the
 * path resolves to no displayed property.
 */
export function findDisplayedProperty(
	parameterPath: string,
	properties: INodeProperties[],
	nodeValues: INodeParameters,
	node: Pick<INode, 'typeVersion'> | null,
	nodeTypeDescription: INodeTypeDescription | null,
): INodePropertyOptions | INodeProperties | INodePropertyCollection | undefined {
	const parts = parameterPath.replace(/^parameters\./, '').split('.');
	let currentPath = '';
	let property: INodePropertyOptions | INodeProperties | INodePropertyCollection | undefined;

	const findProp = (
		name: string,
		options: Array<INodePropertyOptions | INodeProperties | INodePropertyCollection>,
	) =>
		options.find(
			(option) =>
				option.name === name &&
				displayParameterPath(nodeValues, option, currentPath, node, nodeTypeDescription),
		);

	for (const part of parts) {
		const name = part.split('[')[0];

		if (!property) {
			property = findProp(name, properties);
		} else if ('options' in property && property.options) {
			property = findProp(name, property.options);
			currentPath += `.${name}`;
		} else if ('values' in property) {
			property = findProp(name, property.values);
			currentPath += `.${name}`;
		} else {
			return undefined;
		}

		if (!property) return undefined;
	}

	return property;
}

function isINodeParameterResourceLocator(value: unknown): value is INodeParameterResourceLocator {
	return typeof value === 'object' && value !== null && 'value' in value && 'mode' in value;
}

function parameterCheckError(check: string, parameterPath: string, error: unknown) {
	const reason = error instanceof Error ? error.message : String(error);
	// Keep the level of the cause, so the reporter skips e.g. a regex timeout but reports a bug in a check
	const level = error instanceof BaseError && error.level !== 'fatal' ? error.level : 'error';
	return new OperationalError(
		`Could not evaluate the ${check} of parameter "${parameterPath}" in the node description: ${reason}`,
		{ cause: error, level },
	);
}

/**
 * Returns all the issues with the given node-values
 *
 * @param {INodeProperties} nodeProperties The properties of the node
 * @param {INodeParameters} nodeValues The values of the node
 * @param {string} path The path to the properties
 */
// eslint-disable-next-line complexity
export function getParameterIssues(
	nodeProperties: INodeProperties,
	nodeValues: INodeParameters,
	path: string,
	node: INode,
	nodeTypeDescription: INodeTypeDescription | null,
): INodeIssues {
	const foundIssues: INodeIssues = {};
	const parameterPath = path ? `${path}.${nodeProperties.name}` : nodeProperties.name;
	let isDisplayed: boolean;
	try {
		isDisplayed = displayParameterPath(nodeValues, nodeProperties, path, node, nodeTypeDescription);
	} catch (error) {
		throw parameterCheckError('display conditions', parameterPath, error);
	}
	if (nodeProperties.required === true) {
		if (isDisplayed) {
			const value = getParameterValueByPath(nodeValues, nodeProperties.name, path);

			if (
				// eslint-disable-next-line @typescript-eslint/prefer-optional-chain
				nodeProperties.typeOptions !== undefined &&
				nodeProperties.typeOptions.multipleValues !== undefined
			) {
				// Multiple can be set so will be an array
				if (Array.isArray(value)) {
					for (const singleValue of value as NodeParameterValue[]) {
						addToIssuesIfMissing(foundIssues, nodeProperties, singleValue);
					}
				}
			} else {
				// Only one can be set so will be a single value
				addToIssuesIfMissing(foundIssues, nodeProperties, value as NodeParameterValue);
			}
		}
	}

	if (
		(nodeProperties.type === 'resourceLocator' ||
			nodeProperties.type === 'workflowSelector' ||
			nodeProperties.type === 'agentSelector') &&
		isDisplayed
	) {
		const value = getParameterValueByPath(nodeValues, nodeProperties.name, path);
		if (isINodeParameterResourceLocator(value)) {
			const mode = nodeProperties.modes?.find((option) => option.name === value.mode);
			if (mode) {
				let errors: string[];
				try {
					errors = validateResourceLocatorParameter(value, mode);
				} catch (error) {
					throw parameterCheckError('validation rules', parameterPath, error);
				}
				errors.forEach((error) => {
					if (foundIssues.parameters === undefined) {
						foundIssues.parameters = {};
					}
					if (foundIssues.parameters[nodeProperties.name] === undefined) {
						foundIssues.parameters[nodeProperties.name] = [];
					}

					foundIssues.parameters[nodeProperties.name].push(error);
				});
			}
		}
	} else if (nodeProperties.type === 'resourceMapper' && isDisplayed) {
		const skipRequiredCheck = nodeProperties.typeOptions?.resourceMapper?.mode !== 'add';
		const value = getParameterValueByPath(nodeValues, nodeProperties.name, path);
		if (isResourceMapperValue(value)) {
			const issues = validateResourceMapperParameter(nodeProperties, value, skipRequiredCheck);
			if (Object.keys(issues).length > 0) {
				if (foundIssues.parameters === undefined) {
					foundIssues.parameters = {};
				}
				if (foundIssues.parameters[nodeProperties.name] === undefined) {
					foundIssues.parameters[nodeProperties.name] = [];
				}
				foundIssues.parameters = { ...foundIssues.parameters, ...issues };
			}
		}
	} else if (nodeProperties.type === 'filter' && isDisplayed) {
		const value = getParameterValueByPath(nodeValues, nodeProperties.name, path);
		if (isFilterValue(value)) {
			const issues = validateFilterParameter(nodeProperties, value);
			if (Object.keys(issues).length > 0) {
				foundIssues.parameters = { ...foundIssues.parameters, ...issues };
			}
		}
	} else if (nodeProperties.validateType) {
		const value = getParameterValueByPath(nodeValues, nodeProperties.name, path);
		const error = validateParameter(nodeProperties, value, nodeProperties.validateType);
		if (error) {
			if (foundIssues.parameters === undefined) {
				foundIssues.parameters = {};
			}
			if (foundIssues.parameters[nodeProperties.name] === undefined) {
				foundIssues.parameters[nodeProperties.name] = [];
			}

			foundIssues.parameters[nodeProperties.name].push(error);
		}
	}

	// Check if there are any child parameters
	if (nodeProperties.options === undefined) {
		// There are none so nothing else to check
		return foundIssues;
	}

	// Check the child parameters

	// Important:
	// Checks the child properties only if the property is defined on current level.
	// That means that the required flag works only for the current level only. If
	// it is set on a lower level it means that the property is only required in case
	// the parent property got set.

	let basePath = path ? `${path}.` : '';

	const checkChildNodeProperties: Array<{
		basePath: string;
		data: INodeProperties;
	}> = [];

	// Collect all the properties to check
	if (nodeProperties.type === 'collection') {
		for (const option of nodeProperties.options) {
			checkChildNodeProperties.push({
				basePath,
				data: option as INodeProperties,
			});
		}
	} else if (nodeProperties.type === 'fixedCollection' && isDisplayed) {
		basePath = basePath ? `${basePath}.` : `${nodeProperties.name}.`;

		let propertyOptions: INodePropertyCollection;
		for (propertyOptions of nodeProperties.options as INodePropertyCollection[]) {
			// Check if the option got set and if not skip it
			const value = getParameterValueByPath(
				nodeValues,
				propertyOptions.name,
				basePath.slice(0, -1),
			);

			// Validate allowed field counts
			const valueArray = Array.isArray(value) ? value : [];
			const { minRequiredFields, maxAllowedFields } = nodeProperties.typeOptions ?? {};
			let error = '';

			if (minRequiredFields && valueArray.length < minRequiredFields) {
				error = `At least ${minRequiredFields} ${minRequiredFields === 1 ? 'field is' : 'fields are'} required.`;
			}
			if (maxAllowedFields && valueArray.length > maxAllowedFields) {
				error = `At most ${maxAllowedFields} ${maxAllowedFields === 1 ? 'field is' : 'fields are'} allowed.`;
			}
			if (error) {
				foundIssues.parameters ??= {};
				foundIssues.parameters[nodeProperties.name] ??= [];
				foundIssues.parameters[nodeProperties.name].push(error);
			}

			if (value === undefined) {
				continue;
			}

			if (
				// eslint-disable-next-line @typescript-eslint/prefer-optional-chain
				nodeProperties.typeOptions !== undefined &&
				nodeProperties.typeOptions.multipleValues !== undefined
			) {
				// Multiple can be set so will be an array of objects
				if (Array.isArray(value)) {
					for (let i = 0; i < (value as INodeParameters[]).length; i++) {
						for (const option of propertyOptions.values) {
							checkChildNodeProperties.push({
								basePath: `${basePath}${propertyOptions.name}[${i}]`,
								data: option,
							});
						}
					}
				}
			} else {
				// Only one can be set so will be an object
				for (const option of propertyOptions.values) {
					checkChildNodeProperties.push({
						basePath: basePath + propertyOptions.name,
						data: option,
					});
				}
			}
		}
	} else {
		// For all other types there is nothing to check so return
		return foundIssues;
	}

	let propertyIssues;

	for (const optionData of checkChildNodeProperties) {
		propertyIssues = getParameterIssues(
			optionData.data,
			nodeValues,
			optionData.basePath,
			node,
			nodeTypeDescription,
		);
		mergeIssues(foundIssues, propertyIssues);
	}

	return foundIssues;
}

/**
 * Merges multiple NodeIssues together
 *
 * @param {INodeIssues} destination The issues to merge into
 * @param {(INodeIssues | null)} source The issues to merge
 */
export function mergeIssues(destination: INodeIssues, source: INodeIssues | null) {
	if (source === null) {
		// Nothing to merge
		return;
	}

	const objectProperties = ['parameters', 'credentials'];

	let destinationProperty: INodeIssueObjectProperty;
	for (const propertyName of objectProperties) {
		if (source[propertyName] !== undefined) {
			if (destination[propertyName] === undefined) {
				destination[propertyName] = {};
			}

			let parameterName: string;
			for (parameterName of Object.keys(source[propertyName] as INodeIssueObjectProperty)) {
				destinationProperty = destination[propertyName] as INodeIssueObjectProperty;
				if (destinationProperty[parameterName] === undefined) {
					destinationProperty[parameterName] = [];
				}
				destinationProperty[parameterName].push.apply(
					destinationProperty[parameterName],
					(source[propertyName] as INodeIssueObjectProperty)[parameterName],
				);
			}
		}
	}

	if (source.typeUnknown === true) {
		destination.typeUnknown = true;
	}
}

/**
 * Merges the given node properties
 */
export function mergeNodeProperties(
	mainProperties: INodeProperties[],
	addProperties: INodeProperties[],
): void {
	let existingIndex: number;
	for (const property of addProperties) {
		if (property.doNotInherit) continue;

		existingIndex = mainProperties.findIndex((element) => element.name === property.name);

		if (existingIndex === -1) {
			// Property does not exist yet, so add
			mainProperties.push(property);
		} else {
			// Property exists already, so overwrite
			mainProperties[existingIndex] = property;
		}
	}
}

export function getVersionedNodeType(
	object: IVersionedNodeType | INodeType,
	version?: number,
): INodeType {
	if ('nodeVersions' in object) {
		return object.getNodeType(version);
	}
	return object;
}

/**
 * Returns the version to treat as latest: the default version when it is supported,
 * else the highest supported version. Undefined when no version is supported.
 */
export function getLatestSupportedVersion(
	versions: number[],
	isSupported: (version: number) => boolean,
	defaultVersion: number | undefined,
): number | undefined {
	const supported = versions.filter(isSupported);
	if (defaultVersion !== undefined && supported.includes(defaultVersion)) return defaultVersion;
	return supported.length > 0 ? Math.max(...supported) : undefined;
}

export function isTriggerNode(nodeTypeData: INodeTypeDescription) {
	return nodeTypeData.group.includes('trigger');
}

export function isExecutable(
	workflow: WorkflowForNodeHelpers,
	node: INode,
	nodeTypeData: INodeTypeDescription,
) {
	if (!nodeTypeData) {
		return false;
	}
	const outputs = getNodeOutputs(workflow, node, nodeTypeData);
	const outputNames = getConnectionTypes(outputs);
	return (
		outputNames.includes(NodeConnectionTypes.Main) ||
		outputNames.includes(NodeConnectionTypes.AiTool) ||
		isTriggerNode(nodeTypeData)
	);
}

export function isNodeWithWorkflowSelector(node: Pick<INode, 'type'>) {
	return [
		EXECUTE_WORKFLOW_NODE_TYPE,
		WORKFLOW_TOOL_LANGCHAIN_NODE_TYPE,
		RETRIEVER_WORKFLOW_LANGCHAIN_NODE_TYPE,
	].includes(node.type);
}

/**
 * @returns An object containing either the resolved operation's action if available,
 * else the resource and operation if both exist.
 * If neither can be resolved, returns an empty object.
 */
function resolveResourceAndOperation(
	nodeParameters: INodeParameters,
	nodeTypeDescription: INodeTypeDescription,
) {
	if (nodeTypeDescription.name === 'n8n-nodes-base.code') {
		const language = nodeParameters.language as string;
		const langProp = nodeTypeDescription.properties.find((p) => p.name === 'language');
		if (langProp?.options && isINodePropertyOptionsList(langProp.options)) {
			const found = langProp.options.find((o) => o.value === language);
			if (found?.action) return { action: found.action };
		}
	}

	const resource = nodeParameters.resource as string;
	const operation = nodeParameters.operation as string;
	const nodeTypeOperation = nodeTypeDescription.properties.find(
		(p) => p.name === 'operation' && p.displayOptions?.show?.resource?.includes(resource),
	);

	if (nodeTypeOperation?.options && isINodePropertyOptionsList(nodeTypeOperation.options)) {
		const foundOperation = nodeTypeOperation.options.find((option) => option.value === operation);
		if (foundOperation?.action) {
			return { action: foundOperation.action };
		}
	}

	if (resource && operation) {
		return { operation, resource };
	} else {
		return {};
	}
}

/**
 * Generates a human-readable description for a node based on its parameters and type definition.
 *
 * This function creates a descriptive string that represents what the node does,
 * based on its resource, operation, and node type information. The description is
 * formatted in one of the following ways:
 *
 * 1. "{action} in {displayName}" if the operation has a defined action
 * 2. "{operation} {resource} in {displayName}" if resource and operation exist
 * 3. The node type's description field as a fallback
 */
export function makeDescription(
	nodeParameters: INodeParameters,
	nodeTypeDescription: INodeTypeDescription,
): string {
	const { action, operation, resource } = resolveResourceAndOperation(
		nodeParameters,
		nodeTypeDescription,
	);

	if (action) {
		return `${action} in ${nodeTypeDescription.defaults.name}`;
	}

	if (resource && operation) {
		return `${operation} ${resource} in ${nodeTypeDescription.defaults.name}`;
	}

	return nodeTypeDescription.description;
}

/**
 * Trigger node types that don't have "trigger" in their name
 * but still function as workflow entry points
 */
const TRIGGER_NODE_TYPES = new Set([
	'n8n-nodes-base.webhook',
	'n8n-nodes-base.emailReadImap', // Email polling trigger
	'n8n-nodes-base.telegramBot', // Can act as webhook trigger
	'n8n-nodes-base.start', // Legacy trigger
]);

/**
 * Check if a node type is a trigger
 */
export function isTriggerNodeType(type: string): boolean {
	if (TRIGGER_NODE_TYPES.has(type)) {
		return true;
	}
	return type.toLowerCase().includes('trigger');
}

export function isToolType(
	nodeType?: string,
	{ includeHitl = true }: { includeHitl?: boolean } = {},
) {
	if (!nodeType) return false;
	const node = nodeType.split('.').pop();
	if (node?.endsWith('Tool') || node?.startsWith('tool')) {
		// don't check if it's hitl
		if (includeHitl) {
			return true;
		}
		return !isHitlToolType(nodeType);
	}
	return false;
}

export function isHitlToolType(nodeType?: string) {
	if (!nodeType) return false;
	return nodeType.endsWith('HitlTool');
}

export function isTool(
	nodeTypeDescription: INodeTypeDescription,
	parameters: INodeParameters,
): boolean {
	// Check if node is a vector store in retrieve-as-tool mode
	if (nodeTypeDescription.name.includes('vectorStore')) {
		const mode = parameters.mode;
		return mode === 'retrieve-as-tool';
	}

	// Check for other tool nodes
	if (Array.isArray(nodeTypeDescription.outputs)) {
		// Handle static outputs (array case)
		for (const output of nodeTypeDescription.outputs) {
			if (typeof output === 'string') {
				return output === NodeConnectionTypes.AiTool;
			} else if (output?.type && output.type === NodeConnectionTypes.AiTool) {
				return true;
			}
		}
	}

	return false;
}

/**
 * Generates a resource and operation aware node name.
 *
 * Appends `in {nodeTypeDisplayName}` if nodeType is a tool
 *
 * 1. "{action}" if the operation has a defined action
 * 2. "{operation} {resource}" if resource and operation exist
 * 3. The node type's defaults.name field or displayName as a fallback
 */
export function makeNodeName(
	nodeParameters: INodeParameters,
	nodeTypeDescription: INodeTypeDescription,
): string {
	// If skipNameGeneration is set, skip resource/operation resolution
	if (nodeTypeDescription.skipNameGeneration) {
		return nodeTypeDescription.defaults.name ?? nodeTypeDescription.displayName;
	}

	const { action, operation, resource } = resolveResourceAndOperation(
		nodeParameters,
		nodeTypeDescription,
	);

	const postfix = isTool(nodeTypeDescription, nodeParameters)
		? ` in ${nodeTypeDescription.defaults.name}`
		: '';

	if (action) {
		return `${action}${postfix}`;
	}

	if (resource && operation) {
		const operationProper = operation[0].toUpperCase() + operation.slice(1);
		return `${operationProper} ${resource}${postfix}`;
	}

	return nodeTypeDescription.defaults.name ?? nodeTypeDescription.displayName;
}

/**
 * Returns true if the node name is of format `<defaultNodeName>\d*` , which includes auto-renamed nodes
 */
export function isDefaultNodeName(
	name: string,
	nodeType: INodeTypeDescription,
	parameters: INodeParameters,
): boolean {
	const currentDefaultName = makeNodeName(parameters, nodeType);

	return name.startsWith(currentDefaultName) && /^\d*$/.test(name.slice(currentDefaultName.length));
}

/**
 * Determines whether a tool description should be updated and returns the new description if needed.
 * Returns undefined if no update is needed.
 */

export const getUpdatedToolDescription = (
	currentNodeType: INodeTypeDescription | null,
	newParameters: INodeParameters | null,
	currentParameters?: INodeParameters,
) => {
	if (!currentNodeType) return;

	if (newParameters?.descriptionType === 'manual' && currentParameters) {
		const previousDescription = makeDescription(currentParameters, currentNodeType);
		const newDescription = makeDescription(newParameters, currentNodeType);

		if (
			newParameters.toolDescription === previousDescription ||
			!newParameters.toolDescription?.toString().trim() ||
			newParameters.toolDescription === currentNodeType.description
		) {
			return newDescription;
		}
	}

	return;
};

/**
 * Generates a tool description for a given node based on its parameters and type.
 *
 * When the user-provided `toolDescription` is an n8n expression (starts with `=`),
 * the optional `resolveToolDescription` callback is used to evaluate it against
 * the upstream input data — matching how other tool nodes (e.g. `toolWorkflow`)
 * resolve their description parameter via `getNodeParameter`. Without a resolver,
 * the raw value is returned unchanged for backward compatibility.
 */
export function getToolDescriptionForNode(
	node: INode,
	nodeType: INodeType,
	resolveToolDescription?: () => string,
): string {
	let toolDescription;
	if (
		node.parameters.descriptionType === 'auto' ||
		!node?.parameters.toolDescription?.toString().trim()
	) {
		toolDescription = makeDescription(node.parameters, nodeType.description);
	} else if (node?.parameters.toolDescription) {
		const raw = node.parameters.toolDescription;
		if (resolveToolDescription && typeof raw === 'string' && raw.startsWith('=')) {
			toolDescription = resolveToolDescription();
		} else {
			toolDescription = raw;
		}
	} else {
		toolDescription = nodeType.description.description;
	}
	return toolDescription as string;
}

/**
 * Attempts to retrieve the ID of a subworkflow from a execute workflow node.
 */
export function getSubworkflowId(node: {
	type: string;
	parameters: Record<string, unknown>;
}): string | undefined {
	if (isNodeWithWorkflowSelector(node) && isResourceLocatorValue(node.parameters.workflowId)) {
		return node.parameters.workflowId.value as string;
	}
	return;
}

/** Read a database workflow reference without evaluating expressions. */
export function getStaticSubworkflowId(node: {
	type: string;
	parameters: Record<string, unknown>;
}): string | undefined {
	if (!isNodeWithWorkflowSelector(node)) return undefined;
	const { source = 'database' } = node.parameters;
	if (source !== 'database') return undefined;
	const value = getSubworkflowId(node) ?? node.parameters.workflowId;
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim();
	return trimmed === '' || trimmed.startsWith('=') ? undefined : trimmed;
}

export function setStaticSubworkflowId(
	node: { parameters: Record<string, unknown> },
	workflowId: string,
): void {
	const stored = node.parameters.workflowId;
	if (isResourceLocatorValue(stored)) stored.value = workflowId;
	else node.parameters.workflowId = workflowId;
}

/**
 * Check if a node type accepts a specific input connection type
 * @param nodeType - The node type description
 * @param connectionType - The connection type to check (e.g., 'main', 'ai_tool')
 * @returns True if the node accepts the input type
 */
export function nodeAcceptsInputType(
	nodeType: INodeTypeDescription,
	connectionType: string,
): boolean {
	// Handle string-based inputs (expression or simple string)
	if (typeof nodeType.inputs === 'string') {
		return nodeType.inputs === connectionType || nodeType.inputs.includes(connectionType);
	}

	// Handle array-based inputs
	if (!nodeType.inputs || !Array.isArray(nodeType.inputs)) {
		return false;
	}

	return nodeType.inputs.some((input) => {
		if (typeof input === 'string') {
			return input === connectionType || input.includes(connectionType);
		}
		return input.type === connectionType;
	});
}

/**
 * Check if a node type has a specific output connection type
 * @param nodeType - The node type description
 * @param connectionType - The connection type to check (e.g., 'main', 'ai_tool')
 * @returns True if the node supports the output type
 */
export function nodeHasOutputType(nodeType: INodeTypeDescription, connectionType: string): boolean {
	// Handle string-based outputs (expression or simple string)
	if (typeof nodeType.outputs === 'string') {
		return nodeType.outputs === connectionType || nodeType.outputs.includes(connectionType);
	}

	// Handle array-based outputs
	if (!nodeType.outputs || !Array.isArray(nodeType.outputs)) {
		return false;
	}

	return nodeType.outputs.some((output) => {
		if (typeof output === 'string') {
			return output === connectionType || output.includes(connectionType);
		}
		return output.type === connectionType;
	});
}

/**
 * Parameters to write so a credential's `displayOptions.show` becomes satisfied,
 * making it the active slot (e.g. `{ authentication: ['apiKey'] }` →
 * `{ authentication: 'apiKey' }`). `@version` is excluded — it gates typeVersion,
 * not a settable parameter. A `show` clause may accept several values; this
 * returns only the first, so callers must not apply it to an already-active slot.
 */
export function getCredentialActivationParameters(
	displayOptions: ICredentialsDisplayOptions | undefined,
): INodeParameters {
	const parameters: INodeParameters = {};
	const show = displayOptions?.show;
	if (!show) return parameters;

	for (const [name, values] of Object.entries(show)) {
		if (name === '@version') continue;
		const value = values?.[0];
		if (value !== undefined && value !== null) {
			parameters[name] = value;
		}
	}
	return parameters;
}

/**
 * Pick the credential type a node should use for a managed (n8n-credits)
 * credential and the parameters that activate it. Prefers `preferredType`, else
 * the first supported declared type. An already-active candidate returns empty
 * parameters, so a valid value (e.g. the second entry of a multi-value `show`
 * clause) is never overwritten; candidates the node can't display (e.g.
 * `@version`-gated) are skipped. Returns `undefined` when none qualifies.
 */
export function resolveSupportedCredentialActivation(
	nodeTypeDescription: INodeTypeDescription,
	node: Pick<INode, 'typeVersion' | 'parameters'>,
	isSupported: (credentialType: string) => boolean,
	preferredType?: string,
): { credentialType: string; parameters: INodeParameters } | undefined {
	const credentials = nodeTypeDescription.credentials ?? [];
	const ordered = preferredType
		? [
				...credentials.filter((cred) => cred.name === preferredType),
				...credentials.filter((cred) => cred.name !== preferredType),
			]
		: credentials;

	for (const cred of ordered) {
		if (!isSupported(cred.name)) continue;
		if (displayParameter(node.parameters, cred, node, nodeTypeDescription)) {
			return { credentialType: cred.name, parameters: {} };
		}
		const parameters = getCredentialActivationParameters(cred.displayOptions);
		const activatedValues = { ...node.parameters, ...parameters };
		if (displayParameter(activatedValues, cred, node, nodeTypeDescription)) {
			return { credentialType: cred.name, parameters };
		}
	}
	return undefined;
}

const pickVersionRules = (rules: IDisplayOptions['show']) =>
	Object.fromEntries(Object.entries(rules ?? {}).filter(([key]) => key.startsWith('@')));

/** Returns the entries that a version can show. Only the `@` rules count, not the node values. */
function availableInVersion<T extends INodeProperties | INodePropertyOptions>(
	entries: T[],
	version: number,
	type: INodeTypeDescription,
): T[] {
	return entries.filter(
		(entry) =>
			!('type' in entry && entry.type === 'hidden') &&
			displayParameter(
				{},
				{
					...entry,
					displayOptions: {
						show: pickVersionRules(entry.displayOptions?.show),
						hide: pickVersionRules(entry.displayOptions?.hide),
					},
				},
				{ typeVersion: version },
				type,
			),
	);
}

const collectionOptionsOf = (property: INodeProperties): INodeProperties[] =>
	property.type === 'collection' ? (property.options ?? []).filter(isINodeProperties) : [];

function dropdownChoices(property: INodeProperties, version: number, type: INodeTypeDescription) {
	if (property.type !== 'options' && property.type !== 'multiOptions') return [];
	return availableInVersion((property.options ?? []).filter(isINodePropertyOptions), version, type);
}

/**
 * Returns what the new version of a node offers and the old version does not: parameters, direct
 * options of a top-level collection, and dropdown choices of a parameter that both versions have.
 * A parameter that is new as a whole gives one entry, without its dropdown choices.
 *
 * Same-named parameters are compared together. A parameter or a choice that is new for one
 * resource and exists for another resource is not returned.
 */
export function getNodeVersionAdditions(
	oldType: INodeTypeDescription,
	oldVersion: number,
	newType: INodeTypeDescription,
	newVersion: number,
): NodeVersionAddition[] {
	const oldProperties = availableInVersion(oldType.properties, oldVersion, oldType);
	const additions = new Map<string, NodeVersionAddition>();

	const compare = (path: string, property: INodeProperties, oldVariants: INodeProperties[]) => {
		const { displayName } = property;
		if (oldVariants.length === 0) {
			additions.set(path, { kind: 'parameter', path, displayName });
			return;
		}
		const oldChoices = oldVariants.flatMap((old) => dropdownChoices(old, oldVersion, oldType));
		// No static choices to compare with (another type, or choices loaded at run time).
		if (oldChoices.length === 0) return;
		const oldValues = new Set(oldChoices.map((c) => c.value));
		for (const choice of dropdownChoices(property, newVersion, newType)) {
			if (oldValues.has(choice.value)) continue;
			additions.set(`${path}=${choice.value}`, {
				kind: 'value',
				path,
				displayName,
				value: choice.value,
				valueDisplayName: choice.name,
			});
		}
	};

	for (const property of availableInVersion(newType.properties, newVersion, newType)) {
		const oldVariants = oldProperties.filter((old) => old.name === property.name);
		compare(property.name, property, oldVariants);
		// A new collection is one entry: its options are new with it.
		if (oldVariants.length === 0) continue;

		const oldOptions = oldVariants.flatMap((old) =>
			availableInVersion(collectionOptionsOf(old), oldVersion, oldType),
		);
		for (const option of availableInVersion(collectionOptionsOf(property), newVersion, newType)) {
			compare(
				`${property.name}.${option.name}`,
				option,
				oldOptions.filter((old) => old.name === option.name),
			);
		}
	}

	return [...additions.values()];
}
