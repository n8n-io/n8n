#!/usr/bin/env node
// Emits a JSON manifest of every env var declared with the `@Env` decorator,
// for consumers outside this repo (the docs site). Static scan over source so
// the jsdoc descriptions come along; no package needs to be built first.
//
//   node scripts/env-vars-manifest.mjs            # JSON on stdout
//   node scripts/env-vars-manifest.mjs --out f.json
//
// The scan leaves out names and messages it cannot resolve and lists them on
// stderr. It still writes the manifest, then exits with code 1. The release
// job then attaches the partial manifest and sends an alert.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// ponytail: needs the TS 6 compiler API. TS 7 has none: when the root
// `typescript` moves to 7, import `@typescript/typescript6` instead.
import ts from 'typescript';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEPRECATIONS_FILE = 'packages/cli/src/deprecation/deprecation.service.ts';
const SKIP_DIRS = new Set(['node_modules', 'dist', '__tests__', 'test', 'tests']);
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;
// Increase on a change that breaks consumers (a removed or renamed field).
const SCHEMA_VERSION = 1;

const isSourceFile = (name) => /\.ts$/.test(name) && !/\.(test|spec|d)\.ts$/.test(name);

function* sourceFiles(dir) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (!SKIP_DIRS.has(entry.name)) yield* sourceFiles(path);
		} else if (isSourceFile(entry.name)) {
			yield path;
		}
	}
}

const text = (node, sf) => (node ? node.getText(sf) : undefined);

const parse = (file, source) => ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);

/** Strips `as const`, `satisfies X` and parentheses. */
function unwrap(node) {
	while (
		node &&
		(ts.isAsExpression(node) ||
			ts.isSatisfiesExpression(node) ||
			ts.isParenthesizedExpression(node))
	) {
		node = node.expression;
	}
	return node;
}

const propName = (name) =>
	name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : undefined;

const findProp = (obj, name) => obj.properties.find((p) => propName(p.name) === name);

/** Top-level `const NAME = ...` initializers of one source file. */
function constsOf(sf) {
	const consts = new Map();
	for (const statement of sf.statements) {
		if (!ts.isVariableStatement(statement)) continue;
		for (const decl of statement.declarationList.declarations) {
			if (ts.isIdentifier(decl.name) && decl.initializer) {
				consts.set(decl.name.text, unwrap(decl.initializer));
			}
		}
	}
	return consts;
}

/** Top-level `const NAME = ...` initializers of one TypeScript source string. */
export const parseConsts = (source, file = 'consts.ts') => constsOf(parse(file, source));

/** Top-level consts of every source file in one directory. */
function dirConsts(dir) {
	const consts = new Map();
	for (const name of readdirSync(dir)) {
		if (!isSourceFile(name)) continue;
		const path = join(dir, name);
		for (const entry of parseConsts(readFileSync(path, 'utf8'), path)) consts.set(...entry);
	}
	return consts;
}

/**
 * The string value of a literal, a template, `CONST` or `CONST.key`, with
 * consts looked up in `consts`. `undefined` when it is anything else.
 */
function stringValue(node, consts) {
	node = unwrap(node);
	if (!node) return undefined;
	if (ts.isStringLiteralLike(node)) return node.text;
	if (ts.isIdentifier(node)) return stringValue(consts.get(node.text), consts);
	if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
		const obj = unwrap(consts.get(node.expression.text));
		if (!obj || !ts.isObjectLiteralExpression(obj)) return undefined;
		const prop = findProp(obj, node.name.text);
		return prop && ts.isPropertyAssignment(prop)
			? stringValue(prop.initializer, consts)
			: undefined;
	}
	if (ts.isTemplateExpression(node)) {
		let value = node.head.text;
		for (const span of node.templateSpans) {
			const part = stringValue(span.expression, consts);
			if (part === undefined) return undefined;
			value += part + span.literal.text;
		}
		return value;
	}
	return undefined;
}

function jsDocOf(node) {
	const docs = node.jsDoc ?? [];
	const description = docs
		.map((d) => (typeof d.comment === 'string' ? d.comment : ts.getTextOfJSDocComment(d.comment)))
		.filter(Boolean)
		.join('\n');
	const deprecatedTag = ts.getJSDocDeprecatedTag(node);
	return {
		description: description || undefined,
		deprecated: deprecatedTag
			? ts.getTextOfJSDocComment(deprecatedTag.comment) || 'Deprecated.'
			: undefined,
	};
}

/**
 * Every `@Env(NAME, schema?)` property in one TypeScript source string.
 * `NAME` can be a string literal, or a `CONST` or `CONST.key` declared in this
 * file or in `siblings()` (the consts of the other files in its directory).
 * Names it cannot resolve go to `unresolved`.
 */
