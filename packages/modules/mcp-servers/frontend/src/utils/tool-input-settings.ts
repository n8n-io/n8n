import type {
	McpServerToolAiInputSettings,
	McpServerToolFieldType,
	McpServerToolFixedInputValue,
	McpServerToolInputField,
	McpServerToolInputSettings,
} from '@n8n/api-types';

export const DEFAULT_AI_INPUT_SETTINGS: McpServerToolAiInputSettings = {
	mode: 'ai',
	description: '',
	required: false,
};

export type ParsedFixedInputValue =
	| { ok: true; value: McpServerToolFixedInputValue }
	| { ok: false };

function isJsonValue(value: unknown): value is McpServerToolFixedInputValue {
	if (value === null || typeof value === 'string' || typeof value === 'boolean') {
		return true;
	}
	if (typeof value === 'number') {
		return Number.isFinite(value);
	}
	if (Array.isArray(value)) {
		return value.every(isJsonValue);
	}
	if (typeof value === 'object') {
		return Object.values(value).every(isJsonValue);
	}
	return false;
}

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
	if (trimmed === '') return { ok: true, value: null };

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
		case 'array': {
			try {
				const parsed: unknown = JSON.parse(trimmed);
				if (Array.isArray(parsed) && isJsonValue(parsed)) return { ok: true, value: parsed };
			} catch {
				return { ok: false };
			}
			return { ok: false };
		}
		case 'object': {
			try {
				const parsed: unknown = JSON.parse(trimmed);
				if (
					typeof parsed === 'object' &&
					parsed !== null &&
					!Array.isArray(parsed) &&
					isJsonValue(parsed)
				) {
					return { ok: true, value: parsed };
				}
			} catch {
				return { ok: false };
			}
			return { ok: false };
		}
		case 'any': {
			try {
				const parsed: unknown = JSON.parse(trimmed);
				if (isJsonValue(parsed)) return { ok: true, value: parsed };
			} catch {
				return { ok: false };
			}
			return { ok: false };
		}
	}
}

export function toInputSettings(field: McpServerToolInputField): McpServerToolInputSettings {
	if (field.mode === 'fixed') {
		return { mode: 'fixed', value: field.value };
	}
	return { mode: 'ai', description: field.description, required: field.required };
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
		return a.description === b.description && a.required === b.required;
	}
	if (a.mode === 'fixed' && b.mode === 'fixed') {
		return areJsonValuesEqual(a.value, b.value);
	}
	return false;
}
