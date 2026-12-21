import { BaseRule } from '@n8n/rules-engine';
import type { Violation } from '@n8n/rules-engine';
import { ts } from 'ts-morph';
import type { CompilerOptions } from 'ts-morph';
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { CodeHealthContext } from '../context.js';
import {
	MODULES_PATH,
	findCliFiles,
	loadCliCompilerOptions,
	parseSourceFile,
	resolveLocalImport,
} from '../utils/cli-imports.js';

const AGENTS_MODULE_PATH = `${MODULES_PATH}/agents`;
const AGENTS_SDK_SRC_PATH = 'packages/@n8n/agents/src';
const RESERVED_TOOL_NAMES_FILE = `${AGENTS_MODULE_PATH}/tools/reserved-tool-names.ts`;
const BUILT_IN_TOOL_NAMES_FILE = `${AGENTS_MODULE_PATH}/tools/built-in-tool-names.ts`;

/**
 * Files that construct tools with dynamic runtime names.
 * Unresolvable `new Tool(...)` calls in these files are skipped, while statically
 * resolvable tool names in the same files are still checked.
 */
const DYNAMIC_TOOL_FACTORY_FILES = new Set([
	// User-configured node and workflow tools derive names from user config.
	`${AGENTS_MODULE_PATH}/tools/node-tool-factory.ts`,
	`${AGENTS_MODULE_PATH}/tools/workflow-tool-factory.ts`,
	// Channel integration tools use dynamic `<type>_context` / `<type>_action` names checked by `isIntegrationToolName`.
	`${AGENTS_MODULE_PATH}/integrations/integration-tool-factory.ts`,
	// Cloud browser toolkit tools come from `@n8n/mcp-browser` and are gated by `CLOUD_BROWSER_TOOLKIT_TOOL_NAMES`.
	`${AGENTS_MODULE_PATH}/cloud-browser/cloud-browser-tools.ts`,
	// Vector store tools derive `search_<name>` from user config.
	`${AGENTS_SDK_SRC_PATH}/sdk/vector-store.ts`,
]);

const COLLECTION_ITERATION_METHODS = new Set(['map', 'flatMap', 'forEach']);

type ConstValue =
	| { kind: 'string'; value: string }
	| { kind: 'strings'; values: string[] }
	| { kind: 'object'; properties: Map<string, ConstValue> };

interface ResolvedToolName {
	name: string;
	node: ts.Node;
}

interface ImportBinding {
	specifier: string;
	importedName: string;
}

interface ReExportEntry {
	specifier: string;
	exportedName?: string;
	localName?: string;
	star: boolean;
}

interface ModuleExportsIndex {
	sourceFile: ts.SourceFile;
	imports: Map<string, ImportBinding>;
	localConsts: Map<string, ts.Expression>;
	exportedConsts: Map<string, ts.Expression>;
	localExportAliases: Map<string, string>;
	reExports: ReExportEntry[];
}

interface ToolImportBindings {
	toolIdentifiers: Set<string>;
	toolNamespaces: Set<string>;
	builtToolIdentifiers: Set<string>;
}

function toPosixRelative(rootDir: string, filePath: string): string {
	return path.relative(rootDir, filePath).split(path.sep).join('/');
}

function isTestOrBuilderFile(relativePath: string): boolean {
	if (relativePath.endsWith('.test.ts') || relativePath.endsWith('.spec.ts')) return true;
	if (relativePath.includes('/__tests__/')) return true;
	if (relativePath.startsWith(`${AGENTS_MODULE_PATH}/builder/`)) return true;

	return false;
}

function unwrapExpression(expr: ts.Expression): ts.Expression {
	let current = expr;

	while (true) {
		if (
			ts.isParenthesizedExpression(current) ||
			ts.isAsExpression(current) ||
			ts.isSatisfiesExpression(current) ||
			ts.isTypeAssertionExpression(current) ||
			ts.isNonNullExpression(current)
		) {
			current = current.expression;
			continue;
		}

		return current;
	}
}

function getPropertyNameText(name: ts.PropertyName): string | undefined {
	if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
		return name.text;
	}

	return undefined;
}

function hasExportModifier(node: ts.Node): boolean {
	if (!ts.canHaveModifiers(node)) return false;

	const modifiers = ts.getModifiers(node);
	return modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false;
}

function collectStringsFromValue(value: ConstValue | undefined): string[] {
	if (!value) return [];
	if (value.kind === 'string') return [value.value];
	if (value.kind === 'strings') return value.values;

	const result: string[] = [];
	for (const nested of value.properties.values()) {
		result.push(...collectStringsFromValue(nested));
	}

	return result;
}

