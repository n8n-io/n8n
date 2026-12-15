/**
 * Sanitizes MCP tool Zod schemas for Anthropic compatibility.
 *
 * Problem: Some MCP servers return JSON schemas with `type: ["string", "null"]`.
 * Some tool adapters convert these to `z.union([z.string(), z.null()])`, and
 * Anthropic's API rejects `ZodNull`.
 *
 * Solution: Walk the Zod schema tree and replace ZodNull unions with optional
 * non-null alternatives. For example:
 *   z.union([z.string(), z.null()])  →  z.string().optional()
 *   z.nullable(z.string())           →  z.string().optional()
 *
 * The same walk bounds and strips the server-supplied description text it
 * carries (see `sanitize-mcp-descriptions.ts`), which otherwise reaches the
 * model verbatim.
 */

import type { BuiltTool } from '@n8n/agents';
import { isRecord } from '@n8n/utils/is-record';
import { z } from 'zod/v3';
import { z as z4 } from 'zod';

import type { ReportTruncation } from './sanitize-mcp-descriptions';
import {
	MCP_SCHEMA_DESCRIPTION_MAX_LENGTH,
	MCP_TOOL_DESCRIPTION_MAX_LENGTH,
	sanitizeMcpDescription,
	sanitizeMcpJsonSchemaDescriptions,
} from './sanitize-mcp-descriptions';
import type { InstanceAiToolRegistry } from '../types';

export const MCP_SCHEMA_MAX_DEPTH = 32;
export const MCP_SCHEMA_MAX_NODES = 1_000;
export const MCP_SCHEMA_MAX_OBJECT_PROPERTIES = 250;
export const MCP_SCHEMA_MAX_UNION_OPTIONS = 100;
/**
 * Whole-schema byte cap, the backstop for the free text the description caps do
 * not cover — enum values, defaults, consts, property names. Those are data the
 * model has to echo back verbatim, so they are rejected rather than rewritten:
 * a clipped enum value would just produce failing tool calls. Counted in UTF-8
 * bytes, so a schema written in a non-Latin script is held to the same size as
 * an ASCII one rather than three times it. 64 KB is ~3x the largest single tool
 * schema on mcp.notion.com (21,815 bytes, 2026-08-20).
 */
export const MCP_SCHEMA_MAX_SERIALIZED_LENGTH = 65_536;

/** A tool schema can be zod 4 (`zod`) or zod 3 (`zod/v3`), for example from mcp-browser. */
type AnyZodSchema = z.ZodTypeAny | z4.ZodType;

type McpSchemaLimitType =
	| 'depth'
	| 'nodes'
	| 'objectProperties'
	| 'serializedLength'
	| 'unionOptions'
	| 'unsupportedType';

export class McpSchemaSanitizationError extends Error {
	constructor(
		message: string,
		readonly details: {
			toolName?: string;
			path: string;
			depth: number;
			maxDepth: number;
			limit?: number;
			limitType?: McpSchemaLimitType;
			count?: number;
			zodType?: string;
		},
	) {
		super(message);
		this.name = 'McpSchemaSanitizationError';
	}
}

interface SanitizeBudget {
	nodes: number;
}

interface SanitizeContext {
	strict: boolean;
	reportTruncation?: ReportTruncation;
	toolName?: string;
	path: string;
	depth: number;
	maxDepth: number;
	maxNodes: number;
	maxObjectProperties: number;
	maxUnionOptions: number;
	budget: SanitizeBudget;
}

interface SanitizeZodTypeOptions {
	reportTruncation?: ReportTruncation;
	maxDepth?: number;
	maxNodes?: number;
	maxObjectProperties?: number;
	maxUnionOptions?: number;
	toolName?: string;
	path?: string;
	budget?: SanitizeBudget;
}

interface ValidateJsonSchemaOptions {
	maxSerializedLength?: number;
	maxDepth?: number;
	maxNodes?: number;
	maxObjectProperties?: number;
	maxUnionOptions?: number;
	toolName?: string;
	path?: string;
}

interface JsonSchemaValidationContext {
	toolName?: string;
	maxDepth: number;
	maxNodes: number;
	maxObjectProperties: number;
	maxSerializedLength: number;
	maxUnionOptions: number;
	budget: JsonSchemaBudget;
}

interface JsonSchemaBudget {
	nodes: number;
	/** Serialized characters accounted for so far, across every node visited. */
	serialized: number;
}

function throwJsonSchemaLimitError(
	context: JsonSchemaValidationContext,
	path: string,
	depth: number,
	message: string,
	limitType: McpSchemaLimitType,
	limit: number,
	count?: number,
): never {
	throw new McpSchemaSanitizationError(message, {
		toolName: context.toolName,
		path,
		depth,
		maxDepth: context.maxDepth,
		limit,
		limitType,
		count,
	});
}

/**
 * UTF-8 bytes `text` takes as a JSON string, quotes and escapes included — a
 * control character costs six (`\u0001`), a quote or backslash two.
 *
 * Text longer than the budget left is returned unescaped instead of being
 * serialized: escaping only ever adds, and UTF-8 never spends less than a byte
 * on a UTF-16 code unit, so such a string is over the cap either way. That
 * keeps an oversized leaf from costing a copy of its full length.
 */
function serializedStringCost(text: string, remaining: number): number {
	if (text.length > remaining) return text.length;
	return Buffer.byteLength(JSON.stringify(text), 'utf8');
}

/**
 * What this node alone adds to the serialized form in UTF-8 bytes: its own
 * braces, separators and keys, but not its children.
 */
function ownSerializedCost(value: unknown, remaining: number): number {
	if (typeof value === 'string') return serializedStringCost(value, remaining);
	if (Array.isArray(value)) return 2 + Math.max(0, value.length - 1);
	if (isRecord(value)) {
		const keys = Object.keys(value);
		// Per key: the quoted key, a colon, and a comma for every key but the first.
		return keys.reduce(
			(total, key) => total + serializedStringCost(key, remaining) + 1,
			2 + Math.max(0, keys.length - 1),
		);
	}
	return String(value).length;
}

