import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('./docs.ts', import.meta.url));

function run(...args: string[]) {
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
