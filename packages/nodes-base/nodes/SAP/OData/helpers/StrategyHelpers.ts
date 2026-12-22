import { isRecord } from '@n8n/utils/is-record';
import type { IExecuteFunctions, IDataObject, INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { buildODataQuery } from './QueryBuilder';
import type { IODataQueryOptions, ISapOdataCredentials } from '../types';
import {
	GUID_PREFIXED_REGEX,
	GUID_REGEX,
	SINGLE_KEY_LITERAL_FORMS,
	SUFFIXED_NUMBER_REGEX,
	TYPED_KEY_LITERAL_REGEX,
	isSingleKeyLiteral,
	isUnquotedKeyLiteral,
	validateEntitySetName,
	validateJsonInput,
	validateEntityKey,
	buildSecureUrl,
} from './SecurityUtils';
import { resolveServicePath } from './ServicePathResolver';
import {
	convertDataTypes,
	convertToSapV2Typed,
	convertTyped,
	hasNumericStrings,
	hasSapDateOrTimeStrings,
	removeMetadata,
	UnsafeInt64Error,
	unwrapNavigationProperties,
} from './TypeConverter';
import type { IODataSchema } from './MetadataSchema';
import { lookupKeyProperties, lookupProperty, resolveStructuredType } from './MetadataSchema';
import { getSapCredentialInfo } from './CredentialResolver';
import { unwrapV4Value } from './ODataVersionHelper';
import { resolveSchema } from '../transport/MetadataLoader';

interface IResourceLocatorValue {
	mode: string;
	value: string;
	__rl?: boolean;
}

export interface IEntityUrlParts {
	entitySet: string;
	entityKey?: string;
	origin: string;
	/** Path in front of the last segment: host path prefix and service */
	servicePath: string;
	/** Every sap-client value of the query, whatever the case of the name */
	sapClients: string[];
}

/** Index of the first occurrence of `char` outside single quotes */
function indexOutsideQuotes(text: string, char: string): number {
	let inQuotes = false;
	for (let i = 0; i < text.length; i++) {
		if (text[i] === "'") inQuotes = !inQuotes;
		else if (text[i] === char && !inQuotes) return i;
	}
	return -1;
}

/**
 * Entity set name and key from an OData entity URL, for the resource
 * locators' "By URL" modes. The request still goes to the credential host
 * and the configured service path; checkUrlTarget refuses a URL that names
 * another service or SAP client.
 * The last path segment is decoded exactly once, so a key written as
 * 'ZZ%3F%26' becomes 'ZZ?&' and is encoded again by validateAndFormatKey;
 * query string and fragment are ignored.
 */
export function parseEntityUrl(url: string, node: INode): IEntityUrlParts {
	let parsed: URL;
	try {
		parsed = new URL(url.trim());
	} catch {
		throw new NodeOperationError(node, 'Invalid entity URL', {
			description:
				"Enter an absolute http(s) URL such as https://host/sap/opu/odata/sap/SERVICE/EntitySet or .../EntitySet('KEY')",
		});
	}
	if (!/^https?:$/.test(parsed.protocol)) {
		throw new NodeOperationError(node, 'Invalid entity URL: only http and https are supported');
	}
	const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
	if (segments.length === 0) {
		throw new NodeOperationError(node, 'Entity URL has no path', {
			description:
				"The URL must end with the entity set, e.g. .../EntitySet or .../EntitySet('KEY')",
		});
	}
	let segment: string;
	try {
		segment = decodeURIComponent(segments[segments.length - 1]);
	} catch {
		throw new NodeOperationError(node, 'Entity URL contains invalid percent-encoding');
	}
	// A key in front of the last segment is a navigation path, not an entity URL
	if (segments.slice(0, -1).some((part) => part.endsWith(')'))) {
		throw new NodeOperationError(node, 'Entity URL with a navigation path is not supported', {
			description: "Enter the URL of the entity set or entity, e.g. .../EntitySet('KEY')",
		});
	}
	const common = {
		origin: parsed.origin,
		servicePath: '/' + segments.slice(0, -1).join('/'),
		sapClients: [...parsed.searchParams]
			.filter(([name]) => name.toLowerCase() === 'sap-client')
			.map(([, value]) => value),
	};
	const open = indexOutsideQuotes(segment, '(');
	if (open === -1) {
		return { entitySet: segment, ...common };
	}
	if (!segment.endsWith(')') || open === segment.length - 2) {
		throw new NodeOperationError(node, 'Entity URL has an incomplete key', {
			description: 'Expected .../EntitySet(KEY) with a closed, non-empty key',
		});
	}
	return {
		entitySet: segment.slice(0, open),
		entityKey: segment.slice(open + 1, -1),
		...common,
	};
}

/**
 * Segments decoded once; ICF paths ignore case, so the comparison does too.
 * Version 1 is the default (`;v=0001` = no version), as in constructServicePath.
 */
function normalizePath(path: string): string {
	return path
		.split('/')
		.filter((segment) => segment.length > 0)
		.map((segment) => {
			try {
				return decodeURIComponent(segment).toLowerCase();
			} catch {
				return segment.toLowerCase();
			}
		})
		.map((segment) => segment.replace(/;v=0*(\d+)/, ';v=$1').replace(/;v=1(?=;|$)/, ''))
		.join('/');
}

/**
 * The URL is a source for names only: the request goes to the credential
 * host, the selected service and the credential client. So a URL that names
 * another service or client would address another record with the same key,
 * and stops the item. A different host only logs for a read (a proxy can
 * name the same system), and stops a write.
 */
async function checkUrlTarget(
	context: IExecuteFunctions,
	parts: IEntityUrlParts,
	itemIndex: number,
	write: boolean,
): Promise<void> {
	const node = context.getNode();
	let credentials: ISapOdataCredentials | undefined;
	try {
		credentials = (await getSapCredentialInfo(context, itemIndex)).credentials;
	} catch {
		// No credentials in this context: compare the service path alone
	}

	let sameHost = true;
	if (credentials) {
		const credentialOrigin = new URL(credentials.host).origin;
		sameHost = credentialOrigin === parts.origin;
		if (!sameHost) {
			if (write) {
				throw new NodeOperationError(
					node,
					`The entity URL names host ${parts.origin}, but the credential host is ${credentialOrigin}`,
					{
						description:
							'A write goes to the credential host only. Use a URL of the credential host, or choose the entity By ID.',
					},
				);
			}
			context.logger?.warn(
				`SAP OData: entity URL host ${parts.origin} differs from the credential host ${credentialOrigin}; the request goes to the credential host and the configured service path`,
			);
		}
	}

	// On the credential host the path must be the one the request goes to:
	// host path and service path. Another host (a read only) can add or drop
	// a proxy prefix, so there the path must only end with the service.
	const selected = resolveServicePath(context, undefined, itemIndex);
	const urlPath = normalizePath(parts.servicePath);
	const expected = normalizePath(
		credentials ? new URL(buildSecureUrl(credentials.host, selected, '', node)).pathname : selected,
	);
	const service = normalizePath(selected);
	const matches =
		urlPath === expected || (!sameHost && service !== '' && `/${urlPath}`.endsWith(`/${service}`));
	if (!matches) {
		throw new NodeOperationError(
			node,
			`The entity URL names service ${parts.servicePath}, but Service is ${selected}`,
			{ description: 'Set Service to the service of the URL, or choose the entity By ID.' },
		);
	}

	if (!credentials || parts.sapClients.length === 0) return;
	const credentialClient = String(credentials.sapClient ?? '').trim();
	const foreign = parts.sapClients.find((client) => client.trim() !== credentialClient);
	if (foreign === undefined) return;
	if (credentialClient) {
		throw new NodeOperationError(
			node,
			`The entity URL names SAP client ${foreign}, but the credential uses client ${credentialClient}`,
			{ description: 'Use a URL of the credential client, or choose the entity By ID.' },
		);
	}
	// Without a client in the credential, SAP uses the system default client
	if (write) {
		throw new NodeOperationError(
			node,
			`The entity URL names SAP client ${foreign}, but the credential sets no client`,
			{ description: 'Set SAP Client in the credential, or choose the entity By ID.' },
		);
	}
	context.logger?.warn(
		`SAP OData: entity URL names SAP client ${foreign}; the credential sets no client, so the request goes to the default client`,
	);
}

const isAbsoluteUrl = (value: string): boolean => /^https?:\/\//i.test(value.trim());

/**
 * A number a key can be sent as: finite, and an integer only up to
 * Number.MAX_SAFE_INTEGER. A larger integer is already rounded when it gets
 * here, so it would address the neighbouring record.
 */
const isExactKeyNumber = (value: number): boolean =>
	Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));

