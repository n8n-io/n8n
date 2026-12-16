/**
 * MetadataSchema - declared Edm types from OData $metadata (CSDL V2 and V4)
 *
 * A response value alone cannot tell an Edm.String key such as "420020"
 * from a Decimal amount "175.50", so type conversion follows the service
 * schema. The schema is parsed from the $metadata XML and cached in memory
 * per service and credential identity; nothing is written to workflow
 * static data.
 */

import { createHash } from 'crypto';
import { OperationalError } from '@n8n/errors';
import { safeRegex } from 'n8n-workflow';
import type { IExecuteFunctions, ILoadOptionsFunctions } from 'n8n-workflow';
import { METADATA_CACHE_TTL } from '../constants';
import { connectionIdentity, getSapCredentialInfo } from './CredentialResolver';
import { resolveServicePath } from './ServicePathResolver';
import type { IBoundOperation, IODataCallable } from './QueryBuilder';
import {
	metadataVersion,
	parseMetadataForBoundOperations,
	parseMetadataForCallables,
	parseMetadataForEntitySets,
} from './QueryBuilder';

export type SchemaContext = IExecuteFunctions | ILoadOptionsFunctions;

/** Fetches the $metadata document of a service path, supplied by the transport layer; the item selects the connection options */
export type MetadataFetch = (
	context: SchemaContext,
	servicePath: string,
	itemIndex?: number,
) => Promise<unknown>;

/** Facets of a declared property, for the Metadata resource */
export interface IPropertyFacets {
	nullable: boolean;
	maxLength?: number;
	precision?: number;
	scale?: number | 'variable';
}

export interface IEdmStructuredType {
	/** Property name → declared type reference (Edm.*, Namespace.Type or Collection(...)) */
	properties: Record<string, string>;
	/** Property name → facets; absent for types parsed from documents without them */
	facets?: Record<string, IPropertyFacets>;
	/** Navigation property name → target type reference */
	navigation: Record<string, string>;
	baseType?: string;
	/**
	 * Key property names when the type declares a key; empty when the key
	 * uses a path or an alias and so names no plain property
	 */
	keys?: string[];
}

export interface IODataSchema {
	namespaces: string[];
	/** Alias → namespace */
	aliases: Record<string, string>;
	/** Qualified name → entity or complex type */
	types: Record<string, IEdmStructuredType>;
	/** Entity set name → entity type reference */
	entitySets: Record<string, string>;
	/** Function/action import name → return type reference */
	returnTypes: Record<string, string>;
}

