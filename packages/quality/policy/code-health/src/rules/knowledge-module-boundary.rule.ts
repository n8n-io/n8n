import { BaseRule } from '@n8n/rules-engine';
import type { Violation } from '@n8n/rules-engine';
import { ts } from 'ts-morph';
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { CodeHealthContext } from '../context.js';
import {
	CLI_PATH,
	MODULES_PATH,
	findCliFiles,
	hasAliasInto,
	importReferences,
	isWithin,
	loadCliCompilerOptions,
	parseSourceFile,
	resolveLocalImport,
} from '../utils/cli-imports.js';

function isTestFile(rootDir: string, filePath: string): boolean {
	return (
		isWithin(path.join(rootDir, CLI_PATH, 'test'), filePath) ||
		filePath.split(path.sep).includes('__tests__') ||
		/\.(?:test|spec)\.ts$/.test(filePath)
	);
}

/**
 * Enforces the knowledge module boundary:
 * - Production files in `modules/knowledge` must not import from `modules/agents`.
 * - Files outside `modules/knowledge` must not re-export symbols from `modules/knowledge`
 *   (directly via `export ... from` or indirectly via `import ...; export { ... }`).
 */
export class KnowledgeModuleBoundaryRule extends BaseRule<CodeHealthContext> {
	readonly id = 'knowledge-module-boundary';
	readonly name = 'Knowledge Module Boundary';
	readonly description =
		'The knowledge module must not import from modules/agents, and consumers must not re-export symbols from modules/knowledge.';
	readonly severity = 'error' as const;

	analyze({ rootDir }: CodeHealthContext): Violation[] {
		const cliPath = path.join(rootDir, CLI_PATH);
		const options = loadCliCompilerOptions(rootDir);
		const filePaths = findCliFiles([`${cliPath}/src/**/*.ts`]);
		const knowledgePath = path.join(rootDir, MODULES_PATH, 'knowledge');
		const agentsPath = path.join(rootDir, MODULES_PATH, 'agents');
		const agentsHasAlias = hasAliasInto(rootDir, options, agentsPath);
		const knowledgeHasAlias = hasAliasInto(rootDir, options, knowledgePath);

		const violations: Violation[] = [];

		for (const filePath of filePaths) {
			if (isTestFile(rootDir, filePath)) continue;

			const fromKnowledge = isWithin(knowledgePath, filePath);
			const content = fs.readFileSync(filePath, 'utf8');

			if (fromKnowledge) {
				if (!agentsHasAlias && !content.includes('agents')) continue;
				const file = parseSourceFile(filePath, content);
				for (const reference of importReferences(file)) {
					const target = resolveLocalImport(rootDir, filePath, reference.specifier, options);
					if (!target || !isWithin(agentsPath, target)) continue;

					violations.push(
						this.createViolation(
							filePath,
							reference.line,
							1,
							`The knowledge module must not import from modules/agents: "${reference.specifier}".`,
							'Define a consumer-agnostic contract in modules/knowledge and register the adapter from the consumer.',
						),
					);
				}

				continue;
			}

			if (!knowledgeHasAlias && !content.includes('knowledge')) continue;

			const file = parseSourceFile(filePath, content);
			// Track local bindings imported from modules/knowledge to catch indirect re-exports.
			const knowledgeBindings = new Map<string, string>();
			for (const statement of file.statements) {
				if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
					continue;
				}
				const specifier = statement.moduleSpecifier.text;
				const target = resolveLocalImport(rootDir, filePath, specifier, options);
				if (!target || !isWithin(knowledgePath, target)) continue;

				const clause = statement.importClause;
				if (!clause) continue;
				if (clause.name) knowledgeBindings.set(clause.name.text, specifier);

				const bindings = clause.namedBindings;
				if (!bindings) continue;
				if (ts.isNamespaceImport(bindings)) {
					knowledgeBindings.set(bindings.name.text, specifier);
				} else {
					for (const named of bindings.elements) {
						knowledgeBindings.set(named.name.text, specifier);
					}
				}
			}

			const checkExports = (node: ts.Node): void => {
				if (ts.isExportDeclaration(node)) {
					if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
						const specifier = node.moduleSpecifier.text;
						const target = resolveLocalImport(rootDir, filePath, specifier, options);
						if (target && isWithin(knowledgePath, target)) {
							const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
							violations.push(
								this.createViolation(
									filePath,
									line,
									1,
									`Re-exporting from modules/knowledge is not allowed outside the knowledge module: "${specifier}".`,
									'Import directly from @/modules/knowledge at the consumer site instead of re-exporting it.',
								),
							);
						}
						return;
					}

					if (node.exportClause && ts.isNamedExports(node.exportClause)) {
						for (const named of node.exportClause.elements) {
							const localName = named.propertyName?.text ?? named.name.text;
							const sourceSpec = knowledgeBindings.get(localName);
							if (!sourceSpec) continue;

							const line = file.getLineAndCharacterOfPosition(named.getStart(file)).line + 1;
							violations.push(
								this.createViolation(
									filePath,
									line,
									1,
									`Indirect re-export of \`${localName}\` from modules/knowledge ("${sourceSpec}") is not allowed outside the knowledge module.`,
									'Import directly from @/modules/knowledge at the consumer site instead of re-exporting it.',
								),
							);
						}
					}
					return;
				}
				ts.forEachChild(node, checkExports);
			};

			ts.forEachChild(file, checkExports);
		}

		return violations;
	}
}
