import { BaseRule } from '@n8n/rules-engine';
import type { Violation } from '@n8n/rules-engine';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ts } from 'ts-morph';

import type { CodeHealthContext } from '../context.js';
import {
	CLI_PATH,
	MODULES_PATH,
	findCliFiles,
	importReferences,
	isWithin,
	loadCliCompilerOptions,
	parseSourceFile,
	resolveLocalImport,
} from '../utils/cli-imports.js';

export const MANIFEST_PATH = 'packages/@n8n/backend-common/src/modules/module-manifest.ts';

const PACKAGE_PREFIX = '@n8n/backend-module-';

interface ManifestEntry {
	line: number;
	dependencies: Set<string>;
	/** The modules that `requires` names with the `legacy` flag. */
	legacy: string[];
}

/** Reads the object literal that `defineModules` gets, without running the file. */
function readManifest(manifestPath: string): Map<string, ManifestEntry> {
	const file = parseSourceFile(manifestPath);
	const entries = new Map<string, ManifestEntry>();

	const visit = (node: ts.Node): void => {
		if (
			ts.isCallExpression(node) &&
			node.expression.getText(file) === 'defineModules' &&
			ts.isObjectLiteralExpression(node.arguments[0])
		) {
			for (const property of node.arguments[0].properties) {
				if (!ts.isPropertyAssignment(property)) continue;
				if (!ts.isIdentifier(property.name) && !ts.isStringLiteral(property.name)) continue;
				entries.set(property.name.text, {
					line: file.getLineAndCharacterOfPosition(property.getStart(file)).line + 1,
					...dependenciesOf(property.initializer),
				});
			}
			return;
		}
		ts.forEachChild(node, visit);
	};
	visit(file);

	return entries;
}

function dependenciesOf(spec: ts.Expression): Pick<ManifestEntry, 'dependencies' | 'legacy'> {
	const dependencies = new Set<string>();
	const legacy: string[] = [];
	if (!ts.isObjectLiteralExpression(spec)) return { dependencies, legacy };
	for (const property of spec.properties) {
		if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) continue;
		if (property.name.text !== 'requires' && property.name.text !== 'optional') continue;
		if (!ts.isArrayLiteralExpression(property.initializer)) continue;
		for (const element of property.initializer.elements) {
			if (ts.isStringLiteral(element)) dependencies.add(element.text);
			if (!ts.isObjectLiteralExpression(element)) continue;
			const module = stringProperty(element, 'module');
			if (!module) continue;
			dependencies.add(module);
			if (stringProperty(element, 'legacy')) legacy.push(module);
		}
	}
	return { dependencies, legacy };
}

function stringProperty(object: ts.ObjectLiteralExpression, name: string): string | undefined {
	for (const property of object.properties) {
		if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) continue;
		if (property.name.text === name && ts.isStringLiteral(property.initializer)) {
			return property.initializer.text;
		}
	}
	return undefined;
}

/**
 * A module may import another module only when the manifest declares the dependency. A `legacy`
 * requirement is a violation too: the baseline holds the existing ones, so a new one fails.
 * The rule reports one violation for each pair of modules, at the entry of
 * the importing module in the manifest, so moved files do not change the baseline.
 */
export class BackendModuleDependenciesRule extends BaseRule<CodeHealthContext> {
	readonly id = 'backend-module-dependencies';
	readonly name = 'Backend Module Dependencies';
	readonly description =
		'A backend module imports another backend module only when MODULE_MANIFEST declares the dependency.';
	readonly severity = 'error' as const;

	analyze({ rootDir }: CodeHealthContext): Violation[] {
		const manifestPath = path.join(rootDir, MANIFEST_PATH);
		if (!fs.existsSync(manifestPath)) return [];

		const manifest = readManifest(manifestPath);
		if (manifest.size === 0) {
			return [
				this.createViolation(
					manifestPath,
					1,
					1,
					'The rule finds no modules in the manifest.',
					'Keep the modules in an object literal that defineModules() gets, or update this rule.',
				),
			];
		}

		const modulesPath = path.join(rootDir, MODULES_PATH);
		const options = loadCliCompilerOptions(rootDir);
		const reported = new Set<string>();
		const violations: Violation[] = [];

		for (const [name, { line, legacy }] of manifest) {
			for (const required of legacy) {
				violations.push(
					this.createViolation(
						manifestPath,
						line,
						1,
						`The module "${name}" has a legacy requirement on the module "${required}".`,
						`Use "${required}" without the \`legacy\` flag. The flag is only for dependencies from before the manifest.`,
					),
				);
			}
		}

		for (const filePath of findCliFiles([`${modulesPath}/**/*.ts`]).sort()) {
			if (filePath.split(path.sep).includes('__tests__') || filePath.endsWith('.test.ts')) continue;
			const importer = moduleOf(modulesPath, filePath);
			const entry = manifest.get(importer);
			if (!entry) continue;

			for (const { specifier, typeOnly, line } of importReferences(parseSourceFile(filePath))) {
				// A type leaves no trace at runtime, so it needs no start order.
				if (typeOnly) continue;

				let imported: string;
				if (specifier.startsWith(PACKAGE_PREFIX)) {
					imported = specifier.slice(PACKAGE_PREFIX.length).split('/')[0];
				} else {
					const target = resolveLocalImport(rootDir, filePath, specifier, options);
					if (!target || !isWithin(modulesPath, target)) continue;
					imported = moduleOf(modulesPath, target);
				}

				if (imported === importer || !manifest.has(imported)) continue;
				if (entry.dependencies.has(imported)) continue;

				const pair = `${importer} -> ${imported}`;
				if (reported.has(pair)) continue;
				reported.add(pair);

				const location = `${path.relative(path.join(rootDir, CLI_PATH), filePath)}:${line}`;
				violations.push(
					this.createViolation(
						manifestPath,
						entry.line,
						1,
						`The module "${importer}" imports the module "${imported}", but does not declare the dependency.`,
						`First import: ${location}. Add "${imported}" to \`requires\` or \`optional\` of "${importer}", or move the shared code out of the module.`,
					),
				);
			}
		}

		return violations;
	}
}

/** The module name of a file. Enterprise directories end with `.ee`, but the name does not. */
function moduleOf(modulesPath: string, filePath: string): string {
	return path.relative(modulesPath, filePath).split(path.sep)[0].replace(/\.ee$/, '');
}
