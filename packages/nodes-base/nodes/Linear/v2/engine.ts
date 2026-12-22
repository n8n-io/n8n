import get from 'lodash/get';
import { DateTime } from 'luxon';
import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
	NodeApiError,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { updateDisplayOptions } from '../../../utils/utilities';
import {
	linearApiRequest,
	linearApiRequestAllItems,
	normalizeTimelessDates,
} from '../GenericFunctions';

type Execute = (this: IExecuteFunctions, i: number) => Promise<IDataObject | IDataObject[]>;

export interface Operation {
	name: string;
	action: string;
	properties: INodeProperties[];
	execute: Execute;
}

interface ResourceContext {
	/** GraphQL root field and mutation prefix, for example `issueLabel` */
	entity: string;
	/** Lower-case noun for action labels, for example `label` */
	noun: string;
	fields: string;
	/** The parameter that identifies one record */
	id: INodeProperties;
	/** The field of the mutation payload that holds the record */
	payloadKey: string;
}

type OperationFactory = (resource: ResourceContext) => Operation;

export interface Resource {
	name: string;
	value: string;
	operations: Record<string, Operation>;
	defaultOperation: string;
}

const upperFirst = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
const withArticle = (noun: string) => (/^[aeiou]/i.test(noun) ? `an ${noun}` : `a ${noun}`);

export function defineResource(config: {
	displayName: string;
	value: string;
	entity?: string;
	payloadKey?: string;
	fields: string;
	id: INodeProperties;
	defaultOperation: string;
	operations: Record<string, OperationFactory | Operation>;
}): Resource {
	const entity = config.entity ?? config.value;
	const context: ResourceContext = {
		entity,
		noun: config.displayName.toLowerCase(),
		fields: config.fields,
		id: config.id,
		payloadKey: config.payloadKey ?? entity,
	};
	const operations: Record<string, Operation> = {};
	for (const [value, operation] of Object.entries(config.operations)) {
		operations[value] = typeof operation === 'function' ? operation(context) : operation;
	}
	return {
		name: config.displayName,
		value: config.value,
		operations,
		defaultOperation: config.defaultOperation,
	};
}

export async function graphql(
	ctx: IExecuteFunctions,
	query: string,
	variables: IDataObject,
	path: string,
): Promise<IDataObject> {
	const response = await linearApiRequest.call(ctx, { query, variables });
	return get(response, ['data', path]) as IDataObject;
}

export const paginationProperties: INodeProperties[] = [
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		default: false,
		description: 'Whether to return all results or only up to a given limit',
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		default: 50,
		typeOptions: { minValue: 1 },
		displayOptions: { show: { returnAll: [false] } },
		description: 'Max number of results to return',
	},
];

/**
 * Fetches all pages, or the pages up to the limit. Linear rejects a query above 10,000
 * complexity points, so records with nested connections need a smaller page.
 */
export async function fetchAll(
	ctx: IExecuteFunctions,
	path: string,
	body: { query: string; variables: IDataObject },
	limit: number | undefined,
	pageSize = 250,
): Promise<IDataObject[]> {
	const records = await linearApiRequestAllItems.call(ctx, `data.${path}`, body, limit, pageSize);
	return limit ? records.slice(0, limit) : records;
}

export function readLimit(ctx: IExecuteFunctions, i: number): number | undefined {
	return ctx.getNodeParameter('returnAll', i)
		? undefined
		: (ctx.getNodeParameter('limit', i) as number);
}

const readId = (ctx: IExecuteFunctions, property: INodeProperties, i: number) =>
	ctx.getNodeParameter(property.name, i, '', { extractValue: true }) as string;

/**
 * The date picker gives a local time without an offset, which Linear reads as UTC.
 * Read such a value in the workflow time zone. Values with an offset stay as they are.
 */
function withTimezone(value: unknown, zone: string): unknown {
	if (typeof value !== 'string' || /(Z|[+-]\d{2}:?\d{2})$/i.test(value)) return value;
	const date = DateTime.fromISO(value, { zone });
	return date.isValid ? date.toISO() : value;
}

/**
 * Reads the given parameters into one GraphQL input object. Collections are flattened.
 * Only declared option names are read, so user data never sets the keys.
 */
