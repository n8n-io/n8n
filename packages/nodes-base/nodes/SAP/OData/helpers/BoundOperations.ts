/**
 * Bound V4 actions and functions: which operations an entity set
 * offers, which overload a call means, and how function parameters are
 * written into the URL. Everything here works on parsed $metadata; a call
 * without metadata is not attempted, since neither the binding nor the
 * parameter types could be checked.
 */
import type { IDataObject, INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import type { IBoundOperation, IOperationParameter } from './QueryBuilder';
import type { IODataSchema } from './MetadataSchema';
import { collectionItemType, qualifyTypeName, resolveStructuredType } from './MetadataSchema';
import { GUID_REGEX, SINGLE_KEY_LITERAL_FORMS } from './SecurityUtils';

export type Binding = 'entity' | 'collection';

/** The entity type of a set and its base types, namespace-qualified, most specific first */
function typeChain(schema: IODataSchema, entitySet: string): string[] {
	const chain: string[] = [];
	let ref = schema.entitySets[entitySet];
	while (ref && chain.length < 10) {
		const qualified = qualifyTypeName(schema, ref);
		if (chain.includes(qualified)) break;
		chain.push(qualified);
		ref = resolveStructuredType(schema, qualified)?.baseType ?? '';
	}
	return chain;
}

/**
 * Bound operations callable on an entity set: the binding parameter is the
 * set's entity type or one of its base types, as single entity or as
 * collection. Sorted so that a more specific binding type comes first.
 */
export function boundOperationsFor(
	schema: IODataSchema,
	operations: IBoundOperation[],
	entitySet: string,
	binding: Binding,
): IBoundOperation[] {
	const chain = typeChain(schema, entitySet);
	const rank = (operation: IBoundOperation): number => {
		const item = collectionItemType(operation.bindingType);
		if ((item !== null) !== (binding === 'collection')) return -1;
		return chain.indexOf(item ?? operation.bindingType);
	};
	return operations.filter((operation) => rank(operation) >= 0).sort((a, b) => rank(a) - rank(b));
}

/** List value of an operation: kind and qualified name */
export const boundOperationValue = (operation: IBoundOperation): string =>
	`${operation.kind}::${operation.qualifiedName}`;

/**
 * Whether a parameter may be left out: a function parameter only when
 * annotated Core.OptionalParameter (functions are told apart by their
 * parameter names); an action parameter also when it is nullable
 */
const mayOmit = (operation: IBoundOperation, parameter: IOperationParameter): boolean =>
	parameter.optional || (operation.kind === 'Action' && parameter.nullable);

function parametersFit(operation: IBoundOperation, names: string[]): boolean {
	const declared = new Set(operation.parameters.map((parameter) => parameter.name));
	if (names.some((name) => !declared.has(name))) return false;
	return operation.parameters.every(
		(parameter) => names.includes(parameter.name) || mayOmit(operation, parameter),
	);
}

/**
 * The overload a call means. ref is a list value (Action::NS.Name) or a
 * name (NS.Name or Name). Actions are unique per binding type; functions may
 * be overloaded by their parameter names, so the given names decide.
 */
export function resolveBoundOperation(
	candidates: IBoundOperation[],
	ref: string,
	parameters: IDataObject,
	entitySet: string,
	binding: Binding,
	node: INode,
): IBoundOperation {
	const typed = /^(Action|Function)::(.+)$/.exec(ref.trim());
	const kind = typed?.[1];
	const name = (typed?.[2] ?? ref).trim();
	const target = binding === 'entity' ? `an entity of ${entitySet}` : `the entity set ${entitySet}`;
	const matching = candidates.filter(
		(operation) =>
			(!kind || operation.kind === kind) &&
			(operation.qualifiedName === name || (!name.includes('.') && operation.name === name)),
	);
	if (matching.length === 0) {
		throw new NodeOperationError(node, `No bound action or function "${name}" for ${target}`, {
			description:
				'Select the operation from the list, or check its name and whether it is bound to a single entity or to the entity set in $metadata',
		});
	}
	const qualifiedNames = new Set(
		matching.map((operation) => `${operation.kind}::${operation.qualifiedName}`),
	);
	if (qualifiedNames.size > 1) {
		throw new NodeOperationError(node, `Operation name "${name}" is ambiguous for ${target}`, {
			description: `Enter the qualified name, one of: ${[...qualifiedNames].map((value) => value.split('::')[1]).join(', ')}`,
		});
	}
	// Candidates are sorted most specific binding first; the first binding
	// type with a fitting signature wins
	const names = Object.keys(parameters);
	for (const bindingType of [...new Set(matching.map((operation) => operation.bindingType))]) {
		const fitting = matching.filter(
			(operation) => operation.bindingType === bindingType && parametersFit(operation, names),
		);
		if (fitting.length === 1) return fitting[0];
		if (fitting.length > 1) {
			const exact = fitting.filter((operation) => operation.parameters.length === names.length);
			if (exact.length === 1) return exact[0];
			throw new NodeOperationError(
				node,
				`Several overloads of "${name}" fit the given parameters`,
				{
					description: 'Pass the parameters of exactly one overload as declared in $metadata',
				},
			);
		}
	}
	// Name the offending parameters in the message: Continue on Fail items
	// carry the message, not the description
	const closest = matching[0];
	const unknown = names.filter(
		(given) =>
			!matching.some((operation) =>
				operation.parameters.some((parameter) => parameter.name === given),
			),
	);
	const missing = closest.parameters
		.filter((parameter) => !names.includes(parameter.name) && !mayOmit(closest, parameter))
		.map((parameter) => parameter.name);
	const problems = [
		unknown.length ? `unknown: ${unknown.join(', ')}` : '',
		missing.length ? `missing: ${missing.join(', ')}` : '',
	]
		.filter(Boolean)
		.join('; ');
	const declared = closest.parameters.map(
		(parameter) => `${parameter.name}${mayOmit(closest, parameter) ? '?' : ''}`,
	);
	throw new NodeOperationError(
		node,
		`Parameters do not match "${name}"${problems ? ` (${problems})` : ''}`,
		{
			description: `Declared parameters (? = may be omitted): ${declared.join(', ') || 'none'}. Given: ${names.join(', ') || 'none'}`,
		},
	);
}

const INTEGER = /^-?\d+$/;
const INTEGER_RANGES: Record<string, [number, number]> = {
	'Edm.Byte': [0, 255],
	'Edm.SByte': [-128, 127],
	'Edm.Int16': [-32768, 32767],
	'Edm.Int32': [-2147483648, 2147483647],
};

/** Integer literal within the range of its type; Int64 compared as digits, beyond Number precision */
function integerInRange(type: string, text: string): boolean {
	if (!INTEGER.test(text)) return false;
	if (type !== 'Edm.Int64') {
		const [min, max] = INTEGER_RANGES[type];
		const number = Number(text);
		return number >= min && number <= max;
	}
	const negative = text.startsWith('-');
	const digits = text.replace(/^-/, '').replace(/^0+(?=\d)/, '');
	const limit = negative ? '9223372036854775808' : '9223372036854775807';
	return digits.length < limit.length || (digits.length === limit.length && digits <= limit);
}
const NUMBER = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const DURATION = /^-?P(?:\d+D)?(?:T(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?)?$/;
const BASE64URL = /^[A-Za-z0-9_-]*={0,2}$/;

function literalError(node: INode, parameter: IOperationParameter, value: unknown): never {
	throw new NodeOperationError(
		node,
		`Invalid value for parameter ${parameter.name} (${parameter.type}): ${JSON.stringify(value)}`,
	);
}

/**
 * V4 URL literal of a function parameter by its declared type. Strings are
 * quoted with '' escaping and percent-encoded content; '+' is encoded where
 * a literal may hold one. Types without a safe literal here (complex, enum,
 * collection, spatial) are rejected before the request.
 */
export function formatFunctionLiteral(
	parameter: IOperationParameter,
	value: unknown,
	node: INode,
): string {
	if (value === null) {
		if (!parameter.nullable) literalError(node, parameter, value);
		return 'null';
	}
	const text =
		typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
			? String(value)
			: undefined;
	if (text === undefined) literalError(node, parameter, value);
	const plus = (literal: string) => literal.replace(/\+/g, '%2B');
	switch (parameter.type) {
		case 'Edm.String':
			return `'${encodeURIComponent(text.replace(/'/g, "''"))}'`;
		case 'Edm.Boolean':
			if (text !== 'true' && text !== 'false') literalError(node, parameter, value);
			return text;
		case 'Edm.Byte':
		case 'Edm.SByte':
		case 'Edm.Int16':
		case 'Edm.Int32':
		case 'Edm.Int64':
			if (!integerInRange(parameter.type, text)) literalError(node, parameter, value);
			return text;
		case 'Edm.Decimal':
		case 'Edm.Double':
		case 'Edm.Single':
			if (!NUMBER.test(text)) literalError(node, parameter, value);
			return plus(text);
		case 'Edm.Guid':
			if (!GUID_REGEX.test(text)) literalError(node, parameter, value);
			return text;
		case 'Edm.Date':
		case 'Edm.DateTimeOffset':
		case 'Edm.TimeOfDay': {
			const literal = text.replace(/%2B/gi, '+');
			if (!SINGLE_KEY_LITERAL_FORMS[parameter.type].test(literal))
				literalError(node, parameter, value);
			return plus(literal);
		}
		case 'Edm.Duration':
			if (!DURATION.test(text)) literalError(node, parameter, value);
			return `duration'${text}'`;
		case 'Edm.Binary':
			if (!BASE64URL.test(text)) literalError(node, parameter, value);
			return `binary'${text}'`;
		default:
			throw new NodeOperationError(
				node,
				`Parameter ${parameter.name} has type ${parameter.type}, which a function cannot take in the URL here`,
				{
					description:
						'Complex, enumeration, collection and spatial function parameters are not supported; call the function through the HTTP Request node with parameter aliases',
				},
			);
	}
}

/** Function call segment: (p1=lit1,p2=lit2), () without parameters */
export function functionCallArguments(
	operation: IBoundOperation,
	parameters: IDataObject,
	node: INode,
): string {
	const pairs = operation.parameters
		.filter((parameter) => parameter.name in parameters)
		.map(
			(parameter) =>
				`${parameter.name}=${formatFunctionLiteral(parameter, parameters[parameter.name], node)}`,
		);
	return `(${pairs.join(',')})`;
}