export async function getEntitySet(
	context: IExecuteFunctions,
	itemIndex: number,
	write = false,
): Promise<string> {
	const entitySetParam = context.getNodeParameter('entitySet', itemIndex) as
		| string
		| IResourceLocatorValue;

	let entitySet: string;
	if (typeof entitySetParam === 'object' && entitySetParam !== null) {
		entitySet = entitySetParam.value || '';
		// "By URL": extract the name; an already extracted value passes through
		if (entitySetParam.mode === 'url' && isAbsoluteUrl(entitySet)) {
			const parts = parseEntityUrl(entitySet, context.getNode());
			await checkUrlTarget(context, parts, itemIndex, write);
			entitySet = parts.entitySet;
		}
	} else {
		entitySet = entitySetParam as string;
	}

	return validateEntitySetName(entitySet, context.getNode());
}

/**
 * Raw entity key from the resource locator; "By URL" takes the key from the
 * URL and checks that it names the record the request goes to (checkUrlTarget).
 */
export async function getEntityKey(
	context: IExecuteFunctions,
	itemIndex: number,
	write = false,
): Promise<string> {
	const param = context.getNodeParameter('entityKey', itemIndex) as string | IResourceLocatorValue;
	if (typeof param === 'string') return param;
	const value = param?.value ?? '';
	// A number or boolean from an expression: the declared key type decides
	// the literal, as for a key typed by hand. A V4 service sends an
	// Edm.Int64 key as a JSON number, so a key from Get Many can be rounded.
	if (typeof value === 'number' && !isExactKeyNumber(value)) {
		throw new NodeOperationError(
			context.getNode(),
			`Entity key ${value} cannot be sent as a number`,
			{
				description:
					'NaN and Infinity are no key, and integers above 9007199254740991 lose digits in JavaScript. Pass the key as a string.',
			},
		);
	}
	if (typeof value === 'number' || typeof value === 'boolean') return String(value);
	if (param?.mode !== 'url' || !isAbsoluteUrl(value)) return value;
	const parts = parseEntityUrl(value, context.getNode());
	if (parts.entityKey === undefined) {
		throw new NodeOperationError(context.getNode(), 'Entity URL contains no entity key', {
			description: "The last path segment must be EntitySet(KEY), e.g. .../Customers('ALFKI')",
		});
	}
	// The key alone would address a record of the Entity Set field, not the
	// one the URL names
	const entitySet = await getEntitySet(context, itemIndex, write);
	if (parts.entitySet !== entitySet) {
		throw new NodeOperationError(
			context.getNode(),
			`The entity URL names entity set ${parts.entitySet}, but Entity Set is ${entitySet}`,
			{ description: 'Set Entity Set to the entity set of the URL, or choose the entity By ID.' },
		);
	}
	await checkUrlTarget(context, parts, itemIndex, write);
	return parts.entityKey;
}