function readInput(ctx: IExecuteFunctions, properties: INodeProperties[], i: number): IDataObject {
	const input: IDataObject = {};
	for (const property of properties) {
		let fields = [{ field: property, path: property.name }];
		if (property.type === 'collection') {
			// A collection holds only the fields that the user added
			const added = ctx.getNodeParameter(property.name, i, {}) as IDataObject;
			fields = ((property.options ?? []) as INodeProperties[])
				.filter((option) => Object.prototype.hasOwnProperty.call(added, option.name))
				.map((option) => ({ field: option, path: `${property.name}.${option.name}` }));
		}
		for (const { field, path } of fields) {
			let value: unknown = ctx.getNodeParameter(path, i, '', { extractValue: true });
			// An expression can give a comma-separated string for a list of IDs. An empty
			// string is no value, so only an explicit empty list clears the field.
			if (field.type === 'multiOptions' && typeof value === 'string') {
				const ids = value
					.split(',')
					.map((id) => id.trim())
					.filter(Boolean);
				if (!ids.length) continue;
				value = ids;
			}
			if (field.type === 'dateTime' && !field.typeOptions?.dateOnly) {
				value = withTimezone(value, ctx.getTimezone());
			}
			// An expression can resolve to nothing, and Linear rejects empty IDs and dates.
			// Keep null, because it clears a field.
			const emptyIsInvalid = field.name.endsWith('Id') || field.type === 'dateTime';
			if (value === undefined || (value === '' && emptyIsInvalid)) continue;
			input[field.name] = value as IDataObject[keyof IDataObject];
		}
	}
	normalizeTimelessDates(input);
	return input;
}

function collection(
	name: string,
	displayName: string,
	fields: INodeProperties[] = [],
	placeholder = 'Add Field',
): INodeProperties[] {
	if (!fields.length) return [];
	const optionsList = fields
		.map((field) => ({ ...field, required: false }))
		.sort((a, b) => a.displayName.localeCompare(b.displayName));
	return [
		{ displayName, name, type: 'collection', placeholder, default: {}, options: optionsList },
	];
}

async function mutate(
	ctx: IExecuteFunctions,
	i: number,
	mutation: string,
	params: string,
	args: string,
	variables: IDataObject,
	result?: { key: string; fields: string },
): Promise<IDataObject> {
	const selection = result ? `success ${result.key} { ${result.fields} }` : 'success';
	const query = `mutation Mutate(${params}) { ${mutation}(${args}) { ${selection} } }`;
	const payload = await graphql(ctx, query, variables, mutation);
	if (payload?.success === false) {
		throw new NodeOperationError(ctx.getNode(), `Linear did not complete "${mutation}"`, {
			itemIndex: i,
		});
	}
	return result ? ((payload[result.key] as IDataObject | undefined) ?? payload) : payload;
}

type Labels = { name?: string; action?: string };

export const getOne =
	(): OperationFactory =>
	({ entity, noun, fields, id }) => ({
		name: 'Get',
		action: `Get ${withArticle(noun)}`,
		properties: [id],
		async execute(i) {
			const query = `query Get($id: String!) { ${entity}(id: $id) { ${fields} } }`;
			return await graphql(this, query, { id: readId(this, id, i) }, entity);
		},
	});

const idMutation =
	(verb: string, labels: Labels = {}): OperationFactory =>
	({ entity, noun, id }) => ({
		name: labels.name ?? upperFirst(verb),
		action: labels.action ?? `${upperFirst(verb)} ${withArticle(noun)}`,
		properties: [id],
		async execute(i) {
			const mutation = `${entity}${upperFirst(verb)}`;
			return await mutate(this, i, mutation, '$id: String!', 'id: $id', {
				id: readId(this, id, i),
			});
		},
	});

export const remove = (labels?: Labels) => idMutation('delete', labels);
export const archive = () => idMutation('archive');
export const unarchive = () => idMutation('unarchive');

interface InputOptions extends Labels {
	required?: INodeProperties[];
	optional?: INodeProperties[];
	transform?: (input: IDataObject) => IDataObject;
}

export const create =
	({
		required = [],
		optional,
		transform = (input) => input,
		...labels
	}: InputOptions): OperationFactory =>
	({ entity, noun, fields, payloadKey }) => {
		const properties = [
			...required,
			...collection('additionalFields', 'Additional Fields', optional),
		];
		return {
			name: labels.name ?? 'Create',
			action: labels.action ?? `Create ${withArticle(noun)}`,
			properties,
			async execute(i) {
				const input = transform(readInput(this, properties, i));
				const params = `$input: ${upperFirst(entity)}CreateInput!`;
				return await mutate(
					this,
					i,
					`${entity}Create`,
					params,
					'input: $input',
					{ input },
					{
						key: payloadKey,
						fields,
					},
				);
			},
		};
	};

