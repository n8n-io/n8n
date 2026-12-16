import type { McpServerEventFilter, McpServerEventPayload } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

export type JsonSchema = Record<string, unknown>;

/** How deep the schema follows a payload. Deeper values are described as any value. */
const MAX_SCHEMA_DEPTH = 4;

function schemaOf(value: unknown, depth: number): JsonSchema {
	if (value === null || value === undefined) return {};
	if (typeof value === 'string') return { type: 'string' };
	if (typeof value === 'boolean') return { type: 'boolean' };
	if (typeof value === 'number') return { type: Number.isInteger(value) ? 'integer' : 'number' };
	if (depth >= MAX_SCHEMA_DEPTH) return {};
	if (Array.isArray(value)) {
		return value.length > 0
			? { type: 'array', items: schemaOf(value[0], depth + 1) }
			: { type: 'array' };
	}
	if (isRecord(value)) {
		return {
			type: 'object',
			properties: Object.fromEntries(
				Object.entries(value).map(([key, child]) => [key, schemaOf(child, depth + 1)]),
			),
		};
	}
	return {};
}

/**
 * The payload schema that clients get: derived from an example payload. Without an example,
 * the schema accepts any object.
 */
export function payloadSchemaOf(example: McpServerEventPayload | null | undefined): JsonSchema {
	if (!example) return { type: 'object' };
	return schemaOf(example, 0);
}

/** The schema of the subscription arguments: one optional string for each filter. */
export function inputSchemaOf(filters: McpServerEventFilter[] | null | undefined): JsonSchema {
	const properties: Record<string, JsonSchema> = {};
	for (const filter of filters ?? []) {
		properties[filter.name] = {
			type: 'string',
			...(filter.description && { description: filter.description }),
			...(filter.options?.length && { enum: filter.options }),
		};
	}
	return { type: 'object', properties, additionalProperties: false };
}

/** The arguments of a subscription that the event type does not declare as filters. */
export function unknownArguments(
	filters: McpServerEventFilter[] | null | undefined,
	args: Record<string, unknown>,
): string[] {
	const known = new Set((filters ?? []).map((filter) => filter.name));
	return Object.keys(args).filter((name) => !known.has(name));
}

function isSet(value: unknown): boolean {
	return value !== undefined && value !== null && value !== '';
}

function sameValue(actual: unknown, expected: unknown): boolean {
	if (Array.isArray(actual)) return actual.some((item) => sameValue(item, expected));
	if (isRecord(actual)) return false;
	return String(actual).trim().toLowerCase() === String(expected).trim().toLowerCase();
}

/**
 * Whether a payload passes the filters of a subscription. A filter without a value passes
 * everything. Text compares without case. A payload field that holds a list passes when one
 * item matches.
 */
export function matchesArguments(
	data: McpServerEventPayload,
	args: Record<string, unknown>,
): boolean {
	return Object.entries(args).every(
		([name, expected]) => !isSet(expected) || (name in data && sameValue(data[name], expected)),
	);
}