interface IXmlElement {
	attrs: Record<string, string>;
	body: string;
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

/** All elements of one name (any namespace prefix), self-closing or with a body */
function elements(xml: string, name: string): IXmlElement[] {
	const pattern = `<(?:[\\w.-]+:)?${name}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}\\s*>)`;
	return safeRegex
		.matchAll(pattern, xml, 'g')
		.map((match) => ({ attrs: xmlAttributes(match[1]), body: match[2] ?? '' }));
}

const COLLECTION = /^Collection\((.+)\)$/;

export function collectionItemType(typeRef: string): string | null {
	const match = COLLECTION.exec(typeRef.trim());
	return match ? match[1] : null;
}

/** Resolve an alias-qualified or unqualified type name to its namespace-qualified form */
export function qualifyTypeName(schema: IODataSchema, ref: string): string {
	const name = collectionItemType(ref) ?? ref.trim();
	const dot = name.lastIndexOf('.');
	if (dot > 0) {
		const prefix = name.slice(0, dot);
		const alias = schema.aliases[prefix];
		return alias ? `${alias}.${name.slice(dot + 1)}` : name;
	}
	// Unqualified reference: the first namespace that declares the type
	for (const namespace of schema.namespaces) {
		if (schema.types[`${namespace}.${name}`]) return `${namespace}.${name}`;
	}
	return name;
}

export function resolveStructuredType(
	schema: IODataSchema,
	ref: string,
): IEdmStructuredType | undefined {
	return schema.types[qualifyTypeName(schema, ref)];
}

/** Declared type of a property or navigation property, following BaseType */
export function lookupProperty(
	schema: IODataSchema,
	type: IEdmStructuredType,
	name: string,
): string | undefined {
	let current: IEdmStructuredType | undefined = type;
	for (let depth = 0; current && depth < 10; depth++) {
		const declared = current.properties[name] ?? current.navigation[name];
		if (declared) return declared;
		current = current.baseType ? resolveStructuredType(schema, current.baseType) : undefined;
	}
	return undefined;
}

/** A declared property with its owner, for listings of a type including its base types */
export interface IDeclaredProperty {
	name: string;
	type: string;
	facets?: IPropertyFacets;
	/** Qualified name of the type that declares it, when inherited */
	declaredBy?: string;
}

/**
 * All properties (or navigation properties) of a type including its base
 * types, base types first; a derived type's declaration wins over a base
 * type's declaration of the same name
 */
export function listProperties(
	schema: IODataSchema,
	type: IEdmStructuredType,
	kind: 'properties' | 'navigation' = 'properties',
): IDeclaredProperty[] {
	const chain: Array<{ type: IEdmStructuredType; name?: string }> = [];
	let current: IEdmStructuredType | undefined = type;
	let name: string | undefined;
	for (let depth = 0; current && depth < 10; depth++) {
		chain.unshift({ type: current, name });
		name = current.baseType ? qualifyTypeName(schema, current.baseType) : undefined;
		current = name ? schema.types[name] : undefined;
	}
	const listed = new Map<string, IDeclaredProperty>();
	for (const entry of chain) {
		for (const [property, typeRef] of Object.entries(entry.type[kind])) {
			listed.set(property, {
				name: property,
				type: typeRef,
				...(kind === 'properties' && entry.type.facets?.[property]
					? { facets: entry.type.facets[property] }
					: {}),
				...(entry.name ? { declaredBy: entry.name } : {}),
			});
		}
	}
	return [...listed.values()];
}

/** Key property names of an entity type, from the first type in the BaseType chain that declares a key */
export function lookupKeyProperties(schema: IODataSchema, type: IEdmStructuredType): string[] {
	let current: IEdmStructuredType | undefined = type;
	for (let depth = 0; current && depth < 10; depth++) {
		if (current.keys) return current.keys;
		current = current.baseType ? resolveStructuredType(schema, current.baseType) : undefined;
	}
	return [];
}

/**
 * A lookup map for names read from $metadata. Without a prototype, a name such
 * as constructor or __proto__ is an ordinary key: a read finds only what the
 * document declared, and a write never touches Object.prototype.
 */
function nameMap<T>(): Record<string, T> {
	return Object.create(null) as Record<string, T>;
}

/**
 * Parse CSDL into the type information needed for response conversion.
 * Reads the local document only: no references, entities or includes are
 * expanded. Returns null for anything that is not a schema document.
 */
export function parseMetadataSchema(metadataXml: unknown): IODataSchema | null {
	if (typeof metadataXml !== 'string' || !/<(?:[\w.-]+:)?Schema\b/.test(metadataXml)) return null;
	// Through safeRegex: with unclosed comment markers the strip is quadratic
	const xml = safeRegex.replace(
		'<!--[\\s\\S]*?-->|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>',
		metadataXml,
		'g',
		'',
	);
	const schema: IODataSchema = {
		namespaces: [],
		aliases: nameMap(),
		types: nameMap(),
		entitySets: nameMap(),
		returnTypes: nameMap(),
	};
	// V2 associations: qualified name → role → end
	const associations = nameMap<Record<string, { type: string; multiplicity: string }>>();
	const v2Navigations: Array<{
		owner: string;
		name: string;
		relationship: string;
		toRole: string;
	}> = [];
	// V4 function/action definitions: qualified name → return type
	const definitions = nameMap<string>();
	const imports: Array<{ name: string; ref: string }> = [];

	for (const schemaElement of elements(xml, 'Schema')) {
		const namespace = schemaElement.attrs.Namespace;
		if (!namespace) continue;
		schema.namespaces.push(namespace);
		if (schemaElement.attrs.Alias) schema.aliases[schemaElement.attrs.Alias] = namespace;

		for (const kind of ['EntityType', 'ComplexType']) {
			for (const typeElement of elements(schemaElement.body, kind)) {
				if (!typeElement.attrs.Name) continue;
				const qualified = `${namespace}.${typeElement.attrs.Name}`;
				const type: IEdmStructuredType = { properties: nameMap(), navigation: nameMap() };
				if (typeElement.attrs.BaseType) type.baseType = typeElement.attrs.BaseType;
				const keyElement = elements(typeElement.body, 'Key')[0];
				if (keyElement) {
					const refs = elements(keyElement.body, 'PropertyRef');
					const plain = refs.every(
						(ref) => ref.attrs.Name && !ref.attrs.Alias && !ref.attrs.Name.includes('/'),
					);
					type.keys = plain ? refs.map((ref) => ref.attrs.Name) : [];
				}
				for (const property of elements(typeElement.body, 'Property')) {
					if (!property.attrs.Name || !property.attrs.Type) continue;
					type.properties[property.attrs.Name] = property.attrs.Type;
					const facets: IPropertyFacets = {
						nullable: !/^false$/i.test(property.attrs.Nullable ?? ''),
					};
					if (/^\d+$/.test(property.attrs.MaxLength ?? ''))
						facets.maxLength = Number(property.attrs.MaxLength);
					if (/^\d+$/.test(property.attrs.Precision ?? ''))
						facets.precision = Number(property.attrs.Precision);
					if (/^\d+$/.test(property.attrs.Scale ?? '')) facets.scale = Number(property.attrs.Scale);
					else if (/^variable$/i.test(property.attrs.Scale ?? '')) facets.scale = 'variable';
					(type.facets ??= nameMap())[property.attrs.Name] = facets;
				}
				for (const navigation of elements(typeElement.body, 'NavigationProperty')) {
					if (!navigation.attrs.Name) continue;
					if (navigation.attrs.Type) {
						type.navigation[navigation.attrs.Name] = navigation.attrs.Type;
					} else if (navigation.attrs.Relationship && navigation.attrs.ToRole) {
						v2Navigations.push({
							owner: qualified,
							name: navigation.attrs.Name,
							relationship: navigation.attrs.Relationship,
							toRole: navigation.attrs.ToRole,
						});
					}
				}
				schema.types[qualified] = type;
			}
		}

		for (const association of elements(schemaElement.body, 'Association')) {
			if (!association.attrs.Name) continue;
			const ends = nameMap<{ type: string; multiplicity: string }>();
			for (const end of elements(association.body, 'End')) {
				if (end.attrs.Role && end.attrs.Type)
					ends[end.attrs.Role] = {
						type: end.attrs.Type,
						multiplicity: end.attrs.Multiplicity ?? '1',
					};
			}
			associations[`${namespace}.${association.attrs.Name}`] = ends;
		}

		for (const kind of ['Function', 'Action']) {
			for (const definition of elements(schemaElement.body, kind)) {
				const returnType = elements(definition.body, 'ReturnType')[0]?.attrs.Type;
				if (definition.attrs.Name && returnType)
					definitions[`${namespace}.${definition.attrs.Name}`] = returnType;
			}
		}

		for (const container of elements(schemaElement.body, 'EntityContainer')) {
			for (const entitySet of elements(container.body, 'EntitySet')) {
				if (entitySet.attrs.Name && entitySet.attrs.EntityType)
					schema.entitySets[entitySet.attrs.Name] = entitySet.attrs.EntityType;
			}
			for (const functionImport of elements(container.body, 'FunctionImport')) {
				if (!functionImport.attrs.Name) continue;
				if (functionImport.attrs.ReturnType) {
					schema.returnTypes[functionImport.attrs.Name] = functionImport.attrs.ReturnType;
				} else if (functionImport.attrs.Function) {
					imports.push({ name: functionImport.attrs.Name, ref: functionImport.attrs.Function });
				}
			}
			for (const actionImport of elements(container.body, 'ActionImport')) {
				if (actionImport.attrs.Name && actionImport.attrs.Action)
					imports.push({ name: actionImport.attrs.Name, ref: actionImport.attrs.Action });
			}
		}
	}

	for (const navigation of v2Navigations) {
		const end = associations[qualifyTypeName(schema, navigation.relationship)]?.[navigation.toRole];
		if (end) {
			schema.types[navigation.owner].navigation[navigation.name] =
				end.multiplicity === '*' ? `Collection(${end.type})` : end.type;
		}
	}
	for (const entry of imports) {
		const returnType = definitions[qualifyTypeName(schema, entry.ref)];
		if (returnType) schema.returnTypes[entry.name] = returnType;
	}

	return schema.namespaces.length ? schema : null;
}

/** Dropdown lists derived from the same $metadata document */
export interface IMetadataLists {
	entitySets: string[];
	callables: IODataCallable[];
	/** Bound V4 actions and functions */
	boundOperations: IBoundOperation[];
	/** From the Edmx Version attribute; undefined when it is missing */
	odataVersion?: 'v2' | 'v4';
}

interface ISchemaCacheEntry {
	schema: IODataSchema | null;
	lists?: IMetadataLists;
	expires: number;
}

/** A failed or unparseable lookup is not retried on every item */
const SCHEMA_RETRY_DELAY = 60_000;
const MAX_SCHEMA_ENTRIES = 50;

/**
 * In-memory metadata cache of this process: the parsed schema for type
 * conversion and the dropdown lists, from one $metadata document. Keyed by
 * host, service path and credential identity (type, auth method, user, API
 * key, OAuth2 client, SAP client, language) so two tenants on one host never
 * share an entry. Other n8n processes (queue mode) have their own cache and
 * rely on the TTL; Clear Cache and 404 invalidation act in this process.
 */
export class MetadataSchemaCache {
	private static entries = new Map<string, ISchemaCacheEntry>();
	/** Running fetches, with the generation they started in */
	private static inflight = new Map<
		string,
		{ promise: Promise<ISchemaCacheEntry>; generation: number }
	>();
	/** Bumped on invalidation so a fetch started before it does not refill the entry */
	private static generation = new Map<string, number>();