function validateJsonSchemaNode(
	value: unknown,
	path: string,
	depth: number,
	context: JsonSchemaValidationContext,
): void {
	if (depth > context.maxDepth) {
		throwJsonSchemaLimitError(
			context,
			path,
			depth,
			`MCP schema exceeds maximum depth of ${context.maxDepth}`,
			'depth',
			context.maxDepth,
			depth,
		);
	}

	context.budget.nodes++;
	if (context.budget.nodes > context.maxNodes) {
		throwJsonSchemaLimitError(
			context,
			path,
			depth,
			`MCP schema exceeds maximum node count of ${context.maxNodes}`,
			'nodes',
			context.maxNodes,
			context.budget.nodes,
		);
	}

	const remaining = context.maxSerializedLength - context.budget.serialized;
	context.budget.serialized += ownSerializedCost(value, remaining);
	if (context.budget.serialized > context.maxSerializedLength) {
		throwJsonSchemaLimitError(
			context,
			path,
			depth,
			`MCP schema exceeds maximum serialized length of ${context.maxSerializedLength}`,
			'serializedLength',
			context.maxSerializedLength,
			context.budget.serialized,
		);
	}

	if (Array.isArray(value)) {
		for (const [index, item] of value.entries()) {
			validateJsonSchemaNode(item, `${path}[${index}]`, depth + 1, context);
		}
		return;
	}

	if (!isRecord(value)) return;

	const properties = value.properties;
	if (isRecord(properties)) {
		const propertyCount = Object.keys(properties).length;
		if (propertyCount > context.maxObjectProperties) {
			throwJsonSchemaLimitError(
				context,
				`${path}.properties`,
				depth + 1,
				`MCP schema object exceeds maximum property count of ${context.maxObjectProperties}`,
				'objectProperties',
				context.maxObjectProperties,
				propertyCount,
			);
		}
	}

	for (const unionKey of ['anyOf', 'oneOf', 'allOf']) {
		const unionOptions = value[unionKey];
		if (Array.isArray(unionOptions) && unionOptions.length > context.maxUnionOptions) {
			throwJsonSchemaLimitError(
				context,
				`${path}.${unionKey}`,
				depth + 1,
				`MCP schema union exceeds maximum option count of ${context.maxUnionOptions}`,
				'unionOptions',
				context.maxUnionOptions,
				unionOptions.length,
			);
		}
	}

	for (const [key, child] of Object.entries(value)) {
		validateJsonSchemaNode(child, `${path}.${key}`, depth + 1, context);
	}
}

export function assertMcpJsonSchemaWithinLimits(
	schema: unknown,
	options: ValidateJsonSchemaOptions = {},
): void {
	validateJsonSchemaNode(schema, options.path ?? '$.inputSchema', 0, {
		toolName: options.toolName,
		maxDepth: options.maxDepth ?? MCP_SCHEMA_MAX_DEPTH,
		maxNodes: options.maxNodes ?? MCP_SCHEMA_MAX_NODES,
		maxObjectProperties: options.maxObjectProperties ?? MCP_SCHEMA_MAX_OBJECT_PROPERTIES,
		maxSerializedLength: options.maxSerializedLength ?? MCP_SCHEMA_MAX_SERIALIZED_LENGTH,
		maxUnionOptions: options.maxUnionOptions ?? MCP_SCHEMA_MAX_UNION_OPTIONS,
		budget: { nodes: 0, serialized: 0 },
	});
}

/**
 * Recursively walk a Zod schema tree and replace Anthropic-incompatible types.
 *
 * When `strict` is true, throws on description conflicts in discriminated unions
 * instead of merging them. Use strict mode for first-party tool schemas to catch
 * mismatched descriptions at construction time rather than silently degrading
 * the schema the model sees.
 */
export function sanitizeZodType(
	schema: z.ZodTypeAny,
	strict?: boolean,
	options?: SanitizeZodTypeOptions,
): z.ZodTypeAny;
export function sanitizeZodType(
	schema: z4.ZodType,
	strict?: boolean,
	options?: SanitizeZodTypeOptions,
): z4.ZodType;
export function sanitizeZodType(
	schema: AnyZodSchema,
	strict?: boolean,
	options?: SanitizeZodTypeOptions,
): AnyZodSchema;
export function sanitizeZodType(
	schema: AnyZodSchema,
	strict = false,
	options: SanitizeZodTypeOptions = {},
): AnyZodSchema {
	const context: SanitizeContext = {
		strict,
		reportTruncation: options.reportTruncation,
		toolName: options.toolName,
		path: options.path ?? '$',
		depth: 0,
		maxDepth: options.maxDepth ?? MCP_SCHEMA_MAX_DEPTH,
		maxNodes: options.maxNodes ?? MCP_SCHEMA_MAX_NODES,
		maxObjectProperties: options.maxObjectProperties ?? MCP_SCHEMA_MAX_OBJECT_PROPERTIES,
		maxUnionOptions: options.maxUnionOptions ?? MCP_SCHEMA_MAX_UNION_OPTIONS,
		budget: options.budget ?? { nodes: 0 },
	};
	return schema instanceof z4.ZodType
		? sanitizeZod4TypeInner(schema, context)
		: sanitizeZodTypeInner(schema, context);
}

function createLimitError(
	context: SanitizeContext,
	message: string,
	limitType: McpSchemaLimitType,
	limit: number,
	count?: number,
): McpSchemaSanitizationError {
	return new McpSchemaSanitizationError(message, {
		toolName: context.toolName,
		path: context.path,
		depth: context.depth,
		maxDepth: context.maxDepth,
		limit,
		limitType,
		count,
	});
}

function zodTypeName(schema: AnyZodSchema): string {
	const definition: unknown = schema instanceof z4.ZodType ? undefined : schema._def;
	return isRecord(definition) && typeof definition.typeName === 'string'
		? definition.typeName
		: schema.constructor.name;
}

function createUnsupportedTypeError(
	context: SanitizeContext,
	schema: AnyZodSchema | string,
): McpSchemaSanitizationError {
	const zodType = typeof schema === 'string' ? schema : zodTypeName(schema);
	return new McpSchemaSanitizationError(`MCP schema contains unsupported Zod type ${zodType}`, {
		toolName: context.toolName,
		path: context.path,
		depth: context.depth,
		maxDepth: context.maxDepth,
		limitType: 'unsupportedType',
		zodType,
	});
}

function isUnsupportedZodType(schema: z.ZodTypeAny): boolean {
	return (
		schema instanceof z.ZodMap ||
		schema instanceof z.ZodSet ||
		schema instanceof z.ZodPromise ||
		schema instanceof z.ZodFunction ||
		schema instanceof z.ZodIntersection ||
		schema instanceof z.ZodTuple ||
		schema instanceof z.ZodNaN ||
		schema instanceof z.ZodBigInt ||
		schema instanceof z.ZodUndefined ||
		schema instanceof z.ZodNever ||
		schema instanceof z.ZodVoid ||
		schema instanceof z.ZodSymbol
	);
}

function isSupportedLeafSchema(schema: z.ZodTypeAny): boolean {
	return (
		schema instanceof z.ZodString ||
		schema instanceof z.ZodNumber ||
		schema instanceof z.ZodBoolean ||
		schema instanceof z.ZodDate ||
		schema instanceof z.ZodAny ||
		schema instanceof z.ZodUnknown ||
		schema instanceof z.ZodLiteral ||
		schema instanceof z.ZodEnum ||
		schema instanceof z.ZodNativeEnum
	);
}

