/**
 * TypeConverter - SAP OData Data Type Conversion
 * Converts SAP-specific data types to JavaScript native types
 */

import type { IODataSchema } from './MetadataSchema';
import { collectionItemType, lookupProperty, resolveStructuredType } from './MetadataSchema';

const MAX_RECURSION_DEPTH = 50;

/**
 * Convert SAP Date format to ISO Date string
 * SAP Format: /Date(1507248000000)/ or /Date(1508418010083+0000)/
 * Output: ISO 8601 string (2017-10-06T00:00:00.000Z)
 */
export function convertSapDate(sapDateString: string): string | null {
	if (!sapDateString || typeof sapDateString !== 'string') {
		return null;
	}

	// Match SAP date format: /Date(timestamp)/ or /Date(timestamp+offset)/
	// Timestamp may be negative for dates before 1970
	const match = sapDateString.match(/\/Date\((-?\d+)([+-]\d+)?\)\//);
	if (!match) {
		return null;
	}

	const timestamp = parseInt(match[1], 10);
	return new Date(timestamp).toISOString();
}

/**
 * Convert SAP Time format to HH:MM:SS string
 * SAP Formats (ISO 8601 Duration):
 * - PT14H30M00S (14:30:00)
 * - PT2H15M30S (2:15:30)
 * - PT5M (00:05:00) - only minutes
 * - PT2H (02:00:00) - only hours
 * - PT30S (00:00:30) - only seconds
 * - PT2H30M (02:30:00) - hours and minutes
 * - PT9H15M0.123S (09:15:00.123) - fractional seconds stay as delivered
 * Output: "14:30:00" (24-hour format HH:MM:SS, plus the fraction when present)
 */
export function convertSapTime(sapTimeString: string): string | null {
	if (!sapTimeString || typeof sapTimeString !== 'string') {
		return null;
	}

	// Match ISO 8601 Duration format: PT[n]H[n]M[n]S
	// All components (H, M, S) are optional, but at least one must be present
	const match = sapTimeString.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/);
	if (!match) {
		return null;
	}

	// Extract components (default to 0 if not present)
	const hours = parseInt(match[1] || '0', 10);
	const minutes = parseInt(match[2] || '0', 10);
	const [wholeSeconds, fraction] = (match[3] || '0').split('.');
	const seconds = parseInt(wholeSeconds, 10);

	// Validate ranges (SAP OData should not exceed 24 hours for Edm.Time)
	if (hours > 23 || minutes > 59 || seconds > 59) {
		return null; // Invalid time
	}

	// Format as HH:MM:SS; a fraction is part of the value (Edm.Time precision), so it is kept as delivered
	const hoursStr = hours.toString().padStart(2, '0');
	const minutesStr = minutes.toString().padStart(2, '0');
	const secondsStr = seconds.toString().padStart(2, '0');

	return `${hoursStr}:${minutesStr}:${secondsStr}${fraction ? `.${fraction}` : ''}`;
}

/**
 * Check if a string represents a numeric value
 * Matches: "175.50", "1.00000", "0", "9170.00"
 * Does NOT match: "ABC", "2017-10-06", ""
 */
function isNumericString(value: string): boolean {
	// Must be non-empty string
	if (!value || typeof value !== 'string') {
		return false;
	}

	// A real number is never longer than about 40 characters. The regex below,
	// and the replace in convertNumericStringSafely, take quadratic time on a
	// long run of digits or zeros
	if (value.length > 40) {
		return false;
	}

	// Trim whitespace
	const trimmed = value.trim();
	if (trimmed === '') {
		return false;
	}

	// Check if it's a valid number (including decimals)
	// Allow: "123", "123.45", "-123.45", "0.001"
	// Disallow: "123abc", "12.34.56", "1e5" (scientific notation - SAP doesn't use this)
	return /^-?\d+\.?\d*$/.test(trimmed);
}

/**
 * Convert a numeric string to a number only when the conversion is lossless.
 * SAP Edm.Int64/Edm.Decimal values can exceed JavaScript's float precision
 * (2^53); those must stay strings to avoid silently corrupting document
 * numbers or amounts. Returns null when the value must remain a string.
 */