	static clear(): void {
		this.entries.clear();
		this.inflight.clear();
		this.generation.clear();
	}

	/** Drop every identity's entry for one connection; nothing else is touched */
	static invalidate(host: string, servicePath: string): number {
		const prefix = `${this.normalizeHost(host)}|${this.normalizePath(servicePath)}|`;
		let removed = 0;
		for (const key of [...this.entries.keys()]) {
			if (key.startsWith(prefix)) {
				this.entries.delete(key);
				removed++;
			}
		}
		for (const key of [...this.inflight.keys()]) {
			if (key.startsWith(prefix)) this.generation.set(key, (this.generation.get(key) ?? 0) + 1);
		}
		return removed;
	}

	/** Number of cached entries for a connection (tests and diagnostics) */
	static countFor(host: string, servicePath: string): number {
		const prefix = `${this.normalizeHost(host)}|${this.normalizePath(servicePath)}|`;
		return [...this.entries.keys()].filter((key) => key.startsWith(prefix)).length;
	}

	private static normalizeHost(host: string): string {
		return String(host ?? '').replace(/\/$/, '');
	}

	private static normalizePath(servicePath: string): string {
		return String(servicePath ?? '').replace(/\/$/, '');
	}

	/** Custom headers in one canonical form: names lower-case, sorted; an unparseable string as it is */
	private static headersIdentity(headers: unknown): string {
		if (headers === undefined || headers === null || headers === '') return '';
		let parsed: unknown = headers;
		if (typeof headers === 'string') {
			try {
				parsed = JSON.parse(headers);
			} catch {
				return headers.trim();
			}
		}
		if (typeof parsed !== 'object' || parsed === null) return String(parsed);
		return JSON.stringify(
			Object.entries(parsed as Record<string, unknown>)
				.map(([name, value]) => [name.toLowerCase(), String(value)])
				.sort(([a], [b]) => a.localeCompare(b)),
		);
	}

