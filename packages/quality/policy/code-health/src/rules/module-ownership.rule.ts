import { BaseRule } from '@n8n/rules-engine';
import type { Violation } from '@n8n/rules-engine';
import fg from 'fast-glob';
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { CodeHealthContext } from '../context.js';

const OWNERS_FILE = 'OWNERS';
const MODULES_DIR = 'packages/modules';

/**
 * Gives every module an owner. A module without its own OWNERS line falls to the catch-all `*`
 * line, so its reviews go to a team that does not know it.
 *
 * One line for the module directory covers all of it. One line for each half (`<module>/backend/`,
 * `<module>/frontend/`) also does, but then each half needs its line.
 *
 * `knownGaps` lists the modules that have no team yet. An entry fails when its module gets an
 * owner or goes away, so the list can only shrink.
 */
export class ModuleOwnershipRule extends BaseRule<CodeHealthContext> {
	readonly id = 'module-ownership';
	readonly name = 'Module Ownership';
	readonly description =
		`Every directory in ${MODULES_DIR} must have its own line in ${OWNERS_FILE}.`;
	readonly severity = 'error' as const;

	analyze({ rootDir }: CodeHealthContext): Violation[] {
		const ownersPath = path.join(rootDir, OWNERS_FILE);
		const ownedPatterns = readPatterns(ownersPath);
		const { knownGaps: knownGapsOption } = this.getOptions();
		const knownGaps = Array.isArray(knownGapsOption) ? (knownGapsOption as string[]) : [];

		const unowned = new Map<string, string[]>();
		for (const [moduleName, halves] of findModules(rootDir)) {
			const missing = missingPatterns(moduleName, halves, ownedPatterns);
			if (missing.length > 0) unowned.set(moduleName, missing);
		}

		const missingLines = [...unowned]
			.filter(([moduleName]) => !knownGaps.includes(moduleName))
			.flatMap(([, patterns]) => patterns)
			.map((pattern) =>
				this.createViolation(
					ownersPath,
					1,
					1,
					`${pattern} has no line in ${OWNERS_FILE}.`,
					`Add "${pattern} @n8n-io/<team>" to ${OWNERS_FILE}, in the section of the team that owns the module.`,
				),
			);

		const staleGaps = knownGaps
			.filter((moduleName) => !unowned.has(moduleName))
			.map((moduleName) =>
				this.createViolation(
					ownersPath,
					1,
					1,
					`${MODULES_DIR}/${moduleName}/ is a known gap of ${this.id}, but it has an owner or does not exist.`,
					`Remove "${moduleName}" from \`knownGaps\` in packages/quality/policy/code-health/src/index.ts.`,
				),
			);

		return [...missingLines, ...staleGaps];
	}
}

/** The path of each OWNERS line, without comments. `owners.mjs --check` validates the syntax. */
function readPatterns(ownersPath: string): Set<string> {
	const lines = fs.readFileSync(ownersPath, 'utf-8').split('\n');
	return new Set(lines.map((line) => line.trim().split(/\s+/)[0]).filter((p) => !/^(#|$)/.test(p)));
}

/**
 * Each module with its subdirectories. The files decide, because a checkout can keep an empty
 * directory, or only `node_modules`, for a module that another branch has.
 */
function findModules(rootDir: string): Map<string, Set<string>> {
	const files = fg.sync('*/**', {
		cwd: path.join(rootDir, MODULES_DIR),
		ignore: ['**/node_modules/**', '**/dist/**', '**/coverage/**'],
	});

	const modules = new Map<string, Set<string>>();
	for (const file of files.sort()) {
		const [moduleName, ...rest] = file.split('/');
		if (rest.length === 0) continue;

		const halves = modules.get(moduleName) ?? new Set();
		if (rest.length > 1) halves.add(rest[0]);
		modules.set(moduleName, halves);
	}
	return modules;
}

/** The lines that a module still needs, or none when it is owned. */
function missingPatterns(moduleName: string, halves: Set<string>, owned: Set<string>): string[] {
	const modulePattern = `${MODULES_DIR}/${moduleName}/`;
	if (owned.has(modulePattern)) return [];

	const halfPatterns = [...halves].map((half) => `${modulePattern}${half}/`);
	const missing = halfPatterns.filter((pattern) => !owned.has(pattern));
	return missing.length === halfPatterns.length ? [modulePattern] : missing;
}
