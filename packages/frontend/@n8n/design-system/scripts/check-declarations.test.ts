import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { checkDeclarations } from './check-declarations';

describe('checkDeclarations', () => {
	let directory: string;

	function declaration(path: string, content: string) {
		const file = join(directory, path);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, content);
		return file;
	}

	beforeEach(() => {
		directory = mkdtempSync(join(tmpdir(), 'n8n-declarations-'));
	});

	afterEach(() => {
		rmSync(directory, { recursive: true, force: true });
	});

	it('accepts a clean entrypoint alongside unused legacy declarations', () => {
		declaration('legacy.d.ts', "export { ElSelect } from 'element-plus';");
		declaration('button.d.ts', 'export type ButtonSize = "small" | "large";');
		const entry = declaration('index.d.ts', "export * from './button';");

		expect(() => checkDeclarations([entry])).not.toThrow();
	});

	it.each([
		"export { ElSelect } from 'element-plus';",
		"import type { ElTag } from 'element-plus'; export type Tag = typeof ElTag;",
		'export type Tag = import("element-plus").ElTag;',
		"export * from 'element-plus/es/components/tooltip/index';",
		'/// <reference types="element-plus" />',
	])('rejects a transitive reference: %s', (reference) => {
		declaration('components/button.d.ts', reference);
		declaration('components/index.d.ts', "export * from './button';");
		const entry = declaration('index.d.ts', "export * from './components';");

		expect(() => checkDeclarations([entry])).toThrow(/references element-plus/);
	});

	it('follows dependencies outside the package', () => {
		declaration('node_modules/dependency/index.d.ts', "export * from 'element-plus';");
		const entry = declaration('index.d.ts', "export * from 'dependency';");

		expect(() => checkDeclarations([entry])).toThrow(/references element-plus/);
	});

	it('rejects a missing declaration entrypoint', () => {
		expect(() => checkDeclarations([join(directory, 'missing.d.ts')])).toThrow(
			/Missing declaration entrypoint/,
		);
	});
});