function convertNumericStringSafely(value: string): number | null {
	const trimmed = value.trim();
	const num = Number(trimmed);
	if (isNaN(num)) {
		return null;
	}

	// Integers are safe only within the exact-integer range
	if (/^-?\d+$/.test(trimmed)) {
		return Number.isSafeInteger(num) ? num : null;
	}

	// Decimals are safe only if no digits are lost in the round-trip.
	// Canonicalize first ("175.50" → "175.5") so trailing zeros don't
	// force common SAP amounts to stay strings.
	let canonical = trimmed.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
	if (canonical === '' || canonical === '-') {
		canonical = '0';
	}
	return String(num) === canonical ? num : null;
}

/**
 * Convert a single value based on its type
 * - SAP Dates (/Date(...)/) → ISO Date string
 * - Numeric strings → unchanged; they convert only with a declared numeric
 *   Edm type (see convertTyped), because the value alone cannot tell an
 *   Edm.String key from a Decimal amount
 * - Booleans → unchanged
 * - Other strings → unchanged
 * - Objects/Arrays → recursively converted
 */
export function convertValue(value: unknown, depth = 0): unknown {
	// Handle null/undefined
	if (value === null || value === undefined) {
		return value;
	}

	if (depth >= MAX_RECURSION_DEPTH) return value;

	// Handle arrays - recursively convert each element
	if (Array.isArray(value)) {
		return value.map((item) => convertValue(item, depth + 1));
	}

	// Handle objects - recursively convert each property
	if (typeof value === 'object') {
		const converted: Record<string, unknown> = {};
		for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
			// Skip __metadata and __deferred properties but convert everything else
			if (key === '__metadata' || key === '__deferred') {
				converted[key] = val; // Keep as-is
			} else {
				converted[key] = convertValue(val, depth + 1);
			}
		}
		return converted;
	}

	// Handle strings
	if (typeof value === 'string') {
		// Check for SAP Date format first
		if (value.startsWith('/Date(') && value.endsWith(')/')) {
			const converted = convertSapDate(value);
			return converted !== null ? converted : value;
		}

		// Check for SAP Time format (PT[n]H[n]M[n]S)
		// More robust check: starts with PT and contains at least H, M, or S
		if (value.startsWith('PT') && /[HMS]/.test(value)) {
			const converted = convertSapTime(value);
			// Only return converted if successful, otherwise keep original
			if (converted !== null) {
				return converted;
			}
		}

		// Numeric strings stay strings without a declared type
		return value;
	}

	// Return all other types unchanged (number, boolean, etc.)
	return value;
}

const NUMERIC_EDM_TYPES = new Set([
	'Edm.Decimal',
	'Edm.Int64',
	'Edm.Int32',
	'Edm.Int16',
	'Edm.Byte',
	'Edm.SByte',
	'Edm.Double',
	'Edm.Single',
]);
const DATE_EDM_TYPES = new Set(['Edm.DateTime', 'Edm.DateTimeOffset']);

/** Convert one value by its declared primitive Edm type */
function convertPrimitive(value: unknown, edmType: string): unknown {
	if (typeof value !== 'string') return value;
	if (NUMERIC_EDM_TYPES.has(edmType)) {
		// Lossless only: Int64 and Decimal values beyond double precision stay strings
		return isNumericString(value) ? (convertNumericStringSafely(value) ?? value) : value;
	}
	if (DATE_EDM_TYPES.has(edmType) && value.startsWith('/Date(')) {
		return convertSapDate(value) ?? value;
	}
	if (edmType === 'Edm.Time' && value.startsWith('PT')) {
		return convertSapTime(value) ?? value;
	}
	return value;
}

/**
 * Convert a value by its declared type from $metadata. Properties the schema
 * does not declare, and anything whose type cannot be resolved, fall back to
 * convertValue, which leaves numeric strings alone.
 */
