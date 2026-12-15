import type { INode } from 'n8n-workflow';
import { NodeOperationError, safeRegex } from 'n8n-workflow';
import { sanitizeErrorDetail } from '@n8n/utils/redaction/sanitize-error-detail';
import { MAX_JSON_SIZE, MAX_NESTING_DEPTH } from '../constants';

/** Bare UUID as used by OData V4 entity keys */
export const GUID_REGEX =
	/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** V2 GUID literal, e.g. guid'0050568b-1c4b-1ee5-9c3f-2f0b7e5b1a2c' */
export const GUID_PREFIXED_REGEX = /^guid'([0-9a-fA-F-]+)'$/i;

// Building blocks for date and time literals; a '+' offset may arrive
// already percent-encoded
const DATE = '\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])';
const TIME = '(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d{1,12})?)?';
const OFFSET = '(?:Z|(?:[+-]|%2[Bb])(?:[01]\\d|2[0-3]):[0-5]\\d)';
const DURATION = '-?P(?:\\d+D)?(?:T(?:\\d+H)?(?:\\d+M)?(?:\\d+(?:\\.\\d+)?S)?)?';

/**
 * Typed literals written with prefix and quotes: V4 duration'…' and the V2
 * forms datetime'…', datetimeoffset'…', time'…' (a duration) and binary'…'
 * or X'…' (hex). guid'…' is matched separately by GUID_PREFIXED_REGEX.
 */
const TYPED_KEY_LITERAL_PATTERN = [
	`duration'${DURATION}'`,
	`datetime'${DATE}T${TIME}'`,
	`datetimeoffset'${DATE}T${TIME}${OFFSET}'`,
	`time'${DURATION}'`,
	"(?:binary|X)'(?:[0-9A-Fa-f]{2})*'",
]
	.map((form) => `^${form}$`)
	.join('|');

/** Tests a value against the typed literal forms (case-insensitive) */
export const TYPED_KEY_LITERAL_REGEX = {
	test: (value: string): boolean => safeRegex.test(TYPED_KEY_LITERAL_PATTERN, value, 'i'),
};

/** V2 numbers with type suffix: 123L (Int64), 1.5M (Decimal), 1.5D (Double), 1.5F (Single) */
export const SUFFIXED_NUMBER_REGEX =
	/^-?\d+L$|^-?\d+(?:\.\d+)?M$|^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?[DdFf]$/;

/**
 * Non-string literals written without quotes inside a composite key: numbers
 * (also with sign, fraction and exponent), V2 suffixed numbers, V4 Edm.Date,
 * Edm.DateTimeOffset and Edm.TimeOfDay, and true/false. Their character set
 * excludes &, ?, #, /, (, ) and spaces, so they cannot carry URL syntax.
 */
const UNQUOTED_KEY_LITERAL_PATTERN = [
	'(?:[+-]|%2[Bb])?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?',
	DATE,
	`${DATE}T${TIME}${OFFSET}`,
	TIME,
	'true|false',
]
	.map((form) => `^(?:${form})$`)
	.join('|');

const UNQUOTED_KEY_LITERAL_REGEX = {
	test: (value: string): boolean => safeRegex.test(UNQUOTED_KEY_LITERAL_PATTERN, value),
};

/**
 * Literal forms of a single key whose declared type is not a string: the value is sent unquoted only when $metadata
 * declares the sole key property with this type
 */
export const SINGLE_KEY_LITERAL_FORMS: Record<string, RegExp> = {
	'Edm.Date': new RegExp(`^${DATE}$`),
	'Edm.DateTimeOffset': new RegExp(`^${DATE}T${TIME}${OFFSET}$`),
	'Edm.TimeOfDay': new RegExp(`^${TIME}$`),
	'Edm.Boolean': /^(?:true|false)$/,
};

export function isSingleKeyLiteral(value: string): boolean {
	return Object.values(SINGLE_KEY_LITERAL_FORMS).some((form) => form.test(value));
}

export function isUnquotedKeyLiteral(value: string): boolean {
	return UNQUOTED_KEY_LITERAL_REGEX.test(value) || SUFFIXED_NUMBER_REGEX.test(value);
}

/**
 * Manually constructs URLs instead of using new URL(path, base) because
 * the URL API encodes ' to %27, breaking OData entity key syntax like /ProductSet('Key').
 */