export function extractEnvVars(source, file, { siblings = () => new Map(), unresolved = [] } = {}) {
	const sf = parse(file, source);
	let consts;
	const getConsts = () => (consts ??= new Map([...siblings(), ...constsOf(sf)]));
	const vars = [];
	const visit = (node) => {
		if (ts.isClassDeclaration(node) && node.name) {
			const className = node.name.text;
			const classDoc = jsDocOf(node).description;
			for (const member of node.members) {
				if (!ts.isPropertyDeclaration(member)) continue;
				const env = ts
					.getDecorators(member)
					?.map((d) => d.expression)
					.find((e) => ts.isCallExpression(e) && e.expression.getText(sf) === 'Env');
				if (!env) continue;
				const [nameArg, schemaArg] = env.arguments;
				const name =
					nameArg && ts.isStringLiteralLike(nameArg)
						? nameArg.text
						: stringValue(nameArg, getConsts());
				if (!name || !ENV_NAME.test(name)) {
					unresolved.push(`${file}: @Env(${text(nameArg, sf) ?? ''})`);
					continue;
				}
				vars.push({
					name,
					...jsDocOf(member),
					type: text(member.type, sf),
					default: text(member.initializer, sf),
					schema: text(schemaArg, sf),
					class: className,
					classDescription: classDoc,
					property: member.name.getText(sf),
					file,
				});
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(sf);
	return vars;
}

/**
 * `envVar -> [{ message, condition }]` from the DeprecationService registry.
 * `condition` is the source text of `checkValue`, or `null` when the entry has
 * none (any value of the variable triggers the notice). One variable can have
 * more than one entry. Messages it cannot resolve go to `unresolved`.
 */
export function extractDeprecations(source, unresolved = []) {
	const sf = parse(DEPRECATIONS_FILE, source);
	const consts = constsOf(sf);
	const notices = new Map();
	const visit = (node) => {
		if (ts.isObjectLiteralExpression(node)) {
			const envVarProp = findProp(node, 'envVar');
			const envVar =
				envVarProp && ts.isPropertyAssignment(envVarProp)
					? stringValue(envVarProp.initializer, consts)
					: undefined;
			if (envVar) {
				const messageProp = findProp(node, 'message');
				const message =
					messageProp && ts.isPropertyAssignment(messageProp)
						? stringValue(messageProp.initializer, consts)
						: undefined;
				const check = findProp(node, 'checkValue');
				if (message === undefined) {
					unresolved.push(`${DEPRECATIONS_FILE}: message for ${envVar}`);
				} else {
					const condition = check
						? text(ts.isPropertyAssignment(check) ? check.initializer : check, sf)
						: null;
					notices.set(envVar, [...(notices.get(envVar) ?? []), { message, condition }]);
				}
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(sf);
	return notices;
}

export function buildManifest(root = ROOT) {
	const unresolved = [];
	const vars = [];
	const constsByDir = new Map();
	for (const path of sourceFiles(join(root, 'packages'))) {
		const source = readFileSync(path, 'utf8');
		if (!source.includes('@Env(')) continue;
		const dir = dirname(path);
		const siblings = () => {
			if (!constsByDir.has(dir)) constsByDir.set(dir, dirConsts(dir));
			return constsByDir.get(dir);
		};
		vars.push(...extractEnvVars(source, relative(root, path), { siblings, unresolved }));
	}

	const deprecationsPath = join(root, DEPRECATIONS_FILE);
	let deprecations = new Map();
	if (existsSync(deprecationsPath)) {
		deprecations = extractDeprecations(readFileSync(deprecationsPath, 'utf8'), unresolved);
	} else {
		unresolved.push(`${DEPRECATIONS_FILE}: file not found`);
	}
	for (const v of vars) v.deprecationNotices = deprecations.get(v.name);

	vars.sort((a, b) => a.name.localeCompare(b.name) || a.file.localeCompare(b.file));
	const { version } = JSON.parse(readFileSync(join(root, 'packages/cli/package.json'), 'utf8'));
	const uniqueCount = new Set(vars.map((v) => v.name)).size;
	// `complete` and `unresolved` let a consumer refuse a partial manifest
	// instead of reading a left-out name as a removed variable.
	const manifest = {
		schemaVersion: SCHEMA_VERSION,
		n8nVersion: version,
		complete: unresolved.length === 0,
		unresolved,
		count: vars.length,
		uniqueCount,
		vars,
	};
	return { manifest, unresolved };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const outIndex = process.argv.indexOf('--out');
	const out = outIndex === -1 ? undefined : process.argv[outIndex + 1];
	if (outIndex !== -1 && (!out || out.startsWith('--'))) {
		console.error('[env-vars-manifest] --out needs a file path');
		process.exit(2);
	}
	const { manifest, unresolved } = buildManifest();
	const json = JSON.stringify(manifest, null, '\t') + '\n';
	if (out) writeFileSync(out, json);
	else process.stdout.write(json);
	for (const entry of unresolved) console.error(`[env-vars-manifest] unresolved: ${entry}`);
	if (unresolved.length > 0) process.exitCode = 1;
}