	/**
	 * Cache key and normalized path. An explicit path is used as given (the
	 * editor passes it from getCurrentNodeParameter); otherwise the item's
	 * node parameter is resolved. Without a host or path there is no key.
	 * The identity covers the connection (connectionIdentity) and the request
	 * options that can select another service context (language, custom
	 * headers).
	 */
	private static async locate(
		context: SchemaContext,
		itemIndex?: number,
		servicePath?: string,
	): Promise<{ key: string; path: string } | null> {
		try {
			const info = await getSapCredentialInfo(context, itemIndex);
			const { credentials } = info;
			const host = this.normalizeHost(String(credentials.host ?? ''));
			if (!host) return null;
			let path = servicePath;
			if (path === undefined) {
				try {
					path = resolveServicePath(context, undefined, itemIndex);
				} catch {
					return null;
				}
			}
			const identity = createHash('sha256')
				.update(
					[
						connectionIdentity(context, info),
						credentials.sapLanguage ?? '',
						this.headersIdentity(credentials.customHeaders),
					].join('|'),
				)
				.digest('hex')
				.substring(0, 16);
			path = this.normalizePath(path);
			return { key: `${host}|${path}|${identity}`, path };
		} catch {
			return null;
		}
	}

	private static set(key: string, entry: ISchemaCacheEntry): void {
		if (!this.entries.has(key) && this.entries.size >= MAX_SCHEMA_ENTRIES) {
			const oldest = this.entries.keys().next().value;
			if (oldest !== undefined) this.entries.delete(oldest);
		}
		this.entries.set(key, entry);
	}

