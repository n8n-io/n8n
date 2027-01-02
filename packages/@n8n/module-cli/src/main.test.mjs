import { spawnSync } from 'node:child_process';
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { registrationFiles } from './frontend.mjs';
import { ownersFile } from './owners.mjs';
import { repoRoot } from './scaffold.mjs';

const OWNERS = [
	'* @n8n-io/qa-dx',
	'packages/frontend/editor-ui/ @n8n-io/frontend',
	'packages/cli/ @n8n-io/core-application',
	'',
].join('\n');

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));

/**
 * Runs the real command in a copy of the CLI. The CLI finds the repository from its own path, so
 * the copy edits the files of the fixture and not the files of this repository.
 */
describe('n8n-module-sdk create', () => {
	let root;
	let cliDir;

	const editedFiles = () => [ownersFile(root), ...Object.values(registrationFiles(root))];
	const readAll = () => editedFiles().map((file) => readFileSync(file, 'utf8'));
	const moduleExists = () => existsSync(join(root, 'packages', 'modules', 'my-feature'));

	/** `input` makes stdin a pipe, so the command has no terminal. */
	const create = (...args) => {
		const { status, stdout, stderr } = spawnSync(
			process.execPath,
			[join(cliDir, 'bin', 'n8n-module-sdk.mjs'), 'create', 'my-feature', ...args],
			{ input: '', encoding: 'utf8' },
		);
		return { status, output: stdout + stderr };
	};

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'module-cli-main-'));
		cliDir = join(root, relative(repoRoot, PACKAGE_DIR));

		for (const dir of ['bin', 'src']) {
			cpSync(join(PACKAGE_DIR, dir), join(cliDir, dir), { recursive: true });
		}
		symlinkSync(join(PACKAGE_DIR, 'node_modules'), join(cliDir, 'node_modules'));
		for (const file of Object.values(registrationFiles(root))) {
			mkdirSync(dirname(file), { recursive: true });
			cpSync(join(repoRoot, relative(root, file)), file);
		}
		writeFileSync(ownersFile(root), OWNERS);
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it('writes the module and its OWNERS line', () => {
		const { status } = create('--stack=frontend', '--owner=@n8n-io/frontend');

		expect(status).toBe(0);
		expect(moduleExists()).toBe(true);
		expect(readFileSync(ownersFile(root), 'utf8')).toMatch(
			/^packages\/modules\/my-feature\/ +@n8n-io\/frontend$/m,
		);
	});

	it.each([
		['a team that is not in OWNERS', ['--owner=@n8n-io/typo'], '"@n8n-io/typo" is not a team'],
		['no owner when there is no terminal to ask in', [], 'Pass --owner=@n8n-io/<team>'],
	])('refuses %s, and writes nothing', (_case, args, message) => {
		const before = readAll();

		const { status, output } = create('--stack=frontend', ...args);

		expect(status).toBe(1);
		expect(output).toContain(message);
		expect(output).toContain('@n8n-io/core-application');
		expect(moduleExists()).toBe(false);
		expect(readAll()).toEqual(before);
	});
});
