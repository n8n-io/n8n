import type {
	IN8nRequestOperationPaginationGeneric,
	IN8nRequestOperationPaginationOffset,
	INodeProperties,
	INodePropertyOptions,
	PostReceiveAction,
} from 'n8n-workflow';
import { titleCase } from 'title-case';

import type {
	ApiParameter,
	OperationRow,
	Resource,
	Schema,
	SpecOperation,
	SpecOptions,
} from './types';

export const NODE_PARAMETER_NAMES = ['resource', 'operation', 'returnAll', 'options'];

const PROPERTIES_TYPE_IMPORT = "import type { INodeProperties } from 'n8n-workflow';";

export const operationLabel = ({ summary, deprecated }: SpecOperation) =>
	deprecated ? `${summary} (deprecated)` : summary;

const PARSED_JSON = '={{ typeof $value === "string" ? $value.parseJson() : $value }}';

const DATE_TIME_WITH_OFFSET = '={{ $value ? DateTime.fromISO($value).toISO() : undefined }}';

const DATE_TIME_HINT = 'Uses the workflow timezone';

const LIMIT_DESCRIPTION = 'Max number of results to return';

const OFFSET_PAGE_SIZE = 100;

const ID_WORD = /\b[iI]d(s?)\b/g;

const CAMEL_CASE_BOUNDARY = /([a-z0-9])([A-Z])/g;

const WORD_SEPARATORS = /[-_:/]+/g;

const PATH_PARAMETER = /\{(\w+)\}/g;

const QUOTED_KEY = /^(\t*)"([A-Za-z_$][\w$]*)":/gm;

// The n8n node lint rules need names in title case, with ID in upper case.
// Before: add a column to a data table id
// After:  Add a Column to a Data Table ID
const titleOf = (text: string) => titleCase(text).replace(ID_WORD, 'ID$1');

const displayNameOf = (text: string) =>
	titleOf(text.replace(CAMEL_CASE_BOUNDARY, '$1 $2').replace(WORD_SEPARATORS, ' '));

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'en');

type Field = Pick<INodeProperties, 'type' | 'default' | 'hint' | 'options' | 'typeOptions'> & {
	value?: string;
};

const isBooleanString = ({ type, enum: values }: Schema) =>
	type === 'string' && values?.length === 2 && values.includes('true') && values.includes('false');

function choicesOf({ type, enum: values, anyOf = [] }: Schema): unknown[] | undefined {
	if (type === 'string') return values;
	if (anyOf.length === 0 || anyOf.some((branch) => branch.type !== 'string')) return undefined;
	const choices = anyOf.flatMap((branch) => branch.enum ?? []);
	return choices.length > 0 ? [...new Set(choices)] : undefined;
}

const inclusiveMinimum = ({ type, minimum, exclusiveMinimum }: Schema) =>
	exclusiveMinimum === true && type === 'integer' && minimum !== undefined ? minimum + 1 : minimum;

function numberField(schema: Schema): Field {
	const { default: value, maximum } = schema;
	const minimum = inclusiveMinimum(schema);
	return {
		type: 'number',
		default: typeof value === 'number' ? value : (minimum ?? 0),
		typeOptions:
			minimum === undefined && maximum === undefined
				? undefined
				: { minValue: minimum, maxValue: maximum },
	};
}

const optionsOf = (choices: unknown[]) =>
	choices
		.map((value) => ({ name: displayNameOf(String(value)), value: String(value) }))
		.sort(byName);

function fieldOf({ schema, location }: ApiParameter): Field {
	if (isBooleanString(schema)) {
		return { type: 'boolean', default: schema.default === 'true', value: '={{ String($value) }}' };
	}
	const choices = choicesOf(schema);
	if (choices) {
		const value = typeof schema.default === 'string' ? schema.default : '';
		return { type: 'options', default: value, options: optionsOf(choices) };
	}
	const itemChoices = schema.type === 'array' && schema.items && choicesOf(schema.items);
	if (itemChoices) {
		const values = Array.isArray(schema.default) ? schema.default.map(String) : [];
		return { type: 'multiOptions', default: values, options: optionsOf(itemChoices) };
	}
	switch (schema.type) {
		case 'string':
			if (schema.format === 'date-time') {
				return {
					type: 'dateTime',
					default: '',
					hint: DATE_TIME_HINT,
					value: DATE_TIME_WITH_OFFSET,
				};
			}
			return { type: 'string', default: typeof schema.default === 'string' ? schema.default : '' };
		case 'integer':
		case 'number':
			return location === 'path' ? { type: 'string', default: '' } : numberField(schema);
		case 'boolean':
			return { type: 'boolean', default: schema.default === true };
		default:
			return { type: 'json', default: schema.type === 'array' ? '[]' : '{}', value: PARSED_JSON };
	}
}

