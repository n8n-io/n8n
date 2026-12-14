import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	buildPnpmPublishArgs,
	findUnpublishedDependencies,
	formatUnpublishedDependencyError,
	isPackagePublishedOnNpm,
	isStagedVersionConflictOutput,
	partitionPublishedPackages,
	runPnpmPublishWithRetry,
} from './publish-existing-npm-packages.mjs';

describe('isPackagePublishedOnNpm', () => {
	it('returns true on HTTP 200 and encodes scoped package names', async () => {
		let requestedUrl = '';
		let requestedMethod = '';
		const exists = await isPackagePublishedOnNpm('@n8n/workflow-sdk', {
			fetchImpl: async (url, init) => {
				requestedUrl = String(url);
				requestedMethod = init?.method ?? '';
				return { status: 200 };
			},
			retryDelayMs: 0,
		});

		assert.equal(exists, true);
		assert.equal(requestedUrl, 'https://registry.npmjs.org/%40n8n%2Fworkflow-sdk');
		assert.equal(requestedMethod, 'HEAD');
	});

	it('returns false on HTTP 404', async () => {
		const exists = await isPackagePublishedOnNpm('@n8n/new-unpublished-pkg', {
			fetchImpl: async () => ({ status: 404 }),
			retryDelayMs: 0,
		});

		assert.equal(exists, false);
	});

	it('retries transient 5xx responses and succeeds when registry recovers', async () => {
		let attempts = 0;
		const exists = await isPackagePublishedOnNpm('n8n-workflow', {
			fetchImpl: async () => {
				attempts++;
				return { status: attempts < 2 ? 503 : 200 };
			},
			retries: 2,
			retryDelayMs: 0,
		});

		assert.equal(exists, true);
		assert.equal(attempts, 2);
	});

	it('fails closed on non-retryable HTTP status codes', async () => {
		await assert.rejects(
			isPackagePublishedOnNpm('@n8n/workflow-sdk', {
				fetchImpl: async () => ({ status: 403 }),
				retries: 2,
				retryDelayMs: 0,
			}),
			/Unexpected npm registry HTTP 403/,
		);
	});

	it('fails closed after exhausting retries on network errors', async () => {
		let attempts = 0;
		await assert.rejects(
			isPackagePublishedOnNpm('@n8n/workflow-sdk', {
				fetchImpl: async () => {
					attempts++;
					throw new Error('ECONNRESET');
				},
				retries: 1,
				retryDelayMs: 0,
			}),
			/Failed to check npm registry for @n8n\/workflow-sdk: ECONNRESET/,
		);
		assert.equal(attempts, 2);
	});
});

describe('partitionPublishedPackages', () => {
	it('ignores private packages, separates published from unpublished, and bounds concurrency', async () => {
		const packages = [
			{ name: 'n8n', private: true, version: '3.6.0', path: '/repo/packages/cli' },
			{
				name: '@n8n/workflow-sdk',
				private: false,
				version: '1.6.0',
				path: '/repo/packages/@n8n/workflow-sdk',
			},
			{
				name: '@n8n/unreleased',
				private: false,
				version: '0.1.0',
				path: '/repo/packages/@n8n/unreleased',
			},
			{ name: 'n8n-workflow', private: false, version: '3.6.0', path: '/repo/packages/workflow' },
			{ name: '@n8n/utils', private: false, version: '2.6.0', path: '/repo/packages/@n8n/utils' },
		];
		const checked = [];
		let active = 0;
		let maxActive = 0;
		const { published, unpublished } = await partitionPublishedPackages(packages, {
			checkPublished: async (name) => {
				active++;
				maxActive = Math.max(maxActive, active);
				checked.push(name);
				await new Promise((resolve) => setTimeout(resolve, 10));
				active--;
				return name !== '@n8n/unreleased';
			},
			concurrency: 2,
		});

		assert.equal(maxActive, 2);
		assert.deepEqual(checked.sort(), [
			'@n8n/unreleased',
			'@n8n/utils',
			'@n8n/workflow-sdk',
			'n8n-workflow',
		]);
		assert.deepEqual(
			published.map((pkg) => pkg.name),
			['@n8n/workflow-sdk', 'n8n-workflow', '@n8n/utils'],
		);
		assert.deepEqual(
			unpublished.map((pkg) => pkg.name),
			['@n8n/unreleased'],
		);
	});
});

