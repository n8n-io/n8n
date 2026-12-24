import { z } from 'zod';

import { AgentJsonConfigBaseSchema } from './agent-json-config.schema';
import { agentSkillSchema } from './agent-skill.schema';

const TYPED_ARRAY_CONFIG_KEYS = ['integrations', 'tools', 'skills', 'tasks'] as const;

type DiscriminatedUnionSchema = z.ZodDiscriminatedUnion<readonly z.ZodType[]>;

function isZodOptionalSchema(schema: z.core.$ZodType): schema is z.ZodOptional<z.ZodType> {
	return schema instanceof z.ZodOptional;
}

function isZodNullableSchema(schema: z.core.$ZodType): schema is z.ZodNullable<z.ZodType> {
	return schema instanceof z.ZodNullable;
}

function isZodDefaultSchema(
	schema: z.core.$ZodType,
): schema is z.ZodDefault<z.ZodType> | z.ZodPrefault<z.ZodType> {
	return schema instanceof z.ZodDefault || schema instanceof z.ZodPrefault;
}

/** `.transform()` and `.preprocess()` wrap a schema in a pipe. `.refine()` adds no wrapper. */
function isZodPipeSchema(schema: z.core.$ZodType): schema is z.ZodPipe<z.ZodType, z.ZodType> {
	return schema instanceof z.ZodPipe;
}

function isZodArraySchema(schema: z.core.$ZodType): schema is z.ZodArray<z.ZodType> {
	return schema instanceof z.ZodArray;
}

