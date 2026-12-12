import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CodeHealthContext } from '../context.js';
import { FrontendSingleVersionRule } from './frontend-single-version.rule.js';

describe('FrontendSingleVersionRule', () => {
	let tmpDir: string;
	let rule: FrontendSingleVersionRule;

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'code-health-test-'));
		rule = new FrontendSingleVersionRule();
	});

	afterEach(() => {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	const context = (): CodeHealthContext => ({ rootDir: tmpDir });

	function writeLock(packageKeys: string[]): void {
		const packages = packageKeys
			.map((key) => `  '${key}':\n    resolution: {integrity: sha512-x}`)
			.join('\n');
		fs.writeFileSync(
			path.join(tmpDir, 'pnpm-lock.yaml'),
			`lockfileVersion: '9.0'\n\npackages:\n${packages}\n`,
		);
	}

	const messages = () => rule.analyze(context()).map((violation) => violation.message);

	it('accepts one version of each library', () => {
		writeLock(['vue@3.5.47', 'pinia@2.2.4', 'vue-router@4.5.0']);

		expect(messages()).toEqual([]);
	});

	it('reports a second version of vue', () => {
		writeLock(['vue@3.5.47', 'vue@3.4.21', 'pinia@2.2.4']);

		const violations = rule.analyze(context());

		expect(violations.map((violation) => violation.message)).toEqual([
			'"vue" resolves to 2 versions: 3.4.21, 3.5.47.',
		]);
		expect(violations[0].file).toBe(path.join(tmpDir, 'pnpm-lock.yaml'));
		expect(violations[0].suggestion).toContain('pnpm why -r vue');
	});

	it('reports a second version of pinia', () => {
		writeLock(['vue@3.5.47', 'pinia@2.2.4', 'pinia@3.0.1']);

		expect(messages()).toEqual(['"pinia" resolves to 2 versions: 2.2.4, 3.0.1.']);
	});

	it('does not read a library with a longer name as a second version', () => {
		writeLock(['vue@3.5.47', 'vue-router@4.5.0', 'vue-demi@0.14.10', '@vue/shared@3.4.21']);

		expect(messages()).toEqual([]);
	});

	it('checks the libraries that the options name', () => {
		writeLock(['vue@3.5.47', 'vue-router@4.5.0', 'vue-router@4.4.0']);
		rule.configure({ enabled: true, severity: 'error', options: { libs: ['vue-router'] } });

		expect(messages()).toEqual(['"vue-router" resolves to 2 versions: 4.4.0, 4.5.0.']);
	});

	it('reports nothing when there is no lockfile', () => {
		expect(messages()).toEqual([]);
	});
});