describe('findUnpublishedDependencies', () => {
	it('reports published packages that depend on unpublished or private workspace packages', async () => {
		const allPackages = [
			{ name: 'n8n-workflow', private: false, version: '3.6.0', path: '/repo/workflow' },
			{ name: '@n8n/utils', private: false, version: '2.6.0', path: '/repo/utils' },
			{ name: '@n8n/new-helper', private: false, version: '0.1.0', path: '/repo/new-helper' },
			{ name: '@n8n/internal', private: true, version: '0.1.0', path: '/repo/internal' },
			{ name: '@n8n/dev-only', private: true, version: '0.1.0', path: '/repo/dev-only' },
		];
		const publishedPackages = allPackages.slice(0, 2);
		const manifests = new Map([
			[
				'/repo/workflow',
				{
					dependencies: {
						'@n8n/utils': 'workspace:*',
						'@n8n/new-helper': '^0.1.0',
						zod: 'catalog:',
					},
					optionalDependencies: {
						'@n8n/internal': 'workspace:*',
					},
					devDependencies: {
						'@n8n/dev-only': 'workspace:*',
					},
				},
			],
			['/repo/utils', { dependencies: {} }],
		]);

		const violations = await findUnpublishedDependencies(publishedPackages, allPackages, {
			readManifest: async (pkgPath) => manifests.get(pkgPath),
		});

		assert.deepEqual(violations, [
			{
				dependent: 'n8n-workflow',
				dependency: '@n8n/new-helper',
				section: 'dependencies',
				reason: 'unpublished',
			},
			{
				dependent: 'n8n-workflow',
				dependency: '@n8n/internal',
				section: 'optionalDependencies',
				reason: 'private',
			},
		]);
		const formatted = formatUnpublishedDependencyError(violations);
		assert.match(formatted, /n8n-workflow \(dependencies\) -> @n8n\/new-helper \(unpublished\)/);
		assert.match(formatted, /onboard-npm-package\.mjs/);
		assert.match(formatted, /Private packages must have `"private"` removed/);
		assert.doesNotMatch(
			formatUnpublishedDependencyError([violations[1]]),
			/For non-private unpublished packages/,
		);
	});

	it('returns an empty list when all runtime workspace dependencies are published', async () => {
		const allPackages = [
			{ name: 'n8n-workflow', private: false, version: '3.6.0', path: '/repo/workflow' },
			{ name: '@n8n/utils', private: false, version: '2.6.0', path: '/repo/utils' },
		];

		const violations = await findUnpublishedDependencies(allPackages, allPackages, {
			readManifest: async (pkgPath) =>
				pkgPath === '/repo/workflow' ? { dependencies: { '@n8n/utils': 'workspace:*' } } : {},
		});

		assert.deepEqual(violations, []);
	});
});

describe('buildPnpmPublishArgs', () => {
	it('builds recursive publish args scoped to published packages', () => {
		const args = buildPnpmPublishArgs(
			[
				{ name: '@n8n/workflow-sdk', private: false, version: '1.6.0', path: '/a' },
				{ name: 'n8n-workflow', private: false, version: '3.6.0', path: '/b' },
			],
			['--no-git-checks', '--dry-run'],
		);

		assert.deepEqual(args, [
			'--filter',
			'@n8n/workflow-sdk',
			'--filter',
			'n8n-workflow',
			'publish',
			'-r',
			'--no-git-checks',
			'--dry-run',
		]);
	});

	it('throws when no published packages are provided', () => {
		assert.throws(
			() => buildPnpmPublishArgs([], ['--no-git-checks']),
			/No already-published npm packages found/,
		);
	});
});

describe('isStagedVersionConflictOutput', () => {
	it('matches boxed, wrapped, and ANSI-colored pnpm 409 staged version errors', () => {
		const boxedOutput = [
			'\u001b[31m×\u001b[0m Failed to publish package @n8n/utils@2.6.0 (status 409',
			'│ Conflict): {"success":false,"error":"Cannot publish over',
			'│ previously staged version \\"2.6.0\\"."}',
		].join('\n');

		assert.equal(isStagedVersionConflictOutput(boxedOutput), true);
	});

	it('does not match unrelated publish errors', () => {
		assert.equal(
			isStagedVersionConflictOutput(
				'ERR_PNPM_FAILED_TO_PUBLISH: Failed to publish package @n8n/utils@2.6.0 (status 401 Unauthorized)',
			),
			false,
		);
	});
});

describe('runPnpmPublishWithRetry', () => {
	it('retries with backoff on staged version conflicts and returns 0 once npm catches up', async () => {
		const delays = [];
		let attempts = 0;
		const exitCode = await runPnpmPublishWithRetry('pnpm', ['publish', '-r'], {
			maxAttempts: 4,
			baseDelayMs: 60_000,
			sleep: async (ms) => {
				delays.push(ms);
			},
			runOnce: async () => {
				attempts++;
				if (attempts < 3) {
					return {
						exitCode: 1,
						output:
							'ERR_PNPM_FAILED_TO_PUBLISH: (status 409 Conflict): {"error":"Cannot publish over previously staged version \\"3.6.0\\"."}',
					};
				}
				return { exitCode: 0, output: '' };
			},
		});

		assert.equal(exitCode, 0);
		assert.equal(attempts, 3);
		assert.deepEqual(delays, [60_000, 120_000]);
	});

	it('does not retry on unrelated publish failures', async () => {
		const delays = [];
		let attempts = 0;
		const exitCode = await runPnpmPublishWithRetry('pnpm', ['publish', '-r'], {
			maxAttempts: 4,
			baseDelayMs: 60_000,
			sleep: async (ms) => {
				delays.push(ms);
			},
			runOnce: async () => {
				attempts++;
				return { exitCode: 1, output: 'status 403 Forbidden: invalid token' };
			},
		});

		assert.equal(exitCode, 1);
		assert.equal(attempts, 1);
		assert.deepEqual(delays, []);
	});

	it('returns the non-zero exit code after exhausting staged conflict retries', async () => {
		const delays = [];
		let attempts = 0;
		const exitCode = await runPnpmPublishWithRetry('pnpm', ['publish', '-r'], {
			maxAttempts: 3,
			baseDelayMs: 30_000,
			sleep: async (ms) => {
				delays.push(ms);
			},
			runOnce: async () => {
				attempts++;
				return {
					exitCode: 1,
					output: 'Cannot publish over previously staged version "3.6.0"',
				};
			},
		});

		assert.equal(exitCode, 1);
		assert.equal(attempts, 3);
		assert.deepEqual(delays, [30_000, 60_000]);
	});
});
