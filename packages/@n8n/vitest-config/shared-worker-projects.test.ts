import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { sharedWorkerProjects } from './shared-worker-projects.js';

describe('sharedWorkerProjects', () => {
	let cwd: string;

	beforeEach(() => {
		cwd = mkdtempSync(join(tmpdir(), 'shared-worker-projects-'));
		mkdirSync(join(cwd, 'src'));
		writeFileSync(join(cwd, 'src/plain.test.ts'), 'it("works", () => {});');
		writeFileSync(join(cwd, 'src/timers.test.ts'), 'vi.useFakeTimers();');
		writeFileSync(join(cwd, 'src/prototype.test.ts'), 'Tool.prototype.invoke = vi.fn();');
		writeFileSync(join(cwd, 'src/spy.test.ts'), 'vi.spyOn(Tool.prototype, "invoke");');
		writeFileSync(join(cwd, 'src/listed.test.ts'), 'it("works", () => {});');
		writeFileSync(join(cwd, 'src/other.integration.test.ts'), 'vi.useFakeTimers();');
	});

	afterEach(() => rmSync(cwd, { recursive: true, force: true }));

	it('gives a file that can leave a bad worker behind its own worker', () => {
		const [shared, isolated] = sharedWorkerProjects({
			cwd,
			include: ['src/**/*.test.ts'],
			exclude: ['**/*.integration.test.ts'],
			isolated: ['src/listed.test.ts'],
		});

		expect(isolated.test?.include?.sort()).toEqual([
			'src/listed.test.ts',
			'src/prototype.test.ts',
			'src/timers.test.ts',
		]);
		expect(isolated.test?.isolate).toBe(true);
		// The shared project leaves out the same files, so no file runs twice.
		expect(shared.test?.exclude).toEqual(expect.arrayContaining(isolated.test?.include ?? []));
		expect(shared.test?.exclude).not.toContain('src/plain.test.ts');
		expect(shared.test?.exclude).not.toContain('src/spy.test.ts');
		expect(shared.test?.isolate).toBe(false);
	});
});
