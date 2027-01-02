import type { ExpressionKind, SpreadElementKind, namedTypes } from '@n8n/tournament/transform';

import {
	BINARY_OPS,
	CALLABLE_METHODS,
	DATA_ROOTS,
	EXTENSION_METHODS,
	ITERATOR_METHODS,
	LEGACY_NODE_REF_MEMBERS,
	MAX_DEPTH,
	MAX_RESULT_LENGTH,
	NODE_REF_MEMBERS,
	NODE_REF_METHODS,
	RESERVED_NAMES,
	TIME_MEMBERS,
	TIME_METHODS,
	TIME_ROOTS,
	UNARY_OPS,
	isOneOf,
	type Literal,
	type SimpleNode,
} from './grammar';
import { isSafeObjectProperty } from '../runtime/safe-globals';

// ── Parsing: esprima output → the subset grammar, or null. ────────────────
//
// Total (never throws), constructive (returns new objects; the esprima node
// is read and dropped, so no unvetted field survives), and recursive (one
// unsupported leaf makes the whole expression decline). The ast-types
// interfaces describe the ESTree shapes esprima emits; they are the same
// types tournament builds its AST with.

// Child parses go through the depth-tracking closure parseSimple builds. The
// optional argument binds a callback parameter for the child; without it the
// child inherits the parent's.
type ParseChild = (
	node: AstNode,
	param?: string | null,
	paramMayBeRoot?: boolean,
) => SimpleNode | null;

type AstNode = ExpressionKind | SpreadElementKind;

function parseLiteral(node: namedTypes.Literal): Literal | null {
	// Regex literals stay on the engine (backtracking blowup has no isolate
	// timeout here).
	if ('regex' in node && node.regex) return null;
	// BigInt literals carry `bigint` metadata; `value` is null where BigInt
	// is unsupported, so decline on the metadata rather than the value.
	if ('bigint' in node && node.bigint) return null;

	const value = node.value;
	const isPrimitiveLiteral =
		value === null ||
		typeof value === 'string' ||
		typeof value === 'number' ||
		typeof value === 'boolean';

	if (!isPrimitiveLiteral) return null;

	return { kind: 'literal', value };
}

function parseIdentifier(node: namedTypes.Identifier, param: string | null): SimpleNode | null {
	if (node.name === param) {
		return { kind: 'param' };
	}

	if (isOneOf(DATA_ROOTS, node.name)) {
		return { kind: 'root', name: node.name };
	}

	if (node.name === 'undefined') {
		return { kind: 'undefined' };
	}

	return null;
}

// `['a', 'b']`: every element is a literal. Holes, spread and anything
// computed decline, as does a literal longer than any result may be.
function parseArray(node: namedTypes.ArrayExpression): SimpleNode | null {
	if (node.elements.length > MAX_RESULT_LENGTH) return null;

	const elements: Literal[] = [];
	for (const element of node.elements) {
		if (element?.type !== 'Literal') return null;

		const literal = parseLiteral(element);
		if (literal === null) return null;

		elements.push(literal);
	}

	return { kind: 'array', elements };
}

type NodeRef = Extract<SimpleNode, { kind: 'nodeRef' }>;

// A node name is a string literal (`$('Name')`, `$node['Name']`), vetted like
// an object key so a prototype name never reaches the node getters. Anything
// else is a dynamic name and stays on the engine.
function parseNodeName(node: AstNode | namedTypes.MemberExpression['property']): string | null {
	if (node.type !== 'Literal') return null;

	const { value } = node;
	return typeof value === 'string' && isSafeObjectProperty(value) ? value : null;
}

// `$node['Name']` or `$node.Name`: the dot form names the node by identifier.
function parseLegacyNodeName(node: namedTypes.MemberExpression): string | null {
	if (node.computed === true) return parseNodeName(node.property);

	return parseStaticKey(node.property);
}