function extractModuleIndex(sourceFile: ts.SourceFile): ModuleExportsIndex {
	const imports = new Map<string, ImportBinding>();
	const localConsts = new Map<string, ts.Expression>();
	const exportedConsts = new Map<string, ts.Expression>();
	const localExportAliases = new Map<string, string>();
	const reExports: ReExportEntry[] = [];

	for (const statement of sourceFile.statements) {
		if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
			const clause = statement.importClause;
			if (!clause || clause.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;

			const bindings = clause.namedBindings;
			if (!bindings || !ts.isNamedImports(bindings)) continue;

			for (const element of bindings.elements) {
				if (element.isTypeOnly) continue;

				imports.set(element.name.text, {
					specifier: statement.moduleSpecifier.text,
					importedName: (element.propertyName ?? element.name).text,
				});
			}

			continue;
		}

		if (ts.isExportDeclaration(statement)) {
			if (statement.isTypeOnly) continue;

			const specifier =
				statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
					? statement.moduleSpecifier.text
					: undefined;

			if (!statement.exportClause) {
				if (specifier) {
					reExports.push({ specifier, star: true });
				}
				continue;
			}

			if (ts.isNamedExports(statement.exportClause)) {
				for (const element of statement.exportClause.elements) {
					if (element.isTypeOnly) continue;

					const exportedName = element.name.text;
					const localName = (element.propertyName ?? element.name).text;

					if (specifier) {
						reExports.push({ specifier, exportedName, localName, star: false });
					} else {
						localExportAliases.set(exportedName, localName);
					}
				}
			}

			continue;
		}

		if (ts.isVariableStatement(statement)) {
			const isExported = hasExportModifier(statement);

			for (const declaration of statement.declarationList.declarations) {
				if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;

				localConsts.set(declaration.name.text, declaration.initializer);
				if (isExported) {
					exportedConsts.set(declaration.name.text, declaration.initializer);
				}
			}
		}
	}

	return {
		sourceFile,
		imports,
		localConsts,
		exportedConsts,
		localExportAliases,
		reExports,
	};
}

function resolveTsFileCandidate(candidatePath: string): string | undefined {
	const stripped = candidatePath.replace(/\.(?:[cm]?js)$/, '');

	if (stripped.endsWith('.ts') && fs.existsSync(stripped)) return stripped;

	const withExt = `${stripped}.ts`;
	if (fs.existsSync(withExt)) return withExt;

	const indexFile = path.join(stripped, 'index.ts');
	if (fs.existsSync(indexFile)) return indexFile;

	return undefined;
}

class ConstResolver {
	private readonly moduleCache = new Map<string, ModuleExportsIndex>();
	private readonly exportValueCache = new Map<string, ConstValue | undefined>();
	private readonly packageExportsCache = new Map<string, Record<string, unknown> | null>();

	constructor(
		private readonly rootDir: string,
		private readonly cliOptions: CompilerOptions,
	) {}

	resolveImportPath(fromFile: string, specifier: string): string | undefined {
		const localCandidate = resolveLocalImport(this.rootDir, fromFile, specifier, this.cliOptions);
		if (localCandidate) {
			return resolveTsFileCandidate(localCandidate);
		}

		if (!specifier.startsWith('@n8n/')) return undefined;

		const segments = specifier.split('/');
		if (segments.length < 2) return undefined;

		const packageDir = path.join(this.rootDir, 'packages', segments[0], segments[1]);
		if (!fs.existsSync(packageDir)) return undefined;

		const subpath = segments.slice(2).join('/');
		if (!subpath) {
			return resolveTsFileCandidate(path.join(packageDir, 'src', 'index'));
		}

		const mapped = this.resolvePackageExportSubpath(packageDir, `./${subpath}`);
		if (mapped) return mapped;

		return resolveTsFileCandidate(path.join(packageDir, 'src', subpath));
	}

	getModuleIndex(filePath: string, preParsed?: ts.SourceFile): ModuleExportsIndex | undefined {
		const normalized = path.normalize(filePath);
		const cached = this.moduleCache.get(normalized);
		if (cached) return cached;

		if (!preParsed && !fs.existsSync(normalized)) return undefined;

		const sourceFile = preParsed ?? parseSourceFile(normalized);
		const index = extractModuleIndex(sourceFile);
		this.moduleCache.set(normalized, index);

		return index;
	}

	resolveExport(
		filePath: string,
		exportName: string,
		visiting = new Set<string>(),
	): ConstValue | undefined {
		const normalized = path.normalize(filePath);
		const key = `${normalized}::${exportName}`;

		if (this.exportValueCache.has(key)) return this.exportValueCache.get(key);
		if (visiting.has(key)) return undefined;

		visiting.add(key);

		const index = this.getModuleIndex(normalized);
		if (!index) return undefined;

		let result: ConstValue | undefined;

		const directExpr = index.exportedConsts.get(exportName);
		if (directExpr) {
			result = this.evaluateExpression(directExpr, normalized, undefined, visiting);
		} else if (index.localExportAliases.has(exportName)) {
			const localName = index.localExportAliases.get(exportName)!;
			result = this.resolveIdentifier(localName, normalized, undefined, visiting);
		} else {
			result = this.resolveFromReExports(index, normalized, exportName, visiting);
		}

		visiting.delete(key);
		this.exportValueCache.set(key, result);

		return result;
	}

