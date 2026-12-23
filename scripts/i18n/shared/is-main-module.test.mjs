import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MODULE_PATH = fileURLToPath(new URL('./is-main-module.mjs', import.meta.url));

describe('isMainModule', () => {
	const directory = mkdtempSync(join(tmpdir(), 'is-main-module-'));
	after(() => rmSync(directory, { recursive: true, force: true }));

	const scriptPath = join(directory, 'script.mjs');
	writeFileSync(
		scriptPath,
		`import { isMainModule } from ${JSON.stringify(MODULE_PATH)};\nconsole.log(isMainModule(import.meta.url));\n`,
	);

	function run(path) {
		return spawnSync(process.execPath, [path], { encoding: 'utf8' }).stdout.trim();
	}

	it('returns true for the script that Node started', () => {
		assert.equal(run(scriptPath), 'true');
	});

	it('returns true when the path of the script is a symbolic link', () => {
		const linkPath = join(directory, 'link.mjs');
		symlinkSync(scriptPath, linkPath);

		assert.equal(run(linkPath), 'true');
	});

	it('returns false for a module that another script imports', () => {
		const importerPath = join(directory, 'importer.mjs');
		writeFileSync(importerPath, `import ${JSON.stringify(pathToFileURL(scriptPath).href)};\n`);

		assert.equal(run(importerPath), 'false');
	});
});