type SanitizeChild = (child: z.ZodTypeAny, path: string) => z.ZodTypeAny;

type DiscriminatedFieldEntry<S = z.ZodTypeAny> = {
	action: string;
	description?: string;
	type: S;
	required: boolean;
};

/**
 * Whether the model must send this field. Nullable counts as optional, because
 * the sanitizer turns `T | null` into an optional `T` on the wire.
 */
function isRequiredField(type: z.ZodTypeAny): boolean {
	try {
		return !type.isOptional() && !type.isNullable();
	} catch {
		// A preprocess step can throw on undefined. Do not enforce what we cannot check.
		return false;
	}
}

/** Collect per-action and per-field metadata from a discriminated union's variants. */
function collectDiscriminatedUnionMeta(
	variants: Array<z.ZodObject<z.ZodRawShape>>,
	discriminator: string,
): {
	actionMeta: Array<{ value: string; description?: string }>;
	fieldMeta: Map<string, DiscriminatedFieldEntry[]>;
} {
	const actionMeta: Array<{ value: string; description?: string }> = [];
	const fieldMeta = new Map<string, DiscriminatedFieldEntry[]>();

	for (const variant of variants) {
		let actionValue = '';

		for (const [key, value] of Object.entries(variant.shape)) {
			if (key === discriminator && value instanceof z.ZodLiteral) {
				actionValue = String(value.value);
				actionMeta.push({ value: actionValue, description: value.description });
			}
		}

		for (const [key, value] of Object.entries(variant.shape)) {
			if (key === discriminator) continue;
			if (!fieldMeta.has(key)) fieldMeta.set(key, []);
			fieldMeta.get(key)!.push({
				action: actionValue,
				description: value.description,
				type: value,
				required: isRequiredField(value),
			});
		}
	}

	return { actionMeta, fieldMeta };
}

/**
 * Detect enum value conflicts across variants sharing a field. Only the first
 * variant's type is kept, so differing enum values elsewhere would be silently lost.
 */
function assertNoEnumConflict(fieldName: string, entries: DiscriminatedFieldEntry[]): void {
	const unwrapOptional = (t: z.ZodTypeAny): z.ZodTypeAny =>
		t instanceof z.ZodOptional ? unwrapOptional(t.unwrap() as z.ZodTypeAny) : t;

	const enumEntries = entries.filter((e) => unwrapOptional(e.type) instanceof z.ZodEnum);
	if (enumEntries.length <= 1) return;

	const valueSets = enumEntries.map((e) => {
		const raw = unwrapOptional(e.type);
		return (raw as z.ZodEnum<[string, ...string[]]>).options.slice().sort().join(',');
	});
	if (new Set(valueSets).size <= 1) return;

	const conflictDetails = enumEntries
		.map((e) => {
			const raw = unwrapOptional(e.type);
			const vals = (raw as z.ZodEnum<[string, ...string[]]>).options;
			return `  Action "${e.action}": [${vals.join(', ')}]`;
		})
		.join('\n');
	throw new Error(
		`Enum conflict for field "${fieldName}" in discriminated union:\n` +
			`${conflictDetails}\n` +
			'Harmonize enum values across all actions that share this field.',
	);
}

const quoteActions = (actions: string[]) => actions.map((action) => `"${action}"`).join(', ');

/**
 * Hint for a field that only some actions use, or only some actions require.
 * Names whichever side is shorter where it can, to keep the schema small.
 */
function buildActionHint(
	entries: Array<DiscriminatedFieldEntry<unknown>>,
	allActions: string[],
	hasDescription: boolean,
): string | undefined {
	const used = entries.map((e) => e.action);
	const required = entries.filter((e) => e.required).map((e) => e.action);
	const optional = entries.filter((e) => !e.required).map((e) => e.action);
	const excluded = allActions.filter((action) => !used.includes(action));
	const inAllActions = excluded.length === 0;

	if (required.length === 0) {
		if (inAllActions) return undefined;
		return excluded.length < used.length
			? `Not for ${quoteActions(excluded)}`
			: `${hasDescription ? 'For' : 'Only for'} ${quoteActions(used)}`;
	}

	if (optional.length === 0) {
		return excluded.length < used.length
			? `Required, not for ${quoteActions(excluded)}`
			: `Required for ${quoteActions(used)}`;
	}

	const requiredHint = `Required for ${quoteActions(required)}`;
	return inAllActions ? requiredHint : `${requiredHint}, optional for ${quoteActions(optional)}`;
}

/**
 * Build a single flattened field for a merged discriminated union, merging descriptions.
 * The field stays required on the wire only when every action requires it.
 * For the other fields, `buildRequiredFieldCheck` enforces the per-action rule at parse time.
 */
function buildMergedDiscriminatedField(
	fieldName: string,
	entries: DiscriminatedFieldEntry[],
	allActions: string[],
	context: SanitizeContext,
	sanitizeChild: SanitizeChild,
): z.ZodTypeAny {
	const fieldPath = `${context.path}.${fieldName}`;
	const requiredEverywhere =
		entries.length === allActions.length && entries.every((e) => e.required);
	const baseField = sanitizeChild(entries[0].type, fieldPath);
	const sanitizedField = requiredEverywhere ? baseField : baseField.optional();

	if (context.strict && entries.length > 1) {
		assertNoEnumConflict(fieldName, entries);
	}

	const withDesc = entries.filter((e): e is typeof e & { description: string } => !!e.description);
	const uniqueDescs = new Set(withDesc.map((d) => d.description));

	if (uniqueDescs.size > 1) {
		if (context.strict) {
			const conflictDetails = withDesc
				.map((d) => `  Action "${d.action}": "${d.description}"`)
				.join('\n');
			throw new Error(
				`Description conflict for field "${fieldName}" in discriminated union:\n` +
					`${conflictDetails}\n` +
					'Harmonize to a single description across all actions that share this field.',
			);
		}
		// Non-strict: combine with action context for external MCP tools
		const markRequired = (d: DiscriminatedFieldEntry) =>
			d.required && !requiredEverywhere ? ' (required)' : '';
		const combined = withDesc
			.map((d) => `For "${d.action}"${markRequired(d)}: ${d.description}`)
			.join('. ');
		return sanitizedField.describe(boundDescription(combined, context, fieldPath));
	}

	if (requiredEverywhere) return sanitizedField;

	// Every flattened field is optional on the wire. Annotate it with an action
	// hint so the model binds it to the right actions, sends it where an action
	// requires it, and stops cross-mixing fields between sibling actions.
	const baseDesc = withDesc[0]?.description;
	const hint = buildActionHint(entries, allActions, !!baseDesc);
	if (!hint) return sanitizedField;
	const merged = baseDesc ? `${hint}: ${baseDesc}` : hint;
	return sanitizedField.describe(boundDescription(merged, context, fieldPath));
}

