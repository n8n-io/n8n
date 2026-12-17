import assert from 'node:assert/strict';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import {
	rewriteTaskRunnerImporter,
	stripProductionFiles,
	verifyProductionFiles,
} from './production-closure.mjs';

await test('remove example and test directories only from the intended pnpm packages', (t) => {
	const app = mkdtempSync(join(tmpdir(), 'n8n-closure-'));
	t.after(() => rmSync(app, { recursive: true, force: true }));
	const store = join(app, 'node_modules/.pnpm');
	const remove = [
		'resolve@1/node_modules/resolve/test',
		'import-in-the-middle@2/node_modules/import-in-the-middle/test',
		'github-from-package@0.0.0/node_modules/github-from-package/example',
		'tedious@20/node_modules/tedious/benchmarks',
		'@mixmark-io+domino@2/node_modules/@mixmark-io/domino/test',
		'bintrees@1/node_modules/bintrees/test',
		'imapflow@1/node_modules/imapflow/test',
	];
	const keep = 'other@1/node_modules/other/resolve/runtime/test';
	for (const dir of [...remove, keep]) mkdirSync(join(store, dir), { recursive: true });

	stripProductionFiles(app);

	for (const dir of remove) assert.ok(!existsSync(join(store, dir)), dir);
	assert.ok(existsSync(join(store, keep)));
});

await test('strip the deployment without following package links or deleting runtime data', (t) => {
	const root = mkdtempSync(join(tmpdir(), 'n8n-closure-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const app = join(root, 'compiled');
	const store = join(app, 'node_modules/.pnpm');
	const workspace = join(store, 'pkg@file++++checkout+packages+pkg/node_modules/pkg/dist');
	const dep = join(store, 'dep@1/node_modules/dep');
	const bin = join(store, 'agent-browser@1/node_modules/agent-browser/bin');
	const keep = [
		join(workspace, 'index.js.map'),
		join(
			store,
			'n8n-workflow@file++++Users+long+worktree_bb161977c033fbb44e7d4ad662bc60e1/node_modules/n8n-workflow/dist/index.js.map',
		),
		join(workspace, 'node-definitions/action.ts'),
		join(app, 'dist/index.js.map'),
		join(app, 'kafka-deps/librdkafka/configure'),
		join(app, 'node_modules/@napi-rs/canvas-linux-x64-gnu/skia.linux-x64-gnu.node'),
		join(app, 'node_modules/@napi-rs/canvas-linux-x64-gnu/sbom.cdx.json'),
		join(app, 'node_modules/@napi-rs/image-linux-arm64-musl/package.json'),
		join(root, 'outside/file.d.ts'),
		join(bin, 'agent-browser.js'),
		join(bin, 'agent-browser-linux-musl-x64'),
	];
	const remove = [
		join(dep, 'index.js.map'),
		join(workspace, 'tsconfig.tsbuildinfo'),
		join(workspace, 'index.d.ts.map'),
		join(app, 'dist/index.d.ts'),
		join(bin, 'agent-browser-darwin-x64'),
		join(store, 'isolated-vm@1/node_modules/isolated-vm/prebuilds/linux/binary.node'),
		join(
			store,
			'@confluentinc+kafka-javascript@1/node_modules/@confluentinc/kafka-javascript/deps/librdkafka/configure',
		),
	];
	for (const file of [...keep, ...remove, join(bin, 'agent-browser-linux-x64')]) {
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, 'data');
	}
	symlinkSync(join(root, 'outside'), join(app, 'link'), 'junction');

	stripProductionFiles(app);

	for (const file of keep) assert.ok(existsSync(file), file);
	for (const file of remove) assert.ok(!existsSync(file), file);
	if (process.platform !== 'win32') {
		assert.equal(statSync(join(bin, 'agent-browser-linux-x64')).mode & 0o777, 0o755);
	}
	assert.equal(
		statSync(join(bin, 'agent-browser-linux-x64')).ino,
		statSync(join(bin, 'agent-browser-linux-musl-x64')).ino,
	);
	assert.throws(() => verifyProductionFiles(app), /instance-ai\/skills/);
	assert.throws(() => verifyProductionFiles(app), /@napi-rs\/image-linux-arm64-gnu/);
	writeFileSync(join(dep, 'leftover.js.map'), 'data');
	assert.throws(() => verifyProductionFiles(app), /leftover.js.map/);
});

// The virtual store's lockfile uses the pnpm 12 write style: a blank line after
// `importers:` and after the root importer key. `pnpm add` prunes packages that
// no importer needs, so the closure must move under the workspace importer.
const virtualStoreLockfile = [
	'lockfileVersion: 9.0',
	'',
	'importers:',
	'',
	'  .:',
	'    dependencies:',
	'      ws:',
	'        specifier: ^8.18.0',
	'        version: 8.18.0',
	'',
	'packages:',
	'',
	'  ws@8.18.0:',
	'    resolution: {integrity: sha512-example}',
	'',
].join('\n');

await test('empty the root importer and record the closure under the task runner path', () => {
	const result = rewriteTaskRunnerImporter(
		virtualStoreLockfile,
		'packages/@n8n/task-runner',
		'lock.yaml',
	);

	assert.equal(
		result,
		[
			'lockfileVersion: 9.0',
			'',
			'importers:',
			'',
			'  .: {}',
			'',
			'  packages/@n8n/task-runner:',
			'    dependencies:',
			'      ws:',
			'        specifier: ^8.18.0',
			'        version: 8.18.0',
			'',
			'packages:',
			'',
			'  ws@8.18.0:',
			'    resolution: {integrity: sha512-example}',
			'',
		].join('\n'),
	);
});

await test('keep the other importers and the rest of the lockfile unchanged', () => {
	const lockfile = virtualStoreLockfile.replace(
		'packages:',
		['  packages/other:', '    dependencies: {}', '', 'packages:'].join('\n'),
	);
	const result = rewriteTaskRunnerImporter(lockfile, 'packages/@n8n/task-runner', 'lock.yaml');

	assert.match(result, /^ {2}\.: \{\}\n\n {2}packages\/@n8n\/task-runner:\n/m);
	assert.match(result, /\n {2}packages\/other:\n {4}dependencies: \{\}\n/);
	assert.match(result, /\npackages:\n\n {2}ws@8\.18\.0:\n/);
	assert.equal(result.match(/^ {2}\.: \{\}$/gm)?.length, 1);
});

await test('reject an unexpected importers layout and name the lockfile', () => {
	const layouts = [
		// `.:` directly after `importers:` (no blank line, as the root lockfile is written)
		['importers:', '  .:', '    dependencies: {}', ''].join('\n'),
		// No root importer at all
		['importers:', '', '  packages/other:', '    dependencies: {}', ''].join('\n'),
		// No importers block
		['lockfileVersion: 9.0', '', 'packages: {}', ''].join('\n'),
	];

	for (const lockfile of layouts) {
		assert.throws(
			() => rewriteTaskRunnerImporter(lockfile, 'packages/@n8n/task-runner', 'lock.yaml'),
			/Unexpected importers block in lock\.yaml/,
		);
	}
});