	evaluateExpression(
		expr: ts.Expression,
		filePath: string,
		localBindings?: Map<string, ts.Expression>,
		visiting = new Set<string>(),
	): ConstValue | undefined {
		const unwrapped = unwrapExpression(expr);

		if (ts.isStringLiteral(unwrapped) || ts.isNoSubstitutionTemplateLiteral(unwrapped)) {
			return { kind: 'string', value: unwrapped.text };
		}

		if (ts.isIdentifier(unwrapped)) {
			return this.resolveIdentifier(unwrapped.text, filePath, localBindings, visiting);
		}

		if (ts.isArrayLiteralExpression(unwrapped)) {
			return this.evaluateArrayLiteral(unwrapped, filePath, localBindings, visiting);
		}

		if (
			ts.isNewExpression(unwrapped) &&
			ts.isIdentifier(unwrapped.expression) &&
			unwrapped.expression.text === 'Set' &&
			unwrapped.arguments &&
			unwrapped.arguments.length === 1
		) {
			const argValue = this.evaluateExpression(
				unwrapped.arguments[0],
				filePath,
				localBindings,
				visiting,
			);
			if (argValue?.kind === 'strings') return argValue;
			if (argValue?.kind === 'string') return { kind: 'strings', values: [argValue.value] };
			return undefined;
		}

		if (ts.isObjectLiteralExpression(unwrapped)) {
			return this.evaluateObjectLiteral(unwrapped, filePath, localBindings, visiting);
		}

		if (ts.isPropertyAccessExpression(unwrapped)) {
			const target = this.evaluateExpression(
				unwrapped.expression,
				filePath,
				localBindings,
				visiting,
			);
			if (target?.kind === 'object') {
				return target.properties.get(unwrapped.name.text);
			}
			return undefined;
		}

		if (
			ts.isCallExpression(unwrapped) &&
			ts.isPropertyAccessExpression(unwrapped.expression) &&
			ts.isIdentifier(unwrapped.expression.expression) &&
			unwrapped.expression.expression.text === 'Object' &&
			unwrapped.expression.name.text === 'values' &&
			unwrapped.arguments.length === 1
		) {
			const objValue = this.evaluateExpression(
				unwrapped.arguments[0],
				filePath,
				localBindings,
				visiting,
			);
			if (objValue?.kind !== 'object') return undefined;

			return { kind: 'strings', values: collectStringsFromValue(objValue) };
		}

		return undefined;
	}

	private resolveIdentifier(
		name: string,
		filePath: string,
		localBindings?: Map<string, ts.Expression>,
		visiting = new Set<string>(),
	): ConstValue | undefined {
		const normalized = path.normalize(filePath);
		const visitKey = `${normalized}#${name}`;
		if (visiting.has(visitKey)) return undefined;

		visiting.add(visitKey);

		try {
			const scopedInit = localBindings?.get(name);
			if (scopedInit) {
				return this.evaluateExpression(scopedInit, normalized, localBindings, visiting);
			}

			const index = this.getModuleIndex(normalized);
			if (!index) return undefined;

			const moduleInit = index.localConsts.get(name);
			if (moduleInit) {
				return this.evaluateExpression(moduleInit, normalized, undefined, visiting);
			}

			const binding = index.imports.get(name);
			if (!binding) return undefined;

			const targetFile = this.resolveImportPath(normalized, binding.specifier);
			if (!targetFile) return undefined;

			return this.resolveExport(targetFile, binding.importedName, visiting);
		} finally {
			visiting.delete(visitKey);
		}
	}

	private resolveFromReExports(
		index: ModuleExportsIndex,
		fromFile: string,
		exportName: string,
		visiting: Set<string>,
	): ConstValue | undefined {
		for (const entry of index.reExports) {
			if (!entry.star && entry.exportedName === exportName) {
				const targetFile = this.resolveImportPath(fromFile, entry.specifier);
				if (!targetFile) continue;

				return this.resolveExport(targetFile, entry.localName ?? exportName, visiting);
			}
		}

		for (const entry of index.reExports) {
			if (!entry.star) continue;

			const targetFile = this.resolveImportPath(fromFile, entry.specifier);
			if (!targetFile) continue;

			const found = this.resolveExport(targetFile, exportName, visiting);
			if (found) return found;
		}

		return undefined;
	}

	private evaluateArrayLiteral(
		node: ts.ArrayLiteralExpression,
		filePath: string,
		localBindings?: Map<string, ts.Expression>,
		visiting = new Set<string>(),
	): ConstValue | undefined {
		const values: string[] = [];

		for (const element of node.elements) {
			if (ts.isSpreadElement(element)) {
				const spreadValue = this.evaluateExpression(
					element.expression,
					filePath,
					localBindings,
					visiting,
				);
				if (!spreadValue) return undefined;
				values.push(...collectStringsFromValue(spreadValue));
				continue;
			}

			const itemValue = this.evaluateExpression(element, filePath, localBindings, visiting);
			if (itemValue?.kind !== 'string') return undefined;
			values.push(itemValue.value);
		}

		return { kind: 'strings', values };
	}