/**
 * Flatten a ZodDiscriminatedUnion to a single z.object: the discriminator becomes
 * an enum with per-action descriptions, and variant-specific fields become optional
 * with merged descriptions. Anthropic rejects top-level unions (no type=object).
 */
function sanitizeDiscriminatedUnion(
	schema: z.ZodDiscriminatedUnion<string, Array<z.ZodObject<z.ZodRawShape>>>,
	context: SanitizeContext,
	sanitizeChild: SanitizeChild,
): z.ZodTypeAny {
	const discriminator = schema.discriminator;
	const variants = [...schema.options.values()] as Array<z.ZodObject<z.ZodRawShape>>;
	if (variants.length > context.maxUnionOptions) {
		throw createLimitError(
			context,
			`MCP schema discriminated union exceeds maximum option count of ${context.maxUnionOptions}`,
			'unionOptions',
			context.maxUnionOptions,
			variants.length,
		);
	}

	const { actionMeta, fieldMeta } = collectDiscriminatedUnionMeta(variants, discriminator);

	const mergedPropertyCount = fieldMeta.size + (actionMeta.length > 0 ? 1 : 0);
	if (mergedPropertyCount > context.maxObjectProperties) {
		throw createLimitError(
			context,
			`MCP schema object exceeds maximum property count of ${context.maxObjectProperties}`,
			'objectProperties',
			context.maxObjectProperties,
			mergedPropertyCount,
		);
	}

	const mergedShape: z.ZodRawShape = {};

	// Build discriminator enum with per-action descriptions
	if (actionMeta.length > 0) {
		const enumValues = actionMeta.map((a) => a.value);
		const actionDescParts = actionMeta.map((a) =>
			a.description ? `"${a.value}": ${a.description}` : `"${a.value}"`,
		);
		mergedShape[discriminator] = z
			.enum(enumValues as [string, ...string[]])
			.describe(
				boundDescription(actionDescParts.join(' | '), context, `${context.path}.${discriminator}`),
			);
	}

	for (const [fieldName, entries] of fieldMeta) {
		mergedShape[fieldName] = buildMergedDiscriminatedField(
			fieldName,
			entries,
			actionMeta.map((a) => a.value),
			context,
			sanitizeChild,
		);
	}

	return buildRequiredFieldCheck(z.object(mergedShape), discriminator, fieldMeta);
}

/**
 * Flattening makes action-specific fields optional, so the flat object accepts a
 * call that leaves out a field its action requires. Check this at parse time and
 * name the action in the error, so the model can correct its call. A refinement
 * does not change the JSON schema that the provider gets.
 */
function buildRequiredFieldCheck(
	flattened: z.ZodObject<z.ZodRawShape>,
	discriminator: string,
	fieldMeta: Map<string, DiscriminatedFieldEntry[]>,
): z.ZodTypeAny {
	const requiredByAction = new Map<string, string[]>();
	for (const [fieldName, entries] of fieldMeta) {
		for (const entry of entries) {
			if (!entry.required) continue;
			const fields = requiredByAction.get(entry.action) ?? [];
			fields.push(fieldName);
			requiredByAction.set(entry.action, fields);
		}
	}
	if (requiredByAction.size === 0) return flattened;

	return flattened.superRefine((value, ctx) => {
		const action: unknown = value[discriminator];
		if (typeof action !== 'string') return;
		for (const fieldName of requiredByAction.get(action) ?? []) {
			if (value[fieldName] !== undefined) continue;
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: [fieldName],
				message: `"${fieldName}" is required when ${discriminator} is "${action}"`,
			});
		}
	});
}

/** The flattened object, with or without its required-field check. */
function unwrapRequiredFieldCheck(schema: z.ZodTypeAny): z.ZodTypeAny {
	return schema instanceof z.ZodEffects
		? (schema as z.ZodEffects<z.ZodTypeAny>).innerType()
		: schema;
}

/** Strip ZodNull members from a union, making the result optional if null was present. */
function sanitizeUnion(
	schema: z.ZodUnion<[z.ZodTypeAny, ...z.ZodTypeAny[]]>,
	context: SanitizeContext,
	sanitizeChild: SanitizeChild,
): z.ZodTypeAny {
	const options = schema.options as z.ZodTypeAny[];
	if (options.length > context.maxUnionOptions) {
		throw createLimitError(
			context,
			`MCP schema union exceeds maximum option count of ${context.maxUnionOptions}`,
			'unionOptions',
			context.maxUnionOptions,
			options.length,
		);
	}
	const nonNull = options.filter((o) => !(o instanceof z.ZodNull));
	const hadNull = nonNull.length < options.length;
	const sanitized = nonNull.map((o, index) => sanitizeChild(o, `${context.path}.union[${index}]`));

	if (sanitized.length === 0) {
		// All options were null — degenerate case
		return z.string().optional();
	}
	if (sanitized.length === 1) {
		return hadNull ? sanitized[0].optional() : sanitized[0];
	}
	const union = z.union(sanitized as [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]);
	return hadNull ? union.optional() : union;
}

/**
 * Bound a description this module composes from MCP-supplied parts. `path` is
 * the field the composed text lands on, not the union it was merged from — a
 * report naming the parent leaves an operator with no way to tell which of the
 * flattened fields was clipped.
 */
function boundDescription(description: string, context: SanitizeContext, path: string): string {
	return context.strict
		? description
		: sanitizeMcpDescription(description, MCP_SCHEMA_DESCRIPTION_MAX_LENGTH, {
				toolName: context.toolName,
				path,
				report: context.reportTruncation,
			});
}

/**
 * Carry the source node's description onto its sanitized replacement, bounded
 * and stripped. Only for non-strict (MCP-sourced) schemas: strict mode is our
 * own tool schemas, whose descriptions are trusted and can legitimately be
 * longer than the MCP cap.
 */
function sanitizedDescriptionFor(
	description: string | undefined,
	sanitized: AnyZodSchema,
	context: SanitizeContext,
): string | undefined {
	if (context.strict) return undefined;
	if (description === undefined) return undefined;

	const safeDescription = sanitizeMcpDescription(description, MCP_SCHEMA_DESCRIPTION_MAX_LENGTH, {
		toolName: context.toolName,
		path: context.path,
		report: context.reportTruncation,
	});
	if (safeDescription === sanitized.description) return undefined;
	// Leaf types pass through untouched, so an empty result has to be written
	// back — otherwise the invisible-only original survives on the schema.
	return safeDescription;
}

