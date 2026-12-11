/**
 * Compact call form of the node factories:
 * `node('httpRequest', 'Fetch Data', { url }, { version: 4.3, credentials })`
 *
 * The code generator writes this form when `syntax` is `'compact'`. It carries
 * the same information as the object form in about half the tokens.
 */
import isEqual from 'lodash/isEqual';

import { escapeString } from './string-utils';
import { NODE_TYPES } from '../constants/node-types';
import { shortenNodeType } from '../node-versions';
import type { IDataObject, NodeJSON } from '../types/base';
import { isPlainObject } from '../utils/safe-access';
import { isObjectForm, looksLikeNodeConfig } from '../workflow-builder/node-builders/node-input';
import {
	collapseParameterShorthands,
	expandParameterShorthands,
} from '../workflow-builder/node-builders/parameter-shorthands';
import { isResourceLocatorLike, normalizeResourceLocators } from '../workflow-builder/string-utils';

/** Call form of the node factories in generated code. */
export type CodeSyntax = 'object' | 'compact';

/** Returns true when `version` is the latest version of the node type. */
export type IsLatestVersion = (type: string, version: number) => boolean;

export interface SyntaxOptions {
	/** Call form of the node factories. The default is `'object'`. */
	syntax?: CodeSyntax;
	/**
	 * Compact syntax only. When it returns true, the node version is left out,
	 * because the factory uses the latest version by default.
	 */
	isLatestVersion?: IsLatestVersion;
}

/**
 * Factories that have the node type built in.
 * Split In Batches is not in the list: the generated code declares the node with
 * `node()` and wires it with `splitInBatches(loopNode)`, which needs a node instance.
 */
const FIXED_TYPE_FACTORIES = new Map<string, string>([
	[NODE_TYPES.IF, 'ifElse'],
	[NODE_TYPES.SWITCH, 'switchCase'],
	[NODE_TYPES.MERGE, 'merge'],
]);

/** The factory that has this node type built in, when there is one. */
export function fixedTypeFactory(type: string): string | undefined {
	return FIXED_TYPE_FACTORIES.get(type);
}

function hasParameters(parameters: unknown): parameters is IDataObject {
	return isPlainObject(parameters) && Object.keys(parameters).length > 0;
}

/**
 * True when the compact form reads back as the same node.
 * The caller writes the object form for the few nodes where it does not.
 */
export function canUseCompactSyntax(json: NodeJSON, fixedType: boolean): boolean {
	const parameters: unknown = json.parameters;
	// The compact form takes a parameters object only.
	if (parameters && !isPlainObject(parameters)) return false;
	// Without a name, a fixed-type factory can read the parameters as the object form.
	if (fixedType && !json.name && hasParameters(parameters) && isObjectForm(parameters, true)) {
		return false;
	}
	return true;
}

type ParameterValue = IDataObject[string];

function isParameterObject(value: ParameterValue): value is IDataObject {
	return isPlainObject(value);
}

/**
 * Remove `__rl: true` where the serializer adds it again.
 * The traversal is the same as in `normalizeResourceLocators`.
 */
function dropResourceLocatorFlags(value: ParameterValue): ParameterValue {
	if (Array.isArray(value)) {
		const items: ParameterValue[] = value;
		return items.map((item) => dropResourceLocatorFlags(item));
	}
	if (!isParameterObject(value)) return value;

	const result: IDataObject = {};
	for (const [key, entry] of Object.entries(value)) {
		const inner = dropResourceLocatorFlags(entry);
		if (isParameterObject(inner) && inner.__rl === true) {
			const { __rl: _flag, ...rest } = inner;
			result[key] = isResourceLocatorLike(rest) ? rest : inner;
		} else {
			result[key] = inner;
		}
	}
	return result;
}

/**
 * Remove from the parameters what the SDK fills in again when it builds the
 * node: filter options, the `and` combinator, assignment ids and types, and the
 * resource locator flag. Everything else stays as it is.
 */
export function compactParameters(
	type: string,
	version: number,
	parameters: IDataObject,
): IDataObject {
	const collapsed = collapseParameterShorthands(type, version, parameters);
	const compact = dropResourceLocatorFlags(collapsed);
	if (!isParameterObject(compact)) return parameters;

	// The factory and the serializer decide what is correct. Keep the original
	// parameters when the short form does not build the same node.
	const build = (value: IDataObject) =>
		normalizeResourceLocators(expandParameterShorthands(type, version, value));
	return isEqual(build(compact), build(parameters)) ? compact : parameters;
}

export interface CompactNodeCall {
	/** Factory name, such as `node`, `trigger` or `languageModel`. */
	factory: string;
	/** The factory has the node type built in, so the call leaves the type out. */
	fixedType: boolean;
	/** Full node type. */
	type: string;
	name?: string;
	version: number | string;
	/** Parameters after `compactParameters`. Leave out when the node has none. */
	parameters?: IDataObject;
	/** The parameters as code. Leave out when the node has none. */
	parametersCode?: string;
	/** `key: value` entries of the options object, without the version. */
	options: string[];
	isLatestVersion?: IsLatestVersion;
	/** Indentation level of the line that the call starts on. */
	indent: number;
}

const INDENT = '  ';

/** One line when every entry is one line. Otherwise one entry for each line. */
function formatOptions(entries: string[], indent: number): string {
	if (entries.every((entry) => !entry.includes('\n'))) return `{ ${entries.join(', ')} }`;
	const entryIndent = INDENT.repeat(indent + 1);
	const lines = entries.map((entry) => `${entryIndent}${entry}`);
	return `{\n${lines.join(',\n')}\n${INDENT.repeat(indent)}}`;
}

/**
 * Write a node factory call in the compact form:
 * `factory(type, name, parameters, options)`.
 *
 * Entries of `options` that span lines must already have the indentation of
 * level `indent + 1`.
 */
export function formatCompactNodeCall(call: CompactNodeCall): string {
	const { parameters, options } = call;

	// Without options, the factory reads `{ parameters: {...} }` as a node config.
	// The version keeps the options argument in place for such parameters.
	const needsOptions =
		parameters !== undefined && looksLikeNodeConfig(parameters) && options.length === 0;
	const omitVersion =
		!needsOptions && call.isLatestVersion?.(call.type, Number(call.version)) === true;
	const entries = omitVersion ? options : [`version: ${call.version}`, ...options];

	const args: string[] = [];
	if (!call.fixedType) args.push(`'${escapeString(shortenNodeType(call.type))}'`);
	if (call.name) args.push(`'${escapeString(call.name)}'`);
	if (call.parametersCode !== undefined) {
		args.push(call.parametersCode);
	} else if (entries.length > 0) {
		// The options are the argument after the parameters, so the parameters cannot be left out.
		args.push('{}');
	}
	if (entries.length > 0) args.push(formatOptions(entries, call.indent));

	return `${call.factory}(${args.join(', ')})`;
}
