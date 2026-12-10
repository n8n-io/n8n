import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const CORE_LAYERS = ['graph', 'execution', 'reconciliation', 'retention', 'admittance'] as const;

const FORBIDDEN_IMPORTS = ['express', 'pg', '@n8n/typeorm', '@n8n/config', '@n8n/di'];

function collectTsFiles(dir: string): string[] {
	const results: string[] = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		const stat = statSync(full);
		if (stat.isDirectory()) {
			if (entry === '__tests__') continue;
			results.push(...collectTsFiles(full));
		} else if (
			entry.endsWith('.ts') &&
			!entry.endsWith('.test.ts') &&
			!entry.endsWith('.spec.ts')
		) {
			results.push(full);
		}
	}
	return results;
}

function extractImportSpecifiers(source: string): string[] {
	const specifiers: string[] = [];
	const staticRegex =
		/(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
	for (const match of source.matchAll(staticRegex)) {
		specifiers.push(match[1]);
	}
	const dynamicRegex = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
	for (const match of source.matchAll(dynamicRegex)) {
		specifiers.push(match[1]);
	}
	return specifiers;
}

describe('engine core layer dependency purity', () => {
	const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

	it('forbids express, pg, TypeORM, config, DI, and database/ imports in core engine layers', () => {
		const violations: string[] = [];

		for (const layer of CORE_LAYERS) {
			const layerDir = join(srcRoot, layer);
			let files: string[];
			try {
				files = collectTsFiles(layerDir);
			} catch {
				continue;
			}

			for (const file of files) {
				const content = readFileSync(file, 'utf-8');
				for (const specifier of extractImportSpecifiers(content)) {
					const isForbiddenPkg = FORBIDDEN_IMPORTS.some(
						(pkg) => specifier === pkg || specifier.startsWith(`${pkg}/`),
					);
					const isDatabaseImport = /(?:^|\/)database(?:\/|$)/.test(specifier);

					if (isForbiddenPkg || isDatabaseImport) {
						violations.push(`${relative(srcRoot, file)} imports forbidden "${specifier}"`);
					}
				}
			}
		}

		expect(violations).toEqual([]);
	});
});