function isZodRecordSchema(schema: z.core.$ZodType): schema is z.ZodRecord<z.ZodString, z.ZodType> {
	return schema instanceof z.ZodRecord;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isZodObjectSchema(schema: z.core.$ZodType): schema is z.ZodObject<z.ZodRawShape> {
	return schema instanceof z.ZodObject;
}

function isDiscriminatedUnionSchema(schema: z.core.$ZodType): schema is DiscriminatedUnionSchema {
	return schema instanceof z.ZodDiscriminatedUnion;
}

function isZodUnionSchema(schema: z.core.$ZodType): schema is z.ZodUnion<readonly z.ZodType[]> {
	return schema instanceof z.ZodUnion;
}

function filterUnsupportedTypedEntries(
	entries: unknown,
	supportedTypes: readonly string[],
): unknown {
	if (!Array.isArray(entries)) return entries;

	return entries.filter((entry) => {
		if (!isRecord(entry)) {
			return true;
		}

		const type = getObjectProperty(entry, 'type');
		if (typeof type !== 'string') {
			return true;
		}

		return supportedTypes.includes(type);
	});
}

function getObjectProperty(value: Record<string, unknown>, property: string): unknown {
	return value[property];
}

function getObjectDiscriminatorLiteralValue(
	schema: z.core.$ZodType,
	discriminator: string,
): string | undefined {
	if (!isZodObjectSchema(schema)) return undefined;
	const discriminatorSchema = schema.shape[discriminator];
	if (discriminatorSchema instanceof z.ZodLiteral && discriminatorSchema.values.size === 1) {
		const [value] = discriminatorSchema.values;
		if (typeof value === 'string') return value;
	}

	return undefined;
}

function getDiscriminatorLiteralValues(schema: z.core.$ZodType, discriminator: string): string[] {
	if (isZodObjectSchema(schema)) {
		const value = getObjectDiscriminatorLiteralValue(schema, discriminator);
		return value === undefined ? [] : [value];
	}

	if (isDiscriminatedUnionSchema(schema)) {
		return schema.options
			.map((option) => getObjectDiscriminatorLiteralValue(option, schema.def.discriminator))
			.filter((value): value is string => value !== undefined);
	}

	return [];
}

function getDiscriminatedUnionOption(
	schema: DiscriminatedUnionSchema,
	value: unknown,
): z.core.$ZodType | undefined {
	if (!isRecord(value)) return undefined;

	const discriminatorValue = getObjectProperty(value, schema.def.discriminator);
	if (typeof discriminatorValue !== 'string') return undefined;

	return schema.options.find(
		(option) =>
			getObjectDiscriminatorLiteralValue(option, schema.def.discriminator) === discriminatorValue,
	);
}

function getWrappedSchema(schema: z.core.$ZodType): z.core.$ZodType | undefined {
	if (isZodOptionalSchema(schema)) {
		return schema.unwrap();
	}

	if (isZodNullableSchema(schema)) {
		return schema.unwrap();
	}

	if (isZodDefaultSchema(schema)) {
		return schema.unwrap();
	}

	if (isZodPipeSchema(schema)) {
		return schema.in instanceof z.ZodTransform ? schema.out : schema.in;
	}

	return undefined;
}

function getArrayElementSchema(schema: z.core.$ZodType): z.core.$ZodType | undefined {
	const wrappedSchema = getWrappedSchema(schema);
	if (wrappedSchema !== undefined) {
		return getArrayElementSchema(wrappedSchema);
	}

	return isZodArraySchema(schema) ? schema.element : undefined;
}

function stripUnknownSchemaFields(value: unknown, schema: z.core.$ZodType): unknown {
	const wrappedSchema = getWrappedSchema(schema);
	if (wrappedSchema !== undefined) {
		return stripUnknownSchemaFields(value, wrappedSchema);
	}

	if (isZodArraySchema(schema)) {
		if (!Array.isArray(value)) return value;

		return value.map((entry) => stripUnknownSchemaFields(entry, schema.element));
	}

	if (isZodRecordSchema(schema)) {
		if (!isRecord(value)) return value;

		return Object.fromEntries(
			Object.entries(value).map(([key, entryValue]) => [
				key,
				stripUnknownSchemaFields(entryValue, schema.valueType),
			]),
		);
	}

	if (isZodObjectSchema(schema)) {
		if (!isRecord(value)) return value;

		const sanitized: Record<string, unknown> = {};
		for (const [key, entryValue] of Object.entries(value)) {
			if (!Object.hasOwn(schema.shape, key)) continue;
			sanitized[key] = stripUnknownSchemaFields(entryValue, schema.shape[key]);
		}
		return sanitized;
	}

	if (isDiscriminatedUnionSchema(schema)) {
		const option = getDiscriminatedUnionOption(schema, value);
		return option === undefined ? value : stripUnknownSchemaFields(value, option);
	}

	if (isZodUnionSchema(schema)) {
		// Strip against the first matching variant; a value matching none is
		// kept as-is so strict validation surfaces the error.
		const option = schema.options.find((candidate) => candidate.safeParse(value).success);
		return option === undefined ? value : stripUnknownSchemaFields(value, option);
	}

	return value;
}

/**
 * Strip legacy or unsupported typed entries from agent JSON config before strict
 * Zod validation. Unknown top-level keys are dropped from `AgentJsonConfigBaseSchema`.
 * This intentionally cleans unknown fields gracefully, so older persisted configs
 * and generated drafts can move forward as the schema evolves.
 *
 * Entries with a supported `type` but invalid required fields are kept so validation
 * can surface the error instead of silently discarding user mistakes.
 */
export function sanitizeAgentJsonConfig(raw: unknown): unknown {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
		return raw;
	}

	const sanitized = stripUnknownSchemaFields(raw, AgentJsonConfigBaseSchema);
	if (!isRecord(sanitized)) return sanitized;

	for (const key of TYPED_ARRAY_CONFIG_KEYS) {
		if (key in sanitized) {
			const schema = getArrayElementSchema(AgentJsonConfigBaseSchema.shape[key]);
			if (schema === undefined) continue;

			sanitized[key] = filterUnsupportedTypedEntries(
				sanitized[key],
				getDiscriminatorLiteralValues(schema, 'type'),
			);
		}
	}

	healApprovalGuardrailReferences(sanitized);
	healBudgetAlertReference(sanitized);

	return sanitized;
}