// `$('Name')`, `$input` or `$node['Name']` in object/receiver position, or
// null when the AST is not a node reference. Only the member and call parsers
// ask, so a reference never stands alone in the grammar.
function parseNodeRef(node: AstNode): NodeRef | null {
	if (node.type === 'Identifier') {
		return node.name === '$input' ? { kind: 'nodeRef', ref: 'input' } : null;
	}

	if (node.type === 'CallExpression') {
		const { callee } = node;
		if (callee.type !== 'Identifier' || callee.name !== '$' || node.arguments.length !== 1) {
			return null;
		}

		const name = parseNodeName(node.arguments[0]);
		return name === null ? null : { kind: 'nodeRef', ref: 'node', name };
	}

	if (node.type === 'MemberExpression') {
		const { object } = node;
		if (object.type !== 'Identifier' || object.name !== '$node' || node.optional === true) {
			return null;
		}

		const name = parseLegacyNodeName(node);
		return name === null ? null : { kind: 'nodeRef', ref: 'legacy', name };
	}

	return null;
}

/** Whether the call is a plain `$items(...)`, with no comment on the callee and no `?.()`. */
const isItemsCall = (node: namedTypes.CallExpression, callee: namedTypes.Identifier): boolean =>
	callee.name === '$items' && !callee.comments?.length && node.optional !== true;

/**
 * `$items()` or `$items('Name')`. No node name means the previous node.
 * Null for any other call to a name, and for a call with an output or run index.
 */
function parseItemsCall(
	node: namedTypes.CallExpression,
	callee: namedTypes.Identifier,
): SimpleNode | null {
	const nodeName = node.arguments.length === 0 ? undefined : parseNodeName(node.arguments[0]);

	if (isItemsCall(node, callee) && node.arguments.length <= 1 && nodeName !== null) {
		return { kind: 'items', nodeName };
	}

	return null;
}

type TimeRef = Extract<SimpleNode, { kind: 'timeRoot' }>;

// `$now` or `$today` in object/receiver position. As with parseNodeRef, only
// the member and call parsers ask, so the DateTime never stands alone.
function parseTimeRoot(node: AstNode): TimeRef | null {
	if (node.type !== 'Identifier' || !isOneOf(TIME_ROOTS, node.name)) return null;

	return { kind: 'timeRoot', name: node.name };
}

// Only static keys are representable. Dynamic keys ($json[$json.key]) need
// the sandbox's PrototypeSanitizer, so they stay on the engine. String keys
// are vetted at parse time (isSafeObjectProperty), which keeps prototype
// names unrepresentable. An own-property-only lookup would make that vetting
// unnecessary, but $json/$parameter are get-trap proxies for which
// Object.hasOwn misreports every key, so the parse-time vet is the boundary.
function parseMember(node: namedTypes.MemberExpression, parse: ParseChild): SimpleNode | null {
	const key =
		node.computed === true ? parseComputedKey(node.property) : parseStaticKey(node.property);
	if (key === null) return null;

	const ref = parseNodeRef(node.object);
	if (ref !== null) {
		const allowed = ref.ref === 'legacy' ? LEGACY_NODE_REF_MEMBERS : NODE_REF_MEMBERS;
		if (typeof key !== 'string' || !allowed.has(key)) return null;

		return { kind: 'member', object: ref, key, optional: node.optional === true };
	}

	const time = parseTimeRoot(node.object);
	if (time !== null) {
		if (typeof key !== 'string' || !TIME_MEMBERS.has(key)) return null;

		return { kind: 'member', object: time, key, optional: node.optional === true };
	}

	const object = parse(node.object);
	if (object === null) return null;

	return { kind: 'member', object, key, optional: node.optional === true };
}

// `a[0]` or `a['b']`: the key is a literal.
function parseComputedKey(
	property: namedTypes.MemberExpression['property'],
): string | number | null {
	if (property.type !== 'Literal') return null;

	const value = property.value;

	if (typeof value === 'number') {
		return value;
	}

	if (typeof value === 'string' && isSafeObjectProperty(value)) {
		return value;
	}

	return null;
}

