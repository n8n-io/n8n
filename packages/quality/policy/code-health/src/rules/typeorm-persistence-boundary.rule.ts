import { BaseRule } from '@n8n/rules-engine';
import type { Violation } from '@n8n/rules-engine';
import fg from 'fast-glob';
import { ts } from 'ts-morph';
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { CodeHealthContext } from '../context.js';
import {
	findPackageJsonFiles,
	parsePackageJson,
	relativeDir,
} from '../utils/package-json-scanner.js';

const TYPEORM_PACKAGE = '@n8n/typeorm';
const DB_PACKAGE = '@n8n/db';
const GUARDED_DB_REEXPORTS = new Set([
	'In',
	'Like',
	'MoreThanOrEqual',
	'Not',
	'DataSource',
	'FindManyOptions',
	'FindOptionsWhere',
	'EntityManager',
]);

const DEFAULT_ALLOWED_FILES = [
	// CLI migration tooling owns the TypeORM migration executor.
	'packages/cli/src/commands/db/revert.ts',
	// These adapters use composition instead of a repository base class.
	'packages/modules/data-table/backend/src/data-table-rows.repository.ts',
	// This adapter manages dynamic user-table schemas.
	'packages/modules/data-table/backend/src/persistence/data-table-ddl.ts',
	'packages/cli/src/modules/instance-ai/repositories/instance-ai-conversation-history.repository.ts',
	// Cleanup must read storage references while AgentFile entity metadata is absent.
	'packages/cli/src/modules/knowledge/repositories/knowledge-file-cleanup.repository.ts',
	// Engine v2 keeps its persistence infrastructure and composition root in one package.
	'packages/@n8n/engine/src/database/create-stores.ts',
	'packages/@n8n/engine/src/database/data-source.ts',
	'packages/@n8n/engine/src/database/run-migrations.ts',
	'packages/@n8n/engine/src/database/typeorm-execution-store.ts',
	'packages/@n8n/engine/src/database/typeorm-execution-view-store.ts',
	'packages/@n8n/engine/src/database/typeorm-step-journal-store.ts',
	'packages/@n8n/engine/src/database/typeorm-step-store.ts',
	'packages/@n8n/engine/src/runtime/create-engine-runtime.ts',
];
const DEFAULT_ALLOWED_DIRECTORIES = [
	'packages/cli/src/databases/migrations',
	'packages/@n8n/engine/src/database/migrations',
];
// This package exists only to build database-backed test fixtures.
const DEFAULT_EXEMPT_PACKAGES = ['@n8n/backend-test-utils'];

const SOURCE_GLOBS = [
	'src/**/*.ts',
	'!src/**/*.test.ts',
	'!src/**/*.spec.ts',
	'!src/**/__tests__/**',
];

function stringArrayOption(value: unknown, fallback: string[]): string[] {
	return Array.isArray(value) && value.every((entry): entry is string => typeof entry === 'string')
		? value
		: fallback;
}

function normalizedRelativePath(rootDir: string, filePath: string): string {
	return path.relative(rootDir, filePath).split(path.sep).join('/');
}

function namedImportBindings(declaration: ts.ImportDeclaration, importedName: string): string[] {
	const bindings = declaration.importClause?.namedBindings;
	if (!bindings || !ts.isNamedImports(bindings)) return [];
	return bindings.elements
		.filter((specifier) => (specifier.propertyName?.text ?? specifier.name.text) === importedName)
		.map((specifier) => specifier.name.text);
}

function importDeclarationsOf(file: ts.SourceFile): ts.ImportDeclaration[] {
	const declarations: ts.ImportDeclaration[] = [];
	for (const statement of file.statements) {
		if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
			declarations.push(statement);
		}
	}
	return declarations;
}

function moduleSpecifierText(declaration: ts.ImportDeclaration): string {
	return (declaration.moduleSpecifier as ts.StringLiteral).text;
}