/**
 * The JSON object of a Data or Parameters field, given as text or as an
 * object from an expression. Both pass the same size, nesting and property
 * name checks, and a failed check throws. An array is rejected: the request
 * takes one object.
 */
export function validateAndParseJson(
	input: string | IDataObject | IDataObject[],
	fieldName: string,
	node: INode,
): IDataObject {
	const isText = typeof input === 'string';
	if (!input || (isText && input.trim() === '')) {
		throw new NodeOperationError(node, `${fieldName} cannot be empty`);
	}

	const parsed = validateJsonInput(isText ? input : JSON.stringify(input), fieldName, node);
	if (Array.isArray(parsed)) {
		throw new NodeOperationError(
			node,
			`${fieldName} must be a JSON object such as {"Name": "Value"}, not an array`,
		);
	}
	return parsed as IDataObject;
}

/**
 * Format a single key value for the given OData version.
 *
 * GUID syntax differs between versions: V2 uses guid'...'; V4 expects the bare
 * UUID without prefix or quotes. Already-quoted values, typed literals
 * (datetime'…', time'…' …) pass through. Any other value of a key declared
 * as Edm.String is quoted. Digits and V2 suffixed numbers such as 123L are a
 * number only for a numeric declared type and are quoted otherwise. Inside a
 * composite key the value was written as a literal, so unquoted dates, times
 * and booleans pass through as well; a simple key keeps the convenience rule
 * and quotes them. Everything else is treated as a string key and quoted.
 */