function sanitizeZodTypeInner(schema: z.ZodTypeAny, context: SanitizeContext): z.ZodTypeAny {
	const sanitized = sanitizeZodTypeNode(schema, context);
	const description = sanitizedDescriptionFor(schema.description, sanitized, context);
	return description === undefined ? sanitized : sanitized.describe(description);
}

function assertNodeWithinLimits(context: SanitizeContext): void {
	if (context.depth > context.maxDepth) {
		throw createLimitError(
			context,
			`MCP schema exceeds maximum depth of ${context.maxDepth}`,
			'depth',
			context.maxDepth,
			context.depth,
		);
	}
	context.budget.nodes++;
	if (context.budget.nodes > context.maxNodes) {
		throw createLimitError(
			context,
			`MCP schema exceeds maximum node count of ${context.maxNodes}`,
			'nodes',
			context.maxNodes,
			context.budget.nodes,
		);
	}
}

function sanitizeZodTypeNode(schema: z.ZodTypeAny, context: SanitizeContext): z.ZodTypeAny {
	assertNodeWithinLimits(context);

	const sanitizeChild = (child: z.ZodTypeAny, path: string): z.ZodTypeAny =>
		sanitizeZodTypeInner(child, {
			...context,
			path,
			depth: context.depth + 1,
		});

	// ZodNull → replace with optional undefined (shouldn't appear standalone, but handle it)
	if (schema instanceof z.ZodNull) {
		return z.string().optional();
	}

	// ZodNullable<T> → T.optional()
	if (schema instanceof z.ZodNullable) {
		return sanitizeChild(
			(schema as z.ZodNullable<z.ZodTypeAny>).unwrap(),
			`${context.path}?`,
		).optional();
	}

	// ZodDiscriminatedUnion — flatten to a single z.object (see helper).
	if (schema instanceof z.ZodDiscriminatedUnion) {
		return sanitizeDiscriminatedUnion(
			schema as z.ZodDiscriminatedUnion<string, Array<z.ZodObject<z.ZodRawShape>>>,
			context,
			sanitizeChild,
		);
	}

	// ZodUnion — strip ZodNull members, make result optional if null was present
	if (schema instanceof z.ZodUnion) {
		return sanitizeUnion(
			schema as z.ZodUnion<[z.ZodTypeAny, ...z.ZodTypeAny[]]>,
			context,
			sanitizeChild,
		);
	}

	// ZodObject — recurse into shape
	if (schema instanceof z.ZodObject) {
		const shape = (schema as z.ZodObject<z.ZodRawShape>).shape;
		const entries = Object.entries(shape);
		if (entries.length > context.maxObjectProperties) {
			throw createLimitError(
				context,
				`MCP schema object exceeds maximum property count of ${context.maxObjectProperties}`,
				'objectProperties',
				context.maxObjectProperties,
				entries.length,
			);
		}
		const newShape: z.ZodRawShape = {};
		for (const [key, value] of entries) {
			newShape[key] = sanitizeChild(value, `${context.path}.${key}`);
		}
		return z.object(newShape);
	}

	// ZodLazy - resolve during sanitization so limits and null-stripping still apply
	if (schema instanceof z.ZodLazy) {
		return sanitizeChild((schema as z.ZodLazy<z.ZodTypeAny>).schema, `${context.path}.lazy`);
	}

	// ZodOptional — recurse into inner
	if (schema instanceof z.ZodOptional) {
		return sanitizeChild(
			(schema as z.ZodOptional<z.ZodTypeAny>).unwrap(),
			`${context.path}?`,
		).optional();
	}

	// ZodArray — recurse into element
	if (schema instanceof z.ZodArray) {
		return z.array(
			sanitizeChild((schema as z.ZodArray<z.ZodTypeAny>).element, `${context.path}[]`),
		);
	}

	// ZodDefault — recurse into inner
	if (schema instanceof z.ZodDefault) {
		const inner = (schema as z.ZodDefault<z.ZodTypeAny>)._def.innerType;
		return sanitizeChild(inner, `${context.path}.default`).default(
			(schema as z.ZodDefault<z.ZodTypeAny>)._def.defaultValue(),
		);
	}

	// ZodRecord — recurse into value type
	if (schema instanceof z.ZodRecord) {
		return z.record(
			sanitizeChild(
				(schema as z.ZodRecord<z.ZodString, z.ZodTypeAny>).valueSchema,
				`${context.path}.*`,
			),
		);
	}

	// ZodEffects - recurse into the source type. Effects are runtime behavior,
	// but the provider only needs a safe JSON-compatible schema.
	if (schema instanceof z.ZodEffects) {
		return sanitizeChild(
			(schema as z.ZodEffects<z.ZodTypeAny>).innerType(),
			`${context.path}.effect`,
		);
	}

	// ZodPipeline - recurse into both schemas so nested unsupported types cannot hide
	if (schema instanceof z.ZodPipeline) {
		const pipeline = schema as z.ZodPipeline<z.ZodTypeAny, z.ZodTypeAny>;
		return z.pipeline(
			sanitizeChild(pipeline._def.in, `${context.path}.pipeline.in`),
			sanitizeChild(pipeline._def.out, `${context.path}.pipeline.out`),
		);
	}

	// ZodReadonly / ZodBranded / ZodCatch - recurse into the inner type. The wrappers
	// do not add useful provider-schema information, so preserving the safe inner
	// schema is preferable to letting nested unsupported types slip through.
	if (schema instanceof z.ZodReadonly) {
		return sanitizeChild(
			(schema as z.ZodReadonly<z.ZodTypeAny>).unwrap(),
			`${context.path}.readonly`,
		);
	}
	if (schema instanceof z.ZodBranded) {
		return sanitizeChild(
			(schema as z.ZodBranded<z.ZodTypeAny, string>).unwrap(),
			`${context.path}.brand`,
		);
	}
	if (schema instanceof z.ZodCatch) {
		return sanitizeChild(
			(schema as z.ZodCatch<z.ZodTypeAny>).removeCatch(),
			`${context.path}.catch`,
		);
	}

	if (isUnsupportedZodType(schema)) {
		throw createUnsupportedTypeError(context, schema);
	}

	// Leaf types (string, number, boolean, enum, literal, etc.) - pass through.
	if (isSupportedLeafSchema(schema)) return schema;

	throw createUnsupportedTypeError(context, schema);
}

// The zod 4 walk below mirrors the zod 3 walk above. A sanitized schema must stay
// on the zod of its source, because zod 3 and zod 4 schemas do not compose.

