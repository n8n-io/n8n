import { CustomDirectoryLoader, PackageDirectoryLoader } from 'n8n-core';
import type { NodeLoader } from 'n8n-workflow';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'vitest-mock-extended';

import { getPackageTranslationSources } from '../package-translation-sources';

describe('getPackageTranslationSources', () => {
	let rootDir: string;

	const known = (sourcePath: string) => ({ className: 'Example', sourcePath });

	beforeEach(() => {
		rootDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'n8n-package-sources-test-')));
	});

	afterEach(() => {
		rmSync(rootDir, { recursive: true, force: true });
	});

	it('returns the dist folder and the declared types of an installed package', () => {
		writeFileSync(path.join(rootDir, 'package.json'), '{"name":"n8n-nodes-demo"}');
		const loader = new PackageDirectoryLoader(rootDir);
		loader.known = {
			nodes: { example: known('dist/nodes/Example/Example.node.js') },
			credentials: { demoApi: known('dist/credentials/DemoApi.credentials.js') },
		};

		expect(getPackageTranslationSources({ 'n8n-nodes-demo': loader })).toEqual([
			{
				packageName: 'n8n-nodes-demo',
				distDir: path.join(rootDir, 'dist'),
				nodeNames: new Set(['example']),
				credentialNames: new Set(['demoApi']),
			},
		]);
	});

	it('returns one source for each dist folder of a custom folder', () => {
		const loader = new CustomDirectoryLoader(rootDir);
		const first = path.join(rootDir, 'node_modules/n8n-nodes-a/dist');
		const second = path.join(rootDir, 'node_modules/@scope/n8n-nodes-b/dist');
		loader.known = {
			nodes: {
				second: known(path.join(second, 'nodes/Second/Second.node.js')),
				first: known(path.join(first, 'nodes/First/First.node.js')),
				// A file that no build made has no dist folder, and so no translations
				loose: known(path.join(rootDir, 'Loose.node.js')),
			},
			credentials: { firstApi: known(path.join(first, 'credentials/FirstApi.credentials.js')) },
		};

		expect(getPackageTranslationSources({ CUSTOM: loader })).toEqual([
			{
				packageName: 'CUSTOM',
				distDir: second,
				nodeNames: new Set(['second']),
				credentialNames: new Set(),
			},
			{
				packageName: 'CUSTOM',
				distDir: first,
				nodeNames: new Set(['first']),
				credentialNames: new Set(['firstApi']),
			},
		]);
	});

	it('uses a custom folder that is the dist folder of a package', () => {
		const distDir = path.join(rootDir, 'dist');
		mkdirSync(distDir);
		const loader = new CustomDirectoryLoader(distDir);
		loader.known = {
			nodes: { example: known(path.join(distDir, 'nodes/Example/Example.node.js')) },
			credentials: {},
		};

		expect(getPackageTranslationSources({ CUSTOM: loader })).toEqual([
			{
				packageName: 'CUSTOM',
				distDir,
				nodeNames: new Set(['example']),
				credentialNames: new Set(),
			},
		]);
	});

	it('uses the closest dist folder, and ignores one that is above the custom folder', () => {
		const customDir = path.join(rootDir, 'dist/custom');
		mkdirSync(customDir, { recursive: true });
		const loader = new CustomDirectoryLoader(customDir);
		loader.known = {
			nodes: {
				loose: known(path.join(customDir, 'Loose.node.js')),
				example: known(path.join(customDir, 'demo/dist/nodes/Example.node.js')),
			},
			credentials: {},
		};

		expect(getPackageTranslationSources({ CUSTOM: loader })).toEqual([
			{
				packageName: 'CUSTOM',
				distDir: path.join(customDir, 'demo/dist'),
				nodeNames: new Set(['example']),
				credentialNames: new Set(),
			},
		]);
	});

	it('ignores a loader that has no folder', () => {
		expect(getPackageTranslationSources({ module: mock<NodeLoader>() })).toEqual([]);
	});
});