export function convertTyped(
	value: unknown,
	typeRef: string,
	schema: IODataSchema,
	depth = 0,
): unknown {
	if (value === null || value === undefined || depth >= MAX_RECURSION_DEPTH) return value;

	const itemType = collectionItemType(typeRef);
	if (itemType) {
		if (Array.isArray(value))
			return value.map((item) => convertTyped(item, itemType, schema, depth + 1));
		if (typeof value === 'object' && Array.isArray((value as Record<string, unknown>).results)) {
			// V2 navigation wrapper { results: [...], __count?, __next? }
			const wrapper = value as Record<string, unknown>;
			return { ...wrapper, results: convertTyped(wrapper.results, typeRef, schema, depth + 1) };
		}
		return convertValue(value, depth);
	}
	if (typeRef.startsWith('Edm.')) return convertPrimitive(value, typeRef);
	if (Array.isArray(value))
		return value.map((item) => convertTyped(item, typeRef, schema, depth + 1));
	// A scalar of a type the parser does not model (e.g. a V4 TypeDefinition)
	// gets the same fallback as an unresolvable structured type
	if (typeof value !== 'object') return convertValue(value, depth);

	const type = resolveStructuredType(schema, typeRef);
	if (!type) return convertValue(value, depth);
	const converted: Record<string, unknown> = {};
	for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
		// Metadata and annotations (@odata.*, Price@odata.type) are not data
		if (key === '__metadata' || key === '__deferred' || key.includes('@')) {
			converted[key] = val;
			continue;
		}
		const declared = lookupProperty(schema, type, key);
		converted[key] = declared
			? convertTyped(val, declared, schema, depth + 1)
			: convertValue(val, depth + 1);
	}
	return converted;
}

/**
 * Whether a response holds strings convertValue would read as an SAP date
 * or time. Detection only, no trial conversion: the shape is enough to
 * decide that the declared type matters.
 */
export function hasSapDateOrTimeStrings(value: unknown, depth = 0): boolean {
	if (value === null || value === undefined || depth >= MAX_RECURSION_DEPTH) return false;
	if (typeof value === 'string') {
		return (
			(value.startsWith('/Date(') && value.endsWith(')/')) ||
			(value.startsWith('PT') && /[HMS]/.test(value))
		);
	}
	if (Array.isArray(value)) return value.some((item) => hasSapDateOrTimeStrings(item, depth + 1));
	if (typeof value === 'object') {
		return Object.entries(value as Record<string, unknown>).some(
			([key, val]) =>
				key !== '__metadata' && key !== '__deferred' && hasSapDateOrTimeStrings(val, depth + 1),
		);
	}
	return false;
}

/** Whether a response holds strings that would need a declared type to convert */
export function hasNumericStrings(value: unknown, depth = 0): boolean {
	if (value === null || value === undefined || depth >= MAX_RECURSION_DEPTH) return false;
	if (typeof value === 'string') return isNumericString(value);
	if (Array.isArray(value)) return value.some((item) => hasNumericStrings(item, depth + 1));
	if (typeof value === 'object') {
		return Object.entries(value as Record<string, unknown>).some(
			([key, val]) =>
				key !== '__metadata' && key !== '__deferred' && hasNumericStrings(val, depth + 1),
		);
	}
	return false;
}

/**
 * Remove V2 __metadata/__deferred and V4 @odata.* fields from entity data.
 * Recursively processes all objects and arrays. The ETag of a returned
 * entity stays (__metadata.etag of V2, @odata.etag of V4), so that a
 * following Update, Delete or action can send it as If-Match. Expanded
 * navigation objects keep no metadata.
 */
export function removeMetadata(value: unknown, depth = 0, isReturnedEntity = true): unknown {
	// Handle null/undefined
	if (value === null || value === undefined) {
		return value;
	}

	if (depth >= MAX_RECURSION_DEPTH) return value;

	// Handle arrays - recursively remove metadata from each element
	if (Array.isArray(value)) {
		return value.map((item) => removeMetadata(item, depth + 1, isReturnedEntity));
	}

	// Handle entity objects and expanded navigation properties recursively.
	if (typeof value === 'object') {
		const cleaned: Record<string, unknown> = {};
		for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
			if (key === '__metadata') {
				const etag = isReturnedEntity ? (val as Record<string, unknown> | null)?.etag : undefined;
				if (typeof etag === 'string' && etag) cleaned.__metadata = { etag };
			} else if (key === '@odata.etag') {
				if (isReturnedEntity && typeof val === 'string' && val) cleaned[key] = val;
			} else if (key !== '__deferred' && !key.startsWith('@odata.')) {
				// A navigation property that was not expanded holds only __deferred;
				// without it the property would come out as an empty object
				const deferredOnly =
					typeof val === 'object' &&
					val !== null &&
					!Array.isArray(val) &&
					Object.keys(val).length === 1 &&
					'__deferred' in val;
				if (!deferredOnly) cleaned[key] = removeMetadata(val, depth + 1, false);
			}
		}
		return cleaned;
	}

	// Return all other types unchanged
	return value;
}