function formatKeyValue(
	value: string,
	version: 'v2' | 'v4',
	composite = false,
	declaredType?: string,
): string {
	const prefixedMatch = value.match(GUID_PREFIXED_REGEX);
	if (prefixedMatch) {
		return version === 'v4' ? prefixedMatch[1] : value;
	}

	if (/^'.*'$/.test(value)) return value;

	if (TYPED_KEY_LITERAL_REGEX.test(value)) return value;

	// A declared string is quoted whatever the value looks like: 100D, 1e5,
	// true, a date or a GUID
	if (declaredType === 'Edm.String') return `'${decodePlus(value)}'`;

	if (GUID_REGEX.test(value)) {
		return version === 'v4' ? value : `guid'${value}'`;
	}

	// SAP numbers and codes are mostly Edm.String: digits, and V2 suffixed
	// numbers such as 100D or 123L, are a number only when $metadata declares
	// a numeric key property
	if (DIGITS_REGEX.test(value) || (version === 'v2' && SUFFIXED_NUMBER_REGEX.test(value))) {
		return declaredType !== undefined && NUMERIC_KEY_TYPES.has(declaredType) ? value : `'${value}'`;
	}

	if (composite && isUnquotedKeyLiteral(value)) return value;

	return `'${value}'`;
}

/**
 * Percent-encode the content of a quoted key literal so that ?, &, #, %, /,
 * commas and spaces reach the server as part of the key instead of being
 * read as URL syntax. The OData syntax around it stays: quotes,
 * the guid'…' prefix and '' escaping, since encodeURIComponent leaves the
 * apostrophe alone. Typed literals (datetimeoffset'…') and bare literals
 * (2026-12-31T10:00:00+01:00) are restricted to digits and date/time
 * characters by validation, so only '+' is encoded there; it would otherwise
 * be read as a space.
 */
function encodeKeyLiteral(literal: string): string {
	if (TYPED_KEY_LITERAL_REGEX.test(literal) || isUnquotedKeyLiteral(literal)) {
		return literal.replace(/\+/g, '%2B');
	}
	const quoted = /^([A-Za-z]*)'([\s\S]*)'$/.exec(literal);
	if (quoted) return `${quoted[1]}'${encodeURIComponent(quoted[2])}'`;
	return literal;
}

/** Split Key1='a,b',Key2='c' on commas outside quotes */
function splitCompositeKey(key: string): string[] {
	const parts: string[] = [];
	let current = '';
	let inQuotes = false;
	for (const char of key) {
		if (char === "'") inQuotes = !inQuotes;
		if (char === ',' && !inQuotes) {
			parts.push(current);
			current = '';
		} else {
			current += char;
		}
	}
	parts.push(current);
	return parts;
}

/** Declared Edm types of the key properties of an entity set, by property name */
export type KeyTypes = Record<string, string>;

const DIGITS_REGEX = /^\d+(\.\d+)?$/;

/** A key value that may be a number: digits, or a V2 number with type suffix (123L, 1.5M, 1.5D, 1.5F) */
const isNumberLike = (value: string): boolean =>
	DIGITS_REGEX.test(value) || SUFFIXED_NUMBER_REGEX.test(value);

/** Key types whose literal is a bare number */
const NUMERIC_KEY_TYPES = new Set([
	'Edm.Byte',
	'Edm.SByte',
	'Edm.Int16',
	'Edm.Int32',
	'Edm.Int64',
	'Edm.Decimal',
	'Edm.Double',
	'Edm.Single',
]);

