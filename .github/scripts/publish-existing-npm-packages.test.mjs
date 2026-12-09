import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	buildPnpmPublishArgs,
	isPackagePublishedOnNpm,
	partitionPublishedPackages,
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
	it('ignores private packages and separates published from unpublished packages', async () => {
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
		];
		const checked = [];
		const { published, unpublished } = await partitionPublishedPackages(packages, {
			checkPublished: async (name) => {
				checked.push(name);
				return name !== '@n8n/unreleased';
			},
			concurrency: 2,
		});

		assert.deepEqual(checked.sort(), ['@n8n/unreleased', '@n8n/workflow-sdk', 'n8n-workflow']);
		assert.deepEqual(
			published.map((pkg) => pkg.name),
			['@n8n/workflow-sdk', 'n8n-workflow'],
		);
		assert.deepEqual(
			unpublished.map((pkg) => pkg.name),
			['@n8n/unreleased'],
		);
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
