import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { RESULT_FILE } from './compare-visual.mjs';
import { main } from './visual-report.mjs';

const BUTTON = 'components/N8nButton/Button.stories.ts';
const shot = (overrides = {}) => ({
	file: BUTTON,
	name: 'core-button-default-hover-light',
	story: 'Default',
	state: 'hover',
	theme: 'light',
	difference: '12 pixels (ratio 0.01)',
	...overrides,
});

describe('visual-report', () => {
	const savedEnv = { ...process.env };
	let root;

	/** Writes the report of an artifact. `images` maps a screenshot name to its image files. */
	function report({ changed = [], new: added = [] }, images) {
		const artifact = path.join(root, 'artifact');
		for (const [name, files] of Object.entries(images)) {
			mkdirSync(path.join(artifact, BUTTON, name), { recursive: true });
			for (const file of files) writeFileSync(path.join(artifact, BUTTON, name, file), file);
		}
		mkdirSync(artifact, { recursive: true });
		writeFileSync(path.join(artifact, RESULT_FILE), JSON.stringify({ changed, new: added }));
		Object.assign(process.env, {
			DIFF_ARTIFACT_DIR: artifact,
			REPORT_FILE: path.join(root, 'report.html'),
		});
		main();
		return readFileSync(process.env.REPORT_FILE, 'utf8');
	}
	const image = (file) => `src="data:image/png;base64,${Buffer.from(file).toString('base64')}"`;
	const section = (html, id) =>
		new RegExp(`<section id="${id}">.*?</section>`, 's').exec(html)?.[0] ?? '';

	beforeEach(() => {
		root = mkdtempSync(path.join(tmpdir(), 'visual-report-'));
	});
	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
		process.env = { ...savedEnv };
	});

	it('shows the images of each screenshot at the number that the comment links to', () => {
		const html = report(
			{
				changed: [shot(), shot({ name: 'resized', difference: 'size 1×1 px → 1×2 px' })],
				new: [shot({ name: 'added', story: 'Tiny', state: '', difference: '' })],
			},
			{
				'core-button-default-hover-light': ['base.png', 'head.png', 'diff.png'],
				resized: ['base.png', 'head.png'],
				added: ['head.png'],
			},
		);
		const [first, second, third] = [1, 2, 3].map((id) => section(html, id));
		for (const file of ['diff.png', 'base.png', 'head.png']) assert.ok(first.includes(image(file)));
		assert.match(first, /Button · Default · hover · light/);
		assert.match(first, /12 pixels/);
		assert.ok(second.includes(image('head.png')) && !second.includes(image('diff.png')));
		assert.match(third, /Button · Tiny · light/);
		assert.equal(third.match(/<img/g).length, 1);
	});

	it('keeps text from the PR as text, and allows no script', () => {
		const hostile = '"><script>alert(1)</script><img src=x onerror=alert(1)>';
		const html = report(
			{ changed: [shot({ story: hostile, state: hostile, theme: hostile })] },
			{},
		);
		assert.doesNotMatch(html, /<script|<img/);
		assert.match(html, /http-equiv="Content-Security-Policy" content="default-src 'none'/);
	});
});
