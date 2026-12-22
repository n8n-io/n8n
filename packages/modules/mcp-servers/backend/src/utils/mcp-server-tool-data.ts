import {
	isValidFixedInputValue,
	mcpServerToolStoredInputSettingsSchema,
	type McpServerToolAiInputSettings,
	type McpServerToolField,
	type McpServerToolFieldType,
	type McpServerToolInputField,
	type McpServerToolInputSettings,
} from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

import type { WorkflowToolInputSchema } from './workflow-tool-input-schema';

/** The settings of the trigger inputs of a workflow tool, by input name. */
export type InputSettings = Map<string, McpServerToolInputSettings>;

/** The shape that n8n writes to `toolData` of a workflow tool. */
export type WorkflowToolData = { inputs: Record<string, McpServerToolInputSettings> };

/** An input without stored settings defaults to optional AI mode with no description. */
export const NO_INPUT_SETTINGS: McpServerToolAiInputSettings = {
	mode: 'ai',
	description: '',
	required: false,
};

/**
 * Reads the input settings from `toolData` of a workflow tool. Older rows without `mode` read as
 * `'ai'`. An entry that does not have a valid shape reads as no settings, so broken data never
 * stops a tool.
 */
export function readInputSettings(toolData: unknown): InputSettings {
	const settings: InputSettings = new Map();
	if (!isRecord(toolData) || !isRecord(toolData.inputs)) return settings;
	for (const [name, value] of Object.entries(toolData.inputs)) {
		if (!isRecord(value)) continue;
		try {
			const parsed = mcpServerToolStoredInputSettingsSchema.safeParse(
				Object.fromEntries(Object.entries(value)),
			);
			if (parsed.success) settings.set(name, parsed.data);
		} catch {
			// `safeParse` can still throw, for example on a stack overflow. One entry must not stop the tool.
		}
	}
	return settings;
}

/** The new `toolData` with these input settings. */
export function writeInputSettings(settings: InputSettings): WorkflowToolData {
	return { inputs: Object.fromEntries(settings) };
}

function toFieldType(type: unknown): McpServerToolFieldType | null {
	switch (type) {
		case 'string':
		case 'number':
		case 'boolean':
		case 'array':
		case 'object':
			return type;
		case 'integer':
			return 'number';
		default:
			return null;
	}
}

/** The field type declared for one JSON Schema property, or `'any'` when unconstrained. */
export function declaredInputType(property: unknown): McpServerToolFieldType {
	if (!isRecord(property)) return 'any';
	const { type, anyOf } = property;
	if (typeof type === 'string') return toFieldType(type) ?? 'any';
	if (Array.isArray(type)) {
		const nonNull = type.filter((item) => item !== 'null');
		return nonNull.length === 1 ? (toFieldType(nonNull[0]) ?? 'any') : 'any';
	}
	if (Array.isArray(anyOf)) {
		const nonNull = anyOf.filter((option) => !(isRecord(option) && option.type === 'null'));
		if (nonNull.length === 1 && isRecord(nonNull[0])) {
			return declaredInputType(nonNull[0]);
		}
	}
	return 'any';
}

/** The declared trigger inputs whose fixed value no longer matches the current input type. */
export function invalidFixedInputs(
	schema: WorkflowToolInputSchema,
	settings: InputSettings,
): string[] {
	if (!schema.properties) return [];
	const invalid: string[] = [];
	for (const [name, property] of Object.entries(schema.properties)) {
		const setting = settings.get(name);
		if (setting?.mode !== 'fixed') continue;
		if (!isValidFixedInputValue(setting.value, declaredInputType(property))) {
			invalid.push(name);
		}
	}
	return invalid;
}

export function choicesMatchType(
	choices: NonNullable<McpServerToolAiInputSettings['enum']>,
	type: McpServerToolFieldType,
): boolean {
	return choices.every((value) => isValidFixedInputValue(value, type));
}

/** A published workflow can change its input types after the builder saves the tool. */
export function invalidChoiceInput(
	schema: WorkflowToolInputSchema,
	settings: InputSettings,
): string | undefined {
	for (const [name, property] of Object.entries(schema.properties ?? {})) {
		const setting = settings.get(name);
		if (
			setting?.mode === 'ai' &&
			setting.enum &&
			!choicesMatchType(setting.enum, declaredInputType(property))
		) {
			return name;
		}
	}
	return undefined;
}

