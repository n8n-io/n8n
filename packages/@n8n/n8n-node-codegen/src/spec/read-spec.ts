import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod/v4';

import { parse } from '../parse';
import type {
	ApiParameter,
	HttpMethod,
	Schema,
	Spec,
	SpecGroup,
	SpecOperation,
	SpecOptions,
	SpecTag,
} from '../types';

const JSON_MEDIA_TYPE = 'application/json';

const REQUEST_BODY = 'body';

const METHODS: Record<string, HttpMethod> = {
	delete: 'DELETE',
	get: 'GET',
	patch: 'PATCH',
	post: 'POST',
	put: 'PUT',
};

const schemaSchema: z.ZodType<Schema> = z.lazy(() =>
	z
		.object({
			type: z.string().optional(),
			format: z.string().optional(),
			enum: z.array(z.unknown()).optional(),
			default: z.unknown().optional(),
			minimum: z.number().optional(),
			maximum: z.number().optional(),
			description: z.string().optional(),
			readOnly: z.boolean().optional(),
			deprecated: z.boolean().optional(),
			items: schemaSchema.optional(),
			properties: z.record(z.string(), schemaSchema).optional(),
			anyOf: z.array(schemaSchema).optional(),
			oneOf: z.array(schemaSchema).optional(),
			discriminator: z.object({ propertyName: z.string() }).optional(),
			required: z.array(z.string()).optional(),
		})
		.loose(),
);

const parameterSchema = z.object({
	name: z.string().min(1),
	in: z.enum(['path', 'query', 'header']),
	required: z.boolean().optional(),
	deprecated: z.boolean().optional(),
	description: z.string().optional(),
	schema: schemaSchema,
});

const operationSchema = z.object({
	operationId: z.string().min(1),
	summary: z.string().optional(),
	tags: z.array(z.string()).length(1),
	deprecated: z.boolean().optional(),
	parameters: z.array(parameterSchema).optional(),
	requestBody: z
		.object({
			required: z.boolean().optional(),
			content: z.record(z.string(), z.object({ schema: schemaSchema.optional() })),
		})
		.optional(),
	responses: z.record(
		z.string(),
		z.object({ content: z.record(z.string(), z.unknown()).optional() }),
	),
});

type Operation = z.infer<typeof operationSchema>;

const routesSchema = z.object({ paths: z.record(z.string(), z.record(z.string(), z.unknown())) });

const envelopeSchema = z.object({
	tags: z.array(
		z.object({
			name: z.string().min(1),
			'x-displayName': z.string().min(1),
			'x-parent': z.string().optional(),
		}),
	),
});

function readTags(envelope: unknown): SpecTag[] {
	const { tags } = parse({
		schema: envelopeSchema,
		value: envelope,
		subject: 'the tags of the spec',
	});

	const parentTags = new Map<string, SpecGroup>();
	for (const tag of tags) {
		if (tag['x-parent'] === undefined) {
			parentTags.set(tag.name, { name: tag.name, displayName: tag['x-displayName'] });
		}
	}

	const childTags: SpecTag[] = [];
	for (const tag of tags) {
		const parent = tag['x-parent'];
		if (parent === undefined) continue;
		const group = parentTags.get(parent);
		if (!group) {
			throw new Error(
				`Cannot read the tags of the spec: the tag "${tag.name}" has the parent "${parent}", but no parent tag has this name.`,
			);
		}
		childTags.push({ name: tag.name, displayName: tag['x-displayName'], group });
	}
	return childTags;
}

function propertyParameters(schema: Schema): ApiParameter[] {
	const required = schema.required ?? [];
	return Object.entries(schema.properties ?? {})
		.filter(([, property]) => property.readOnly !== true)
		.map(([name, property]) => ({
			name,
			location: 'body',
			required: required.includes(name),
			deprecated: property.deprecated === true,
			schema: property,
			description: property.description,
		}));
}

const selectorValuesOf = (variant: Schema, property: string) =>
	variant.properties?.[property]?.enum?.filter((value) => typeof value === 'string') ?? [];

const withoutDescription = ({ description, ...schema }: Schema) => schema;

const isSameField = (known: ApiParameter, parameter: ApiParameter) =>
	known.required === parameter.required &&
	isDeepStrictEqual(withoutDescription(known.schema), withoutDescription(parameter.schema));

