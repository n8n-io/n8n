// Import zod alias support before importing Start command
import '@/zod-alias-support';

import { Logger } from '@n8n/backend-common';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { HTML_NONCE_PLACEHOLDER } from '@n8n/constants';
import { Container } from '@n8n/di';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { Server } from '@/server';
import { ShutdownService } from '@/shutdown/shutdown.service';

import { Start } from '../start';

const dirs = vi.hoisted(() => ({ editorDist: '', staticCache: '' }));
vi.mock('@/constants', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/constants')>()),
	get EDITOR_UI_DIST_DIR() {
		return dirs.editorDist;
	},
}));

const PLACEHOLDERS = [
	'%CONFIG_TAGS%',
	'/{{BASE_PATH}}/',
	'/%7B%7BBASE_PATH%7D%7D/',
	'/%257B%257BBASE_PATH%257D%257D/',
] as const;

const jsFile = (tags: string, plain: string, encoded: string, twiceEncoded: string): string =>
	[
		`const tags = ['${tags}', '${tags}'];`,
		`const plain = ['${plain}a.js', '${plain}b.js'];`,
		`const encoded = ['${encoded}a.js', '${encoded}b.js'];`,
		`const twiceEncoded = ['${twiceEncoded}a.js', '${twiceEncoded}b.js'];`,
	].join('\n');

const cssFile = (tags: string, plain: string, encoded: string, twiceEncoded: string): string =>
	[
		`/* ${tags} ${tags} */`,
		`.a { background: url(${plain}a.png), url(${plain}b.png); }`,
		`.b { background: url(${encoded}a.png), url(${encoded}b.png); }`,
		`.c { background: url(${twiceEncoded}a.png), url(${twiceEncoded}b.png); }`,
	].join('\n');

const indexHtml = (tags: string, basePath: string, restEndpoint: string, scripts: string): string =>
	`<html><head>${tags}<title>n8n</title>${scripts}<script src="${basePath}app.js"></script></head><body data-rest="${restEndpoint}"></body></html>`;

const INDEX_HTML_SOURCE = indexHtml('%CONFIG_TAGS%', '/{{BASE_PATH}}/', '{{REST_ENDPOINT}}', '');
const PLAIN_INDEX_HTML = '<html><head><title>n8n</title></head></html>';
const PLAIN_JS = 'const a = 1;';
const PLAIN_CSS = '.a { color: red; }';

const hookScript = (url: string): string =>
	`<script nonce="${HTML_NONCE_PLACEHOLDER}" src="${url}"></script>`;

const writeFiles = (dir: string, files: Record<string, string>): void => {
	for (const [file, content] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
		writeFileSync(path.join(dir, file), content);
	}
};

const readCached = (file: string): string =>
	readFileSync(path.join(dirs.staticCache, file), 'utf8');

const listCachedFiles = async (): Promise<string[]> => {
	const entries = await readdir(dirs.staticCache, { recursive: true, withFileTypes: true });
	return entries
		.filter((entry) => entry.isFile())
		.map((entry) => path.relative(dirs.staticCache, path.join(entry.parentPath, entry.name)))
		.sort();
};