function routingOf(
	{ location, name, property = name }: ApiParameter,
	value?: string,
): INodeProperties['routing'] {
	if (location === 'path') return undefined;
	if (location === 'wholeBody') return { request: { body: value ?? '={{ $value }}' } };
	if (location === 'header') {
		return { request: { headers: { [property]: value ?? '={{ $value || undefined }}' } } };
	}
	return { send: { type: location, property, value } };
}

const pathLocator = ({ operation, fields }: OperationRow) =>
	operation.parameters.find(
		({ name, location }) => location === 'path' && fields[name]?.type === 'resourceLocator',
	);

// The API path has placeholders, but the node needs a URL with the field values in it.
// The locator field sends this URL, so the locator value is $value, the ID that n8n gets from the URL or the list.
// Before: /workflows/{workflowId}/versions/{versionId}
// After:  =/workflows/{{ toPathSegment($value) }}/versions/{{ toPathSegment($parameter["versionId"]) }}
function urlOf(apiPath: string, locator?: string): string {
	const url = apiPath.replace(PATH_PARAMETER, (_, name: string) => {
		const value = name === locator ? '$value' : `$parameter[${JSON.stringify(name)}]`;
		return `{{ toPathSegment(${value}) }}`;
	});
	return url === apiPath ? url : `=${url}`;
}

function propertyOf(
	parameter: ApiParameter,
	override?: Partial<INodeProperties>,
	url?: string,
): INodeProperties {
	const { value, ...field } = fieldOf(parameter);
	return {
		displayName: displayNameOf(parameter.name),
		name: parameter.name,
		...field,
		description: parameter.description,
		...override,
		routing: url === undefined ? routingOf(parameter, value) : { request: { url } },
	};
}

// A rootProperty action reads one list, so the lists of the response become one list first.
// Before: { global: [a], project: [b] }
// After:  { data: [a, b] }
function joinedLists(names: string[], itemsProperty: string): PostReceiveAction {
	const lists = names.map((name) => `$response.body[${JSON.stringify(name)}]`).join(', ');
	const joined = `{ ${JSON.stringify(itemsProperty)}: [].concat(${lists}) }`;
	return { type: 'set', properties: { value: `={{ ${joined} }}` } };
}

function postReceiveOf(
	{ operation, pagination, splitItems }: OperationRow,
	options: SpecOptions,
): PostReceiveAction[] | undefined {
	const itemsOfList: PostReceiveAction = {
		type: 'rootProperty',
		properties: { property: options.itemsProperty },
	};
	if (Array.isArray(splitItems)) {
		return [joinedLists(splitItems, options.itemsProperty), itemsOfList];
	}
	if (operation.paginated || pagination || splitItems) return [itemsOfList];
	if (operation.emptyResponse) {
		return [{ type: 'set', properties: { value: '={{ { "success": true } }}' } }];
	}
	return undefined;
}

const sendsListBody = ({ parameters }: SpecOperation) =>
	parameters.some(({ location, property }) => location === 'body' && property?.startsWith('['));

function operationOption(row: OperationRow, options: SpecOptions): INodePropertyOptions {
	const { operation } = row;
	const label = operationLabel(operation);
	const postReceive = postReceiveOf(row, options);
	const { method, apiPath } = operation;
	const request = pathLocator(row) ? { method } : { method, url: urlOf(apiPath) };
	return {
		name: titleOf(label),
		value: operation.operationId,
		action: label,
		routing: {
			request: sendsListBody(operation) ? { ...request, body: [] } : request,
			output: postReceive && { postReceive },
		},
	};
}

function cursorPagination(
	operation: SpecOperation,
	options: SpecOptions,
): IN8nRequestOperationPaginationGeneric {
	const nextCursor = `$response.body?.${options.nextCursorProperty}`;
	const qs = Object.fromEntries(
		operation.parameters
			.filter((parameter) => parameter.location === 'query')
			.map(({ name }) => [name, `={{ $request.qs?.[${JSON.stringify(name)}] }}`]),
	);
	return {
		type: 'generic',
		properties: {
			continue: `={{ !!${nextCursor} }}`,
			request: { qs: { ...qs, [options.cursorParameter]: `={{ ${nextCursor} }}` } },
		},
	};
}