// `a.b`: the key is an identifier.
// `.$` declines: the engine's DollarSignValidator accepts it only in some
// positions, so the engine decides.
function parseStaticKey(property: namedTypes.MemberExpression['property']): string | null {
	if (property.type !== 'Identifier' || property.name === '$') {
		return null;
	}
	if (!isSafeObjectProperty(property.name)) {
		return null;
	}

	return property.name;
}

// `x => body`, the sole argument of an iterator method: one plain identifier
// parameter (not a reserved or prototype name) and an expression body parsed
// with that parameter bound. A block body, a default, destructuring, rest, a
// second argument (thisArg), and a callback inside a callback body decline.
function parseCallback(
	args: namedTypes.CallExpression['arguments'],
	parse: ParseChild,
	param: string | null,
	paramMayBeRoot: boolean,
): SimpleNode | null {
	if (param !== null || args.length !== 1) return null;

	const [fn] = args;
	if (fn.type !== 'ArrowFunctionExpression' || fn.async === true || fn.params.length !== 1) {
		return null;
	}

	const [parameter] = fn.params;
	if (parameter.type !== 'Identifier') return null;

	const { name } = parameter;
	if (RESERVED_NAMES.has(name) || !isSafeObjectProperty(name)) return null;

	if (fn.body.type === 'BlockStatement') return null;

	return parse(fn.body, name, paramMayBeRoot);
}

// `$now.toMillis()` and friends: Luxon's own primitive-returning methods, no
// arguments. Null when the receiver is not a time root or the call declines.
function parseTimeCall(
	node: namedTypes.CallExpression,
	callee: namedTypes.MemberExpression,
	method: string,
): SimpleNode | null {
	const time = parseTimeRoot(callee.object);
	if (time === null || !TIME_METHODS.has(method) || node.arguments.length > 0) return null;

	const optional = callee.optional === true;
	return { kind: 'call', receiver: time, method, args: [], optional };
}

function parseCall(
	node: namedTypes.CallExpression,
	parse: ParseChild,
	param: string | null,
	paramMayBeRoot: boolean,
): SimpleNode | null {
	const callee = node.callee;
	if (callee.type === 'Identifier') {
		return parseItemsCall(node, callee);
	}
	if (callee.type !== 'MemberExpression' || callee.computed === true) return null;
	// The callee is read here, not re-parsed, so its comments are checked here.
	if (callee.comments?.length) return null;

	const property = callee.property;
	if (property.type !== 'Identifier') return null;

	// `$('Name').first()` and friends: the proxy's own methods, no arguments.
	// Branch and run indexes stay on the engine.
	const ref = parseNodeRef(callee.object);
	if (ref !== null) {
		if (ref.ref === 'legacy' || !NODE_REF_METHODS.has(property.name) || node.arguments.length > 0) {
			return null;
		}

		const optional = callee.optional === true;
		return { kind: 'call', receiver: ref, method: property.name, args: [], optional };
	}

	const time = parseTimeCall(node, callee, property.name);
	if (time !== null) return time;

	const method = property.name;
	const isIterator = isOneOf(ITERATOR_METHODS, method);
	if (!isIterator && !CALLABLE_METHODS.has(method) && !EXTENSION_METHODS.has(method)) return null;

	const receiver = parse(callee.object);
	if (receiver === null) return null;

	// A root is a proxy the engines hand to extend() in their own way, so an
	// extension call on a receiver that can evaluate to or contain one stays on
	// the engine (the syntax has to be checked: a logical, conditional,
	// iterator, or indexed receiver can still yield a root at runtime, and the
	// host $json proxy is built on every access, so there is no instance to
	// compare against).
	if (EXTENSION_METHODS.has(method) && mayBeOrContainRoot(receiver, paramMayBeRoot)) {
		return null;
	}

	// Only `a?.m()` (`callee.optional`) short-circuits on a missing receiver.
	// `a.m?.()` (`node.optional`) still reads `a.m` first, so a nullish `a`
	// throws a TypeError; when `a` is present without `m`, method dispatch
	// falls back to the engine.
	const optional = callee.optional === true;

	if (isIterator) {
		const body = parseCallback(
			node.arguments,
			parse,
			param,
			mayContainRoot(receiver, paramMayBeRoot),
		);
		if (body === null) return null;

		return { kind: 'iterate', receiver, method, body, optional };
	}

	const args: SimpleNode[] = [];
	for (const argument of node.arguments) {
		const parsed = parse(argument);
		if (parsed === null) return null;

		args.push(parsed);
	}

	return { kind: 'call', receiver, method, args, optional };
}