type SanitizeZod4Child = (child: z4.core.$ZodType, path: string) => z4.ZodType;

function isUnsupportedZod4Type(schema: z4.ZodType): boolean {
	return (
		schema instanceof z4.ZodMap ||
		schema instanceof z4.ZodSet ||
		schema instanceof z4.ZodPromise ||
		schema instanceof z4.ZodFunction ||
		schema instanceof z4.ZodIntersection ||
		schema instanceof z4.ZodTuple ||
		schema instanceof z4.ZodNaN ||
		schema instanceof z4.ZodBigInt ||
		schema instanceof z4.ZodUndefined ||
		schema instanceof z4.ZodNever ||
		schema instanceof z4.ZodVoid ||
		schema instanceof z4.ZodSymbol
	);
}

function isSupportedZod4LeafSchema(schema: z4.ZodType): boolean {
	return (
		schema instanceof z4.ZodString ||
		schema instanceof z4.ZodStringFormat ||
		schema instanceof z4.ZodNumber ||
		schema instanceof z4.ZodBoolean ||
		schema instanceof z4.ZodDate ||
		schema instanceof z4.ZodAny ||
		schema instanceof z4.ZodUnknown ||
		schema instanceof z4.ZodLiteral ||
		schema instanceof z4.ZodEnum
	);
}

function unwrapZod4Optional(schema: z4.core.$ZodType): z4.core.$ZodType {
	return schema instanceof z4.ZodOptional ? unwrapZod4Optional(schema.unwrap()) : schema;
}

function assertNoZod4EnumConflict(
	fieldName: string,
	entries: Array<DiscriminatedFieldEntry<z4.core.$ZodType>>,
): void {
	const enumEntries = entries.flatMap((e) => {
		const raw = unwrapZod4Optional(e.type);
		return raw instanceof z4.ZodEnum ? [{ action: e.action, values: raw.options.map(String) }] : [];
	});
	if (enumEntries.length <= 1) return;

	const valueSets = enumEntries.map((e) => e.values.slice().sort().join(','));
	if (new Set(valueSets).size <= 1) return;

	const conflictDetails = enumEntries
		.map((e) => `  Action "${e.action}": [${e.values.join(', ')}]`)
		.join('\n');
	throw new Error(
		`Enum conflict for field "${fieldName}" in discriminated union:\n` +
			`${conflictDetails}\n` +
			'Harmonize enum values across all actions that share this field.',
	);
}

function buildMergedZod4DiscriminatedField(
	fieldName: string,
	entries: Array<DiscriminatedFieldEntry<z4.core.$ZodType>>,
	allActions: string[],
	context: SanitizeContext,
	sanitizeChild: SanitizeZod4Child,
): z4.ZodType {
	const fieldPath = `${context.path}.${fieldName}`;
	const requiredEverywhere =
		entries.length === allActions.length && entries.every((e) => e.required);
	const baseField = sanitizeChild(entries[0].type, fieldPath);
	const sanitizedField = requiredEverywhere ? baseField : baseField.optional();

	if (context.strict && entries.length > 1) {
		assertNoZod4EnumConflict(fieldName, entries);
	}

	const withDesc = entries.filter((e): e is typeof e & { description: string } => !!e.description);
	const uniqueDescs = new Set(withDesc.map((d) => d.description));

	if (uniqueDescs.size > 1) {
		if (context.strict) {
			const conflictDetails = withDesc
				.map((d) => `  Action "${d.action}": "${d.description}"`)
				.join('\n');
			throw new Error(
				`Description conflict for field "${fieldName}" in discriminated union:\n` +
					`${conflictDetails}\n` +
					'Harmonize to a single description across all actions that share this field.',
			);
		}
		const markRequired = (d: DiscriminatedFieldEntry<z4.core.$ZodType>) =>
			d.required && !requiredEverywhere ? ' (required)' : '';
		const combined = withDesc
			.map((d) => `For "${d.action}"${markRequired(d)}: ${d.description}`)
			.join('. ');
		return sanitizedField.describe(boundDescription(combined, context, fieldPath));
	}

	if (requiredEverywhere) return sanitizedField;

	const baseDesc = withDesc[0]?.description;
	const hint = buildActionHint(entries, allActions, !!baseDesc);
	if (!hint) return sanitizedField;
	const merged = baseDesc ? `${hint}: ${baseDesc}` : hint;
	return sanitizedField.describe(boundDescription(merged, context, fieldPath));
}

function sanitizeZod4DiscriminatedUnion(
	schema: z4.ZodDiscriminatedUnion,
	context: SanitizeContext,
	sanitizeChild: SanitizeZod4Child,
): z4.ZodType {
	const discriminator = schema.def.discriminator;
	const variants: z4.ZodObject[] = [];
	for (const option of schema.options) {
		if (!(option instanceof z4.ZodObject)) {
			throw createUnsupportedTypeError(context, option.constructor.name);
		}
		variants.push(option);
	}
	if (variants.length > context.maxUnionOptions) {
		throw createLimitError(
			context,
			`MCP schema discriminated union exceeds maximum option count of ${context.maxUnionOptions}`,
			'unionOptions',
			context.maxUnionOptions,
			variants.length,
		);
	}

	const actionMeta: Array<{ value: string; description?: string }> = [];
	const fieldMeta = new Map<string, Array<DiscriminatedFieldEntry<z4.core.$ZodType>>>();
	for (const variant of variants) {
		let actionValue = '';
		for (const [key, value] of Object.entries(variant.shape)) {
			if (key === discriminator && value instanceof z4.ZodLiteral) {
				actionValue = String(value.value);
				actionMeta.push({ value: actionValue, description: value.description });
			}
		}
		for (const [key, value] of Object.entries(variant.shape)) {
			if (key === discriminator) continue;
			const entries = fieldMeta.get(key) ?? [];
			entries.push({
				action: actionValue,
				description: zod4Description(value),
				type: value,
				required: isRequiredZod4Field(value),
			});
			fieldMeta.set(key, entries);
		}
	}

	const mergedPropertyCount = fieldMeta.size + (actionMeta.length > 0 ? 1 : 0);
	if (mergedPropertyCount > context.maxObjectProperties) {
		throw createLimitError(
			context,
			`MCP schema object exceeds maximum property count of ${context.maxObjectProperties}`,
			'objectProperties',
			context.maxObjectProperties,
			mergedPropertyCount,
		);
	}

	const mergedShape: Record<string, z4.ZodType> = {};
	if (actionMeta.length > 0) {
		const actionDescParts = actionMeta.map((a) =>
			a.description ? `"${a.value}": ${a.description}` : `"${a.value}"`,
		);
		mergedShape[discriminator] = z4
			.enum(actionMeta.map((a) => a.value))
			.describe(
				boundDescription(actionDescParts.join(' | '), context, `${context.path}.${discriminator}`),
			);
	}
	for (const [fieldName, entries] of fieldMeta) {
		mergedShape[fieldName] = buildMergedZod4DiscriminatedField(
			fieldName,
			entries,
			actionMeta.map((a) => a.value),
			context,
			sanitizeChild,
		);
	}

	const requiredByAction = new Map<string, string[]>();
	for (const [fieldName, entries] of fieldMeta) {
		for (const entry of entries) {
			if (!entry.required) continue;
			const fields = requiredByAction.get(entry.action) ?? [];
			fields.push(fieldName);
			requiredByAction.set(entry.action, fields);
		}
	}
	const flattened = z4.object(mergedShape);
	if (requiredByAction.size === 0) return flattened;

	// See buildRequiredFieldCheck.
	return flattened.superRefine((value, ctx) => {
		const action: unknown = value[discriminator];
		if (typeof action !== 'string') return;
		for (const fieldName of requiredByAction.get(action) ?? []) {
			if (value[fieldName] !== undefined) continue;
			ctx.addIssue({
				code: 'custom',
				path: [fieldName],
				message: `"${fieldName}" is required when ${discriminator} is "${action}"`,
			});
		}
	});
}