export const update =
	({ required = [], optional, transform = (input) => input }: InputOptions): OperationFactory =>
	({ entity, noun, fields, id, payloadKey }) => {
		const inputProperties = [...required, ...collection('updateFields', 'Update Fields', optional)];
		return {
			name: 'Update',
			action: `Update ${withArticle(noun)}`,
			properties: [id, ...inputProperties],
			async execute(i) {
				const input = transform(readInput(this, inputProperties, i));
				const params = `$id: String!, $input: ${upperFirst(entity)}UpdateInput!`;
				const variables = { id: readId(this, id, i), input };
				return await mutate(
					this,
					i,
					`${entity}Update`,
					params,
					'id: $id, input: $input',
					variables,
					{
						key: payloadKey,
						fields,
					},
				);
			},
		};
	};

/** Turns `{ teamId: 'x' }` into the Linear filter `{ team: { id: { eq: 'x' } } }` */
export const idFilter = (values: IDataObject): IDataObject =>
	Object.fromEntries(
		Object.entries(values).map(([key, value]) => [key.replace(/Id$/, ''), { id: { eq: value } }]),
	);

export const getMany =
	({
		parent,
		connection,
		filters,
		pageSize,
	}: {
		/** List the records of one parent, for example the comments of an issue */
		parent?: INodeProperties;
		/** Defaults to the plural of the entity */
		connection?: string;
		pageSize?: number;
		filters?: {
			type: string;
			fields: INodeProperties[];
			build?: (values: IDataObject) => IDataObject;
		};
	} = {}): OperationFactory =>
	({ entity, noun, fields }) => {
		const filterProperties = collection('filters', 'Filters', filters?.fields, 'Add Filter');
		const name = connection ?? `${entity}s`;
		return {
			name: 'Get Many',
			action: `Get many ${noun}s`,
			properties: [...(parent ? [parent] : []), ...paginationProperties, ...filterProperties],
			async execute(i) {
				const params = ['$first: Int', '$after: String'];
				const variables: IDataObject = {};
				let args = 'first: $first, after: $after';
				if (filters) {
					const values = readInput(this, filterProperties, i);
					params.push(`$filter: ${filters.type}`);
					args += ', filter: $filter';
					variables.filter = (filters.build ?? idFilter)(values);
				}
				let selection = `${name}(${args}) { nodes { ${fields} } pageInfo { hasNextPage endCursor } }`;
				let path = name;
				if (parent) {
					const parentField = parent.name.replace(/Id$/, '');
					params.push('$parentId: String!');
					variables.parentId = readId(this, parent, i);
					selection = `${parentField}(id: $parentId) { ${selection} }`;
					path = `${parentField}.${name}`;
				}
				const body = { query: `query GetMany(${params.join(', ')}) { ${selection} }`, variables };
				return await fetchAll(this, path, body, readLimit(this, i), pageSize);
			},
		};
	};

export function buildProperties(resources: Resource[]): INodeProperties[] {
	return [
		{
			displayName: 'Resource',
			name: 'resource',
			type: 'options',
			noDataExpression: true,
			options: resources.map(({ name, value }) => ({ name, value })),
			default: 'issue',
		},
		...resources.flatMap((resource) => {
			const operations = Object.entries(resource.operations);
			return [
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options' as const,
					noDataExpression: true,
					displayOptions: { show: { resource: [resource.value] } },
					options: operations
						.map(([value, { name, action }]) => ({ name, value, description: action, action }))
						.sort((a, b) => a.name.localeCompare(b.name)),
					default: resource.defaultOperation,
				},
				...operations.flatMap(([value, operation]) =>
					updateDisplayOptions(
						{ show: { resource: [resource.value], operation: [value] } },
						operation.properties,
					),
				),
			];
		}),
	];
}

export async function router(
	this: IExecuteFunctions,
	resources: Resource[],
): Promise<INodeExecutionData[][]> {
	const items = this.getInputData();
	const returnData: INodeExecutionData[] = [];
	const resource = this.getNodeParameter('resource', 0) as string;
	const operation = this.getNodeParameter('operation', 0) as string;
	const handler = resources.find(({ value }) => value === resource)?.operations[operation];
	if (!handler) {
		throw new NodeOperationError(
			this.getNode(),
			`The operation "${operation}" is not supported for resource "${resource}"`,
		);
	}

	for (let i = 0; i < items.length; i++) {
		try {
			const responseData = await handler.execute.call(this, i);
			returnData.push(
				...this.helpers.constructExecutionMetaData(this.helpers.returnJsonArray(responseData), {
					itemData: { item: i },
				}),
			);
		} catch (error) {
			if (!this.continueOnFail()) throw error;
			// Linear explains most input errors in the description, for example which field is wrong
			const { message, description } = error as NodeApiError;
			returnData.push({
				json: { error: message, ...(description ? { description } : {}) },
				pairedItem: { item: i },
			});
		}
	}
	return [returnData];
}
