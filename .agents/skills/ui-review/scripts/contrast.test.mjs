/**
 * Run: node --test .agents/skills/ui-review/scripts/contrast.test.mjs
 **/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkContrast } from './contrast.mjs';

const SCRIPT = fileURLToPath(new URL('./contrast.mjs', import.meta.url));

function runCli(input) {
	return spawnSync(process.execPath, [SCRIPT], { input, encoding: 'utf8' });
}

test('black on white is 21:1 and passes text', () => {
	const [result] = checkContrast([['#000', '#fff', 'text']]);
	assert.equal(result.ratio, 21);
	assert.equal(result.pass, true);
});

test('#777 on white fails text but passes large-text and solid', () => {
	const results = checkContrast([
		['#777', '#fff', 'text'],
		['#777', '#fff', 'large-text'],
		['#777', '#fff', 'solid'],
	]);
	assert.deepEqual(
		results.map((r) => [r.type, r.pass]),
		[
			['text', false],
			['large-text', true],
			['solid', true],
		],
	);
	assert.equal(results[0].ratio, 4.48);
});

test('duplicate combinations are checked once and counted', () => {
	const tuples = Array.from({ length: 200 }, () => ['#111', '#fff', 'text']);
	tuples.push(['#111111', '#FFF', 'text'], [' #111 ', '#fff', 'text']);
	const results = checkContrast(tuples);
	assert.equal(results.filter((r) => r.foreground.trim() === '#111').length, 1);
	assert.equal(results.find((r) => r.foreground === '#111').count, 201);
});

test('type defaults to text', () => {
	const [result] = checkContrast([['#777', '#fff']]);
	assert.equal(result.type, 'text');
	assert.equal(result.required, 4.5);
});

test('supports rgb, hsl, and oklch formats', () => {
	const results = checkContrast([
		['rgb(0 0 0)', 'rgb(255, 255, 255)', 'text'],
		['hsl(0, 0%, 0%)', 'hsl(0 0% 100%)', 'text'],
		['oklch(0 0 0)', 'oklch(1 0 0)', 'text'],
	]);
	for (const r of results) assert.ok(Math.abs(r.ratio - 21) < 0.05, `${r.foreground}: ${r.ratio}`);
});

test('hsl() bare saturation and lightness mean percent', () => {
	const [bare, percent] = checkContrast([
		['#000', 'hsl(120 50 50)', 'text'],
		['#000', 'hsl(120 50% 50%)', 'text'],
	]);
	assert.equal(bare.ratio, percent.ratio);
	assert.ok(bare.ratio < 21, String(bare.ratio));
});

test('none components count as 0', () => {
	const [result] = checkContrast([['oklch(0% none none)', 'oklch(100% 0 0)', 'text']]);
	assert.ok(Math.abs(result.ratio - 21) < 0.05, String(result.ratio));
	assert.throws(() => checkContrast([['#000', 'rgb(255 0 0 / none)', 'text']]), /no opaque base/);
});

test('rejects missing or invalid components', () => {
	assert.throws(() => checkContrast([['oklch(50% 0.1)', '#fff', 'text']]), /3 components/);
	assert.throws(() => checkContrast([['rgb(a b c)', '#fff', 'text']]), /Invalid color value/);
});

test('foreground alpha is composited over background', () => {
	const [result] = checkContrast([['rgba(0, 0, 0, 0.5)', '#fff', 'text']]);
	assert.ok(result.ratio > 3 && result.ratio < 5, String(result.ratio));
});

test('background layer list composites from the bottom up', () => {
	const darkSurface = 'oklch(26.86% 0 89.88)';
	const darkHover = 'oklch(100% 0 89.88 / 0.1)';
	const [onSurface, onHover] = checkContrast([
		['#fff', [darkSurface], 'text'],
		['#fff', [darkHover, darkSurface], 'text'],
	]);
	assert.ok(onHover.ratio < onSurface.ratio, `${onHover.ratio} < ${onSurface.ratio}`);
});

test('single-color background equals a one-layer list', () => {
	const results = checkContrast([
		['#777', '#fff', 'text'],
		['#777', ['#fff'], 'text'],
	]);
	assert.equal(results.length, 1);
	assert.equal(results[0].count, 2);
});

test('layer lists with different bases are separate combinations', () => {
	const results = checkContrast([
		['#000', ['rgba(0,0,0,0.05)', '#fff'], 'text'],
		['#000', ['rgba(0,0,0,0.05)', '#eee'], 'text'],
	]);
	assert.equal(results.length, 2);
});

test('rejects a background with no opaque base', () => {
	assert.throws(() => checkContrast([['#000', 'rgba(0,0,0,0.05)', 'text']]), /no opaque base/);
	assert.throws(
		() => checkContrast([['#000', ['rgba(0,0,0,0.05)', 'rgba(0,0,0,0.5)'], 'text']]),
		/no opaque base/,
	);
	assert.throws(() => checkContrast([['#000', [], 'text']]), /empty/);
});

test('rejects unknown type and bad color', () => {
	assert.throws(() => checkContrast([['#000', '#fff', 'icon']]), /Unknown type/);
	assert.throws(() => checkContrast([['var(--x)', '#fff', 'text']]), /Unsupported color/);
});

test('CLI exits 0 when all pass', () => {
	const run = runCli(JSON.stringify([['#000', '#fff', 'text']]));
	assert.equal(run.status, 0);
	assert.match(run.stdout, /^PASS/);
});

test('CLI exits 1 on failure and prints one line per unique combination', () => {
	const run = runCli(
		JSON.stringify([
			['#777', '#fff', 'text'],
			['#777', '#fff', 'text'],
			['#000', '#fff', 'text'],
		]),
	);
	assert.equal(run.status, 1);
	const lines = run.stdout.trim().split('\n');
	assert.equal(lines.length, 2);
	assert.match(lines[0], /^FAIL .* x2$/);
});

test('CLI exits 2 on invalid input', () => {
	assert.equal(runCli('not json').status, 2);
});
