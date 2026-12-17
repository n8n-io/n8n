import { getPackageName } from '../package-name';

describe('getPackageName', () => {
	it.each([
		[
			'an unscoped package in the pnpm store of the docker image',
			'/usr/local/lib/node_modules/n8n/node_modules/.pnpm/n8n-core@file+packages+core_abc123/node_modules/n8n-core/dist/errors/foo.js',
			'n8n-core',
		],
		[
			'a scoped package in the pnpm store of the docker image',
			'/usr/local/lib/node_modules/n8n/node_modules/.pnpm/@n8n+db@file+packages+@n8n+db_xyz/node_modules/@n8n/db/dist/repositories/foo.js',
			'@n8n/db',
		],
		['the cli in the docker image', '/usr/local/lib/node_modules/n8n/dist/server.js', 'n8n'],
		[
			'a scoped package in a repository checkout',
			'/home/dev/n8n/packages/@n8n/db/dist/repositories/foo.js',
			'@n8n/db',
		],
		[
			'the core package in a repository checkout',
			'/home/dev/n8n/packages/core/src/foo.ts',
			'n8n-core',
		],
		['the cli in a repository checkout', '/home/dev/n8n/packages/cli/src/server.ts', 'n8n'],
		[
			'a file URL in a repository checkout',
			'file:///home/dev/n8n/packages/@n8n/config/dist/index.js',
			'@n8n/config',
		],
		['a Windows path', 'C:\\n8n\\packages\\@n8n\\errors\\src\\foo.ts', '@n8n/errors'],
	])('returns the package name for %s', (_, filePath, expected) => {
		expect(getPackageName(filePath)).toBe(expected);
	});

	it.each([
		[
			'a third-party package next to the cli',
			'/usr/local/lib/node_modules/n8n/node_modules/.pnpm/lodash@4.17.21/node_modules/lodash/index.js',
		],
		[
			'a scoped third-party package',
			'/home/dev/n8n/node_modules/.pnpm/@vitest+runner@3.0.0/node_modules/@vitest/runner/dist/index.js',
		],
		['a Node.js internal module', 'node:internal/process/task_queues'],
		['an empty path', ''],
	])('returns undefined for %s', (_, filePath) => {
		expect(getPackageName(filePath)).toBeUndefined();
	});
});