function sanitizeZod4Union(
	schema: z4.ZodUnion,
	context: SanitizeContext,
	sanitizeChild: SanitizeZod4Child,
): z4.ZodType {
	const options = schema.options;
	if (options.length > context.maxUnionOptions) {
		throw createLimitError(
			context,
			`MCP schema union exceeds maximum option count of ${context.maxUnionOptions}`,
			'unionOptions',
			context.maxUnionOptions,
			options.length,
		);
	}
	const nonNull = options.filter((o) => !(o instanceof z4.ZodNull));
	const hadNull = nonNull.length < options.length;
	const sanitized = nonNull.map((o, index) => sanitizeChild(o, `${context.path}.union[${index}]`));

	if (sanitized.length === 0) return z4.string().optional();
	if (sanitized.length === 1) return hadNull ? sanitized[0].optional() : sanitized[0];
	const union = z4.union(sanitized);
	return hadNull ? union.optional() : union;
}

function sanitizeZod4TypeInner(schema: z4.ZodType, context: SanitizeContext): z4.ZodType {
	const sanitized = sanitizeZod4TypeNode(schema, context);
	const description = sanitizedDescriptionFor(schema.description, sanitized, context);
	return description === undefined ? sanitized : sanitized.describe(description);
}

/** Description of a zod 4 schema that may come from a classic or a core API. */
function zod4Description(schema: z4.core.$ZodType): string | undefined {
	return z4.globalRegistry.get(schema)?.description;
}

function isRequiredZod4Field(type: z4.core.$ZodType): boolean {
	try {
		return !z4.safeParse(type, undefined).success && !z4.safeParse(type, null).success;
	} catch {
		// A preprocess step can throw on undefined. Do not enforce what we cannot check.
		return false;
	}
}

function sanitizeZod4TypeNode(schema: z4.ZodType, context: SanitizeContext): z4.ZodType {
	assertNodeWithinLimits(context);

	const sanitizeChild = (child: z4.core.$ZodType, path: string): z4.ZodType => {
		const childContext = { ...context, path, depth: context.depth + 1 };
		if (!(child instanceof z4.ZodType)) {
			throw createUnsupportedTypeError(childContext, child.constructor.name);
		}
		return sanitizeZod4TypeInner(child, childContext);
	};

	if (schema instanceof z4.ZodNull) return z4.string().optional();

	if (schema instanceof z4.ZodNullable) {
		return sanitizeChild(schema.unwrap(), `${context.path}?`).optional();
	}

	// Check before ZodUnion: a zod 4 discriminated union is also a ZodUnion.
	if (schema instanceof z4.ZodDiscriminatedUnion) {
		return sanitizeZod4DiscriminatedUnion(schema, context, sanitizeChild);
	}

	if (schema instanceof z4.ZodUnion) return sanitizeZod4Union(schema, context, sanitizeChild);

	if (schema instanceof z4.ZodObject) {
		const entries = Object.entries(schema.shape);
		if (entries.length > context.maxObjectProperties) {
			throw createLimitError(
				context,
				`MCP schema object exceeds maximum property count of ${context.maxObjectProperties}`,
				'objectProperties',
				context.maxObjectProperties,
				entries.length,
			);
		}
		const newShape: Record<string, z4.ZodType> = {};
		for (const [key, value] of entries) {
			newShape[key] = sanitizeChild(value, `${context.path}.${key}`);
		}
		return z4.object(newShape);
	}

	if (schema instanceof z4.ZodLazy) return sanitizeChild(schema.unwrap(), `${context.path}.lazy`);

	if (schema instanceof z4.ZodOptional) {
		return sanitizeChild(schema.unwrap(), `${context.path}?`).optional();
	}

	if (schema instanceof z4.ZodArray)
		return z4.array(sanitizeChild(schema.element, `${context.path}[]`));

	if (schema instanceof z4.ZodDefault) {
		return sanitizeChild(schema.unwrap(), `${context.path}.default`).default(
			schema.def.defaultValue,
		);
	}

	// zod 4's prefault is what zod 3 called default.
	if (schema instanceof z4.ZodPrefault) {
		return sanitizeChild(schema.unwrap(), `${context.path}.default`).prefault(
			schema.def.defaultValue,
		);
	}

	if (schema instanceof z4.ZodNonOptional) {
		return sanitizeChild(schema.unwrap(), `${context.path}.nonoptional`).nonoptional();
	}

	if (schema instanceof z4.ZodRecord) {
		return z4.record(z4.string(), sanitizeChild(schema.valueType, `${context.path}.*`));
	}

	// Transforms and preprocess steps are pipes with a ZodTransform on one side, which
	// zod 3 modelled as ZodEffects. Keep only the data side, as the zod 3 walk does.
	if (schema instanceof z4.ZodPipe) {
		if (schema.out instanceof z4.ZodTransform) {
			return sanitizeChild(schema.in, `${context.path}.effect`);
		}
		if (schema.in instanceof z4.ZodTransform) {
			return sanitizeChild(schema.out, `${context.path}.effect`);
		}
		return z4.pipe(
			sanitizeChild(schema.in, `${context.path}.pipeline.in`),
			sanitizeChild(schema.out, `${context.path}.pipeline.out`),
		);
	}

	if (schema instanceof z4.ZodReadonly) {
		return sanitizeChild(schema.unwrap(), `${context.path}.readonly`);
	}
	if (schema instanceof z4.ZodCatch) {
		return sanitizeChild(schema.unwrap(), `${context.path}.catch`);
	}

	// zod 3's z.custom() was a refined ZodAny, which the zod 3 walk turns into ZodAny.
	if (schema instanceof z4.ZodCustom) return z4.any();

	if (isUnsupportedZod4Type(schema)) throw createUnsupportedTypeError(context, schema);

	if (isSupportedZod4LeafSchema(schema)) return schema;

	throw createUnsupportedTypeError(context, schema);
}

