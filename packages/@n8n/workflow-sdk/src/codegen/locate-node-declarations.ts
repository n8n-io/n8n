/**
 * Locate node declarations in workflow SDK source by parsing it, without
 * interpreting it. A text search cannot tell a node head apart from the same
 * text inside a sticky note, a prompt, or a parameter value; the AST can.
 */
import type { CallExpression, Node, ObjectExpression } from 'estree';

import { parseSDKCode } from '../ast-interpreter';
import { walkAst } from '../lint/ast-walk';
import { prepareSourceForLint } from '../lint/sdk/workflow-sdk-lint';

export interface NodeDeclarationLocation {
	/** The node's `name`, when the declaration carries one. */
	name?: string;
	/** The node's `id`, when the declaration carries one. */
	id?: string;
	/** 1-based line of the builder call that declares the node. */
	line: number;
}

/**
 * Every node declaration the source contains, in source order. Returns an empty
 * list when the source does not parse: a half-edited file has no reliable
 * locations to report.
 */
export function locateNodeDeclarations(source: string): NodeDeclarationLocation[] {
	let program: Node;
	try {
		program = parseSDKCode(prepareSourceForLint(source).code);
	} catch {
		return [];
	}

	const found: NodeDeclarationLocation[] = [];
	walkAst(program, (node) => {
		if (node.type !== 'CallExpression') return;
		const identity = declaredNodeIdentity(node);
		if (!identity) return;
		found.push({ ...identity, line: node.loc?.start.line ?? 0 });
	});
	return found;
}

type NodeIdentity = Pick<NodeDeclarationLocation, 'name' | 'id'>;

/** Factories that take the node type as their first argument in the compact form. */
const TYPED_FACTORIES = new Set([
	'node',
	'trigger',
	'tool',
	'languageModel',
	'memory',
	'outputParser',
	'embedding',
	'embeddings',
	'vectorStore',
	'retriever',
	'documentLoader',
	'textSplitter',
	'reranker',
]);

/** Factories with a fixed node type. Their compact form starts with the name. */
const FIXED_TYPE_FACTORIES = new Set(['ifElse', 'switchCase', 'merge', 'splitInBatches']);

/** The identity of the node that a builder call declares, or undefined for any other call. */
function declaredNodeIdentity(call: CallExpression): NodeIdentity | undefined {
	const head = declaredNodeHead(call);
	if (head) return readIdentity(head);
	return compactNodeIdentity(call);
}

/**
 * The compact form: `node(type, name?, parameters?, options?)`, and
 * `ifElse(name?, parameters?, options?)` for a factory with a fixed type.
 * The name is a positional argument and the id is in the options. Only the SDK
 * factories count, because other calls also take string arguments.
 */
function compactNodeIdentity(call: CallExpression): NodeIdentity | undefined {
	if (call.callee.type !== 'Identifier') return undefined;
	const factory = call.callee.name;

	let rest: CallExpression['arguments'];
	if (TYPED_FACTORIES.has(factory)) {
		if (stringValue(call.arguments[0]) === undefined) return undefined;
		rest = call.arguments.slice(1);
	} else if (FIXED_TYPE_FACTORIES.has(factory)) {
		rest = call.arguments;
		// `splitInBatches(loopNode)` and `merge(mergeNode, ...)` wire a node. They do not declare one.
		const first = rest[0];
		if (first && first.type !== 'ObjectExpression' && stringValue(first) === undefined) {
			return undefined;
		}
	} else {
		return undefined;
	}

	const positionalName = stringValue(rest[0]);
	const [parameters, options] = positionalName === undefined ? rest : rest.slice(1);

	let config: ObjectExpression | undefined;
	if (options?.type === 'ObjectExpression') {
		config = options;
	} else if (options === undefined && parameters?.type === 'ObjectExpression') {
		// A node config in the parameters position: `{ parameters: {...}, id: '...' }`.
		const isConfig = ['parameters', 'subnodes'].some(
			(key) => directProperty(parameters, key)?.type === 'ObjectExpression',
		);
		if (isConfig) config = parameters;
	}

	const identity = config ? readIdentity(config) : {};
	return positionalName === undefined ? identity : { ...identity, name: positionalName };
}

/**
 * The object that names the node a builder call declares. Node builders take
 * `{ type, version, config: { id, name, ... } }` in the object form; `sticky(content, nodes, options)`
 * names the note in its trailing options, also in the older `sticky(content, options)`
 * form the builder still accepts. A `config` key nested deeper, such as a parameter
 * that happens to be called `config`, is not a node head.
 */
function declaredNodeHead(call: CallExpression): ObjectExpression | undefined {
	const args = call.arguments;
	if (call.callee.type === 'Identifier' && call.callee.name === 'sticky') {
		const options = args.length >= 2 ? args[args.length - 1] : undefined;
		return options?.type === 'ObjectExpression' ? options : undefined;
	}

	const first = args[0];
	if (first?.type !== 'ObjectExpression') return undefined;
	const config = directProperty(first, 'config');
	return config?.type === 'ObjectExpression' ? config : undefined;
}

function readIdentity(head: ObjectExpression): NodeIdentity {
	const name = stringValue(directProperty(head, 'name'));
	const id = stringValue(directProperty(head, 'id'));
	return { ...(name !== undefined ? { name } : {}), ...(id !== undefined ? { id } : {}) };
}

function directProperty(object: ObjectExpression, key: string): Node | undefined {
	for (const property of object.properties) {
		if (property.type !== 'Property' || property.computed) continue;
		const propertyKey = property.key;
		const matches =
			(propertyKey.type === 'Identifier' && propertyKey.name === key) ||
			(propertyKey.type === 'Literal' && propertyKey.value === key);
		if (matches) return property.value;
	}
	return undefined;
}

/** A plain string literal, or a template literal with no substitutions. */
function stringValue(value: Node | undefined): string | undefined {
	if (!value) return undefined;
	if (value.type === 'Literal' && typeof value.value === 'string') return value.value;
	if (value.type === 'TemplateLiteral' && value.expressions.length === 0) {
		return value.quasis[0]?.value.cooked ?? undefined;
	}
	return undefined;
}