/**
 * Unwrap OData V2 navigation property wrappers
 * SAP V2 wraps navigation collections as { results: [...], __count?: "n", __next?: url }
 * This function replaces such wrappers with the plain array. A count or a
 * continuation link of the expanded collection moves next to the array in the
 * V4 form (`<name>@odata.count`, `<name>@odata.nextLink`), so the same output
 * shape applies to both versions and the link to the remaining entries is kept.
 */
export function unwrapNavigationProperties(value: unknown, depth = 0): unknown {
	if (value === null || value === undefined) return value;
	if (depth >= MAX_RECURSION_DEPTH) return value;

	if (Array.isArray(value)) {
		return value.map((item) => unwrapNavigationProperties(item, depth + 1));
	}

	if (typeof value === 'object') {
		const unwrapped: Record<string, unknown> = {};
		for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
			if (val && typeof val === 'object' && !Array.isArray(val)) {
				const obj = val as Record<string, unknown>;
				if (Array.isArray(obj.results)) {
					const otherKeys = Object.keys(obj).filter(
						(k) => k !== 'results' && k !== '__count' && k !== '__next' && k !== '__deferred',
					);
					if (otherKeys.length === 0) {
						unwrapped[key] = unwrapNavigationProperties(obj.results, depth + 1);
						if (typeof obj.__count === 'string' || typeof obj.__count === 'number') {
							const count = Number(obj.__count);
							unwrapped[`${key}@odata.count`] = Number.isSafeInteger(count) ? count : obj.__count;
						}
						if (typeof obj.__next === 'string') {
							unwrapped[`${key}@odata.nextLink`] = obj.__next;
						}
						continue;
					}
				}
			}
			unwrapped[key] = unwrapNavigationProperties(val, depth + 1);
		}
		return unwrapped;
	}

	return value;
}

/**
 * Convert all values in a data object
 * Recursively processes all properties and nested objects
 *
 * @param data - The data object to convert
 * @returns Converted data object with native JavaScript types
 *
 * @example
 * const sapData = {
 *   TotalNetAmount: "175.50",
 *   CreationDate: "/Date(1507248000000)/",
 *   StartTime: "PT14H30M00S",
 *   IsActive: false,
 *   CustomerName: "Acme Corp"
 * };
 *
 * const converted = convertDataTypes(sapData);
 * // Result:
 * // {
 * //   TotalNetAmount: 175.50,  // Number
 * //   CreationDate: "2017-10-06T00:00:00.000Z",  // ISO Date string
 * //   StartTime: "14:30:00",  // Time string (HH:MM:SS)
 * //   IsActive: false,  // Boolean (unchanged)
 * //   CustomerName: "Acme Corp"  // String (unchanged)
 * // }
 */
export function convertDataTypes(data: unknown): unknown {
	return convertValue(data);
}

/** An ISO datetime, or a date alone (UTC midnight) as typed for a date-only field */
const ISO_DATETIME_REGEX = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}|$)/;
const TIME_REGEX = /^(\d{2}):(\d{2}):(\d{2})$/;

/** ISO datetime or date → /Date(ms)/; undefined when the value is neither */
function isoToSapDate(value: string): string | undefined {
	if (!ISO_DATETIME_REGEX.test(value)) return undefined;
	// A datetime string without a timezone designator is parsed by
	// Date.parse() in the host's local timezone, so the resulting SAP
	// timestamp would depend on where n8n runs. Treat such values as UTC
	// so the same input always produces the same /Date()/ value.
	const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
	const ts = Date.parse(hasTimezone ? value : `${value}Z`);
	return isNaN(ts) ? undefined : `/Date(${ts})/`;
}