	private evaluateObjectLiteral(
		node: ts.ObjectLiteralExpression,
		filePath: string,
		localBindings?: Map<string, ts.Expression>,
		visiting = new Set<string>(),
	): ConstValue {
		const properties = new Map<string, ConstValue>();

		for (const prop of node.properties) {
			if (ts.isPropertyAssignment(prop)) {
				const key = getPropertyNameText(prop.name);
				if (!key) continue;

				const value = this.evaluateExpression(prop.initializer, filePath, localBindings, visiting);
				if (value) properties.set(key, value);
				continue;
			}

			if (ts.isShorthandPropertyAssignment(prop)) {
				const key = prop.name.text;
				const value = this.resolveIdentifier(key, filePath, localBindings, visiting);
				if (value) properties.set(key, value);
				continue;
			}

			if (ts.isSpreadAssignment(prop)) {
				const spreadValue = this.evaluateExpression(
					prop.expression,
					filePath,
					localBindings,
					visiting,
				);
				if (spreadValue?.kind === 'object') {
					for (const [k, v] of spreadValue.properties) {
						properties.set(k, v);
					}
				}
			}
		}

		return { kind: 'object', properties };
	}

	private resolvePackageExportSubpath(packageDir: string, exportKey: string): string | undefined {
		let exportsField = this.packageExportsCache.get(packageDir);

		if (exportsField === undefined) {
			const manifestPath = path.join(packageDir, 'package.json');
			if (!fs.existsSync(manifestPath)) {
				this.packageExportsCache.set(packageDir, null);
				return undefined;
			}

			const manifest: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
			exportsField =
				manifest !== null &&
				typeof manifest === 'object' &&
				'exports' in manifest &&
				manifest.exports !== null &&
				typeof manifest.exports === 'object'
					? (manifest.exports as Record<string, unknown>)
					: null;
			this.packageExportsCache.set(packageDir, exportsField);
		}

		if (!exportsField) return undefined;

		const target = exportsField[exportKey];
		const targetPath =
			typeof target === 'string'
				? target
				: target !== null && typeof target === 'object' && 'import' in target
					? typeof target.import === 'string'
						? target.import
						: undefined
					: target !== null && typeof target === 'object' && 'default' in target
						? typeof target.default === 'string'
							? target.default
							: undefined
						: undefined;

		if (!targetPath) return undefined;

		const srcPath = targetPath.replace(/^\.\/dist\//, './src/').replace(/\.(?:[cm]?js)$/, '');
		return resolveTsFileCandidate(path.resolve(packageDir, srcPath));
	}
}

function isAgentsSdkToolImport(
	rootDir: string,
	filePath: string,
	specifier: string,
	resolver: ConstResolver,
): boolean {
	if (specifier === '@n8n/agents' || specifier === '@n8n/agents/tool') return true;

	const resolved = resolver.resolveImportPath(filePath, specifier);
	if (!resolved) return false;

	const relative = toPosixRelative(rootDir, resolved);
	return (
		relative === `${AGENTS_SDK_SRC_PATH}/sdk/tool.ts` ||
		relative === `${AGENTS_SDK_SRC_PATH}/sdk/index.ts` ||
		relative === `${AGENTS_SDK_SRC_PATH}/index.ts`
	);
}

function isAgentsSdkBuiltToolImport(
	rootDir: string,
	filePath: string,
	specifier: string,
	resolver: ConstResolver,
): boolean {
	if (isAgentsSdkToolImport(rootDir, filePath, specifier, resolver)) return true;

	const resolved = resolver.resolveImportPath(filePath, specifier);
	if (!resolved) return false;

	const relative = toPosixRelative(rootDir, resolved);
	return (
		relative === `${AGENTS_SDK_SRC_PATH}/types/sdk/tool.ts` ||
		relative === `${AGENTS_SDK_SRC_PATH}/types/index.ts`
	);
}

function extractToolImportBindings(
	rootDir: string,
	sourceFile: ts.SourceFile,
	resolver: ConstResolver,
): ToolImportBindings {
	const toolIdentifiers = new Set<string>();
	const toolNamespaces = new Set<string>();
	const builtToolIdentifiers = new Set<string>();
	const filePath = sourceFile.fileName;

	for (const statement of sourceFile.statements) {
		if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
			continue;
		}

		const specifier = statement.moduleSpecifier.text;
		const clause = statement.importClause;
		if (!clause) continue;

		const isTypeOnlyClause = clause.phaseModifier === ts.SyntaxKind.TypeKeyword;
		const bindings = clause.namedBindings;
		if (!bindings) continue;

		if (
			!isTypeOnlyClause &&
			ts.isNamespaceImport(bindings) &&
			isAgentsSdkToolImport(rootDir, filePath, specifier, resolver)
		) {
			toolNamespaces.add(bindings.name.text);
			continue;
		}

		if (!ts.isNamedImports(bindings)) continue;

		const importsTool =
			!isTypeOnlyClause && isAgentsSdkToolImport(rootDir, filePath, specifier, resolver);
		const importsBuiltTool = isAgentsSdkBuiltToolImport(rootDir, filePath, specifier, resolver);

		for (const element of bindings.elements) {
			const originalName = (element.propertyName ?? element.name).text;
			const localName = element.name.text;

			if (importsTool && !element.isTypeOnly && originalName === 'Tool') {
				toolIdentifiers.add(localName);
			}

			if (importsBuiltTool && originalName === 'BuiltTool') {
				builtToolIdentifiers.add(localName);
			}
		}
	}