function offsetPagination(
	take: ApiParameter | undefined,
	options: SpecOptions,
): IN8nRequestOperationPaginationOffset {
	return {
		type: 'offset',
		properties: {
			limitParameter: options.takeParameter,
			offsetParameter: options.skipParameter,
			pageSize: Math.min(take?.schema.maximum ?? OFFSET_PAGE_SIZE, OFFSET_PAGE_SIZE),
			type: 'query',
		},
	};
}

function returnAllProperty(
	pagination: IN8nRequestOperationPaginationGeneric | IN8nRequestOperationPaginationOffset,
): INodeProperties {
	return {
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		default: false,
		description: 'Whether to return all results or only up to a given limit',
		routing: { send: { paginate: '={{ $value }}' }, operations: { pagination } },
	};
}

type Show = Record<string, string[]>;

const showFor = (show: Show, parameter: ApiParameter): Show =>
	parameter.variantOf
		? { ...show, [parameter.variantOf.property]: parameter.variantOf.values }
		: show;

function optionGroups(operation: SpecOperation, optional: ApiParameter[], show: Show) {
	const property = optional.find((parameter) => parameter.variantOf)?.variantOf?.property;
	if (property === undefined) return optional.length > 0 ? [{ show, parameters: optional }] : [];

	const selector = operation.parameters.find((parameter) => parameter.name === property);
	const allValues = (selector?.schema.enum ?? []).map(String);
	const groups = new Map<string, { values: string[]; parameters: ApiParameter[] }>();
	for (const value of allValues) {
		const parameters = optional.filter(
			({ variantOf }) => variantOf === undefined || variantOf.values.includes(value),
		);
		if (parameters.length === 0) continue;
		const key = parameters.map(({ name }) => name).join('\n');
		const group = groups.get(key) ?? { values: [], parameters };
		group.values.push(value);
		groups.set(key, group);
	}
	return [...groups.values()].map(({ values, parameters }) => ({
		show: values.length === allValues.length ? show : { ...show, [property]: values },
		parameters,
	}));
}

function operationProperties(row: OperationRow, options: SpecOptions): INodeProperties[] {
	const { operation, resource, pagination, fields, topLevel = [] } = row;
	const show: Show = { resource: [resource.id], operation: [operation.operationId] };
	const locator = pathLocator(row);
	const build = (parameter: ApiParameter, standard: Partial<INodeProperties> = {}) =>
		propertyOf(
			parameter,
			{ ...standard, ...fields[parameter.name] },
			parameter === locator ? urlOf(operation.apiPath, locator.name) : undefined,
		);
	const limitName = pagination ? options.takeParameter : options.limitParameter;
	const isLimit = (parameter: ApiParameter) =>
		(operation.paginated || pagination !== undefined) && parameter.name === limitName;
	const isField = (parameter: ApiParameter) =>
		!isLimit(parameter) && !(pagination && parameter.name === options.skipParameter);
	const isTopLevel = (parameter: ApiParameter) =>
		parameter.required || topLevel.includes(parameter.name);
	const atTopLevel = operation.parameters.filter(
		(parameter) => isTopLevel(parameter) && isField(parameter),
	);
	const optional = operation.parameters.filter(
		(parameter) => !isTopLevel(parameter) && isField(parameter),
	);
	const limit = operation.parameters.find(isLimit);

	const properties: INodeProperties[] = atTopLevel.map((parameter) => {
		const {
			required: isRequired = parameter.required,
			displayOptions,
			...property
		} = build(parameter);
		return {
			...property,
			...(isRequired ? { required: true } : {}),
			displayOptions: {
				...displayOptions,
				show: { ...displayOptions?.show, ...showFor(show, parameter) },
			},
		};
	});
	if (operation.paginated || pagination) {
		properties.push({
			...returnAllProperty(
				pagination ? offsetPagination(limit, options) : cursorPagination(operation, options),
			),
			displayOptions: { show },
		});
	}
	if (limit) {
		properties.push({
			...build(limit, {
				...numberField({
					...limit.schema,
					minimum: Math.max(1, inclusiveMinimum(limit.schema) ?? 1),
					exclusiveMinimum: false,
				}),
				displayName: 'Limit',
				description: LIMIT_DESCRIPTION,
			}),
			...(limit.required ? { required: true } : {}),
			displayOptions: { show: { ...show, returnAll: [false] } },
		});
	}
	for (const group of optionGroups(operation, optional, show)) {
		properties.push({
			displayName: 'Options',
			name: 'options',
			type: 'collection',
			placeholder: 'Add Option',
			default: {},
			displayOptions: { show: group.show },
			options: group.parameters.map((parameter) => build(parameter)).sort(byName),
		});
	}
	return properties;
}

