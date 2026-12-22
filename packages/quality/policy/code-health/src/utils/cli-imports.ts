import type { ImportRef } from '@n8n/rules-engine/ast';
import fg from 'fast-glob';
import { ts } from 'ts-morph';
import type { CompilerOptions, SourceFile } from 'ts-morph';
import * as fs from 'node:fs';
import * as path from 'node:path';

export const CLI_PATH = 'packages/cli';
export const MODULES_PATH = `${CLI_PATH}/src/modules`;

export function isWithin(directory: string, target: string): boolean {
	return target === directory || target.startsWith(`${directory}${path.sep}`);
}

/** Reads compiler options from `packages/cli/tsconfig.json` without scanning source files. */
export function loadCliCompilerOptions(rootDir: string): CompilerOptions {
	const configPath = path.join(rootDir, CLI_PATH, 'tsconfig.json');
	if (!fs.existsSync(configPath)) return {};

	const readResult = ts.readConfigFile(configPath, (p) => ts.sys.readFile(p));
	if (readResult.error || !readResult.config) return {};

	const parsed = ts.parseJsonConfigFileContent(
		readResult.config,
		{ ...ts.sys, readDirectory: () => [] },
		path.dirname(configPath),
		undefined,
		configPath,
	);
	return parsed.options;
}

/** Lists matching cli files without loading their ASTs into memory. */
export function findCliFiles(globs: string[]): string[] {
	return fg.sync(globs.map((glob) => glob.replaceAll('\\', '/')));
}

/** Parses one file with the TypeScript compiler API so its AST can be collected immediately after use. */
export function parseSourceFile(filePath: string, content?: string): ts.SourceFile {
	const sourceText = content ?? fs.readFileSync(filePath, 'utf8');
	return ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, false);
}

/** True when any configured path alias resolves inside `directory` (so a substring pre-filter cannot skip files). */
export function hasAliasInto(
	rootDir: string,
	options: CompilerOptions,
	directory: string,
): boolean {
	const base = options.baseUrl ?? path.join(rootDir, CLI_PATH);
	for (const targets of Object.values(options.paths ?? {})) {
		for (const target of targets) {
			const prefix = target.includes('*') ? target.slice(0, target.indexOf('*')) : target;
			const resolved = path.resolve(base, prefix);
			if (isWithin(directory, resolved)) return true;
		}
	}
	return false;
}

/** Resolves a relative or cli-aliased specifier to an absolute path, without extension lookup. */
export function resolveLocalImport(
	rootDir: string,
	filePath: string,
	specifier: string,
	options: CompilerOptions,
): string | undefined {
	if (specifier.startsWith('.')) return path.resolve(path.dirname(filePath), specifier);
	if (path.isAbsolute(specifier)) return path.normalize(specifier);
	const base = options.baseUrl ?? path.join(rootDir, CLI_PATH);
	for (const [alias, targets] of Object.entries(options.paths ?? { '@/*': ['./src/*'] })) {
		const wildcard = alias.indexOf('*');
		if (wildcard === -1 && alias === specifier) return path.resolve(base, targets[0]);
		if (wildcard === -1) continue;
		const prefix = alias.slice(0, wildcard);
		const suffix = alias.slice(wildcard + 1);
		if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue;
		const matched = specifier.slice(prefix.length, specifier.length - suffix.length);
		return path.resolve(base, targets[0].replace('*', matched));
	}
	return undefined;
}

/** Test helpers whose first argument is a module specifier: mocking a file reaches into it. */
const MODULE_SPECIFIER_CALLS = new Set([
	'vi.mock',
	'vi.doMock',
	'vi.unmock',
	'vi.doUnmock',
	'vi.importActual',
	'vi.importMock',
	'jest.mock',
	'jest.doMock',
	'jest.unmock',
	'jest.requireActual',
	'jest.requireMock',
]);

function importIsTypeOnly(declaration: ts.ImportDeclaration): boolean {
	const clause = declaration.importClause;
	if (!clause) return false;
	if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return true;
	if (clause.name) return false;
	const bindings = clause.namedBindings;
	if (!bindings || !ts.isNamedImports(bindings) || bindings.elements.length === 0) return false;
	return bindings.elements.every((element) => element.isTypeOnly);
}

function exportIsTypeOnly(declaration: ts.ExportDeclaration): boolean {
	if (declaration.isTypeOnly) return true;
	const clause = declaration.exportClause;
	if (!clause || !ts.isNamedExports(clause) || clause.elements.length === 0) return false;
	return clause.elements.every((element) => element.isTypeOnly);
}

function lineOf(sourceFile: ts.SourceFile, node: ts.Node): number {
	return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

/**
 * Static imports and exports, `import('…')` types, dynamic `import()` / `require()` calls with a
 * literal, and the literal module specifier of `vi.mock` and the other module mocking helpers.
 */
export function importReferences(file: SourceFile | ts.SourceFile): ImportRef[] {
	const sourceFile = 'compilerNode' in file ? file.compilerNode : file;
	const references: ImportRef[] = [];

	const visit = (node: ts.Node): void => {
		if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
			references.push({
				specifier: node.moduleSpecifier.text,
				typeOnly: importIsTypeOnly(node),
				line: lineOf(sourceFile, node),
			});
			return;
		}

		if (ts.isExportDeclaration(node)) {
			if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
				references.push({
					specifier: node.moduleSpecifier.text,
					typeOnly: exportIsTypeOnly(node),
					line: lineOf(sourceFile, node),
				});
			}
			return;
		}

		if (ts.isImportTypeNode(node)) {
			if (ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
				references.push({
					specifier: node.argument.literal.text,
					typeOnly: true,
					line: lineOf(sourceFile, node.argument.literal),
				});
			}
		} else if (ts.isCallExpression(node) && node.arguments.length > 0) {
			const [argument] = node.arguments;
			const expression = node.expression;
			if (expression.kind === ts.SyntaxKind.ImportKeyword) {
				if (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument)) {
					references.push({
						specifier: argument.text,
						typeOnly: false,
						line: lineOf(sourceFile, argument),
					});
				}
			} else if (
				ts.isIdentifier(expression) &&
				expression.text === 'require' &&
				ts.isStringLiteral(argument)
			) {
				references.push({
					specifier: argument.text,
					typeOnly: false,
					line: lineOf(sourceFile, argument),
				});
			} else if (
				(ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument)) &&
				MODULE_SPECIFIER_CALLS.has(expression.getText(sourceFile))
			) {
				references.push({
					specifier: argument.text,
					typeOnly: false,
					line: lineOf(sourceFile, argument),
				});
			}
		}

		ts.forEachChild(node, visit);
	};

	ts.forEachChild(sourceFile, visit);
	return references;
}

/** The path of `target` below `directory`, in `/` form, without extension or `/index`. */
export function entryPointOf(directory: string, target: string): string {
	return path
		.relative(directory, target)
		.replace(/\.(?:ts|js)$/, '')
		.split(path.sep)
		.join('/')
		.replace(/(?:^|\/)index$/, '');
}
