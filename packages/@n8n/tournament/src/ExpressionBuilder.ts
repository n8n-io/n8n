import type { namedTypes } from 'ast-types';
import { builders as b } from 'ast-types';
import type { ExpressionKind, StatementKind } from 'ast-types/lib/gen/kinds';
import type { types } from 'recast';
import { parse, visit, print } from 'recast';

import type { TournamentHooks } from './ast';
import { splitExpression } from './ExpressionSplitter';
import type { ExpressionCode, ExpressionText } from './ExpressionSplitter';
import { parseWithEsprimaNext } from './Parser';
import { globalIdentifier, jsVariablePolyfill, rawStringLiteral } from './VariablePolyfill';
import type { DataNode } from './VariablePolyfill';

export interface ExpressionAnalysis {
	has: {
		function: boolean;
		templateString: boolean;
	};
}

const v = b.identifier('v');

const shouldAlwaysWrapList = ['window', 'global', 'this'];

const shouldWrapInTry = (node: namedTypes.ASTNode) => {
	let shouldWrap = false;

	visit(node, {
		visitMemberExpression() {
			shouldWrap = true;
			return false;
		},
		visitCallExpression() {
			shouldWrap = true;
			return false;
		},
		visitIdentifier(path) {
			if (shouldAlwaysWrapList.includes(path.node.name)) {
				shouldWrap = true;
				return false;
			}
			this.traverse(path);
			return;
		},
	});

	return shouldWrap;
};

const hasFunction = (node: types.namedTypes.ASTNode) => {
	let hasFn = false;

	visit(node, {
		visitFunctionExpression() {
			hasFn = true;
			return false;
		},
		visitFunctionDeclaration() {
			hasFn = true;
			return false;
		},
		visitArrowFunctionExpression() {
			hasFn = true;
			return false;
		},
	});

	return hasFn;
};

const hasTemplateString = (node: types.namedTypes.ASTNode) => {
	let hasTemp = false;

	visit(node, {
		visitTemplateLiteral(path) {
			if (path.node.expressions.length) {
				hasTemp = true;
				return false;
			}
			this.traverse(path);
			return;
		},
	});

	return hasTemp;
};

const wrapInErrorHandler = (node: StatementKind) => {
	return b.tryStatement(
		b.blockStatement([node]),
		b.catchClause(
			b.identifier('e'),
			null,
			b.blockStatement([
				b.expressionStatement(
					b.callExpression(b.identifier('E'), [b.identifier('e'), b.thisExpression()]),
				),
			]),
		),
	);
};

const maybeWrapExpr = (expr: string): string => {
	if (expr.trimStart()[0] === '{') {
		return '(' + expr + ')';
	}
	return expr;
};

const buildFunctionBody = (expr: ExpressionKind) => {
	return b.blockStatement([
		// v = (<actual expression>)
		b.expressionStatement(b.assignmentExpression('=', v, expr)),
		// Return value or empty string on some falsy values
		// return v || v === 0 || v === false ? v : 0
		// The ordering is important for AST nodes to match
		// tmpl's output
		b.returnStatement(
			b.conditionalExpression(
				b.logicalExpression(
					'||',
					b.logicalExpression('||', v, b.binaryExpression('===', v, b.literal(0))),
					b.binaryExpression('===', v, b.literal(false)),
				),
				v,
				rawStringLiteral(''),
			),
		),
	]);
};

export type ParsedCode = ExpressionCode & { parsed: types.namedTypes.File };

const LINE_TERMINATOR = /[\n\r\u2028\u2029]/;

/** Whether the node is a string literal whose source text spans more than one line. */
const isMultiLineStringLiteral = (
	node: types.namedTypes.Literal,
): node is types.namedTypes.Literal & { value: string; raw: string } =>
	typeof node.value === 'string' &&
	'raw' in node &&
	typeof node.raw === 'string' &&
	LINE_TERMINATOR.test(node.raw);

const hasLineTerminator = (element: types.namedTypes.TemplateElement): boolean =>
	LINE_TERMINATOR.test(element.value.raw);

type LiteralTextStore = {
	/** Returns a one-line token that `restore` turns back into `text`. */
	hold: (text: string) => string;
	restore: (code: string) => string;
};

/** The identifier names and string values in the node, with their escapes decoded. */
const getDecodedTexts = (node: types.namedTypes.ASTNode): string[] => {
	const texts: string[] = [];
	visit(node, {
		visitIdentifier(path) {
			texts.push(path.node.name);
			this.traverse(path);
		},
		visitLiteral(path) {
			if (typeof path.node.value === 'string') {
				texts.push(path.node.value);
			}
			this.traverse(path);
		},
		visitTemplateElement(path) {
			texts.push(path.node.value.cooked ?? '');
			this.traverse(path);
		},
	});
	return texts;
};