	private static entryFrom(metadataXml: unknown): ISchemaCacheEntry | null {
		const xml = Buffer.isBuffer(metadataXml) ? metadataXml.toString('utf8') : metadataXml;
		const schema = parseMetadataSchema(xml);
		if (!schema || typeof xml !== 'string') return null;
		return {
			schema,
			lists: {
				entitySets: parseMetadataForEntitySets(xml),
				callables: parseMetadataForCallables(xml),
				boundOperations: parseMetadataForBoundOperations(xml),
				odataVersion: metadataVersion(xml),
			},
			expires: Date.now() + METADATA_CACHE_TTL,
		};
	}

	/** Keep a $metadata document that another step already fetched */
	static async storeXml(
		context: SchemaContext,
		metadataXml: unknown,
		itemIndex?: number,
		servicePath?: string,
	): Promise<void> {
		const entry = this.entryFrom(metadataXml);
		if (!entry) return;
		const located = await this.locate(context, itemIndex, servicePath);
		if (located) this.set(located.key, entry);
	}

	/**
	 * Fetch $metadata for one connection, once even when callers overlap. A
	 * document without a schema or a transport failure leaves a short-lived
	 * negative entry and rejects; an invalidation during the fetch discards
	 * the result.
	 */
	private static async load(
		context: SchemaContext,
		key: string,
		path: string,
		fetch: MetadataFetch,
		itemIndex?: number,
	): Promise<ISchemaCacheEntry> {
		const generation = this.generation.get(key) ?? 0;
		// A fetch that started before an invalidation may read the document
		// the invalidation is about (the request after a 404): start a new one
		const pending = this.inflight.get(key);
		if (pending && pending.generation === generation) return await pending.promise;
		// Registered before the fetch starts, so the cleanup below finds it
		// even when the fetch fails at once
		const running = { generation } as {
			promise: Promise<ISchemaCacheEntry>;
			generation: number;
		};
		this.inflight.set(key, running);
		running.promise = (async () => {
			try {
				const response = await fetch(context, path, itemIndex);
				const entry = this.entryFrom(response);
				const stale = (this.generation.get(key) ?? 0) !== generation;
				if (!entry) {
					if (!stale) this.set(key, { schema: null, expires: Date.now() + SCHEMA_RETRY_DELAY });
					throw new OperationalError('$metadata holds no schema document');
				}
				if (!stale) this.set(key, entry);
				return entry;
			} catch (error) {
				if ((this.generation.get(key) ?? 0) === generation && !this.entries.get(key)?.schema) {
					this.set(key, { schema: null, expires: Date.now() + SCHEMA_RETRY_DELAY });
				}
				throw error;
			} finally {
				// Only its own entry: a newer fetch may have replaced it
				if (this.inflight.get(key) === running) this.inflight.delete(key);
			}
		})();
		return await running.promise;
	}