/** Id to method for the human-review configurations on a sanitized document. */
function hitlMethodById(sanitized: Record<string, unknown>): Map<string, unknown> {
	const methods = new Map<string, unknown>();
	const configurations = sanitized.hitlConfigurations;
	if (!Array.isArray(configurations)) return methods;
	for (const entry of configurations) {
		if (!isRecord(entry) || typeof entry.id !== 'string') continue;
		methods.set(entry.id, entry.method);
	}
	return methods;
}

/**
 * Heal approval guardrails whose human-review configuration is gone: deleting a
 * configuration must not wedge every later save. A guardrail whose
 * `approval` response can no longer route falls back to the blocking response
 * and drops the unusable reference, so it keeps firing without a dead link.
 * The runtime already treats an unroutable approval as a warn-and-skip, so
 * `block` is the honest fallback: the guardrail still stops the call.
 */
function healApprovalGuardrailReferences(sanitized: Record<string, unknown>): void {
	const config = sanitized.config;
	if (!isRecord(config)) return;
	const guardrails = config.guardrails;
	if (!isRecord(guardrails) || !Array.isArray(guardrails.tools)) return;

	const configurations = hitlMethodById(sanitized);

	let healed = false;
	const healedTools = guardrails.tools.map((tool) => {
		if (!isRecord(tool)) return tool;
		const approvalId = tool.approvalConfigurationId;
		// An `approval` response with no configuration, any response with a
		// configuration that no longer exists, and a configuration that cannot
		// receive guardrail flags, are the reject paths; all heal to the
		// blocking response.
		const approvalWithoutTarget = tool.response === 'approval' && typeof approvalId !== 'string';
		const danglingTarget = typeof approvalId === 'string' && !configurations.has(approvalId);
		const channelTarget =
			typeof approvalId === 'string' && configurations.get(approvalId) === 'channel';
		if (!approvalWithoutTarget && !danglingTarget && !channelTarget) return tool;
		healed = true;
		const { approvalConfigurationId, ...rest } = tool;
		return { ...rest, response: 'block' };
	});
	if (healed) guardrails.tools = healedTools;
}

/**
 * Heal the monthly budget alert's review reference when its human-review
 * configuration is gone or is a channel destination: deleting a configuration
 * must not wedge every later save, and a channel destination cannot receive a
 * notify-only alert. Drops the unusable reference so the alert keeps firing
 * the Cloud email — no `block` fallback, the alert only informs.
 */
function healBudgetAlertReference(sanitized: Record<string, unknown>): void {
	const config = sanitized.config;
	if (!isRecord(config)) return;
	const guardrails = config.guardrails;
	if (!isRecord(guardrails)) return;
	const budget = guardrails.budget;
	if (!isRecord(budget) || typeof budget.alertConfigurationId !== 'string') return;

	const configurations = hitlMethodById(sanitized);

	const id = budget.alertConfigurationId;
	if (configurations.has(id) && configurations.get(id) !== 'channel') return;
	const { alertConfigurationId, ...rest } = budget;
	guardrails.budget = rest;
}

/**
 * Strip unknown fields from embedded skill bodies before strict Zod
 * validation, so persisted bodies degrade gracefully as `agentSkillSchema`
 * evolves — the skills counterpart of `sanitizeAgentJsonConfig`. Record keys
 * are preserved verbatim (the record's key schema validates them), and
 * non-record values pass through for validation to reject.
 */
export function sanitizeAgentSkillBodies(raw: unknown): unknown {
	if (!isRecord(raw)) return raw;

	return Object.fromEntries(
		Object.entries(raw).map(([skillId, body]) => [
			skillId,
			stripUnknownSchemaFields(body, agentSkillSchema),
		]),
	);
}
