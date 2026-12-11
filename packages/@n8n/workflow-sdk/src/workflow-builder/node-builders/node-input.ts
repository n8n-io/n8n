/**
 * Turns the arguments of a node factory into the canonical `{ type, version, config }` input.
 *
 * Two call forms are accepted:
 * - compact: `node('httpRequest', 'Fetch Data', { url }, { credentials })`
 * - object:  `node({ type: 'n8n-nodes-base.httpRequest', version: 4.3, config: { name, parameters } })`
 *
 * The compact form is what builder agents write: it carries the same information
 * in about half the tokens. A short node type is expanded and a missing version
 * becomes the default version that the host knows.
 */
import { expandParameterShorthands } from './parameter-shorthands';
import { resolveLatestNodeVersion, resolveNodeType } from '../../node-versions';
import type { IDataObject, NodeConfig } from '../../types/base';
import { isNodeInstance } from '../../types/base';
import { isPlainObject } from '../../utils/safe-access';

/** Node settings of the compact form: everything in `NodeConfig` except the name and parameters. */
export type NodeOptions = Omit<NodeConfig, 'name' | 'parameters'> & {
	/** Node version. Defaults to the default version of the node type. */
	version?: number;
};

/** Arguments of the compact form of a node factory. The name is optional. */
export type CompactNodeArgs =
	| [type: string, name: string, parameters?: IDataObject, options?: NodeOptions]
	| [type: string, parameters?: IDataObject, options?: NodeOptions];

/** Arguments of a node factory: the object form or the compact form. */
export type NodeFactoryArgs<TInput> = [input: TInput] | CompactNodeArgs;

/** Arguments of a factory with a fixed node type, such as `ifElse()` or `merge()`. */
export type FixedTypeFactoryArgs<TInput> =
	| [input: TInput]
	| [name: string, parameters?: IDataObject, options?: NodeOptions]
	| [parameters?: IDataObject, options?: NodeOptions];

export interface ResolvedNodeInput {
	type: string;
	version: number;
	config: NodeConfig;
}

const OBJECT_FORM_KEYS = new Set(['type', 'version', 'config', 'output']);

/** Keys that only a node config has, never a parameters object. */
const CONFIG_ONLY_KEYS = ['parameters', 'subnodes'] as const;

function describe(value: unknown): string {
	if (value === null) return 'null';
	if (Array.isArray(value)) return 'an array';
	if (isNodeInstance(value)) return 'a node';
	return typeof value;
}

/**
 * A node config in the parameters position: `{ parameters: {...}, credentials: {...} }`.
 * The factory reads such an object as the config when the call has no options.
 */
export function looksLikeNodeConfig(parameters: Record<string, unknown>): boolean {
	return CONFIG_ONLY_KEYS.some((key) => isPlainObject(parameters[key]));
}

/** True when the factory reads a first argument object as the object form. */
export function isObjectForm(value: Record<string, unknown>, fixedType: boolean): boolean {
	const keys = Object.keys(value);
	if (!fixedType) return true;
	// A fixed-type factory also takes a bare parameters object, so the object
	// form is only assumed when the object has nothing but object-form keys.
	return (
		keys.length > 0 &&
		keys.every((key) => OBJECT_FORM_KEYS.has(key)) &&
		('config' in value || typeof value.version === 'number' || typeof value.version === 'string')
	);
}

function assertParameters(
	fnName: string,
	value: unknown,
	fixedType: boolean,
): asserts value is IDataObject | undefined {
	// A node is an object too, but it is never a parameters object:
	// `ifElse(existingNode)` would silently create a second, broken node.
	if (value !== undefined && (!isPlainObject(value) || isNodeInstance(value))) {
		const example = fixedType
			? `${fnName}('Node Name', { /* parameters */ })`
			: `${fnName}('httpRequest', 'Fetch Data', { url: 'https://example.com' })`;
		throw new TypeError(
			`${fnName}() parameters must be an object, but received ${describe(value)}. ` +
				`Example: ${example}`,
		);
	}
}