	/**
	 * Schema for the current service, fetched when missing. Never throws: a
	 * failed lookup yields null and is retried after a short delay.
	 */
	static async resolve(
		context: SchemaContext,
		fetch: MetadataFetch,
		itemIndex?: number,
	): Promise<IODataSchema | null> {
		const located = await this.locate(context, itemIndex);
		if (!located) return null;
		const cached = this.entries.get(located.key);
		if (cached && cached.expires > Date.now()) return cached.schema;
		try {
			return (await this.load(context, located.key, located.path, fetch, itemIndex)).schema;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			context.logger?.debug(
				`SAP OData: $metadata not available for type conversion, numeric strings are left unchanged: ${message}`,
			);
			return null;
		}
	}

	/**
	 * Schema and lists of the current service for an operation that cannot
	 * run without them (bound actions and functions). Unlike resolve, a
	 * failed lookup throws, so the caller fails before any request.
	 */
	static async document(
		context: SchemaContext,
		fetch: MetadataFetch,
		itemIndex?: number,
		servicePath?: string,
	): Promise<{ schema: IODataSchema; lists: IMetadataLists }> {
		const located = await this.locate(context, itemIndex, servicePath);
		if (!located) throw new Error('No credentials or service path for the metadata lookup');
		const cached = this.entries.get(located.key);
		const fresh = cached && cached.expires > Date.now();
		// A recent failed lookup is not repeated for every item
		if (fresh && !cached.schema)
			throw new Error('$metadata was not available a moment ago; retried after a short delay');
		const entry =
			fresh && cached.lists
				? cached
				: await this.load(context, located.key, located.path, fetch, itemIndex);
		return { schema: entry.schema as IODataSchema, lists: entry.lists as IMetadataLists };
	}

	/**
	 * Entity sets and callables for the editor dropdowns, from the cache or
	 * one fetch. The service path must be given explicitly (load options
	 * resolve it from the current node parameters). A negative entry is not
	 * served as an empty list: the fetch is attempted again and its error
	 * surfaces in the dropdown.
	 */
	static async lists(
		context: SchemaContext,
		servicePath: string,
		fetch: MetadataFetch,
	): Promise<IMetadataLists> {
		const located = await this.locate(context, undefined, servicePath);
		if (!located) throw new Error('No credentials or service path for the metadata lookup');
		const cached = this.entries.get(located.key);
		if (cached?.lists && cached.expires > Date.now()) return cached.lists;
		const entry = await this.load(context, located.key, located.path, fetch);
		return entry.lists as IMetadataLists;
	}
}