/**
 * HH:MM:SS → PT duration, two digits per component as SAP writes it
 * (PT09H15M00S); the CAP V2 adapter rejects PT9H15M0S. Undefined
 * when the value is no valid time of day.
 */
export function timeToSapDuration(value: string): string | undefined {
	const match = value.match(TIME_REGEX);
	if (!match) return undefined;
	const valid =
		parseInt(match[1], 10) < 24 && parseInt(match[2], 10) < 60 && parseInt(match[3], 10) < 60;
	return valid ? `PT${match[1]}H${match[2]}M${match[3]}S` : undefined;
}

/** An Edm.Int64 write value that arrived as a number beyond Number.MAX_SAFE_INTEGER */
export class UnsafeInt64Error extends Error {
	constructor(readonly value: number) {
		super(`Edm.Int64 value ${value} cannot be sent as a number`);
	}
}

/** V2 JSON carries these types as strings; SAP Gateway rejects a JSON number for them */
const STRING_NUMBER_EDM_TYPES = new Set(['Edm.Decimal', 'Edm.Int64']);

/**
 * A number as plain decimal text. String() writes large and small numbers
 * with an exponent (1e+21, 1e-7), which is no Edm.Decimal literal.
 */
function numberToDecimalString(value: number): string | undefined {
	if (!Number.isFinite(value)) return undefined;
	const text = String(value);
	const match = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
	if (!match) return text;
	const digits = match[2] + (match[3] ?? '');
	const exponent = Number(match[4]);
	return exponent >= 0
		? `${match[1]}${digits.padEnd(exponent + 1, '0')}`
		: `${match[1]}0.${'0'.repeat(-exponent - 1)}${digits}`;
}

/**
 * Convert V2 write data by its declared type: HH:MM:SS becomes a PT
 * duration only for Edm.Time, an ISO datetime becomes /Date(ms)/ only for
 * Edm.DateTime and Edm.DateTimeOffset, and a number becomes its decimal
 * text for Edm.Decimal and Edm.Int64. Every other value is sent as given,
 * including properties the schema does not declare and values whose
 * declared type cannot be resolved: with a schema at hand nothing is guessed.
 */
export function convertToSapV2Typed(
	value: unknown,
	typeRef: string,
	schema: IODataSchema,
	depth = 0,
): unknown {
	if (value === null || value === undefined || depth >= MAX_RECURSION_DEPTH) return value;

	const itemType = collectionItemType(typeRef);
	if (itemType) {
		if (Array.isArray(value))
			return value.map((item) => convertToSapV2Typed(item, itemType, schema, depth + 1));
		if (typeof value === 'object' && Array.isArray((value as Record<string, unknown>).results)) {
			// V2 deep insert wrapper { results: [...] }
			const wrapper = value as Record<string, unknown>;
			return {
				...wrapper,
				results: convertToSapV2Typed(wrapper.results, typeRef, schema, depth + 1),
			};
		}
		return value;
	}
	if (typeRef.startsWith('Edm.')) {
		if (typeof value === 'number') {
			// JSON.parse already rounded an integer beyond 2^53: sending it would
			// store another value without any error
			if (typeRef === 'Edm.Int64' && Number.isInteger(value) && !Number.isSafeInteger(value)) {
				throw new UnsafeInt64Error(value);
			}
			return STRING_NUMBER_EDM_TYPES.has(typeRef) ? (numberToDecimalString(value) ?? value) : value;
		}
		if (typeof value !== 'string') return value;
		if (typeRef === 'Edm.Time') return timeToSapDuration(value) ?? value;
		if (DATE_EDM_TYPES.has(typeRef)) return isoToSapDate(value) ?? value;
		return value;
	}
	if (Array.isArray(value))
		return value.map((item) => convertToSapV2Typed(item, typeRef, schema, depth + 1));
	if (typeof value !== 'object') return value;

	const type = resolveStructuredType(schema, typeRef);
	if (!type) return value;
	const converted: Record<string, unknown> = {};
	for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
		if (key === '__metadata' || key === '__deferred' || key.includes('@')) {
			converted[key] = val;
			continue;
		}
		const declared = lookupProperty(schema, type, key);
		converted[key] = declared ? convertToSapV2Typed(val, declared, schema, depth + 1) : val;
	}
	return converted;
}
