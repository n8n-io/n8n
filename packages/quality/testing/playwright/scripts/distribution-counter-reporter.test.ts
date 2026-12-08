import type { FullConfig, Suite } from '@playwright/test/reporter';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import DistributionCounterReporter from './distribution-counter-reporter';

interface FakeSuite {
	parent?: FakeSuite;
	_use?: unknown;
	allTests: () => FakeTest[];
}

interface FakeTest {
	expectedStatus: string;
	location: { file: string };
	parent: FakeSuite;
	_workerHash?: unknown;
	_poolDigest?: unknown;
}

function makeSuite(use: unknown, parent?: FakeSuite): FakeSuite {
	return {
		parent,
		_use: use,
		allTests: () => [],
	};
}

function makeTest(options: {
	file: string;
	parent: FakeSuite;
	workerHash?: unknown;
	poolDigest?: unknown;
	expectedStatus?: string;
}): FakeTest {
	return {
		expectedStatus: options.expectedStatus ?? 'passed',
		location: { file: resolve(process.cwd(), options.file) },
		parent: options.parent,
		_workerHash: options.workerHash ?? 'worker-1',
		_poolDigest: options.poolDigest ?? 'pool-1',
	};
}

function runReporter(tests: FakeTest[], outputPath?: string): unknown {
	const reporter = new DistributionCounterReporter();
	const rootSuite: FakeSuite = {
		_use: [],
		allTests: () => tests,
	};
	reporter.onBegin({} as FullConfig, rootSuite as unknown as Suite);
	return outputPath ? JSON.parse(readFileSync(outputPath, 'utf8')) : undefined;
}

describe('DistributionCounterReporter', () => {
	const originalOutput = process.env.DISTRIBUTION_COUNTER_OUTPUT;
	let tempDir: string;
	let outputPath: string;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), 'distribution-reporter-test-'));
		outputPath = join(tempDir, 'report.json');
		process.env.DISTRIBUTION_COUNTER_OUTPUT = outputPath;
	});

	afterEach(() => {
		if (originalOutput === undefined) {
			delete process.env.DISTRIBUTION_COUNTER_OUTPUT;
		} else {
			process.env.DISTRIBUTION_COUNTER_OUTPUT = originalOutput;
		}
		rmSync(tempDir, { recursive: true, force: true });
	});

	it('writes runnable counts, profiles, and per-spec capabilities, services, and fixture pools', () => {
		const root = makeSuite([]);
		const project = makeSuite([{ fixtures: { baseURL: 'http://localhost' } }], root);
		const fileB = makeSuite([{ fixtures: { capability: 'proxy' } }], project);
		const describeB = makeSuite(
			[
				{ fixtures: { capability: { services: ['vault', 'gitea'] } } },
				{ fixtures: { capability: { env: { FOO: 'bar' } } } },
				{ fixtures: { capability: ['ignored-tuple', { option: true }] } },
			],
			fileB,
		);
		const fileA = makeSuite([{ fixtures: { capability: 'email' } }], project);
		const skippedFile = makeSuite([{ fixtures: { capability: 'kafka' } }], project);

		const report = runReporter(
			[
				makeTest({
					file: 'tests/e2e/b.spec.ts',
					parent: describeB,
					workerHash: 'worker-b',
					poolDigest: 'pool-b',
				}),
				makeTest({
					file: 'tests/e2e/b.spec.ts',
					parent: fileB,
					workerHash: 'worker-a',
					poolDigest: 'pool-a',
				}),
				makeTest({
					file: 'tests/e2e/a.spec.ts',
					parent: fileA,
					workerHash: 'worker-a',
					poolDigest: 'pool-a',
				}),
				makeTest({
					file: 'tests/e2e/skipped.spec.ts',
					parent: skippedFile,
					expectedStatus: 'skipped',
				}),
			],
			outputPath,
		);

		expect(report).toEqual({
			runnableTests: 3,
			runnableSpecs: 2,
			profiles: [
				{
					workerHash: 'worker-a',
					poolDigest: 'pool-a',
					tests: 2,
					specs: ['tests/e2e/a.spec.ts', 'tests/e2e/b.spec.ts'],
				},
				{
					workerHash: 'worker-b',
					poolDigest: 'pool-b',
					tests: 1,
					specs: ['tests/e2e/b.spec.ts'],
				},
			],
			specs: [
				{
					path: 'tests/e2e/a.spec.ts',
					capabilities: ['email'],
					services: [],
					fixturePools: ['pool-a'],
				},
				{
					path: 'tests/e2e/b.spec.ts',
					capabilities: ['proxy'],
					services: ['gitea', 'vault'],
					fixturePools: ['pool-a', 'pool-b'],
				},
			],
		});
	});

	it('throws when a parent suite does not expose _use as an array', () => {
		const badParent = makeSuite(undefined);
		const child = makeSuite([], badParent);

		expect(() => runReporter([makeTest({ file: 'tests/e2e/a.spec.ts', parent: child })])).toThrow(
			'Playwright did not expose suite _use entries for a listed test',
		);
	});

	it('throws when _poolDigest is missing', () => {
		const suite = makeSuite([]);

		expect(() =>
			runReporter([makeTest({ file: 'tests/e2e/a.spec.ts', parent: suite, poolDigest: '' })]),
		).toThrow('Playwright did not expose a fixture-pool digest for a listed test');
	});

	it('throws when _workerHash is missing', () => {
		const suite = makeSuite([]);

		expect(() =>
			runReporter([makeTest({ file: 'tests/e2e/a.spec.ts', parent: suite, workerHash: '' })]),
		).toThrow('Playwright did not expose a worker hash for a listed test');
	});

	it('throws when DISTRIBUTION_COUNTER_OUTPUT is not set', () => {
		delete process.env.DISTRIBUTION_COUNTER_OUTPUT;

		expect(() => runReporter([])).toThrow('DISTRIBUTION_COUNTER_OUTPUT is required');
	});
});
