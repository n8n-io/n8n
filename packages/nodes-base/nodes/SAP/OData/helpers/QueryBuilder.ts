/**
 * QueryBuilder - OData Query Construction
 * Handles building and normalizing OData query parameters
 */

import type { IDataObject, INode } from 'n8n-workflow';
import { safeRegex } from 'n8n-workflow';
import type { IODataQueryOptions } from '../types';
import { validateODataFilter } from './SecurityUtils';

/**
 * Normalize OData query options to support both $ prefix and non-prefix keys
 * UI uses 'filter', 'select' etc. but OData spec requires '$filter', '$select'
 *
 * @param options - Query options with or without $ prefix
 * @returns Normalized options with $ prefix
 * @private
 */
const ODATA_PARAMS = new Set([
	'filter',
	'select',
	'expand',
	'orderby',
	'top',
	'skip',
	'count',
	'search',
	'apply',
]);
// $format, $inlinecount and $skiptoken are not taken from the options: the
// node asks for JSON itself, turns Count into $inlinecount for V2, and the
// paging follows the skip tokens of the server's next links

export function normalizeODataOptions(
	options: IODataQueryOptions | Record<string, unknown>,
): IODataQueryOptions {
	const normalized: Record<string, unknown> = {};

	for (const [key, value] of Object.entries(options)) {
		if (value !== undefined && value !== null && value !== '') {
			if (key.startsWith('$')) {
				normalized[key] = value;
			} else if (ODATA_PARAMS.has(key.toLowerCase())) {
				normalized[`$${key}`] = value;
			}
		}
	}

	return normalized as IODataQueryOptions;
}

/**
 * Build OData query parameters with security validation
 * Supports both '$filter' and 'filter' style parameters for compatibility
 *
 * @param options - OData query options
 * @returns Query parameter object ready for HTTP request
 *
 * @example
 * buildODataQuery({
 *   $filter: "Name eq 'John'",
 *   $select: ['Name', 'Age'],
 *   $top: 10
 * })
 * // Returns: { $filter: "Name eq 'John'", $select: "Name,Age", $top: 10 }
 */

export function buildODataQuery(options: IODataQueryOptions, node?: INode): IDataObject {
	// Normalize options to ensure $ prefix
	const normalizedOptions = normalizeODataOptions(options);
	const query: IDataObject = {};

	if (normalizedOptions.$filter) {
		if (node) {
			validateODataFilter(normalizedOptions.$filter as string, node);
		}
		query.$filter = normalizedOptions.$filter;
	}

	if (normalizedOptions.$select) {
		query.$select = Array.isArray(normalizedOptions.$select)
			? normalizedOptions.$select.join(',')
			: normalizedOptions.$select;
	}

	if (normalizedOptions.$expand) {
		query.$expand = Array.isArray(normalizedOptions.$expand)
			? normalizedOptions.$expand.join(',')
			: normalizedOptions.$expand;
	}

	if (normalizedOptions.$orderby) {
		query.$orderby = normalizedOptions.$orderby;
	}

	// 0 is a valid $top (no rows) and $skip; empty values are already dropped
	if (normalizedOptions.$top !== undefined) {
		query.$top = normalizedOptions.$top;
	}

	if (normalizedOptions.$skip !== undefined) {
		query.$skip = normalizedOptions.$skip;
	}

	// Expressions deliver strings: "true" counts as true, anything else
	// (false, "false", empty) means no count request
	if (
		normalizedOptions.$count === true ||
		String(normalizedOptions.$count ?? '')
			.trim()
			.toLowerCase() === 'true'
	) {
		query.$count = true;
	}

	if (normalizedOptions.$search) {
		query.$search = normalizedOptions.$search;
	}

	if (normalizedOptions.$apply) {
		query.$apply = normalizedOptions.$apply;
	}

	return query;
}

/**
 * Parse OData $metadata XML to extract EntitySet names
 *
 * @param metadataXml - Raw XML string from $metadata endpoint
 * @returns Sorted array of EntitySet names
 *
 * @example
 * parseMetadataForEntitySets(xml)
 * // Returns: ['CustomerSet', 'ProductSet', 'SalesOrderSet']
 */
