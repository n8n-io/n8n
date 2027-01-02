import { spawnSync } from 'node:child_process';
import { readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { useDocsFixture } from '../src/lib/__tests__/docs-fixture.ts';

// The CLI reads pages from its own package. Run a copy with fixture pages and the real generators.
useDocsFixture({
	'package.json': '{"type":"module"}',
	'scripts/docs.ts': readFileSync(new URL('./docs.ts', import.meta.url), 'utf8'),
	'src/pages/components/button.mdx':
		'---\ntitle: Button\n---\n\nUse a button to start an action.\n',
	'src/pages/patterns/forms.mdx': '---\ntitle: Forms\n---\n\nUse a form to collect input.\n',
});

beforeEach(() => {
	const lib = fileURLToPath(new URL('../src/lib', import.meta.url));
	symlinkSync(lib, join(process.cwd(), 'src/lib'), 'junction');
});

function run(...args: string[]) {
	const script = join(process.cwd(), 'scripts/docs.ts');
	return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

describe('docs CLI', () => {
	it.each([
		{ args: ['index'], path: '/index.md', title: 'Design system documentation' },
		{ args: ['design'], path: '/design.md', title: 'n8n Design System' },
		{ args: ['component', 'button'], path: '/components/button.md', title: 'Button' },
		{ args: ['pattern', 'forms'], path: '/patterns/forms.md', title: 'Forms' },
	])('serves $path from both its command and index path', ({ args, path, title }) => {
		const commandResult = run(...args);
		const pathResult = run(path);

		expect(commandResult.status).toBe(0);
		expect(commandResult.stderr).toBe('');
		expect(commandResult.stdout).toContain(`# ${title}\n`);
		expect(pathResult.status).toBe(0);
		expect(pathResult.stderr).toBe('');
		expect(pathResult.stdout).toBe(commandResult.stdout);
	});

	it.each([
		{ args: [], message: 'Usage:' },
		{ args: ['unknown'], message: 'Usage:' },
		{ args: ['/components/button.html'], message: 'Usage:' },
		{ args: ['component'], message: 'Missing name.' },
		{ args: ['pattern', 'missing'], message: 'Unknown pattern "missing".' },
		{ args: ['/components/missing.md'], message: 'Unknown component "missing".' },
	])('reports invalid input for $args', ({ args, message }) => {
		const result = run(...args);

		expect(result.status).toBe(1);
		expect(result.stdout).toBe('');
		expect(result.stderr).toContain(message);
	});
});