/** The smallest number `id` such that no text contains `__n8n_literal_text_<id>_`. */
const getFreeTokenId = (texts: string[]): number => {
	const usedIds = new Set(
		texts.flatMap((text) =>
			Array.from(text.matchAll(/__n8n_literal_text_(\d+)(?=_)/g), (match) => Number(match[1])),
		),
	);
	let id = 0;
	while (usedIds.has(id)) {
		id++;
	}
	return id;
};

/**
 * Tokens that cannot occur in any of `texts`, so `restore` replaces only what `hold` returned.
 * `texts` must hold the source and every decoded name or value that the printer can emit.
 */
const createLiteralTextStore = (texts: string[]): LiteralTextStore => {
	const prefix = `__n8n_literal_text_${getFreeTokenId(texts)}_`;
	const held: string[] = [];
	return {
		hold: (text) => `${prefix}${held.push(text) - 1}__`,
		restore: (code) =>
			held.length === 0
				? code
				: code.replace(
						new RegExp(`${prefix}(\\d+)__`, 'g'),
						(_, index: string) => held[Number(index)],
					),
	};
};

// recast re-indents the lines of a node it prints, and inside a literal those
// lines are part of the value. The source text of a literal that spans lines
// goes through recast as a one-line token, and comes back unchanged after printing.
const fixStringNewLines = (
	node: types.namedTypes.File,
	literalText: LiteralTextStore,
): types.namedTypes.File => {
	visit(node, {
		visitLiteral(path) {
			this.traverse(path);
			if (isMultiLineStringLiteral(path.node)) {
				const { value, raw } = path.node;
				path.replace(
					Object.assign(b.literal(value), {
						extra: { raw: literalText.hold(raw), rawValue: value },
					}),
				);
			}
		},
		// recast drops the parentheses around a tag such as `((s) => s.raw)` when
		// it prints the tagged template again.
		visitTaggedTemplateExpression(path) {
			const isMultiLine = path.node.quasi.quasis.some(hasLineTerminator);
			this.traverse(path);
			if (isMultiLine) {
				Object.assign(path.node.tag, { extra: { parenthesized: true } });
			}
		},
		visitTemplateLiteral(path) {
			this.traverse(path);
			if (path.node.quasis.some(hasLineTerminator)) {
				const quasis = path.node.quasis.map((el) =>
					b.templateElement(
						{
							cooked: el.value.cooked,
							raw: hasLineTerminator(el) ? literalText.hold(el.value.raw) : el.value.raw,
						},
						el.tail,
					),
				);
				// `original: null` makes recast print the literal from scratch. When
				// recast patches a changed element into the source instead, it adds
				// a space between an element that ends in an identifier character
				// and the `${` after it, which changes the string value.
				const literal: types.namedTypes.TemplateLiteral & { original: null } = {
					...b.templateLiteral(quasis, path.node.expressions),
					original: null,
				};
				path.replace(literal);
			}
		},
	});

	return node;
};

type MultiLineLiteralFix = {
	/** Returns the node with each literal that spans lines held as a one-line token. */
	hold: (node: types.namedTypes.File) => types.namedTypes.File;
	/** Returns the code with each held literal back in its source text. */
	restore: (code: string) => string;
};

const noMultiLineLiteralFix: MultiLineLiteralFix = {
	hold: (node) => node,
	restore: (code) => code,
};

/**
 * The fix for the literals of `expr` that span lines. The source text of such a literal
 * is part of `expr`, so an expression without a line terminator needs no fix.
 */
const createMultiLineLiteralFix = (
	expr: string,
	dataNodeName: string,
	chunks: Array<ExpressionText | ParsedCode>,
): MultiLineLiteralFix => {
	if (LINE_TERMINATOR.test(expr)) {
		const literalText = createLiteralTextStore([
			expr,
			dataNodeName,
			...chunks.flatMap((chunk) => (chunk.type === 'code' ? getDecodedTexts(chunk.parsed) : [])),
		]);
		return {
			hold: (node) => fixStringNewLines(node, literalText),
			restore: literalText.restore,
		};
	}
	return noMultiLineLiteralFix;
};

export const getParsedExpression = (expr: string): Array<ExpressionText | ParsedCode> => {
	return splitExpression(expr).map<ExpressionText | ParsedCode>((chunk) => {
		if (chunk.type === 'code') {
			const code = maybeWrapExpr(chunk.text);
			const node = parse(code, {
				parser: { parse: parseWithEsprimaNext },
			}) as types.namedTypes.File;

			return { ...chunk, parsed: node };
		}
		return chunk;
	});
};

/**
 * Removes every statement after the first from a code chunk. The generated
 * code contains the first statement only, so the scope analysis must see the
 * same program.
 */