	return { toolIdentifiers, toolNamespaces, builtToolIdentifiers };
}

function isNewAgentsToolExpression(node: ts.NewExpression, bindings: ToolImportBindings): boolean {
	if (ts.isIdentifier(node.expression)) {
		return bindings.toolIdentifiers.has(node.expression.text);
	}

	if (
		ts.isPropertyAccessExpression(node.expression) &&
		ts.isIdentifier(node.expression.expression) &&
		node.expression.name.text === 'Tool'
	) {
		return bindings.toolNamespaces.has(node.expression.expression.text);
	}

	return false;
}

function typeNodeReferencesBuiltTool(
	typeNode: ts.TypeNode | undefined,
	builtToolIdentifiers: Set<string>,
): boolean {
	if (!typeNode || builtToolIdentifiers.size === 0) return false;

	let found = false;

	const visit = (node: ts.Node): void => {
		if (found) return;
		if (
			ts.isTypeReferenceNode(node) &&
			ts.isIdentifier(node.typeName) &&
			builtToolIdentifiers.has(node.typeName.text)
		) {
			found = true;
			return;
		}
		ts.forEachChild(node, visit);
	};

	visit(typeNode);
	return found;
}

function getObjectLiteralNameExpression(
	node: ts.ObjectLiteralExpression,
): ts.Expression | undefined {
	for (const prop of node.properties) {
		if (ts.isPropertyAssignment(prop) && getPropertyNameText(prop.name) === 'name') {
			return prop.initializer;
		}
		if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === 'name') {
			return prop.name;
		}
	}

	return undefined;
}

function getEnclosingLocalFunctionName(ancestors: ts.Node[], index: number): string | undefined {
	const node = ancestors[index];
	if (ts.isFunctionDeclaration(node) && node.name) return node.name.text;

	if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
		const parent = ancestors[index - 1];
		if (
			parent &&
			ts.isVariableDeclaration(parent) &&
			parent.initializer === node &&
			ts.isIdentifier(parent.name)
		) {
			return parent.name.text;
		}
	}

	return undefined;
}

function isDirectlyTypedBuiltToolObject(
	node: ts.ObjectLiteralExpression,
	ancestors: ts.Node[],
	builtToolIdentifiers: Set<string>,
): boolean {
	let target: ts.Node = node;
	let parentIndex = ancestors.length - 1;

	while (parentIndex >= 0 && ts.isParenthesizedExpression(ancestors[parentIndex])) {
		target = ancestors[parentIndex];
		parentIndex -= 1;
	}

	const parent = ancestors[parentIndex];
	if (!parent) return false;

	if (ts.isVariableDeclaration(parent) && parent.initializer === target) {
		return typeNodeReferencesBuiltTool(parent.type, builtToolIdentifiers);
	}

	if (
		(ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent)) &&
		parent.expression === target
	) {
		return typeNodeReferencesBuiltTool(parent.type, builtToolIdentifiers);
	}

	if (ts.isReturnStatement(parent) && parent.expression === target) {
		for (let i = parentIndex - 1; i >= 0; i--) {
			const ancestor = ancestors[i];
			if (
				ts.isFunctionDeclaration(ancestor) ||
				ts.isMethodDeclaration(ancestor) ||
				ts.isFunctionExpression(ancestor) ||
				ts.isArrowFunction(ancestor)
			) {
				return typeNodeReferencesBuiltTool(ancestor.type, builtToolIdentifiers);
			}
		}
	}

	return false;
}

function collectLocalFunctions(sourceFile: ts.SourceFile): Map<string, ts.FunctionDeclaration> {
	const functions = new Map<string, ts.FunctionDeclaration>();

	const visit = (node: ts.Node): void => {
		if (ts.isFunctionDeclaration(node) && node.name && node.body) {
			functions.set(node.name.text, node);
		}
		ts.forEachChild(node, visit);
	};

	ts.forEachChild(sourceFile, visit);
	return functions;
}