export function buildSecureUrl(
	host: string,
	servicePath: string,
	resource: string,
	node: INode,
): string {
	try {
		const baseUrl = new URL(host);

		if (!['http:', 'https:'].includes(baseUrl.protocol)) {
			throw new NodeOperationError(
				node,
				`Invalid protocol: ${baseUrl.protocol}. Only HTTP and HTTPS are allowed.`,
			);
		}

		let sanitizedServicePath = servicePath.replace(/\.\.[/\\]/g, '');
		const sanitizedResource = resource.replace(/\.\.[/\\]/g, '');

		if (sanitizedServicePath && !sanitizedServicePath.startsWith('/')) {
			sanitizedServicePath = '/' + sanitizedServicePath;
		}

		const origin = baseUrl.origin;
		const basePath = baseUrl.pathname.replace(/\/+$/, '');
		// The resource is joined with a separator; callers pass /ProductSet, but
		// ProductSet must not become TEST_SRVProductSet
		const separator = sanitizedResource && !sanitizedResource.startsWith('/') ? '/' : '';
		let fullPath = basePath + sanitizedServicePath + separator + sanitizedResource;
		fullPath = fullPath.replace(/\/+/g, '/');

		if (!fullPath.startsWith('/')) {
			fullPath = '/' + fullPath;
		}

		return `${origin}${fullPath}`;
	} catch (error) {
		if (error instanceof NodeOperationError) {
			throw error;
		}
		const errorMessage = error instanceof Error ? error.message : String(error);
		throw new NodeOperationError(node, `Invalid URL components: ${errorMessage}`);
	}
}

/**
 * Validate entity key to prevent injection attacks
 *
 * Supports:
 * - Simple keys: '0500000001' or 123
 * - Quoted strings with spaces/special chars: 'Desktop Essentials', 'AR-FB-1000'
 * - GUIDs: guid'0a71e5d7-e655-1eea-a8ad-4250e12b7e5e' or 0a71e5d7-e655-1eea-a8ad-4250e12b7e5e
 * - Composite keys: Key1='value1',Key2='value2'
 * - SAP escaped quotes: Key1='value''s'
 */