const keepFirstStatement = <T extends ExpressionText | ParsedCode>(chunk: T): T => {
	if (chunk.type === 'code') {
		chunk.parsed.program.body.splice(1);
	}
	return chunk;
};

export const getExpressionCode = (
	expr: string,
	dataNodeName: string,
	hooks: TournamentHooks,
): [string, ExpressionAnalysis] => {
	const chunks = getParsedExpression(expr).map(keepFirstStatement);
	const multiLineLiterals = createMultiLineLiteralFix(expr, dataNodeName, chunks);

	const newProg = b.program([
		b.variableDeclaration('var', [b.variableDeclarator(globalIdentifier, b.objectExpression([]))]),
	]);

	// Hold the passed-in `this` in a lexically-bound variable (default:
	// `___n8n_data`) and route all data access and the sanitizer through it.
	// A lexical binding cannot be reached by member shadowing the way `this`
	// can, and the reserved-name guards already block rebinding it.
	const dataNode: DataNode = b.identifier(dataNodeName);
	newProg.body.push(
		b.variableDeclaration('var', [b.variableDeclarator(dataNode, b.thisExpression())]),
	);
	// Reported back to callers, no longer used to shape the emitted code.
	const hasFn = chunks.filter((c) => c.type === 'code').some((c) => hasFunction(c.parsed));
	const hasTempString = chunks
		.filter((c) => c.type === 'code')
		.some((c) => hasTemplateString(c.parsed));

	// So for compatibility we parse expressions the same way that `tmpl` does.
	// This means we always have an initial text chunk but if there's only a blank
	// text chunk and a code chunk then we want to return the actual value of the
	// expression, not turn it into a string.
	if (
		chunks.length > 2 ||
		chunks[0].text !== '' ||
		// This is a blank expression. It should just return an empty string
		(chunks[0].text === '' && chunks.length === 1)
	) {
		let parts: ExpressionKind[] = [];
		for (const chunk of chunks) {
			// This is just a text chunks, push it up as a literal.
			if (chunk.type === 'text') {
				parts.push(rawStringLiteral(chunk.text));
				// This is a code chunk so do some magic
			} else {
				const fixed = multiLineLiterals.hold(chunk.parsed);
				for (const hook of hooks.before) {
					hook(fixed, dataNode);
				}
				const parsed = jsVariablePolyfill(fixed, dataNode)?.[0];
				if (parsed?.type !== 'ExpressionStatement') {
					throw new SyntaxError('Not a expression statement');
				}

				for (const hook of hooks.after) {
					hook(parsed, dataNode);
				}

				const functionBody = buildFunctionBody(parsed.expression);

				if (shouldWrapInTry(parsed)) {
					// Wraps the body of our expression function in a try/catch
					// to match tmpl
					functionBody.body = [
						wrapInErrorHandler(functionBody.body[0]),
						// This is for tmpl compat. It puts a ; after the try/catch
						// creating an empty statement. emptyStatement is just printed
						// to nothing so we use an expression statement with a blank
						// identifier.
						b.expressionStatement(b.identifier('')),
						functionBody.body[1],
					];
				}

				// Turn our expression into a function call with bound this. The function
				// it create has a parameter called `v` that we don't actually set. I think
				// this is a hack around only being able to use `var` and not `let`/`const`.
				parts.push(
					b.callExpression(
						b.memberExpression(b.functionExpression(null, [v], functionBody), b.identifier('call')),
						[b.thisExpression()],
					),
				);
			}
		}

		// Just return the raw string if it's just a single string
		if (chunks.length < 2) {
			newProg.body.push(b.returnStatement(parts[0]));
		} else {
			// Filter out empty string literals for compat
			parts = parts.filter((i) => !(i.type === 'Literal' && i.value === ''));
			newProg.body.push(
				b.returnStatement(
					b.callExpression(b.memberExpression(b.arrayExpression(parts), b.identifier('join')), [
						rawStringLiteral(''),
					]),
				),
			);
		}
	} else {
		const fixed = multiLineLiterals.hold((chunks[1] as ParsedCode).parsed);
		for (const hook of hooks.before) {
			hook(fixed, dataNode);
		}
		const parsed = jsVariablePolyfill(fixed, dataNode)?.[0];
		if (parsed?.type !== 'ExpressionStatement') {
			throw new SyntaxError('Not a expression statement');
		}

		for (const hook of hooks.after) {
			hook(parsed, dataNode);
		}

		let retData: StatementKind = b.returnStatement(parsed.expression);
		if (shouldWrapInTry(parsed)) {
			retData = wrapInErrorHandler(retData);
		}
		newProg.body.push(retData);
	}

	return [
		multiLineLiterals.restore(print(newProg).code),
		{ has: { function: hasFn, templateString: hasTempString } },
	];
};