/** Read a version such as `4.3`, `'4.3'` or `'v4.3'`. */
function parseVersion(version: unknown): number | undefined {
	if (typeof version === 'number') return Number.isFinite(version) ? version : undefined;
	if (typeof version !== 'string') return undefined;
	const match = /^\s*v?(\d+(?:\.\d+)?)\s*$/i.exec(version);
	return match ? Number(match[1]) : undefined;
}

function resolveVersion(
	fnName: string,
	type: string,
	version: unknown,
	fixedType: boolean,
): number {
	const latest = parseVersion(version) ?? resolveLatestNodeVersion(type);
	if (latest === undefined) {
		const typeArgument = fixedType ? '' : `'${type}', `;
		throw new Error(
			`${fnName}(): cannot find the default version of node type '${type}'. ` +
				'Check that the node type is correct, or pass the version: ' +
				`${fnName}(${typeArgument}name, parameters, { version: 1 })`,
		);
	}
	return latest;
}

/**
 * Resolve factory arguments to a canonical node input.
 *
 * @param fnName - Factory name, for error messages
 * @param args - Arguments as the caller passed them
 * @param fixedType - Node type of a fixed-type factory such as `ifElse()`
 */
export function resolveNodeInput(
	fnName: string,
	args: unknown[],
	fixedType?: string,
): ResolvedNodeInput {
	const [first, ...rest] = args;
	const example = fixedType
		? `${fnName}('Node Name', { /* parameters */ })`
		: `${fnName}('httpRequest', 'Node Name', { /* parameters */ })`;

	if (isPlainObject(first) && isObjectForm(first, fixedType !== undefined)) {
		const type = resolveNodeType(fixedType ?? (first.type as string));
		if (typeof type !== 'string' || type === '') {
			throw new TypeError(`${fnName}() needs a node type. Example: ${example}`);
		}
		const config = (first.config ?? {}) as NodeConfig;
		if (!isPlainObject(config)) {
			throw new TypeError(
				`${fnName}() config must be an object, but received ${describe(config)}.`,
			);
		}
		const version = resolveVersion(fnName, type, first.version, fixedType !== undefined);
		const withOutput = first.output ? { ...config, output: first.output as IDataObject[] } : config;
		return {
			type,
			version,
			config: expandConfig(type, version, withOutput),
		};
	}

	let type = fixedType;
	let positional = [first, ...rest];
	if (type === undefined) {
		if (typeof first !== 'string' || first === '') {
			throw new TypeError(
				`${fnName}() needs a node type as its first argument, but received ${describe(first)}. Example: ${example}`,
			);
		}
		type = first;
		positional = rest;
	}
	type = resolveNodeType(type);

	let name: string | undefined;
	if (typeof positional[0] === 'string') {
		name = positional[0];
		positional = positional.slice(1);
	}

	const [rawParameters, rawOptions] = positional;
	if (positional.length > 2) {
		throw new TypeError(
			`${fnName}() takes a name, parameters and options. Put credentials, subnodes and other settings in the options object. Example: ${example}`,
		);
	}
	assertParameters(fnName, rawParameters, fixedType !== undefined);
	if (rawOptions !== undefined && !isPlainObject(rawOptions)) {
		throw new TypeError(
			`${fnName}() options must be an object, but received ${describe(rawOptions)}.`,
		);
	}

	let parameters = rawParameters;
	let options = { ...(rawOptions ?? {}) } as NodeOptions;

	// Tolerate a node config in the parameters position:
	// node('x', 'Name', { parameters: {...}, credentials: {...} })
	if (parameters && rawOptions === undefined && looksLikeNodeConfig(parameters)) {
		const { parameters: nested, ...config } = parameters;
		options = config;
		parameters = nested as IDataObject | undefined;
	}

	const { version: rawVersion, ...config } = options;
	const version = resolveVersion(fnName, type, rawVersion, fixedType !== undefined);
	return {
		type,
		version,
		config: expandConfig(type, version, {
			...config,
			...(name !== undefined ? { name } : {}),
			...(parameters !== undefined ? { parameters } : {}),
		}),
	};
}

function expandConfig(type: string, version: number, config: NodeConfig): NodeConfig {
	if (!isPlainObject(config.parameters)) return config;
	const parameters = expandParameterShorthands(type, version, config.parameters);
	return parameters === config.parameters ? config : { ...config, parameters };
}