export function validateEntityKey(key: string, node: INode): string {
	// Normalize unicode to prevent bypass attacks
	const normalizedKey = key.normalize('NFC');

	// Check for query string manipulation in unquoted parts
	const unquotedParts = extractUnquotedParts(normalizedKey);
	for (const unquotedPart of unquotedParts) {
		if (unquotedPart.includes('&') || unquotedPart.includes('?')) {
			throw new NodeOperationError(
				node,
				'Invalid entity key: Contains forbidden characters (& or ?)',
				{
					description:
						'Entity keys cannot contain query string characters outside of quoted strings',
				},
			);
		}
	}

	// Validate format for composite keys
	if (
		normalizedKey.includes('=') &&
		!normalizedKey.startsWith("'") &&
		!normalizedKey.startsWith('"') &&
		!/^guid'/i.test(normalizedKey)
	) {
		validateCompositeKey(normalizedKey, node);
	} else {
		// Simple key validation patterns
		const validPatterns = [
			/^'[^']*(?:''[^']*)*'$/, // Single-quoted string (with escaped quotes)
			/^\d+$/, // Numeric
			/^\d+L$/, // Long numeric (SAP specific)
			/^guid'[a-fA-F0-9-]+'$/i, // GUID format
			TYPED_KEY_LITERAL_REGEX, // datetime'…', time'…', duration'…', binary'…'
			...Object.values(SINGLE_KEY_LITERAL_FORMS), // 2026-12-31T10:00:00+01:00, 10:15:00
			/^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/, // Raw GUID
			/^[a-zA-Z0-9_-]+$/, // Simple alphanumeric with dashes/underscores
		];

		const isValid = validPatterns.some((pattern) => pattern.test(normalizedKey));

		if (!isValid) {
			throw new NodeOperationError(node, `Invalid simple key format: ${normalizedKey}`, {
				description:
					"Simple keys must be: quoted strings ('value'), numbers (123), GUIDs (guid'...'), or alphanumeric identifiers",
			});
		}
	}

	return normalizedKey;
}

/**
 * Extract unquoted parts of a string for security validation
 * This ensures we only check injection patterns outside of quoted strings
 */
function extractUnquotedParts(input: string): string[] {
	const parts: string[] = [];
	let current = '';
	let inSingleQuote = false;
	let inDoubleQuote = false;

	for (let i = 0; i < input.length; i++) {
		const char = input[i];

		if (char === "'" && !inDoubleQuote) {
			if (inSingleQuote && i + 1 < input.length && input[i + 1] === "'") {
				// Escaped quote, skip
				i++;
				continue;
			}
			if (inSingleQuote) {
				inSingleQuote = false;
			} else {
				parts.push(current);
				current = '';
				inSingleQuote = true;
			}
		} else if (char === '"' && !inSingleQuote) {
			if (inDoubleQuote) {
				inDoubleQuote = false;
			} else {
				parts.push(current);
				current = '';
				inDoubleQuote = true;
			}
		} else if (!inSingleQuote && !inDoubleQuote) {
			current += char;
		}
	}

	if (current) {
		parts.push(current);
	}

	return parts.filter((p) => p.length > 0);
}

/**
 * Validate composite key format with strict parsing
 * Format: Key1='value1',Key2='value2'
 * SAP escapes single quotes by doubling: Key1='value''s'
 */
function validateCompositeKey(key: string, node: INode): void {
	// Parse composite key properly handling escaped quotes
	const parts: string[] = [];
	let current = '';
	let inQuotes = false;
	let i = 0;

	while (i < key.length) {
		const char = key[i];

		if (char === "'" && !inQuotes) {
			inQuotes = true;
			current += char;
		} else if (char === "'" && inQuotes) {
			// Check for escaped quote ('')
			if (i + 1 < key.length && key[i + 1] === "'") {
				current += "''";
				i++; // Skip next quote
			} else {
				inQuotes = false;
				current += char;
			}
		} else if (char === ',' && !inQuotes) {
			parts.push(current.trim());
			current = '';
		} else {
			current += char;
		}
		i++;
	}

	// Don't forget last part
	if (current.trim()) {
		parts.push(current.trim());
	}

	// Validate each part
	for (const part of parts) {
		const eqIndex = part.indexOf('=');
		if (eqIndex === -1) {
			throw new NodeOperationError(node, `Invalid composite key part: ${part}`, {
				description: "Each key-value pair must contain '=' separator",
			});
		}

		const keyName = part.substring(0, eqIndex).trim();
		const value = part.substring(eqIndex + 1).trim();

		// Validate key name (strict alphanumeric with underscore, hyphen, dot)
		if (!keyName.match(/^[a-zA-Z_][a-zA-Z0-9_\-.]*$/)) {
			throw new NodeOperationError(node, `Invalid key name in composite key: ${keyName}`, {
				description:
					'Key names must start with a letter or underscore and contain only letters, numbers, underscores, hyphens, and dots',
			});
		}

		// Validate value format
		// Must be: quoted string 'xxx' (with optional escaped quotes ''), a GUID
		// in either version's spelling, a typed literal or an unquoted
		// non-string literal (number, date, time, boolean)
		if (GUID_PREFIXED_REGEX.test(value) || GUID_REGEX.test(value)) {
			// guid'…' (V2) and bare UUIDs (V4) are both legitimate key values;
			// validateAndFormatKey translates between the two spellings
			continue;
		}

		if (TYPED_KEY_LITERAL_REGEX.test(value) || isUnquotedKeyLiteral(value)) {
			continue;
		}

		if (value.startsWith("'")) {
			// Quoted string - verify proper closure and escaping
			if (!value.endsWith("'")) {
				throw new NodeOperationError(node, `Unclosed quote in composite key value: ${value}`, {
					description: 'String values must be enclosed in single quotes',
				});
			}

			// Extract content between quotes and validate escaped quotes
			const content = value.slice(1, -1);
			// Count unescaped quotes (single quotes not followed by another quote)
			const unescapedQuotes = content.split("''").join('').indexOf("'");
			if (unescapedQuotes !== -1) {
				throw new NodeOperationError(node, `Unescaped quote in composite key value: ${value}`, {
					description: "Single quotes within values must be escaped by doubling: ''",
				});
			}
		} else {
			throw new NodeOperationError(node, `Invalid composite key value format: ${value}`, {
				description:
					"Values must be quoted strings ('value'), numbers (123, 123L), GUIDs, true/false, dates (2026-12-31, 2026-12-31T10:00:00Z, datetime'2026-12-31T00:00:00') or times (10:00:00, time'PT10H')",
			});
		}
	}
}

/**
 * Validate OData filter expression
 */
export function validateODataFilter(filter: string, node: INode): string {
	const normalizedFilter = filter.normalize('NFC');

	// Validate balanced parentheses outside string literals: in
	// Name eq 'Acme (UK)' the parentheses are data. A quote inside a literal
	// is doubled (''), which toggles twice and leaves the state as it was.
	let parenCount = 0;
	let inLiteral = false;
	for (const char of normalizedFilter) {
		if (char === "'") inLiteral = !inLiteral;
		if (inLiteral) continue;
		if (char === '(') parenCount++;
		if (char === ')') parenCount--;
		if (parenCount < 0) {
			throw new NodeOperationError(node, 'Invalid filter: Unbalanced parentheses', {
				description: 'Filter contains more closing parentheses than opening ones',
			});
		}
	}
	if (parenCount !== 0) {
		throw new NodeOperationError(node, 'Invalid filter: Unbalanced parentheses', {
			description: 'Filter contains unclosed parentheses',
		});
	}

	return normalizedFilter;
}

/**
 * A header or query parameter that carries an API key, with its value:
 * APIKey (the credential's default, SAP Business Accelerator Hub),
 * X-API-Key, and the Azure API Management key in header and query form. The
 * shared scrubber knows only api_key and apikey. Other names that end in Key
 * are data, as in ProductSet(ProductKey='A1'), and stay readable. A match
 * starts only after a delimiter, so the scan stays linear.
 */
const API_KEY_NAME_VALUE =
	/(^|[\s(,;"'?&])(APIKey|X-API-Key|Ocp-Apim-Subscription-Key|subscription-key)(\s*[:=]\s*)([^\s)&,;]+)/gi;

/** The same for the API key header name configured on the credential */
function maskApiKeyHeader(text: string, apiKeyHeader: string): string {
	const name = apiKeyHeader.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return safeRegex.replace(
		`(^|[\\s(,;"'?&])(${name})(\\s*[:=]\\s*)([^\\s)&,;]+)`,
		text,
		'gi',
		'$1$2$3[REDACTED]',
	);
}

/**
 * The SAP logon cookies: SAP_SESSIONID_<SID>_<client> carries the session,
 * MYSAPSSO2 the logon ticket, and either one logs the holder on as the user.
 * The shared scrubber knows neither name. The name stays readable.
 */
const SAP_LOGON_COOKIE = /\b((?:SAP_SESSIONID_\w+|MYSAPSSO2)\s*=\s*)[^\s;,]+/gi;

/**
 * The CSRF control values: SAP answers x-csrf-token: Required when the token
 * is missing or expired, and the node sends Fetch to get one. They are never
 * a secret and the one header value worth seeing in a 403, but the shared
 * scrubber masks every token assignment. The group keeps them in a split.
 */
const CSRF_CONTROL_VALUE = /(\bx-csrf-token\s*:\s*(?:Required|Fetch)\b)/i;

function maskCredentials(text: string, apiKeyHeader?: string): string {
	const keyMasked = text.replace(API_KEY_NAME_VALUE, '$1$2$3[REDACTED]');
	const masked = (apiKeyHeader ? maskApiKeyHeader(keyMasked, apiKeyHeader) : keyMasked).replace(
		SAP_LOGON_COOKIE,
		'$1[REDACTED]',
	);
	// Bounded by the caller, not by sanitizeErrorDetail, so a cut text is marked
	return sanitizeErrorDetail(masked, Number.POSITIVE_INFINITY);
}

/**
 * Mask credentials in a text before it goes into an error message.
 * sanitizeErrorDetail of n8n masks passwords, tokens, secrets, API keys,
 * Authorization headers, JWTs, PEM blocks and the user and password in a
 * URL, and drops the query of URLs. Before it, the API key headers and the
 * SAP logon cookies are masked with the name kept, so the message stays
 * diagnosable; the CSRF control values pass unchanged. Host names, IP
 * addresses and paths stay readable: a connection error must name the host
 * the operator configured. maxLength keeps dumps out of messages; error
 * descriptions with hints and further SAP messages pass a larger limit.
 * apiKeyHeader is the API key header name configured on the credential,
 * masked in addition to the fixed names.
 */
export function sanitizeErrorMessage(
	message: string,
	maxLength = 500,
	apiKeyHeader?: string,
): string {
	// The split puts each CSRF control value at an odd index
	const sanitized = message
		.split(CSRF_CONTROL_VALUE)
		.map((part, index) => (index % 2 === 1 ? part : maskCredentials(part, apiKeyHeader)))
		.join('');
	return sanitized.length > maxLength
		? `${sanitized.substring(0, maxLength)}... [truncated]`
		: sanitized;
}

/**
 * Validate JSON input to prevent injection
 */
export function validateJsonInput(jsonString: string, fieldName: string, node: INode): object {
	try {
		// Check for excessively large input
		if (jsonString.length > MAX_JSON_SIZE) {
			throw new NodeOperationError(
				node,
				`JSON input exceeds maximum size of ${MAX_JSON_SIZE / 1024 / 1024}MB`,
			);
		}

		const parsed = JSON.parse(jsonString);

		// Check if result is an object
		if (typeof parsed !== 'object' || parsed === null) {
			throw new NodeOperationError(node, 'Must be a valid JSON object');
		}
		if (Array.isArray(parsed)) {
			throw new NodeOperationError(
				node,
				`${fieldName} must be a JSON object such as {"Name": "Value"}, not an array`,
			);
		}

		// Check for dangerous keys
		const dangerousKeys = ['__proto__', 'constructor', 'prototype'];
		const checkKeys = (obj: Record<string, unknown>, depth = 0): void => {
			// Prevent deeply nested objects (DoS protection)
			if (depth > MAX_NESTING_DEPTH) {
				throw new NodeOperationError(
					node,
					`JSON object is too deeply nested (max ${MAX_NESTING_DEPTH} levels)`,
				);
			}

			for (const key in obj) {
				if (dangerousKeys.includes(key.toLowerCase())) {
					throw new NodeOperationError(node, `Forbidden property name: ${key}`);
				}
				if (typeof obj[key] === 'object' && obj[key] !== null) {
					checkKeys(obj[key] as Record<string, unknown>, depth + 1);
				}
			}
		};

		checkKeys(parsed);
		return parsed;
	} catch (error) {
		if (error instanceof NodeOperationError) {
			throw error;
		}
		const errorMessage = error instanceof Error ? error.message : String(error);
		throw new NodeOperationError(node, `Invalid JSON in '${fieldName}' field: ${errorMessage}`, {
			description: 'Please provide a valid JSON object',
		});
	}
}

/**
 * Validate a URL the node is about to call: parseable, HTTP or HTTPS. Private
 * or local targets are not judged here; the n8n instance decides them through
 * its SSRF protection settings (N8N_SSRF_PROTECTION_ENABLED and the allowed
 * and blocked ranges), which a node cannot and must not override.
 */
export function validateUrl(url: string, node: INode): void {
	let parsedUrl: URL;
	try {
		parsedUrl = new URL(url);
	} catch (error) {
		throw new NodeOperationError(
			node,
			`Invalid URL: ${error instanceof Error ? error.message : String(error)}`,
			{ description: 'Please provide a valid HTTP or HTTPS URL' },
		);
	}
	if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
		throw new NodeOperationError(node, `Invalid protocol: ${parsedUrl.protocol}`, {
			description: 'Only HTTP and HTTPS protocols are allowed',
		});
	}
}

/**
 * Sanitize header values to prevent header injection
 */
export function sanitizeHeaderValue(value: string): string {
	// Remove newlines and carriage returns that could enable header injection
	return value.replace(/[\r\n]/g, '');
}

/**
 * Validate entity set name to prevent injection
 */
export function validateEntitySetName(name: string, node: INode): string {
	// EntitySet names should only contain alphanumeric characters and underscores
	if (!/^[a-zA-Z0-9_]+$/.test(name)) {
		throw new NodeOperationError(node, `Invalid entity set name: ${name}`, {
			description: 'Entity set names can only contain letters, numbers, and underscores',
		});
	}

	// Limit length to prevent DoS
	if (name.length > 255) {
		throw new NodeOperationError(node, 'Entity set name is too long (max 255 characters)');
	}

	return name;
}

/**
 * Validate function import name to prevent injection
 */
export function validateFunctionName(name: string, node: INode): string {
	// Function names should only contain alphanumeric characters and underscores
	if (!/^[a-zA-Z0-9_]+$/.test(name)) {
		throw new NodeOperationError(node, `Invalid function name: ${name}`, {
			description: 'Function names can only contain letters, numbers, and underscores',
		});
	}

	// Limit length to prevent DoS
	if (name.length > 255) {
		throw new NodeOperationError(node, 'Function name is too long (max 255 characters)');
	}

	return name;
}

/** A function parameter name is an OData simple identifier; it goes into the URL unencoded */
export function validateParameterName(name: string, node: INode): string {
	if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) {
		throw new NodeOperationError(node, `Invalid parameter name: ${name}`, {
			description:
				'Parameter names can only contain letters, numbers and underscores and must start with a letter or underscore',
		});
	}
	return name;
}
