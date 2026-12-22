import {
	isValidFixedInputValue,
	type McpServerToolAiInputSettings,
	type McpServerToolFieldType,
	type McpServerToolFixedInputValue,
	type McpServerToolInputField,
	type McpServerToolInputSettings,
} from '@n8n/api-types';

export const DEFAULT_AI_INPUT_SETTINGS: McpServerToolAiInputSettings = {
	mode: 'ai',
	description: '',
	required: true,
};

export type ParsedFixedInputValue =
	| { ok: true; value: McpServerToolFixedInputValue }
	| { ok: false };

/** Initial fixed value when a builder switches an input from AI to Fixed. */
export function defaultFixedInputValue(type: McpServerToolFieldType): McpServerToolFixedInputValue {
	if (type === 'string') return '';
	if (type === 'boolean') return false;
	return null;
}

/** Formats a stored fixed value for an editable text or JSON input. */
export function formatFixedInputValue(
	value: McpServerToolFixedInputValue,
	type: McpServerToolFieldType,
): string {
	if (value === null) return '';
	if (type === 'string' && typeof value === 'string') return value;
	if (type === 'any') return JSON.stringify(value);
	if (typeof value === 'string') return value;
	if (typeof value === 'number' || typeof value === 'boolean') return String(value);
	return JSON.stringify(value);
}

/** Formats a stored fixed value for a read-only viewer. Returns `null` when the value is empty. */
export function formatReadonlyFixedValue(
	value: McpServerToolFixedInputValue,
	type: McpServerToolFieldType,
): string | null {
	if (value === null) return 'null';
	if (type === 'string' && typeof value === 'string') return value === '' ? null : value;
	if (typeof value === 'string') return JSON.stringify(value);
	if (typeof value === 'number' || typeof value === 'boolean') return String(value);
	return JSON.stringify(value);
}

/** Parses text entered by a builder into a fixed value matching the trigger input type. */
export function parseFixedInputValue(
	raw: string,
	type: McpServerToolFieldType,
): ParsedFixedInputValue {
	if (type === 'string') return { ok: true, value: raw };

	const trimmed = raw.trim();
	// An empty field would send `null` on every call, and no client can correct it.
	if (trimmed === '') return type === 'boolean' ? { ok: true, value: null } : { ok: false };

	switch (type) {
		case 'number': {
			const parsed = Number(trimmed);
			return Number.isFinite(parsed) ? { ok: true, value: parsed } : { ok: false };
		}
		case 'boolean': {
			const lower = trimmed.toLowerCase();
			if (lower === 'true') return { ok: true, value: true };
			if (lower === 'false') return { ok: true, value: false };
			return { ok: false };
		}
		case 'array':
		case 'object':
		case 'any': {
			let parsed: unknown;
			try {
				parsed = JSON.parse(trimmed);
			} catch {
				return { ok: false };
			}
			// Only an `any` input takes a typed `null`.
			if (parsed === null && type !== 'any') return { ok: false };
			return isValidFixedInputValue(parsed, type) ? { ok: true, value: parsed } : { ok: false };
		}
	}
}

/** Keep invalid tags visible so the builder can correct them before saving. */
export function parseInputChoices(
	tags: string[],
	type: McpServerToolFieldType,
): McpServerToolAiInputSettings['enum'] {
	if (!tags.length) return undefined;
	return tags.map((tag) => {
		if (type === 'string') return tag;
		const parsed = parseFixedInputValue(tag, type);
		if (
			parsed.ok &&
			(typeof parsed.value === 'number' ||
				typeof parsed.value === 'boolean' ||
				typeof parsed.value === 'string')
		) {
			return parsed.value;
		}
		return tag;
	});
}

export function toInputSettings(field: McpServerToolInputField): McpServerToolInputSettings {
	if (field.mode === 'fixed') {
		return { mode: 'fixed', value: field.value };
	}
	return { mode: 'ai', description: field.description, required: field.required, enum: field.enum };
}

export function areJsonValuesEqual(
	a: McpServerToolFixedInputValue,
	b: McpServerToolFixedInputValue,
): boolean {
	if (a === b) return true;
	if (typeof a !== typeof b || a === null || b === null) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		return (
			Array.isArray(a) &&
			Array.isArray(b) &&
			a.length === b.length &&
			a.every((item, index) => areJsonValuesEqual(item, b[index]))
		);
	}
	if (typeof a === 'object' && typeof b === 'object') {
		const aKeys = Object.keys(a);
		const bKeys = Object.keys(b);
		return (
			aKeys.length === bKeys.length &&
			aKeys.every(
				(key) => Object.prototype.hasOwnProperty.call(b, key) && areJsonValuesEqual(a[key], b[key]),
			)
		);
	}
	return false;
}

export function areInputSettingsEqual(
	a: McpServerToolInputSettings,
	b: McpServerToolInputSettings,
): boolean {
	if (a.mode !== b.mode) return false;
	if (a.mode === 'ai' && b.mode === 'ai') {
		return (
			a.description === b.description &&
			a.required === b.required &&
			areJsonValuesEqual(a.enum ?? [], b.enum ?? [])
		);
	}
	if (a.mode === 'fixed' && b.mode === 'fixed') {
		return areJsonValuesEqual(a.value, b.value);
	}
	return false;
}