function variantParameters(
	variants: Schema[],
	property: string,
	blockers: string[],
): ApiParameter[] {
	const allValues = variants.flatMap((variant) => selectorValuesOf(variant, property));
	const fields = new Map<string, { parameter: ApiParameter; values: string[] }>();
	for (const variant of variants) {
		const values = selectorValuesOf(variant, property);
		if (values.length === 0) blockers.push(`variant without "${property}"`);
		for (const parameter of propertyParameters(variant)) {
			if (parameter.name === property) continue;
			const known = fields.get(parameter.name);
			if (!known) {
				fields.set(parameter.name, { parameter, values: [...values] });
			} else if (isSameField(known.parameter, parameter)) {
				known.values.push(...values);
				if (known.parameter.description === undefined) known.parameter = parameter;
			} else {
				blockers.push(`variant field "${parameter.name}"`);
			}
		}
	}

	const description = variants
		.map((variant) => variant.properties?.[property]?.description)
		.find((text) => typeof text === 'string');
	const selector: ApiParameter = {
		name: property,
		location: 'body',
		required: true,
		deprecated: false,
		schema: { type: 'string', enum: allValues, default: allValues[0] },
		...(description === undefined ? {} : { description }),
	};
	const parameters = [...fields.values()].map(({ parameter, values }) =>
		values.length === allValues.length
			? parameter
			: { ...parameter, variantOf: { property, values } },
	);
	return [selector, ...parameters];
}

function readBodyParameters(operation: Operation, blockers: string[]): ApiParameter[] {
	const { requestBody } = operation;
	if (!requestBody) return [];

	const body = requestBody.content[JSON_MEDIA_TYPE]?.schema;
	if (!body) {
		blockers.push(`${Object.keys(requestBody.content).join(', ')} request body`);
		return [];
	}

	if (body.properties) return propertyParameters(body);

	if (body.oneOf && body.discriminator) {
		return variantParameters(body.oneOf, body.discriminator.propertyName, blockers);
	}

	return [
		{
			name: REQUEST_BODY,
			location: 'wholeBody',
			required: requestBody.required === true,
			deprecated: body.deprecated === true,
			schema: body,
			description: body.description,
		},
	];
}

function readParameters(operation: Operation, options: SpecOptions) {
	const blockers = operation.summary ? [] : ['no summary'];
	const parameters: ApiParameter[] = [];
	const specParameters = operation.parameters ?? [];
	const paginated = specParameters.some((parameter) => parameter.name === options.cursorParameter);

	for (const parameter of specParameters) {
		const { name } = parameter;
		const isHeader = parameter.in === 'header';
		const field = isHeader ? options.headerParameters[name] : name;
		if (field === undefined) {
			blockers.push(`header parameter "${name}"`);
			continue;
		}
		if (name === options.cursorParameter) continue;
		if (paginated && name === options.offsetParameter) continue;
		const { schema } = parameter;
		parameters.push({
			name: field,
			location: parameter.in,
			...(isHeader && { property: name }),
			required: parameter.required === true,
			deprecated: parameter.deprecated === true || schema.deprecated === true,
			schema,
			description: parameter.description ?? schema.description,
		});
	}

	parameters.push(...readBodyParameters(operation, blockers));

	const names = parameters.map((parameter) => parameter.name);
	for (const name of new Set(names.filter((name, index) => names.indexOf(name) !== index))) {
		blockers.push(`two parameters with the name "${name}"`);
	}

	const successfulResponses = Object.entries(operation.responses).filter(([status]) =>
		status.startsWith('2'),
	);
	const successfulResponseTypes = successfulResponses.flatMap(([, response]) =>
		Object.keys(response.content ?? {}),
	);
	if (successfulResponseTypes.length > 0 && !successfulResponseTypes.includes(JSON_MEDIA_TYPE)) {
		blockers.push(`${successfulResponseTypes[0]} response`);
	}

	const emptyResponse = successfulResponses.length > 0 && successfulResponseTypes.length === 0;
	return { parameters, paginated, emptyResponse, blockers };
}

interface SpecDocuments {
	routes: unknown;
	envelope: unknown;
}

export function readSpec(documents: SpecDocuments, options: SpecOptions): Spec {
	const tags = readTags(documents.envelope);
	const tagsByName = new Map(tags.map((tag) => [tag.name, tag]));
	const routes = parse({
		schema: routesSchema,
		value: documents.routes,
		subject: 'the paths of the spec',
	});

	const operations = new Map<string, SpecOperation>();
	for (const [apiPath, item] of Object.entries(routes.paths)) {
		for (const [key, value] of Object.entries(item)) {
			const method = METHODS[key];
			const subject = `${key.toUpperCase()} ${apiPath}`;
			if (!method) throw new Error(`Cannot read ${subject}: the generator does not know "${key}".`);

			const operation = parse({ schema: operationSchema, value, subject });
			const { operationId } = operation;
			const tag = tagsByName.get(operation.tags[0]);
			if (!tag) {
				throw new Error(
					`Cannot read ${subject}: "${operation.tags[0]}" is not a tag with a parent.`,
				);
			}
			if (operations.has(operationId)) {
				throw new Error(`Cannot read ${subject}: two operations have the ID "${operationId}".`);
			}

			operations.set(operationId, {
				operationId,
				summary: operation.summary ?? '',
				method,
				apiPath,
				tag,
				deprecated: operation.deprecated === true,
				...readParameters(operation, options),
			});
		}
	}

	return {
		operations: [...operations.values()].sort((a, b) =>
			a.operationId.localeCompare(b.operationId, 'en'),
		),
	};
}