/**
 * Name and value of each part of a key; a simple key has one part without a
 * name. Name and value are trimmed as validateCompositeKey trims them, so
 * ID=1, Year=2024 finds the type of Year and sends no space in the URL.
 */
function keyParts(key: string): Array<[string, string]> {
	return splitCompositeKey(key).map((part) => {
		const separator = part.indexOf('=');
		return separator === -1
			? ['', part]
			: [part.slice(0, separator).trim(), part.slice(separator + 1).trim()];
	});
}

/**
 * Types for a key taken from an entity URL when $metadata cannot be read.
 * The URL holds literals, so digits or a suffixed number written without
 * quotes are a number.
 */
function typesAsWritten(key: string): KeyTypes {
	return Object.fromEntries(
		keyParts(key).map(([name, value]) => [name, isNumberLike(value) ? 'Edm.Int32' : '']),
	);
}

function isKeyFromUrl(context: IExecuteFunctions, itemIndex: number): boolean {
	const param = context.getNodeParameter('entityKey', itemIndex, '') as
		| string
		| IResourceLocatorValue;
	return typeof param === 'object' && param?.mode === 'url' && isAbsoluteUrl(param.value ?? '');
}

/** Versions in which a single key type has an unquoted literal; V2 writes dates and times with a prefix */
const SINGLE_KEY_VERSIONS: Record<string, Array<'v2' | 'v4'>> = {
	'Edm.Date': ['v4'],
	'Edm.DateTimeOffset': ['v4'],
	'Edm.TimeOfDay': ['v4'],
	'Edm.Boolean': ['v2', 'v4'],
};

/** A '+' offset may already arrive percent-encoded */
const decodePlus = (value: string): string => value.replace(/%2B/gi, '+');

/**
 * Declared types of the key properties of an entity set, when the key
 * holds an unquoted value that looks like a number, date, time, timestamp,
 * boolean or GUID. Only then is $metadata consulted; any other key costs no
 * lookup. Returns undefined without a schema or without a plain
 * key; a key from an entity URL then keeps its digits as written. A key
 * property whose type cannot be read has an empty type.
 */
export async function declaredKeyTypes(
	context: IExecuteFunctions,
	itemIndex: number,
	entitySet: string,
	key: unknown,
): Promise<KeyTypes | undefined> {
	if (typeof key !== 'string') return undefined;
	const value = decodePlus(key.normalize('NFC'));
	const parts = keyParts(value).map(([, part]) => part);
	if (!parts.some((part) => isUnquotedKeyLiteral(part) || GUID_REGEX.test(part))) return undefined;
	const fallback =
		parts.some(isNumberLike) && isKeyFromUrl(context, itemIndex)
			? typesAsWritten(value)
			: undefined;
	const schema = await resolveSchema(context, itemIndex);
	const typeRef = schema?.entitySets[entitySet];
	const type = schema && typeRef ? resolveStructuredType(schema, typeRef) : undefined;
	if (!schema || !type) return fallback;
	const keys = lookupKeyProperties(schema, type);
	if (keys.length === 0) return fallback;
	return Object.fromEntries(keys.map((name) => [name, lookupProperty(schema, type, name) ?? '']));
}

/**
 * Validate and format an entity key for the given OData version.
 *
 * Composite keys (Key1='A',Key2=guid'…') are split and each value is formatted
 * for the target version, so a GUID inside a composite key gets the same
 * treatment as a standalone one. keyTypes are the declared types of the key
 * properties (declaredKeyTypes): a value in the literal form of its declared
 * type is sent unquoted; without a type such a value is quoted as a string.
 */