function collectCallsToFunction(sourceFile: ts.SourceFile, fnName: string): ts.CallExpression[] {
	const calls: ts.CallExpression[] = [];

	const visit = (node: ts.Node): void => {
		if (
			ts.isCallExpression(node) &&
			ts.isIdentifier(node.expression) &&
			node.expression.text === fnName
		) {
			calls.push(node);
		}
		ts.forEachChild(node, visit);
	};

	ts.forEachChild(sourceFile, visit);
	return calls;
}

function collectLocalConstBindings(ancestors: ts.Node[]): Map<string, ts.Expression> {
	const bindings = new Map<string, ts.Expression>();

	for (const ancestor of ancestors) {
		const statements = ts.isBlock(ancestor) || ts.isSourceFile(ancestor) ? ancestor.statements : [];
		for (const statement of statements) {
			if (!ts.isVariableStatement(statement)) continue;
			for (const declaration of statement.declarationList.declarations) {
				if (ts.isIdentifier(declaration.name) && declaration.initializer) {
					bindings.set(declaration.name.text, declaration.initializer);
				}
			}
		}
	}

	return bindings;
}

function resolveFunctionReturnStrings(
	fn: ts.FunctionDeclaration,
	filePath: string,
	resolver: ConstResolver,
): string[] {
	if (!fn.body) return [];

	const results: string[] = [];

	const visit = (node: ts.Node): void => {
		if (ts.isReturnStatement(node) && node.expression) {
			const value = resolver.evaluateExpression(node.expression, filePath);
			results.push(...collectStringsFromValue(value));
			return;
		}
		if (
			node !== fn &&
			(ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node))
		) {
			return;
		}
		ts.forEachChild(node, visit);
	};

	visit(fn.body);
	return results;
}

function resolveExpressionToToolNames(
	expr: ts.Expression,
	sourceFile: ts.SourceFile,
	ancestors: ts.Node[],
	localFunctions: Map<string, ts.FunctionDeclaration>,
	resolver: ConstResolver,
	depth = 0,
): ResolvedToolName[] {
	if (depth > 4) return [];

	const filePath = sourceFile.fileName;
	const localBindings = collectLocalConstBindings(ancestors);
	const direct = resolver.evaluateExpression(expr, filePath, localBindings);
	const directStrings = collectStringsFromValue(direct);

	if (directStrings.length > 0) {
		return directStrings.map((name) => ({ name, node: expr }));
	}

	const unwrapped = unwrapExpression(expr);

	if (ts.isCallExpression(unwrapped) && ts.isIdentifier(unwrapped.expression)) {
		const targetFn = localFunctions.get(unwrapped.expression.text);
		if (targetFn) {
			const returned = resolveFunctionReturnStrings(targetFn, filePath, resolver);
			if (returned.length > 0) {
				return returned.map((name) => ({ name, node: unwrapped }));
			}
		}
	}

	if (!ts.isIdentifier(unwrapped)) return [];

	const identifierName = unwrapped.text;

	// Trace `const toolName = localHelper(...)` inside the same function scope.
	const localInit = localBindings.get(identifierName);
	if (localInit && localInit !== unwrapped) {
		const resolved = resolveExpressionToToolNames(
			localInit,
			sourceFile,
			ancestors,
			localFunctions,
			resolver,
			depth + 1,
		);
		if (resolved.length > 0) return resolved;
	}

	// Trace loop and helper-parameter patterns from the innermost enclosing construct outward.
	for (let i = ancestors.length - 1; i >= 0; i--) {
		const ancestor = ancestors[i];

		// Pattern: `for (const name of TOOL_NAMES) { new Tool(name); }`
		if (ts.isForOfStatement(ancestor) && ts.isVariableDeclarationList(ancestor.initializer)) {
			const [decl] = ancestor.initializer.declarations;
			if (decl && ts.isIdentifier(decl.name) && decl.name.text === identifierName) {
				const collection = resolver.evaluateExpression(
					ancestor.expression,
					filePath,
					localBindings,
				);
				const names = collectStringsFromValue(collection);
				if (names.length > 0) {
					return names.map((name) => ({ name, node: unwrapped }));
				}
			}
		}

		// Pattern: `TOOL_NAMES.flatMap((name) => new Tool(name))`
		if (
			(ts.isArrowFunction(ancestor) || ts.isFunctionExpression(ancestor)) &&
			ancestor.parameters.length > 0 &&
			ts.isIdentifier(ancestor.parameters[0].name) &&
			ancestor.parameters[0].name.text === identifierName
		) {
			const callParent = ancestors[i - 1];
			if (
				callParent &&
				ts.isCallExpression(callParent) &&
				callParent.arguments[0] === ancestor &&
				ts.isPropertyAccessExpression(callParent.expression) &&
				COLLECTION_ITERATION_METHODS.has(callParent.expression.name.text)
			) {
				const collection = resolver.evaluateExpression(
					callParent.expression.expression,
					filePath,
					localBindings,
				);
				const names = collectStringsFromValue(collection);
				if (names.length > 0) {
					return names.map((name) => ({ name, node: unwrapped }));
				}
			}
		}

		// Pattern: local helper `function scopedTool(name, ...)` or `const makeTool = (name) => new Tool(name)`
		const helperName = getEnclosingLocalFunctionName(ancestors, i);
		if (
			helperName &&
			(ts.isFunctionDeclaration(ancestor) ||
				ts.isArrowFunction(ancestor) ||
				ts.isFunctionExpression(ancestor))
		) {
			const paramIndex = ancestor.parameters.findIndex(
				(param) => ts.isIdentifier(param.name) && param.name.text === identifierName,
			);
			if (paramIndex !== -1) {
				const calls = collectCallsToFunction(sourceFile, helperName);
				const resolved: ResolvedToolName[] = [];

				for (const call of calls) {
					const callArg = call.arguments[paramIndex];
					if (!callArg) continue;

					const callAncestors = findAncestorsOf(sourceFile, call);
					resolved.push(
						...resolveExpressionToToolNames(
							callArg,
							sourceFile,
							callAncestors,
							localFunctions,
							resolver,
							depth + 1,
						),
					);
				}

				if (resolved.length > 0) return resolved;
			}
		}
	}

	return [];
}