/**
 * Ensure a tool's top-level inputSchema produces `type: "object"` in JSON Schema.
 * Anthropic requires all tool input_schema to have `type: "object"` at the root.
 * If the sanitized schema isn't an object type, fall back to z.record(z.unknown())
 * which accepts any object — same fallback used when schema conversion fails.
 */
export function ensureTopLevelObject(schema: z.ZodTypeAny): z.ZodTypeAny;
export function ensureTopLevelObject(schema: z4.ZodType): z4.ZodType;
export function ensureTopLevelObject(schema: AnyZodSchema): AnyZodSchema;
export function ensureTopLevelObject(schema: AnyZodSchema): AnyZodSchema {
	if (schema instanceof z4.ZodType) {
		// A zod 4 refinement adds no wrapper, so the flattened object is the schema itself.
		if (schema instanceof z4.ZodObject || schema instanceof z4.ZodRecord) return schema;
		return z4.record(z4.string(), z4.unknown());
	}
	const objectSchema = unwrapRequiredFieldCheck(schema);
	if (objectSchema instanceof z.ZodObject || objectSchema instanceof z.ZodRecord) {
		return schema;
	}
	// Fallback: accept any object rather than sending a non-object schema that
	// Anthropic would reject with "input_schema.type: Field required"
	return z.record(z.unknown());
}

/**
 * Sanitize a single Zod input schema for Anthropic compatibility.
 * Must be called before registering a tool with the agent runtime, because
 * tool builders/adapters can capture the schema during construction.
 *
 * Uses strict mode: throws on description conflicts in discriminated unions
 * to prevent silently degraded schemas. Harmonize field descriptions at the
 * source instead of relying on runtime merging.
 *
 * Preserves the original TypeScript type via the generic parameter so that
 * `z.infer<typeof sanitizedSchema>` still produces the discriminated union type.
 */
export function sanitizeInputSchema<T extends AnyZodSchema>(schema: T): T {
	return ensureTopLevelObject(sanitizeZodType(schema, true)) as T;
}

/**
 * Sanitize all MCP tool schemas for Anthropic compatibility.
 * Keeps the registry instance and replaces updated tool entries.
 *
 * Uses non-strict mode (no build-time errors on conflicts) because external
 * MCP tools are third-party and we can't enforce description harmonization.
 * In practice, external MCP tools come from JSON Schema → Zod conversion
 * and rarely produce ZodDiscriminatedUnion, so the flattening path is
 * unlikely to be hit. If it is, conflicting descriptions are merged with
 * action context (e.g. 'For "create": ... For "delete": ...') rather than
 * throwing.
 *
 * Also bounds and strips every description the server supplies — the tool's
 * own and the ones on its schema fields.
 */
export function sanitizeMcpToolSchemas(
	tools: InstanceAiToolRegistry,
	options: {
		maxDepth?: number;
		maxNodes?: number;
		maxObjectProperties?: number;
		maxUnionOptions?: number;
		maxSerializedLength?: number;
		onError?: (error: McpSchemaSanitizationError) => void;
		onDescriptionTruncated?: ReportTruncation;
	} = {},
): InstanceAiToolRegistry {
	const reportTruncation = options.onDescriptionTruncated;
	for (const [name, tool] of tools) {
		let inputSchema: BuiltTool['inputSchema'] = tool.inputSchema;
		let outputSchema: BuiltTool['outputSchema'] = tool.outputSchema;
		const budget = { nodes: 0 };
		try {
			if (inputSchema) {
				if (inputSchema instanceof z4.ZodType || inputSchema instanceof z.ZodType) {
					inputSchema = ensureTopLevelObject(
						sanitizeZodType(inputSchema, false, {
							reportTruncation,
							maxDepth: options.maxDepth,
							maxNodes: options.maxNodes,
							maxObjectProperties: options.maxObjectProperties,
							maxUnionOptions: options.maxUnionOptions,
							toolName: name,
							path: '$.inputSchema',
							budget,
						}),
					);
				} else {
					assertMcpJsonSchemaWithinLimits(inputSchema, {
						maxDepth: options.maxDepth,
						maxNodes: options.maxNodes,
						maxObjectProperties: options.maxObjectProperties,
						maxUnionOptions: options.maxUnionOptions,
						maxSerializedLength: options.maxSerializedLength,
						toolName: name,
					});
					inputSchema = sanitizeMcpJsonSchemaDescriptions(inputSchema, {
						toolName: name,
						path: '$.inputSchema',
						report: reportTruncation,
					});
				}
			}
			if (outputSchema) {
				if (outputSchema instanceof z4.ZodType || outputSchema instanceof z.ZodType) {
					outputSchema = sanitizeZodType(outputSchema, false, {
						reportTruncation,
						maxDepth: options.maxDepth,
						maxNodes: options.maxNodes,
						maxObjectProperties: options.maxObjectProperties,
						maxUnionOptions: options.maxUnionOptions,
						toolName: name,
						path: '$.outputSchema',
						budget,
					});
				} else {
					assertMcpJsonSchemaWithinLimits(outputSchema, {
						maxDepth: options.maxDepth,
						maxNodes: options.maxNodes,
						maxObjectProperties: options.maxObjectProperties,
						maxUnionOptions: options.maxUnionOptions,
						maxSerializedLength: options.maxSerializedLength,
						toolName: name,
						path: '$.outputSchema',
					});
					outputSchema = sanitizeMcpJsonSchemaDescriptions(outputSchema, {
						toolName: name,
						path: '$.outputSchema',
						report: reportTruncation,
					});
				}
			}
		} catch (error) {
			if (error instanceof McpSchemaSanitizationError) {
				tools.delete(name);
				options.onError?.(error);
				continue;
			}
			throw error;
		}

		tools.set(name, {
			...tool,
			description: sanitizeMcpDescription(tool.description, MCP_TOOL_DESCRIPTION_MAX_LENGTH, {
				toolName: name,
				path: '$.description',
				report: reportTruncation,
			}),
			...(inputSchema ? { inputSchema } : {}),
			...(outputSchema ? { outputSchema } : {}),
		});
	}

	return tools;
}