/** The trigger inputs with their settings. Settings of inputs that the trigger lost are left out. */
export function withInputSettings(
	fields: McpServerToolField[],
	settings: InputSettings,
): McpServerToolInputField[] {
	return fields.map((field) => ({ ...field, ...(settings.get(field.name) ?? NO_INPUT_SETTINGS) }));
}

/** A required input has no `null` type, because a call must send a value. */
function withoutNullType(property: Record<string, unknown>): Record<string, unknown> {
	const { type, anyOf } = property;
	if (Array.isArray(type)) {
		const types = type.filter((item) => item !== 'null');
		if (types.length === 0 || types.length === type.length) return property;
		return { ...property, type: types.length === 1 ? types[0] : types };
	}
	if (Array.isArray(anyOf)) {
		const options = anyOf.filter((option) => !(isRecord(option) && option.type === 'null'));
		if (options.length === 0 || options.length === anyOf.length) return property;
		return { ...property, anyOf: options };
	}
	return property;
}

/**
 * Applies the input settings to the input schema that AI clients get: fixed inputs leave the
 * schema, and AI inputs get their description and required flag. Settings of inputs that the
 * schema does not have are ignored.
 */
export function applyInputSettings(
	schema: WorkflowToolInputSchema,
	settings: InputSettings,
): WorkflowToolInputSchema {
	if (!schema.properties || settings.size === 0) return schema;
	const required = new Set(schema.required ?? []);
	const entries: Array<[string, unknown]> = [];
	for (const [name, property] of Object.entries(schema.properties)) {
		const setting = settings.get(name);
		if (!setting) {
			entries.push([name, property]);
			continue;
		}
		if (setting.mode === 'fixed') {
			required.delete(name);
			continue;
		}
		let next = isRecord(property) ? property : {};
		if (setting.description) next = { ...next, description: setting.description };
		if (setting.enum && choicesMatchType(setting.enum, declaredInputType(property))) {
			next = { ...next, enum: setting.enum };
		}
		if (setting.required) {
			required.add(name);
			next = withoutNullType(next);
			if (declaredInputType(next) === 'string') {
				next = {
					...next,
					minLength: Math.max(1, typeof next.minLength === 'number' ? next.minLength : 0),
				};
			}
		}
		entries.push([name, next]);
	}
	const { required: _previousRequired, ...rest } = schema;
	return {
		...rest,
		properties: Object.fromEntries(entries),
		...(required.size > 0 && { required: [...required] }),
	};
}

/** The required AI inputs that a call omitted or set to null or an empty string. */
export function missingRequiredInputs(
	input: unknown,
	settings: InputSettings,
	inputNames: string[],
): string[] {
	const values = isRecord(input) ? input : {};
	return inputNames.filter((name) => {
		const setting = settings.get(name);
		return (
			setting?.mode === 'ai' &&
			setting.required &&
			(!Object.prototype.hasOwnProperty.call(values, name) ||
				values[name] === null ||
				values[name] === undefined ||
				values[name] === '')
		);
	});
}

/** An optional input can be absent. If present, it must match a choice exactly. */
export function invalidInputChoice(
	input: unknown,
	settings: InputSettings,
	inputNames: string[],
): string | undefined {
	if (!isRecord(input)) return undefined;
	for (const name of inputNames) {
		const setting = settings.get(name);
		if (setting?.mode !== 'ai' || !setting.enum || !Object.hasOwn(input, name)) continue;
		if (setting.enum.some((value) => value === input[name])) continue;
		const choices = setting.enum.map((value) => JSON.stringify(value)).join(', ');
		return `Invalid value for input "${name}". Use one of these values: ${choices}.`;
	}
	return undefined;
}

/**
 * Merges the fixed values of declared trigger inputs over the arguments of a tool call. Fixed
 * values always override any value that the AI client sent for the same input name.
 */
export function applyFixedInputs(
	input: unknown,
	settings: InputSettings,
	inputNames: string[],
): unknown {
	const fixed: Array<[string, unknown]> = [];
	for (const name of inputNames) {
		const setting = settings.get(name);
		if (setting?.mode === 'fixed') fixed.push([name, setting.value]);
	}
	if (fixed.length === 0 || !isRecord(input)) return input;
	const merged: Record<string, unknown> = { ...input };
	for (const [name, value] of fixed) {
		Object.defineProperty(merged, name, {
			value,
			enumerable: true,
			writable: true,
			configurable: true,
		});
	}
	return merged;
}