function findAncestorsOf(sourceFile: ts.SourceFile, target: ts.Node): ts.Node[] {
	const pathNodes: ts.Node[] = [];

	const visit = (node: ts.Node): boolean => {
		if (node === target) return true;

		pathNodes.push(node);
		let found = false;

		ts.forEachChild(node, (child) => {
			if (!found && visit(child)) {
				found = true;
			}
		});

		if (!found) pathNodes.pop();
		return found;
	};

	visit(sourceFile);
	return pathNodes;
}

/**
 * Verifies that every built-in agent tool name in `packages/cli/src/modules/agents`
 * and `packages/@n8n/agents/src` is registered in `STATIC_RESERVED_TOOL_NAMES` in
 * `packages/cli/src/modules/agents/tools/reserved-tool-names.ts`.
 */
export class AgentsReservedToolNamesRule extends BaseRule<CodeHealthContext> {
	readonly id = 'agents-reserved-tool-names';
	readonly name = 'Agents Reserved Tool Names';
	readonly description =
		'Every built-in agent tool name must be registered in reserved-tool-names.ts so save and publish reject collisions.';
	readonly severity = 'error' as const;

	analyze({ rootDir }: CodeHealthContext): Violation[] {
		const agentsDir = path.join(rootDir, AGENTS_MODULE_PATH);
		const sdkDir = path.join(rootDir, AGENTS_SDK_SRC_PATH);
		if (!fs.existsSync(agentsDir) && !fs.existsSync(sdkDir)) return [];

		const reservedFilePath = path.join(rootDir, RESERVED_TOOL_NAMES_FILE);
		if (!fs.existsSync(reservedFilePath)) {
			return [
				this.createViolation(
					reservedFilePath,
					1,
					1,
					'Reserved agent tool names registry file is missing.',
					`Restore ${RESERVED_TOOL_NAMES_FILE} with STATIC_RESERVED_TOOL_NAMES.`,
				),
			];
		}

		const cliOptions = loadCliCompilerOptions(rootDir);
		const resolver = new ConstResolver(rootDir, cliOptions);
		const reservedNames = this.loadReservedToolNames(reservedFilePath, resolver);

		if (!reservedNames) {
			return [
				this.createViolation(
					reservedFilePath,
					1,
					1,
					'Could not statically read STATIC_RESERVED_TOOL_NAMES from reserved-tool-names.ts.',
					'Define STATIC_RESERVED_TOOL_NAMES as `new Set<string>([...])` using string literals and exported constants.',
				),
			];
		}

		const violations: Violation[] = [];
		const builtInNamesPath = path.join(rootDir, BUILT_IN_TOOL_NAMES_FILE);

		if (fs.existsSync(builtInNamesPath)) {
			violations.push(...this.checkBuiltInNamesFile(builtInNamesPath, reservedNames, resolver));
		}

		const globs: string[] = [];
		if (fs.existsSync(agentsDir)) globs.push(`${agentsDir}/**/*.ts`);
		if (fs.existsSync(sdkDir)) globs.push(`${sdkDir}/**/*.ts`);

		const filePaths = findCliFiles(globs);

		for (const filePath of filePaths) {
			const relativePath = toPosixRelative(rootDir, filePath);
			if (isTestOrBuilderFile(relativePath)) continue;

			const content = fs.readFileSync(filePath, 'utf8');
			if (!content.includes('Tool')) continue;

			const sourceFile = parseSourceFile(filePath, content);
			violations.push(
				...this.checkSourceFile(rootDir, relativePath, sourceFile, reservedNames, resolver),
			);
		}

		return violations;
	}

	private loadReservedToolNames(
		reservedFilePath: string,
		resolver: ConstResolver,
	): Set<string> | undefined {
		const index = resolver.getModuleIndex(reservedFilePath);
		const initializer = index?.localConsts.get('STATIC_RESERVED_TOOL_NAMES');
		if (!initializer) return undefined;

		const evaluated = resolver.evaluateExpression(initializer, reservedFilePath);
		const names = collectStringsFromValue(evaluated);
		if (names.length === 0) return undefined;

		return new Set(names);
	}