function mayBeRoot(node: SimpleNode, paramMayBeRoot = false): boolean {
	switch (node.kind) {
		case 'root':
			return true;
		case 'param':
			return paramMayBeRoot;
		case 'chain':
			return mayBeRoot(node.expression, paramMayBeRoot);
		case 'logical':
			return mayBeRoot(node.left, paramMayBeRoot) || mayBeRoot(node.right, paramMayBeRoot);
		case 'conditional':
			return (
				mayBeRoot(node.consequent, paramMayBeRoot) || mayBeRoot(node.alternate, paramMayBeRoot)
			);
		case 'member':
			return mayContainRoot(node.object, paramMayBeRoot);
		case 'iterate':
			return node.method === 'find' && mayContainRoot(node.receiver, paramMayBeRoot);
		case 'call':
			return (
				node.receiver.kind !== 'nodeRef' &&
				node.receiver.kind !== 'timeRoot' &&
				mayContainRoot(node.receiver, paramMayBeRoot)
			);
		default:
			return false;
	}
}

function mayContainRoot(node: SimpleNode, paramMayBeRoot = false): boolean {
	switch (node.kind) {
		case 'param':
			return paramMayBeRoot;
		case 'chain':
			return mayContainRoot(node.expression, paramMayBeRoot);
		case 'logical':
			return (
				mayContainRoot(node.left, paramMayBeRoot) || mayContainRoot(node.right, paramMayBeRoot)
			);
		case 'conditional':
			return (
				mayContainRoot(node.consequent, paramMayBeRoot) ||
				mayContainRoot(node.alternate, paramMayBeRoot)
			);
		case 'member':
			return mayContainRoot(node.object, paramMayBeRoot);
		case 'iterate': {
			if (node.method === 'map') {
				const bodyParamMayBeRoot = mayContainRoot(node.receiver, paramMayBeRoot);
				return mayBeOrContainRoot(node.body, bodyParamMayBeRoot);
			}
			if (node.method === 'filter' || node.method === 'find') {
				return mayContainRoot(node.receiver, paramMayBeRoot);
			}
			return false;
		}
		case 'call':
			if (node.receiver.kind === 'nodeRef' || node.receiver.kind === 'timeRoot') {
				return false;
			}
			return (
				mayContainRoot(node.receiver, paramMayBeRoot) ||
				node.args.some((arg) => mayBeOrContainRoot(arg, paramMayBeRoot))
			);
		default:
			return false;
	}
}

const mayBeOrContainRoot = (node: SimpleNode, paramMayBeRoot = false): boolean =>
	mayBeRoot(node, paramMayBeRoot) || mayContainRoot(node, paramMayBeRoot);

// The wrapper esprima puts around every optional chain. It is the boundary an
// optional hop short-circuits to: `a?.b.c` yields undefined for a missing
// `a`, while `(a?.b).c` throws. Parentheses end the chain in the AST too.
function parseChain(node: namedTypes.ChainExpression, parse: ParseChild): SimpleNode | null {
	const expression = parse(node.expression);
	if (expression === null) return null;

	return { kind: 'chain', expression };
}

/**
 * Once a chunk holds an extension call, extendTransform rewrites every
 * optional chain in it through its own polyfill, and that reprint drops the
 * parentheses around a `??` operand mixed with `&&` or `||`: the engines
 * then throw "invalid syntax" where this interpreter would evaluate. An
 * extension call in any chunk sends every chunk through the rewrite, so an
 * expression with both an optional chain and an extension call is theirs,
 * even when the two are in different chunks. The rewrite matches by method
 * name alone, so a node-ref call like `$input.first()` counts too.
 */