export function validateAndFormatKey(
	key: string | IDataObject,
	node: INode,
	version: 'v2' | 'v4',
	keyTypes?: KeyTypes,
): string {
	if (!key) {
		throw new NodeOperationError(node, 'Entity key is required');
	}

	// A simple key takes the type of the sole key property
	const declared = Object.values(keyTypes ?? {});
	const keyType = declared.length === 1 ? declared[0] : undefined;

	if (typeof key === 'string') {
		const value = decodePlus(key.normalize('NFC'));
		// Double quotes are no OData literal; sent on they would become part
		// of the key value ('%22abc%22'), so they are rejected with a hint
		//. A value that really contains a double quote goes through
		// the object form.
		if (/^"[\s\S]*"$/.test(value)) {
			throw new NodeOperationError(
				node,
				`Entity key ${value} uses double quotes, which are not an OData literal. Use single quotes ('ABC') or pass the key as an object.`,
			);
		}
		if (isSingleKeyLiteral(value)) {
			// The whole value matches a strict literal form, so it carries no
			// URL syntax; the type alone never bypasses this check
			const unquoted =
				keyType !== undefined &&
				SINGLE_KEY_VERSIONS[keyType]?.includes(version) &&
				SINGLE_KEY_LITERAL_FORMS[keyType]?.test(value);
			return unquoted ? value.replace(/\+/g, '%2B') : `'${encodeURIComponent(value)}'`;
		}
	}

	if (typeof key !== 'string') {
		// Object form: the JavaScript type decides the literal. A string is sent
		// as an Edm.String literal even when it holds only digits or a UUID,
		// since the Edm type of a key is not known here and a numeric string
		// such as a business partner '1000000' is the common case. Only a
		// typed literal written out by the caller (guid'…', datetime'…') passes
		// through, with the GUID spelling translated per version. Numbers and
		// booleans are sent unquoted. A name goes into the URL as it is, so it
		// must be a plain property name: ) or / would change the URL.
		const keyParts = Object.entries(key).map(([k, v]) => {
			if (!/^\w+$/.test(k)) {
				throw new NodeOperationError(node, `Invalid key name in entity key: ${k}`, {
					description: 'Key names may only contain letters, digits and underscores',
				});
			}
			if (typeof v === 'string') {
				if (GUID_PREFIXED_REGEX.test(v) || TYPED_KEY_LITERAL_REGEX.test(v)) {
					return `${k}=${encodeKeyLiteral(formatKeyValue(v, version))}`;
				}
				const escaped = v.replace(/'/g, "''");
				return `${k}='${encodeURIComponent(escaped)}'`;
			}
			// Any other value goes into the URL as it is, so it must be a plain
			// literal: an array or object would change the URL
			if (!(typeof v === 'number' && isExactKeyNumber(v)) && typeof v !== 'boolean') {
				throw new NodeOperationError(node, `Invalid key value in entity key: ${k}`, {
					description:
						'Key values may only be strings, finite numbers or booleans. Integers above 9007199254740991 lose digits in JavaScript; pass such a key as a string.',
				});
			}
			return `${k}=${v}`;
		});

		if (keyParts.length === 0) {
			throw new NodeOperationError(node, 'Entity key object cannot be empty');
		}
		return keyParts.join(',');
	}

	const validated = validateEntityKey(key, node);

	// Composite keys are Name=value pairs; a quoted or guid literal containing
	// '=' (e.g. 'A=B') is a simple key
	const isComposite =
		validated.includes('=') && !/^['"]/.test(validated) && !/^guid'/i.test(validated);
	if (isComposite) {
		// Validation makes sure every part has a name
		return keyParts(validated)
			.map(
				([name, value]) =>
					`${name}=${encodeKeyLiteral(formatKeyValue(value, version, true, keyTypes?.[name]))}`,
			)
			.join(',');
	}

	return encodeKeyLiteral(formatKeyValue(validated, version, false, keyType));
}

/** Where a response came from; selects its declared type */
export interface ITypeTarget {
	entitySet?: string;
	functionName?: string;
	/** Declared return type of a bound operation */
	returnTypeRef?: string;
}

async function resolveTypeRef(
	context: IExecuteFunctions,
	itemIndex: number,
	target: ITypeTarget,
): Promise<{ schema: IODataSchema; typeRef: string } | null> {
	const schema = await resolveSchema(context, itemIndex);
	if (!schema) return null;
	const typeRef =
		target.returnTypeRef ??
		(target.entitySet
			? schema.entitySets[target.entitySet]
			: target.functionName
				? schema.returnTypes[target.functionName]
				: undefined);
	return typeRef ? { schema, typeRef } : null;
}

function convertWithType(result: unknown, typeRef: string, schema: IODataSchema): unknown {
	// A scalar operation result still wrapped in V4 { value } beside other
	// properties; callResultItems unwraps the V2 { <Name> } wrapper before this
	if (
		typeRef.startsWith('Edm.') &&
		result &&
		typeof result === 'object' &&
		!Array.isArray(result)
	) {
		const wrapped = { ...(result as Record<string, unknown>) };
		if ('value' in wrapped) wrapped.value = convertTyped(wrapped.value, typeRef, schema);
		return wrapped;
	}
	return convertTyped(result, typeRef, schema);
}

/**
 * Apply the node's data options to a response. Numeric strings and
 * SAP date and time strings convert by their declared Edm type: the
 * schema is fetched lazily, only when the data holds such strings and
 * convertDataTypes is on. An Edm.String keeps its text. Without a schema
 * numeric strings stay strings and dates and times convert by their shape.
 * Only the schema lookup may fail quietly, so the rows still come back when
 * $metadata cannot be read; any other error throws.
 */
export async function applyTypeConversion(
	data: unknown,
	context: IExecuteFunctions,
	itemIndex: number,
	target?: ITypeTarget,
): Promise<unknown> {
	const opts = context.getNodeParameter('advancedOptions', itemIndex, {}) as IDataObject;

	let result: unknown = data;
	if (opts.convertDataTypes !== false) {
		const needsType = target && (hasNumericStrings(result) || hasSapDateOrTimeStrings(result));
		let typed: Awaited<ReturnType<typeof resolveTypeRef>> = null;
		if (needsType) {
			try {
				typed = await resolveTypeRef(context, itemIndex, target);
			} catch {
				typed = null;
			}
		}
		result = typed
			? convertWithType(result, typed.typeRef, typed.schema)
			: convertDataTypes(result);
	}
	if (opts.removeMetadata !== false) {
		result = removeMetadata(result);
	}
	return unwrapNavigationProperties(result);
}

/**
 * Prepare a V2 Create or Update body by the declared types of the entity
 * type: ISO datetimes and HH:MM:SS times convert only for Edm.DateTime,
 * Edm.DateTimeOffset and Edm.Time, numbers become strings for Edm.Decimal
 * and Edm.Int64; text stays text. Every V2 write reads the schema, because a
 * number does not show its declared type. Without a schema, or when the
 * entity set has no resolvable type, the body is sent as given: its shape
 * does not tell the version, and a V4 service must not get V2 literals.
 * Independent of the Convert SAP Data Types output option.
 */
export async function prepareV2WriteData(
	data: IDataObject,
	context: IExecuteFunctions,
	itemIndex: number,
	entitySet: string,
): Promise<IDataObject> {
	const schema = await resolveSchema(context, itemIndex);
	const typeRef = schema?.entitySets[entitySet];
	if (schema && typeRef && resolveStructuredType(schema, typeRef)) {
		try {
			return convertToSapV2Typed(data, typeRef, schema) as IDataObject;
		} catch (error) {
			if (!(error instanceof UnsafeInt64Error)) throw error;
			throw new NodeOperationError(context.getNode(), error.message, {
				itemIndex,
				description:
					'Integers above 9007199254740991 lose digits in JavaScript before they are sent. Pass the value as a string.',
			});
		}
	}
	context.logger?.debug(`SAP OData: no $metadata type for ${entitySet}, the body is sent as given`);
	return data;
}

export function buildResourcePath(entitySet: string, entityKey?: string): string {
	let path = `/${entitySet}`;
	if (entityKey) {
		path += `(${entityKey})`;
	}
	return path;
}

/**
 * The result of a write or call answer: the V4 value, the V2 d (or its
 * results), else the answer as it is. Any value comes back as it is when it
 * is no object, so the result is unknown.
 */
export function extractResult(response: unknown): unknown {
	if (!isRecord(response)) return response;

	if ('value' in response) return unwrapV4Value(response);

	const { d } = response;
	if (d && typeof d === 'object') {
		return isRecord(d) && d.results ? d.results : d;
	}

	return response;
}

export function getQueryOptions(context: IExecuteFunctions, itemIndex: number): IDataObject {
	const options = context.getNodeParameter('options', itemIndex, {}) as IODataQueryOptions;
	return buildODataQuery(options, context.getNode());
}