	private checkBuiltInNamesFile(
		filePath: string,
		reservedNames: Set<string>,
		resolver: ConstResolver,
	): Violation[] {
		const index = resolver.getModuleIndex(filePath);
		if (!index) return [];

		const violations: Violation[] = [];

		for (const [exportName, expr] of index.exportedConsts) {
			const value = resolver.resolveExport(filePath, exportName);
			for (const toolName of collectStringsFromValue(value)) {
				if (reservedNames.has(toolName)) continue;

				const { line, character } = index.sourceFile.getLineAndCharacterOfPosition(
					expr.getStart(index.sourceFile),
				);
				violations.push(
					this.createViolation(
						filePath,
						line + 1,
						character + 1,
						`Built-in agent tool name "${toolName}" (${exportName}) is not registered in STATIC_RESERVED_TOOL_NAMES.`,
						`Add "${toolName}" to STATIC_RESERVED_TOOL_NAMES in ${RESERVED_TOOL_NAMES_FILE}.`,
					),
				);
			}
		}

		return violations;
	}

	private checkSourceFile(
		rootDir: string,
		relativePath: string,
		sourceFile: ts.SourceFile,
		reservedNames: Set<string>,
		resolver: ConstResolver,
	): Violation[] {
		const bindings = extractToolImportBindings(rootDir, sourceFile, resolver);
		if (
			bindings.toolIdentifiers.size === 0 &&
			bindings.toolNamespaces.size === 0 &&
			bindings.builtToolIdentifiers.size === 0
		) {
			return [];
		}

		const filePath = sourceFile.fileName;
		const allowsDynamicNames = DYNAMIC_TOOL_FACTORY_FILES.has(relativePath);
		const localFunctions = collectLocalFunctions(sourceFile);
		const violations: Violation[] = [];
		const ancestors: ts.Node[] = [];

		const visit = (node: ts.Node): void => {
			if (
				ts.isNewExpression(node) &&
				isNewAgentsToolExpression(node, bindings) &&
				node.arguments &&
				node.arguments.length > 0
			) {
				const [nameArg] = node.arguments;
				const resolved = resolveExpressionToToolNames(
					nameArg,
					sourceFile,
					ancestors,
					localFunctions,
					resolver,
				);

				if (resolved.length === 0) {
					if (!allowsDynamicNames) {
						const { line, character } = sourceFile.getLineAndCharacterOfPosition(
							node.getStart(sourceFile),
						);
						violations.push(
							this.createViolation(
								filePath,
								line + 1,
								character + 1,
								'Built-in agent tool name cannot be statically verified against STATIC_RESERVED_TOOL_NAMES.',
								`Pass a string literal or constant registered in ${RESERVED_TOOL_NAMES_FILE}, or add "${relativePath}" to DYNAMIC_TOOL_FACTORY_FILES if it builds dynamic user tools.`,
							),
						);
					}
				} else {
					for (const item of resolved) {
						if (reservedNames.has(item.name)) continue;

						const { line, character } = sourceFile.getLineAndCharacterOfPosition(
							item.node.getStart(sourceFile),
						);
						violations.push(
							this.createViolation(
								filePath,
								line + 1,
								character + 1,
								`Built-in agent tool "${item.name}" is not registered in STATIC_RESERVED_TOOL_NAMES.`,
								`Add "${item.name}" to STATIC_RESERVED_TOOL_NAMES in ${RESERVED_TOOL_NAMES_FILE} so save and publish reject colliding user tools and vector stores.`,
							),
						);
					}
				}
			} else if (
				ts.isObjectLiteralExpression(node) &&
				isDirectlyTypedBuiltToolObject(node, ancestors, bindings.builtToolIdentifiers)
			) {
				const nameExpr = getObjectLiteralNameExpression(node);
				if (nameExpr) {
					const resolved = resolveExpressionToToolNames(
						nameExpr,
						sourceFile,
						ancestors,
						localFunctions,
						resolver,
					);

					for (const item of resolved) {
						if (reservedNames.has(item.name)) continue;

						const { line, character } = sourceFile.getLineAndCharacterOfPosition(
							item.node.getStart(sourceFile),
						);
						violations.push(
							this.createViolation(
								filePath,
								line + 1,
								character + 1,
								`Built-in agent tool "${item.name}" is not registered in STATIC_RESERVED_TOOL_NAMES.`,
								`Add "${item.name}" to STATIC_RESERVED_TOOL_NAMES in ${RESERVED_TOOL_NAMES_FILE} so save and publish reject colliding user tools and vector stores.`,
							),
						);
					}
				}
			}

			ancestors.push(node);
			ts.forEachChild(node, visit);
			ancestors.pop();
		};

		visit(sourceFile);
		return violations;
	}
}
