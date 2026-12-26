/* eslint-disable import-x/no-default-export -- Playwright loads a default reporter export. */
import { isRecord } from '@n8n/utils/is-record';
import type { FullConfig, Reporter, Suite, TestCase } from '@playwright/test/reporter';
import { writeFileSync } from 'node:fs';
import { relative, sep } from 'node:path';

function workerHash(test: TestCase): string {
	const value: unknown = Reflect.get(test, '_workerHash');
	if (typeof value !== 'string' || value.length === 0) {
		throw new Error('Playwright did not expose a worker hash for a listed test');
	}
	return value;
}

function poolDigest(test: TestCase): string {
	const value: unknown = Reflect.get(test, '_poolDigest');
	if (typeof value !== 'string' || value.length === 0) {
		throw new Error('Playwright did not expose a fixture-pool digest for a listed test');
	}
	return value;
}

function suiteUseEntries(suite: Suite): unknown[] {
	const value: unknown = Reflect.get(suite, '_use');
	if (!Array.isArray(value)) {
		throw new Error('Playwright did not expose suite _use entries for a listed test');
	}
	return value;
}

function collectCapabilities(
	test: TestCase,
	capabilities: Set<string>,
	services: Set<string>,
): void {
	for (let current: Suite | undefined = test.parent; current; current = current.parent) {
		for (const use of suiteUseEntries(current)) {
			if (!isRecord(use) || !isRecord(use.fixtures)) continue;
			const { capability } = use.fixtures;
			if (typeof capability === 'string') {
				capabilities.add(capability);
			} else if (isRecord(capability) && Array.isArray(capability.services)) {
				for (const service of capability.services) {
					if (typeof service === 'string') {
						services.add(service);
					}
				}
			}
		}
	}
}

function relativeSpec(file: string): string {
	return relative(process.cwd(), file).split(sep).join('/');
}

export default class DistributionCounterReporter implements Reporter {
	onBegin(_config: FullConfig, suite: Suite): void {
		const output = process.env.DISTRIBUTION_COUNTER_OUTPUT;
		if (!output) throw new Error('DISTRIBUTION_COUNTER_OUTPUT is required');

		const allTests = suite.allTests();
		const tests = allTests.filter((test) => test.expectedStatus !== 'skipped');
		const profiles = new Map<string, { poolDigest: string; specs: Set<string>; tests: number }>();
		const specs = new Map<
			string,
			{ capabilities: Set<string>; services: Set<string>; fixturePools: Set<string> }
		>();

		for (const test of tests) {
			const spec = relativeSpec(test.location.file);
			const digest = poolDigest(test);

			const hash = workerHash(test);
			const profile = profiles.get(hash) ?? {
				poolDigest: digest,
				specs: new Set<string>(),
				tests: 0,
			};
			profile.specs.add(spec);
			profile.tests++;
			profiles.set(hash, profile);

			const entry = specs.get(spec) ?? {
				capabilities: new Set<string>(),
				services: new Set<string>(),
				fixturePools: new Set<string>(),
			};
			entry.fixturePools.add(digest);
			collectCapabilities(test, entry.capabilities, entry.services);
			specs.set(spec, entry);
		}

		for (const test of allTests) {
			if (test.expectedStatus === 'skipped') {
				specs.get(relativeSpec(test.location.file))?.fixturePools.add(poolDigest(test));
			}
		}

		writeFileSync(
			output,
			JSON.stringify({
				runnableTests: tests.length,
				runnableSpecs: specs.size,
				profiles: [...profiles.entries()]
					.map(([hash, profile]) => ({
						workerHash: hash,
						poolDigest: profile.poolDigest,
						tests: profile.tests,
						specs: [...profile.specs].sort(),
					}))
					.sort((a, b) => a.workerHash.localeCompare(b.workerHash)),
				specs: [...specs.entries()].map(([specPath, entry]) => ({
					path: specPath,
					capabilities: [...entry.capabilities].sort(),
					services: [...entry.services].sort(),
					fixturePools: [...entry.fixturePools].sort(),
				})),
			}),
		);
	}
}