export function usesPolyfilledChain(roots: SimpleNode[]): boolean {
	let chain = false;
	let extension = false;
	const visit = (node: SimpleNode): void => {
		switch (node.kind) {
			case 'chain':
				chain = true;
				visit(node.expression);
				return;
			case 'call':
				if (EXTENSION_METHODS.has(node.method)) {
					extension = true;
				}
				visit(node.receiver);
				node.args.forEach(visit);
				return;
			case 'iterate':
				visit(node.receiver);
				visit(node.body);
				return;
			case 'member':
				visit(node.object);
				return;
			case 'unary':
				visit(node.argument);
				return;
			case 'binary':
			case 'logical':
				visit(node.left);
				visit(node.right);
				return;
			case 'conditional':
				visit(node.test);
				visit(node.consequent);
				visit(node.alternate);
				return;
			default:
				return;
		}
	};
	roots.forEach(visit);
	return chain && extension;
}

function parseBranches(
	node: namedTypes.ConditionalExpression,
	parse: ParseChild,
): SimpleNode | null {
	const test = parse(node.test);
	const consequent = parse(node.consequent);
	const alternate = parse(node.alternate);

	if (test === null || consequent === null || alternate === null) return null;

	return { kind: 'conditional', test, consequent, alternate };
}

function parseUnary(node: namedTypes.UnaryExpression, parse: ParseChild): SimpleNode | null {
	if (node.prefix !== true || !isOneOf(UNARY_OPS, node.operator)) return null;

	const argument = parse(node.argument);
	if (argument === null) return null;

	return { kind: 'unary', op: node.operator, argument };
}

function parseBinary(node: namedTypes.BinaryExpression, parse: ParseChild): SimpleNode | null {
	if (!isOneOf(BINARY_OPS, node.operator)) return null;

	const left = parse(node.left);
	const right = parse(node.right);

	if (left === null || right === null) return null;

	return { kind: 'binary', op: node.operator, left, right };
}

function parseLogical(node: namedTypes.LogicalExpression, parse: ParseChild): SimpleNode | null {
	const left = parse(node.left);
	const right = parse(node.right);

	if (left === null || right === null) return null;

	return { kind: 'logical', op: node.operator, left, right };
}

// `param` is the callback parameter in scope, if any: the one name a body
// adds to the grammar.
export function parseSimple(
	node: AstNode,
	depth = 0,
	param: string | null = null,
	paramMayBeRoot = false,
): SimpleNode | null {
	if (depth > MAX_DEPTH) return null;
	// extendSyntax finds extension calls by regex over the source text, and a
	// comment between the name and the parentheses hides one from it. The
	// parser attaches comments to the nearest node; any comment declines.
	if (node.comments?.length) return null;
	const parse: ParseChild = (child, childParam = param, childParamMayBeRoot = paramMayBeRoot) =>
		parseSimple(child, depth + 1, childParam, childParamMayBeRoot);

	switch (node.type) {
		case 'Literal':
			return parseLiteral(node);
		case 'Identifier':
			return parseIdentifier(node, param);
		case 'ArrayExpression':
			return parseArray(node);
		case 'MemberExpression':
			return parseMember(node, parse);
		case 'ChainExpression':
			return parseChain(node, parse);
		case 'UnaryExpression':
			return parseUnary(node, parse);
		case 'BinaryExpression':
			return parseBinary(node, parse);
		case 'LogicalExpression':
			return parseLogical(node, parse);
		case 'ConditionalExpression':
			return parseBranches(node, parse);
		case 'CallExpression':
			return parseCall(node, parse, param, paramMayBeRoot);
		default:
			// Everything else (functions, templates, object literals, regex,
			// dynamic keys, spread, ...) is outside the subset.
			return null;
	}
}