function selector(
	name: 'resource' | 'operation',
	options: INodePropertyOptions[],
	defaultValue: string | undefined,
	show?: { resource: string[] },
): INodeProperties {
	const sorted = options.sort(byName);
	return {
		displayName: name === 'resource' ? 'Resource' : 'Operation',
		name,
		type: 'options',
		noDataExpression: true,
		displayOptions: show && { show },
		options: sorted,
		default: defaultValue ?? sorted[0].value,
	};
}

export function buildProperties(
	rows: OperationRow[],
	options: SpecOptions,
	defaultResource?: string,
): INodeProperties[] {
	const rowsByResource = new Map<string, { resource: Resource; rows: OperationRow[] }>();
	for (const row of rows) {
		const group = rowsByResource.get(row.resource.id) ?? { resource: row.resource, rows: [] };
		group.rows.push(row);
		rowsByResource.set(row.resource.id, group);
	}
	const groups = [...rowsByResource.values()];
	if (groups.length === 0) return [];

	const resources = groups.map(({ resource }) => ({
		name: titleOf(resource.displayName),
		value: resource.id,
	}));
	const resourceSelector = selector('resource', resources, defaultResource);

	const resourceProperties = groups.flatMap((group) => {
		const operations = group.rows.map((row) => operationOption(row, options));
		const defaultOperation = group.rows.find((row) => row.isDefault)?.operation.operationId;
		const show = { resource: [group.resource.id] };
		const operationSelector = selector('operation', operations, defaultOperation, show);
		const fields = group.rows.flatMap((row) => operationProperties(row, options));
		return [operationSelector, ...fields];
	});

	return [resourceSelector, ...resourceProperties];
}

// The n8n node lint rules check only keys without quotes.
// Before: "displayName": "Name"
// After:  displayName: "Name"
const literalOf = (value: unknown) =>
	JSON.stringify(value, null, '\t').replace(QUOTED_KEY, '$1$2:');

const disabledRulesOf = (rows: OperationRow[]) =>
	[...new Set(rows.flatMap((row) => row.eslintDisable ?? []))].sort();

function renderProperties(properties: INodeProperties[], disabledRules: string[]): string {
	const directive =
		disabledRules.length > 0 ? `/* eslint-disable ${disabledRules.join(', ')} */\n` : '';
	return `${directive}${PROPERTIES_TYPE_IMPORT}\n\nexport const properties: INodeProperties[] = ${literalOf(properties)};\n`;
}

const variableOf = (resourceId: string) => `${resourceId}Properties`;

function renderEntry(properties: INodeProperties[], resourceIds: string[]): string {
	const items = [
		...properties.map((property) => literalOf(property)),
		...resourceIds.map((id) => `...${variableOf(id)}`),
	];
	return [
		PROPERTIES_TYPE_IMPORT,
		'',
		...resourceIds.map(
			(id) => `import { properties as ${variableOf(id)} } from './${id}.generated';`,
		),
		'',
		'export const properties: INodeProperties[] = [',
		items.map((item) => item.replace(/^/gm, '\t')).join(',\n'),
		'];',
		'',
	].join('\n');
}

const resourcesOf = (property: INodeProperties) => property.displayOptions?.show?.resource;

export function renderNodeFiles(
	properties: INodeProperties[],
	resourceIds: string[],
	entryFile: string,
	rows: OperationRow[],
): Map<string, string> {
	const ofResource = (id: string) =>
		properties.filter((property) => resourcesOf(property)?.includes(id));
	const withoutResource = properties.filter((property) => resourcesOf(property) === undefined);
	return new Map([
		[entryFile, renderEntry(withoutResource, resourceIds)],
		...resourceIds.map((id): [string, string] => [
			`${id}.generated.ts`,
			renderProperties(
				ofResource(id),
				disabledRulesOf(rows.filter((row) => row.resource.id === id)),
			),
		]),
	]);
}
