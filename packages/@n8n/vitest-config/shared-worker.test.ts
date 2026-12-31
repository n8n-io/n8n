import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startVitest } from 'vitest/node';

import { sharedWorkerProjects } from './shared-worker-projects.js';

const setupFile = fileURLToPath(new URL('./setup/shared-worker.ts', import.meta.url));

describe('shared worker setup', () => {
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'shared-worker-'));
	});

	afterEach(() => rmSync(root, { recursive: true, force: true }));

	/** Runs the files in one worker, in the order of their names. */
	async function run(files: Record<string, string>) {
		for (const [name, code] of Object.entries(files)) writeFileSync(join(root, name), code);
		const test = {
			globals: true,
			maxWorkers: 1,
			reporters: [{}],
			setupFiles: [setupFile],
			projects: sharedWorkerProjects({ cwd: root, include: ['*.test.js'] }),
		};
		writeFileSync(
			join(root, 'vitest.config.mjs'),
			`class ByName {
				shard(specs) { return specs; }
				sort(specs) { return [...specs].sort((a, b) => a.moduleId.localeCompare(b.moduleId)); }
			}
			const test = ${JSON.stringify(test)};
			export default { test: { ...test, sequence: { sequencer: ByName } } };`,
		);
		const vitest = await startVitest('test', [], { root, watch: false });
		const modules = vitest.state.getTestModules();
		const results = modules.map((module) => ({
			file: module.relativeModuleId,
			state: module.state(),
			errors: [
				...module.errors(),
				...[...module.children.allTests()].flatMap((test) => test.result().errors ?? []),
			].map(({ message }) => message),
		}));
		await vitest.close();
		return results.sort((a, b) => a.file.localeCompare(b.file));
	}

	it('fails the file that leaves shared state changed, and not the next file', async () => {
		const [leak, next] = await run({
			'a-leak.test.js': 'it("passes", () => { process.exit = () => {}; });',
			'b-next.test.js': 'it("passes", () => {});',
		});

		expect(leak.state).toBe('failed');
		expect(leak.errors.join()).toContain('process.exit');
		expect(next).toMatchObject({ state: 'passed', errors: [] });
	});

	it('gives each file the original environment and stops the intervals of the last file', async () => {
		const results = await run({
			'a-change.test.js': `it("passes", () => {
				process.env = { LEAKED: 'yes' };
				globalThis.ticks = 0;
				setInterval(() => globalThis.ticks++, 1);
			});`,
			'b-next.test.js': `it("starts clean", async () => {
				// Set by the first file, so this file runs second and in the same worker.
				expect(globalThis.ticks).toBeDefined();
				expect(process.env.LEAKED).toBeUndefined();
				expect(process.env.PATH).toBeDefined();
				const before = globalThis.ticks;
				await new Promise((resolve) => setTimeout(resolve, 20));
				expect(globalThis.ticks).toBe(before);
			});`,
		});

		expect(results).toMatchObject([
			{ state: 'passed', errors: [] },
			{ state: 'passed', errors: [] },
		]);
	});

	it('restores the state of a file that fails to load', async () => {
		const [broken, next] = await run({
			'a-broken.test.js': `
				globalThis.brokenFileRan = true;
				process.argv[2] = 'worker';
				process.env.LEAKED = 'yes';
				throw new Error('cannot load');`,
			'b-next.test.js': `it("starts clean", () => {
				expect(globalThis.brokenFileRan).toBe(true);
				expect(process.argv[2]).not.toBe('worker');
				expect(process.env.LEAKED).toBeUndefined();
			});`,
		});

		expect(broken.state).toBe('failed');
		expect(next).toMatchObject({ state: 'passed', errors: [] });
	});
});