export function parseMetadataForEntitySets(metadataXml: string): string[] {
	const entitySets: string[] = [];

	// Simple regex-based XML parsing for EntitySet elements
	// Matches: <EntitySet Name="ProductSet" ...>
	const entitySetRegex = /<EntitySet\s+Name="([^"]+)"/g;
	let match;

	while ((match = entitySetRegex.exec(metadataXml)) !== null) {
		entitySets.push(match[1]);
	}

	return entitySets.sort();
}

/**
 * Parsed callable entry from OData $metadata
 * Covers V2 FunctionImports and V4 Actions/Functions
 */
export interface IODataCallable {
	name: string;
	type: 'FunctionImport' | 'Action' | 'Function';
	httpMethod?: 'GET' | 'POST';
	/** Declared parameters, when the definition names any */
	parameters?: IOperationParameter[];
}

/**
 * Longest attribute text of a tag that is read. The attribute regex takes
 * quadratic time on a long text without a closing quote; real tags stay far
 * below (246 characters in the S/4 Business Partner $metadata).
 */
const MAX_ATTRIBUTE_TEXT = 4096;

function xmlAttributes(text: string): Record<string, string> {
	const attributes: Record<string, string> = Object.create(null);
	if (text.length > MAX_ATTRIBUTE_TEXT) return attributes;
	const pattern = /([\w:.-]+)\s*=\s*(["'])(.*?)\2/g;
	let match;
	while ((match = pattern.exec(text)) !== null) {
		attributes[match[1]] = match[3];
	}
	return attributes;
}

/** Declared parameters of a V2 import or a V4 definition, type reference as written */
function callableParameters(body: string): IOperationParameter[] {
	return xmlElements(body, 'Parameter')
		.filter((parameter) => parameter.attrs.Name && parameter.attrs.Type)
		.map((parameter) => ({
			name: parameter.attrs.Name,
			type: parameter.attrs.Type,
			nullable: !/^false$/i.test(parameter.attrs.Nullable ?? ''),
			optional: /Term="(?:[\w.]+\.)?OptionalParameter"/.test(parameter.body),
		}));
}

/**
 * Extract V2 imports and V4 imports referencing local unbound definitions,
 * with their declared parameters. V4 operations are invoked by their public
 * import names, not definition names.
 */
export function parseMetadataForCallables(metadataXml: string): IODataCallable[] {
	// Read local CSDL only; no external references or XML entities are expanded.
	// Through safeRegex: with unclosed comment markers the strip is quadratic
	const xml = safeRegex.replace(
		'<!--[\\s\\S]*?-->|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>',
		metadataXml,
		'g',
		'',
	);
	// Unbound definitions by kind and qualified name; the first overload names the parameters
	const unbound = new Map<string, IOperationParameter[]>();
	for (const schema of xmlElements(xml, 'Schema')) {
		for (const kind of ['Function', 'Action'] as const) {
			for (const definition of xmlElements(schema.body, kind)) {
				const { Name, IsBound } = definition.attrs;
				if (!Name || /^(true|1)$/i.test(IsBound || '')) continue;
				for (const qualifier of [schema.attrs.Namespace, schema.attrs.Alias]) {
					const key = `${kind}:${qualifier}.${Name}`;
					if (qualifier && !unbound.has(key)) unbound.set(key, callableParameters(definition.body));
				}
			}
		}
	}

	const callables: IODataCallable[] = [];
	const seen = new Set<string>();
	for (const kind of ['FunctionImport', 'ActionImport'] as const) {
		for (const entry of xmlElements(xml, kind)) {
			const attrs = entry.attrs;
			if (!attrs.Name || seen.has(attrs.Name)) continue;
			const type =
				kind === 'ActionImport' ? 'Action' : attrs.Function ? 'Function' : 'FunctionImport';
			const parameters =
				type === 'FunctionImport'
					? callableParameters(entry.body)
					: unbound.get(`${type}:${attrs[type]}`);
			if (parameters === undefined) continue;
			const callable: IODataCallable = { name: attrs.Name, type };
			if (parameters.length > 0) callable.parameters = parameters;
			if (type === 'FunctionImport') {
				const method = Object.entries(attrs).find(
					([key]) => key === 'HttpMethod' || key.endsWith(':HttpMethod'),
				)?.[1];
				if (method === 'GET' || method === 'POST') callable.httpMethod = method;
			}
			seen.add(attrs.Name);
			callables.push(callable);
		}
	}
	return callables.sort((a, b) => a.name.localeCompare(b.name));
}

/** A non-binding parameter of a bound V4 operation */
export interface IOperationParameter {
	name: string;
	/** Namespace-qualified type reference, Collection(...) kept */
	type: string;
	nullable: boolean;
	/** Annotated Core.OptionalParameter: may be omitted */
	optional: boolean;
}

/** A bound V4 action or function */
export interface IBoundOperation {
	kind: 'Action' | 'Function';
	name: string;
	namespace: string;
	qualifiedName: string;
	/** Type of the binding parameter, namespace-qualified: NS.Type or Collection(NS.Type) */
	bindingType: string;
	parameters: IOperationParameter[];
	returnType?: string;
}

/** Elements of one name with their attributes and body, any namespace prefix */
function xmlElements(
	xml: string,
	name: string,
): Array<{ attrs: Record<string, string>; body: string }> {
	const pattern = `<(?:[\\w.-]+:)?${name}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}\\s*>)`;
	return safeRegex
		.matchAll(pattern, xml, 'g')
		.map((match) => ({ attrs: xmlAttributes(match[1]), body: match[2] ?? '' }));
}

/**
 * Bound V4 actions and functions of the local metadata document. Type
 * references are resolved from schema aliases to namespaces, keeping
 * Collection(...); the first parameter is the binding parameter.
 */
export function parseMetadataForBoundOperations(metadataXml: string): IBoundOperation[] {
	// Through safeRegex: with unclosed comment markers the strip is quadratic
	const xml = safeRegex.replace(
		'<!--[\\s\\S]*?-->|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>',
		metadataXml,
		'g',
		'',
	);
	const schemas = xmlElements(xml, 'Schema');
	const aliases: Record<string, string> = {};
	for (const schema of schemas) {
		if (schema.attrs.Alias && schema.attrs.Namespace)
			aliases[schema.attrs.Alias] = schema.attrs.Namespace;
	}
	const qualify = (ref: string): string => {
		const collection = /^Collection\((.+)\)$/.exec(ref.trim());
		if (collection) return `Collection(${qualify(collection[1])})`;
		const name = ref.trim();
		const dot = name.lastIndexOf('.');
		if (dot <= 0) return name;
		const prefix = name.slice(0, dot);
		return aliases[prefix] ? `${aliases[prefix]}.${name.slice(dot + 1)}` : name;
	};

	const operations: IBoundOperation[] = [];
	for (const schema of schemas) {
		const namespace = schema.attrs.Namespace;
		if (!namespace) continue;
		for (const kind of ['Function', 'Action'] as const) {
			for (const definition of xmlElements(schema.body, kind)) {
				const name = definition.attrs.Name;
				if (!name || !/^(true|1)$/i.test(definition.attrs.IsBound || '')) continue;
				const parameters = xmlElements(definition.body, 'Parameter').filter(
					(parameter) => parameter.attrs.Name && parameter.attrs.Type,
				);
				if (parameters.length === 0) continue;
				const returnType = xmlElements(definition.body, 'ReturnType')[0]?.attrs.Type;
				operations.push({
					kind,
					name,
					namespace,
					qualifiedName: `${namespace}.${name}`,
					bindingType: qualify(parameters[0].attrs.Type),
					parameters: parameters.slice(1).map((parameter) => ({
						name: parameter.attrs.Name,
						type: qualify(parameter.attrs.Type),
						nullable: !/^false$/i.test(parameter.attrs.Nullable ?? ''),
						optional: /Term="(?:[\w.]+\.)?OptionalParameter"/.test(parameter.body),
					})),
					...(returnType ? { returnType: qualify(returnType) } : {}),
				});
			}
		}
	}
	return operations;
}

/** OData version of a metadata document, from the Edmx Version attribute */
export function metadataVersion(metadataXml: string): 'v2' | 'v4' | undefined {
	// Through safeRegex: with many <Edmx openings and no closing > the search
	// rescans the rest of the text for each of them
	const version = safeRegex.exec(
		'<(?:[\\w.-]+:)?Edmx\\b[^>]*\\bVersion\\s*=\\s*["\']([\\d.]+)["\']',
		metadataXml,
	)?.[1];
	if (!version) return undefined;
	return version.startsWith('4') ? 'v4' : 'v2';
}
