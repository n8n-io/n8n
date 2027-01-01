import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { checkUsableAsTool, loadNodes } from './node-descriptions.js';

const node = (className: string, description: Record<string, unknown>) => ({
	file: 'dist/nodes/Foo/Foo.node.js',
	className,
	description: { inputs: ['main'], outputs: ['main'], ...description },
});

describe('checkUsableAsTool', () => {
	it.each([
		['a regular node without usableAsTool', node('Foo', {}), /should have usableAsTool/],
		[
			'a trigger node with usableAsTool',
			node('Foo', { group: ['trigger'], usableAsTool: true }),
			/Trigger nodes/,
		],
		[
			'a node named as a trigger with usableAsTool',
			node('FooTrigger', { usableAsTool: true }),
			/Trigger nodes/,
		],
		[
			'an AI-only node with usableAsTool',
			node('Foo', { inputs: [], outputs: [{ type: 'ai_tool' }], usableAsTool: true }),
			/AI-only nodes/,
		],
	])('reports %s', async (_, loadedNode, message) => {
		expect((await checkUsableAsTool(loadedNode))?.message).toMatch(message);
	});

	it.each([
		['a regular node with usableAsTool', node('Foo', { usableAsTool: true })],
		['a regular node that opts out', node('Foo', { usableAsTool: false })],
		['a trigger node without usableAsTool', node('Foo', { group: ['trigger'] })],
		['an AI-only node without usableAsTool', node('Foo', { inputs: [], outputs: ['ai_tool'] })],
		['a node that could not be loaded', { file: 'dist/nodes/Foo/Foo.node.js', error: 'broken' }],
	])('accepts %s', async (_, loadedNode) => {
		expect(await checkUsableAsTool(loadedNode)).toBeNull();
	});
});

describe('loadNodes', () => {
	let packageDir: string | undefined;

	afterEach(() => {
		if (packageDir) fs.rmSync(packageDir, { recursive: true, force: true });
		packageDir = undefined;
	});

	it('loads a node without write access to the file system', async () => {
		packageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-load-'));
		const target = path.join(packageDir, 'written.txt');
		fs.writeFileSync(path.join(packageDir, 'package.json'), '{}');
		fs.writeFileSync(
			path.join(packageDir, 'Foo.node.js'),
			`require('fs').writeFileSync(${JSON.stringify(target)}, 'x');\nexports.Foo = class Foo {};\n`,
		);

		const [loaded] = await loadNodes(packageDir, ['Foo.node.js']);

		expect(loaded).toMatchObject({
			file: 'Foo.node.js',
			error: expect.stringContaining('Access to this API has been restricted'),
		});
		expect(fs.existsSync(target)).toBe(false);
	});

	it("does not give the node the scanner's environment", async () => {
		vi.stubEnv('SCAN_TEST_SECRET', 'secret');
		packageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-load-'));
		fs.writeFileSync(path.join(packageDir, 'package.json'), '{}');
		fs.writeFileSync(
			path.join(packageDir, 'Foo.node.js'),
			'exports.Foo = class Foo { constructor() { this.description = { name: String(process.env.SCAN_TEST_SECRET) }; } };\n',
		);

		const [loaded] = await loadNodes(packageDir, ['Foo.node.js']);

		expect(loaded).toMatchObject({ description: { name: 'undefined' } });
		vi.unstubAllEnvs();
	});

	it('stops a node that ignores SIGTERM when the time is up', async () => {
		packageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-load-'));
		fs.writeFileSync(path.join(packageDir, 'package.json'), '{}');
		fs.writeFileSync(
			path.join(packageDir, 'Foo.node.js'),
			"process.on('SIGTERM', () => {});\nsetInterval(() => {}, 1000);\nwhile (true) {}\n",
		);

		await expect(loadNodes(packageDir, ['Foo.node.js'], 500)).rejects.toThrow('SIGKILL');
	});
});
