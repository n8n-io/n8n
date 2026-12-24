import type { FullConfig, Suite } from '@playwright/test/reporter';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import DistributionCounterReporter from './distribution-counter-reporter';

interface FakeSuite {
	parent?: FakeSuite;
	_use: unknown;
}

const suite = (use: unknown, parent?: FakeSuite): FakeSuite => ({ parent, _use: use });

const listedTest = (file: string, parent: FakeSuite, pool: string, expectedStatus = 'passed') => ({
	expectedStatus,
	location: { file: resolve(process.cwd(), file) },
	parent,
	_workerHash: `worker-${pool}`,
	_poolDigest: `pool-${pool}`,
});

describe('DistributionCounterReporter', () => {
	let tempDir: string;
	let outputPath: string;

	const report = (tests: Array<ReturnType<typeof listedTest>>) => {
		new DistributionCounterReporter().onBegin(
			{} as FullConfig,
			{ allTests: () => tests } as unknown as Suite,
		);
		return JSON.parse(readFileSync(outputPath, 'utf8')) as { specs: unknown };
	};

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), 'distribution-reporter-test-'));
		outputPath = join(tempDir, 'report.json');
		vi.stubEnv('DISTRIBUTION_COUNTER_OUTPUT', outputPath);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(tempDir, { recursive: true, force: true });
	});

	it('reports the capabilities, services and fixture pools of each runnable spec', () => {
		const project = suite([{ fixtures: { baseURL: 'http://localhost' } }], suite([]));
		const fileB = suite([{ fixtures: { capability: 'proxy' } }], project);
		const describeB = suite(
			[
				{ fixtures: { capability: { services: ['vault', 'gitea'] } } },
				{ fixtures: { capability: { env: { FOO: 'bar' } } } },
			],
			fileB,
		);
		const fileA = suite([{ fixtures: { capability: 'email' } }], project);
		const skipped = suite([{ fixtures: { capability: 'kafka' } }], project);

		const { specs } = report([
			listedTest('tests/e2e/b.spec.ts', describeB, 'b'),
			listedTest('tests/e2e/b.spec.ts', suite([], fileB), 'a'),
			listedTest('tests/e2e/a.spec.ts', skipped, 'c', 'skipped'),
			listedTest('tests/e2e/a.spec.ts', fileA, 'a'),
			listedTest('tests/e2e/skipped.spec.ts', skipped, 'a', 'skipped'),
		]);

		expect(specs).toEqual([
			{
				path: 'tests/e2e/b.spec.ts',
				capabilities: ['proxy'],
				services: ['gitea', 'vault'],
				fixturePools: ['pool-a', 'pool-b'],
			},
			{
				path: 'tests/e2e/a.spec.ts',
				capabilities: ['email'],
				services: [],
				fixturePools: ['pool-a', 'pool-c'],
			},
		]);
	});
});