describe('Start static assets', () => {
	const globalConfig = Container.get(GlobalConfig);
	let start: Start;

	const generateStaticAssets = async (): Promise<void> => await start['generateStaticAssets']();

	beforeEach(() => {
		dirs.editorDist = mkdtempSync(path.join(tmpdir(), 'n8n-editor-dist-'));
		dirs.staticCache = mkdtempSync(path.join(tmpdir(), 'n8n-static-cache-'));

		globalConfig.path = '/';
		globalConfig.endpoints.rest = 'rest';
		globalConfig.externalFrontendHooksUrls = '';

		mockInstance(Logger, mockLogger());
		mockInstance(ShutdownService);
		mockInstance(Server);
		Container.set(InstanceSettings, mock<InstanceSettings>({ staticCacheDir: dirs.staticCache }));

		start = new Start();
	});

	afterEach(() => {
		rmSync(dirs.editorDist, { recursive: true, force: true });
		rmSync(dirs.staticCache, { recursive: true, force: true });
	});

	it.each(['/', '/custom/'])(
		'replaces each placeholder in an editor file (%s)',
		async (n8nPath) => {
			globalConfig.path = n8nPath;
			writeFiles(dirs.editorDist, {
				'assets/app.js': jsFile(...PLACEHOLDERS),
				'assets/app.css': cssFile(...PLACEHOLDERS),
			});

			await generateStaticAssets();

			const tags = start.generateConfigTags();
			expect([readCached('assets/app.js'), readCached('assets/app.css')]).toEqual([
				jsFile(tags, n8nPath, n8nPath, n8nPath),
				cssFile(tags, n8nPath, n8nPath, n8nPath),
			]);
		},
	);

	it('writes index.html with the config tags, the paths, the REST endpoint, and the external hook scripts', async () => {
		globalConfig.path = '/custom/';
		globalConfig.endpoints.rest = 'api';
		globalConfig.externalFrontendHooksUrls =
			'https://example.com/one.js;https://example.com/two.js';
		writeFiles(dirs.editorDist, { 'index.html': INDEX_HTML_SOURCE });

		await generateStaticAssets();

		expect(readCached('index.html')).toBe(
			indexHtml(
				start.generateConfigTags(),
				'/custom/',
				'api',
				hookScript('https://example.com/one.js') + hookScript('https://example.com/two.js'),
			),
		);
	});

	it('overwrites an old cached copy of a file that contains a placeholder', async () => {
		writeFiles(dirs.editorDist, { 'assets/app.js': "const base = '/{{BASE_PATH}}/';" });
		writeFiles(dirs.staticCache, { 'assets/app.js': "const base = '/old/';" });

		await generateStaticAssets();

		expect(readCached('assets/app.js')).toBe("const base = '/';");
	});

	it('writes only index.html and the files that contain a placeholder', async () => {
		writeFiles(dirs.editorDist, {
			'index.html': PLAIN_INDEX_HTML,
			'assets/app.js': jsFile(...PLACEHOLDERS),
			'assets/app.css': cssFile(...PLACEHOLDERS),
			'assets/plain.js': PLAIN_JS,
			'assets/plain.css': PLAIN_CSS,
		});

		await generateStaticAssets();

		const cachedFiles = await listCachedFiles();
		expect(cachedFiles).toEqual(['assets/app.css', 'assets/app.js', 'index.html']);
	});

	it('deletes the old cached copy of a file that contains no placeholder', async () => {
		writeFiles(dirs.editorDist, { 'assets/plain.js': PLAIN_JS });
		writeFiles(dirs.staticCache, { 'assets/plain.js': 'const a = 0;' });

		await generateStaticAssets();

		expect(existsSync(path.join(dirs.staticCache, 'assets/plain.js'))).toBe(false);
	});

	it('inserts a value with a "$&" sequence unchanged', async () => {
		const hookUrl = 'https://example.com/hooks.js?a=$&b=1';
		globalConfig.externalFrontendHooksUrls = hookUrl;
		writeFiles(dirs.editorDist, { 'index.html': INDEX_HTML_SOURCE });

		await generateStaticAssets();

		expect(readCached('index.html')).toBe(
			indexHtml(start.generateConfigTags(), '/', 'rest', hookScript(hookUrl)),
		);
	});

	it('keeps the other files in the cache folder', async () => {
		const otherFiles = ['assets/old-chunk.js', 'types/nodes.json'];
		writeFiles(dirs.editorDist, { 'assets/plain.js': PLAIN_JS });
		writeFiles(dirs.staticCache, { 'types/nodes.json': '[]', 'assets/old-chunk.js': PLAIN_JS });

		await generateStaticAssets();

		const cachedFiles = await listCachedFiles();
		expect(cachedFiles).toEqual(expect.arrayContaining(otherFiles));
	});
});