function isPersistenceAdapter(file: ts.SourceFile, imports: ts.ImportDeclaration[]): boolean {
	const typeormImports = imports.filter(
		(declaration) => moduleSpecifierText(declaration) === TYPEORM_PACKAGE,
	);
	const dbImports = imports.filter(
		(declaration) => moduleSpecifierText(declaration) === DB_PACKAGE,
	);

	const entityNames = new Set(
		typeormImports.flatMap((declaration) => namedImportBindings(declaration, 'Entity')),
	);
	const repositoryNames = new Set([
		...typeormImports.flatMap((declaration) => namedImportBindings(declaration, 'Repository')),
		...dbImports.flatMap((declaration) => namedImportBindings(declaration, 'BaseRepository')),
	]);
	const namespaceNames = new Set(
		typeormImports.flatMap((declaration) => {
			const bindings = declaration.importClause?.namedBindings;
			return bindings && ts.isNamespaceImport(bindings) ? [bindings.name.text] : [];
		}),
	);

	for (const statement of file.statements) {
		if (!ts.isClassDeclaration(statement)) continue;

		const decorators = ts.canHaveDecorators(statement) ? ts.getDecorators(statement) : undefined;
		const hasEntityDecorator =
			decorators?.some((decorator) => {
				const expression = decorator.expression;
				const target = ts.isCallExpression(expression) ? expression.expression : expression;
				const name = target.getText(file);
				return entityNames.has(name) || [...namespaceNames].some((ns) => name === `${ns}.Entity`);
			}) ?? false;
		if (hasEntityDecorator) return true;

		const extendsClause = statement.heritageClauses?.find(
			(clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
		);
		const base = extendsClause?.types[0]?.expression.getText(file);
		if (
			base !== undefined &&
			(repositoryNames.has(base) || [...namespaceNames].some((ns) => base === `${ns}.Repository`))
		) {
			return true;
		}
	}

	return false;
}

/** Enforces the TypeORM persistence boundary without prescribing a package layout. */
export class TypeormPersistenceBoundaryRule extends BaseRule<CodeHealthContext> {
	readonly id = 'typeorm-persistence-boundary';
	readonly name = 'TypeORM Persistence Boundary';
	readonly description =
		'Business logic must not import TypeORM. Entity and repository declarations may import it in any package layout.';
	readonly severity = 'error' as const;

	async analyze(context: CodeHealthContext): Promise<Violation[]> {
		const allowedFiles = new Set(
			stringArrayOption(this.getOptions().allowedFiles, DEFAULT_ALLOWED_FILES),
		);
		const allowedDirectories = stringArrayOption(
			this.getOptions().allowedDirectories,
			DEFAULT_ALLOWED_DIRECTORIES,
		);
		const exemptPackages = new Set(
			stringArrayOption(this.getOptions().exemptPackages, DEFAULT_EXEMPT_PACKAGES),
		);
		const violations: Violation[] = [];

		for (const packageJsonPath of await findPackageJsonFiles(context.rootDir)) {
			const packageInfo = parsePackageJson(packageJsonPath);
			if (packageInfo.packageName === DB_PACKAGE || exemptPackages.has(packageInfo.packageName)) {
				continue;
			}
			if (
				!packageInfo.deps.some((dependency) =>
					[TYPEORM_PACKAGE, DB_PACKAGE].includes(dependency.name),
				)
			) {
				continue;
			}

			const packageDir = path.dirname(packageJsonPath);
			const packagePath = relativeDir(context.rootDir, packageJsonPath);
			const files = await fg(SOURCE_GLOBS, { cwd: packageDir, absolute: true });

			for (const filePath of files) {
				const relativeFile = normalizedRelativePath(context.rootDir, filePath);
				if (
					allowedFiles.has(relativeFile) ||
					allowedDirectories.some((directory) => relativeFile.startsWith(`${directory}/`))
				) {
					continue;
				}

				const content = fs.readFileSync(filePath, 'utf8');
				if (!content.includes(TYPEORM_PACKAGE) && !content.includes(DB_PACKAGE)) {
					continue;
				}

				const file = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, false);
				violations.push(...this.analyzeFile(file, packagePath));
			}
		}

		return violations;
	}

	private analyzeFile(file: ts.SourceFile, packagePath: string): Violation[] {
		const violations: Violation[] = [];
		const imports = importDeclarationsOf(file);
		const adapter = isPersistenceAdapter(file, imports);

		for (const declaration of imports) {
			const source = moduleSpecifierText(declaration);
			if (source === TYPEORM_PACKAGE || source.startsWith(`${TYPEORM_PACKAGE}/`)) {
				if (!adapter) {
					violations.push(
						this.importViolation(
							file,
							declaration,
							'Business logic imports TypeORM directly.',
							'Add a use-case repository method, or move this query into a persistence adapter.',
						),
					);
				}
				continue;
			}

			if (source !== DB_PACKAGE) continue;
			const bindings = declaration.importClause?.namedBindings;
			if (bindings && ts.isNamedImports(bindings)) {
				for (const specifier of bindings.elements) {
					const importedName = specifier.propertyName?.text ?? specifier.name.text;
					if (!GUARDED_DB_REEXPORTS.has(importedName)) continue;
					violations.push(
						this.importViolation(
							file,
							specifier,
							`${packagePath} imports the TypeORM re-export \`${importedName}\` from @n8n/db.`,
							'Import TypeORM directly in a persistence adapter. Add a use-case repository method for business logic.',
						),
					);
				}
			}

			if (!bindings || !ts.isNamespaceImport(bindings)) continue;
			const namespace = bindings.name.text;
			const visit = (node: ts.Node): void => {
				if (ts.isPropertyAccessExpression(node) && node.expression.getText(file) === namespace) {
					const importedName = node.name.text;
					if (GUARDED_DB_REEXPORTS.has(importedName)) {
						violations.push(
							this.importViolation(
								file,
								node,
								`${packagePath} accesses the TypeORM re-export \`${importedName}\` through the @n8n/db namespace.`,
								'Import TypeORM directly in a persistence adapter. Add a use-case repository method for business logic.',
							),
						);
					}
				}
				ts.forEachChild(node, visit);
			};
			ts.forEachChild(file, visit);
		}

		return violations;
	}

	private importViolation(
		file: ts.SourceFile,
		node: ts.Node,
		message: string,
		suggestion: string,
	): Violation {
		const position = file.getLineAndCharacterOfPosition(node.getStart(file));
		return this.createViolation(
			file.fileName,
			position.line + 1,
			position.character + 1,
			message,
			suggestion,
		);
	}
}
