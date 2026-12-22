import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseHookLine, preloadNodeOptions } from './control';

const SERVICE = `
class Service {
	async work(input) { return { doubled: input.value * 2 }; }
	settings() { return { high: LIMITS.high, low: LIMITS.low, interval: module.exports.INTERVAL }; }
}
const LIMITS = { low: 1, high: 2 };
module.exports = { Service, LIMITS, INTERVAL: 10 };
Object.defineProperty(module.exports, 'ALIAS', { enumerable: true, get: () => module.exports.INTERVAL });
Object.defineProperty(module.exports, 'run', { enumerable: true, get: () => () => 'ran' });
Object.defineProperty(module.exports, 'BROKEN', { get: () => { throw new Error('broken getter'); } });
`;

const FILE = 'fake-pkg/dist/service.js';
const service = { file: FILE, target: 'Service.prototype' };

interface Run {
	lines: string[];
	results: Array<Record<string, unknown>>;
}

let root: string;
let controlDir: string;
let servicePath: string;
const children: ChildProcessWithoutNullStreams[] = [];

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'fault-harness-preload-'));
	controlDir = join(root, 'control');
	servicePath = join(root, 'node_modules', FILE);
	mkdirSync(join(servicePath, '..'), { recursive: true });
	writeFileSync(servicePath, SERVICE);
});

afterEach(() => {
	for (const child of children.splice(0)) child.kill('SIGKILL');
	rmSync(root, { recursive: true, force: true });
});

function start(hooks: unknown[], body: string, env: Record<string, string> = {}) {
	const script = join(root, 'script.js');
	writeFileSync(
		script,
		`const { Service } = require(${JSON.stringify(servicePath)});
const s = new Service();
const report = (name, value) => process.stdout.write('RESULT ' + JSON.stringify({ name, value }) + '\\n');
const settle = async (name, fn) => {
	try { report(name, await fn()); } catch (error) { report(name, { error: error.message }); }
};
(async () => { ${body} })();`,
	);
	const child = spawn(process.execPath, [script], {
		env: {
			PATH: process.env.PATH,
			NODE_OPTIONS: preloadNodeOptions(),
			FAULT_HARNESS_HOOKS: JSON.stringify(hooks),
			FAULT_HARNESS_HOOK_DIR: controlDir,
			FAULT_HARNESS_HOOK_POLL_MS: '5',
			FAULT_HARNESS_HOOK_MAX_PAUSE_MS: '5000',
			...env,
		},
	});
	children.push(child);
	return child;
}

async function finish(
	child: ChildProcessWithoutNullStreams,
	onLine?: (line: string) => void,
): Promise<Run> {
	const lines: string[] = [];
	let buffer = '';
	child.stdout.on('data', (chunk: Buffer) => {
		buffer += chunk.toString();
		const parts = buffer.split('\n');
		buffer = parts.pop() ?? '';
		for (const line of parts) {
			lines.push(line);
			onLine?.(line);
		}
	});
	await new Promise((resolve) => child.on('close', resolve));
	const results = lines
		.filter((line) => line.startsWith('RESULT '))
		.map((line) => JSON.parse(line.slice(7)) as Record<string, unknown>);
	return { lines, results };
}

const run = async (hooks: unknown[], body: string) => await finish(start(hooks, body));

const releaseOnHit = (point: string) => (line: string) => {
	if (parseHookLine(line)?.event === 'hit')
		writeFileSync(join(controlDir, `${point}.release`), '1');
};

const events = (lines: string[], event: string) =>
	lines.map(parseHookLine).filter((line) => line?.event === event);

const result = (r: Run, name: string) => r.results.find((entry) => entry.name === name)?.value;

const arm = (point: string) => {
	mkdirSync(controlDir, { recursive: true });
	writeFileSync(join(controlDir, `${point}.arm`), '1');
};

const twoCalls = `await settle('first', () => s.work({ value: 1 }));
	await settle('second', () => s.work({ value: 2 }));`;

describe('preload', () => {
	it('pauses an armed call until release and consumes the arm once', async () => {
		arm('work');
		const r = await finish(
			start(
				[
					{
						...service,
						point: 'work',
						method: 'work',
						detail: { value: 'args.0.value' },
					},
				],
				twoCalls,
			),
			releaseOnHit('work'),
		);
		expect(events(r.lines, 'hit').map((e) => e?.detail)).toEqual([{ value: 1 }]);
		expect(events(r.lines, 'release')).toHaveLength(1);
		expect(result(r, 'first')).toEqual({ doubled: 2 });
		expect(result(r, 'second')).toEqual({ doubled: 4 });
		expect(existsSync(join(controlDir, 'work.arm'))).toBe(false);
	});

	it('ignores a release written before the call paused', async () => {
		arm('work');
		writeFileSync(join(controlDir, 'work.release'), '1');
		const r = await finish(
			start(
				[{ ...service, point: 'work', method: 'work' }],
				"await settle('first', () => s.work({ value: 1 }));",
			),
			(line) => {
				if (parseHookLine(line)?.event === 'hit')
					setTimeout(() => writeFileSync(join(controlDir, 'work.release'), '1'), 200);
			},
		);
		const [release] = events(r.lines, 'release');
		expect(Number(release?.detail.pausedMs)).toBeGreaterThanOrEqual(150);
		expect(result(r, 'first')).toEqual({ doubled: 2 });
	});

	it('frees each of several concurrent pauses on one point with its own release', async () => {
		arm('work');
		let released = 0;
		const secondCall = JSON.stringify(join(controlDir, 'second-call'));
		const r = await finish(
			start(
				[{ ...service, point: 'work', method: 'work', once: false }],
				`const fs = require('fs');
				const first = s.work({ value: 1 });
				while (!fs.existsSync(${secondCall})) await new Promise((r) => setTimeout(r, 1));
				const second = s.work({ value: 2 });
				await settle('first', () => first);
				await settle('second', () => second);`,
				{ FAULT_HARNESS_HOOK_POLL_MS: '300' },
			),
			(line) => {
				if (parseHookLine(line)?.event !== 'hit') return;
				writeFileSync(join(controlDir, `work.release.${++released}`), '1');
				writeFileSync(join(controlDir, 'second-call'), '1');
			},
		);
		expect(events(r.lines, 'hit')).toHaveLength(2);
		expect(events(r.lines, 'release')).toHaveLength(2);
		expect(events(r.lines, 'timeout')).toHaveLength(0);
		expect(result(r, 'first')).toEqual({ doubled: 2 });
		expect(result(r, 'second')).toEqual({ doubled: 4 });
	});

	it('keeps the arm when once is false', async () => {
		arm('work');
		const r = await finish(
			start([{ ...service, point: 'work', method: 'work', once: false }], twoCalls),
			releaseOnHit('work'),
		);
		expect(events(r.lines, 'hit')).toHaveLength(2);
		expect(existsSync(join(controlDir, 'work.arm'))).toBe(true);
	});

	it('fires only where a truthy condition holds', async () => {
		arm('work');
		const r = await finish(
			start(
				[
					{
						...service,
						point: 'work',
						method: 'work',
						where: [{ path: 'args.0.big', truthy: true }],
						detail: { value: 'args.0.value' },
					},
				],
				`await settle('small', () => s.work({ value: 1 }));
				await settle('big', () => s.work({ value: 2, big: true }));`,
			),
			releaseOnHit('work'),
		);
		expect(events(r.lines, 'hit').map((e) => e?.detail)).toEqual([{ value: 2 }]);
	});

	it('observes every matching call before it runs without pausing', async () => {
		const r = await run(
			[
				{
					...service,
					point: 'seen',
					method: 'work',
					kind: 'observe',
					where: [{ path: 'args.0.value', equals: 2 }],
					detail: { value: 'args.0.value' },
				},
			],
			`${twoCalls}
			await settle('third', () => s.work({ value: 2 }));`,
		);
		expect(events(r.lines, 'hit').map((e) => e?.detail)).toEqual([{ value: 2 }, { value: 2 }]);
		expect(events(r.lines, 'release')).toEqual([]);
		expect(result(r, 'third')).toEqual({ doubled: 4 });
	});

	it('pauses a synchronous call after it returns and keeps its value', async () => {
		arm('sync');
		const r = await finish(
			start(
				[
					{
						...service,
						point: 'sync',
						method: 'settings',
						phase: 'after',
						detail: { high: 'result.high' },
					},
				],
				`await settle('paused', () => s.settings());
				report('direct', s.settings());`,
			),
			releaseOnHit('sync'),
		);
		expect(events(r.lines, 'hit').map((e) => e?.detail)).toEqual([{ high: 2 }]);
		expect(events(r.lines, 'release')).toHaveLength(1);
		expect(result(r, 'paused')).toEqual({ high: 2, low: 1, interval: 10 });
		expect(result(r, 'direct')).toEqual({ high: 2, low: 1, interval: 10 });
	});

	it('observes a file-armed call once each time it is armed', async () => {
		arm('seen');
		const r = await run(
			[{ ...service, point: 'seen', method: 'work', kind: 'observe', arm: 'file' }],
			twoCalls,
		);
		expect(events(r.lines, 'hit')).toHaveLength(1);
		expect(existsSync(join(controlDir, 'seen.arm'))).toBe(false);
	});

	it('observes a call after it resolves and exposes its result', async () => {
		const r = await run(
			[
				{
					...service,
					point: 'done',
					method: 'work',
					kind: 'observe',
					phase: 'after',
					where: [{ path: 'result.doubled', equals: 2 }],
					detail: { out: 'result.doubled' },
				},
			],
			twoCalls,
		);
		expect(events(r.lines, 'hit').map((e) => e?.detail)).toEqual([{ out: 2 }]);
	});

	it('writes set values onto an exported object and onto the exports before the module is used', async () => {
		const r = await run(
			[
				{ point: 'limits', kind: 'set', file: FILE, target: 'LIMITS', values: { high: 20 } },
				{ point: 'interval', kind: 'set', file: FILE, target: '', values: { INTERVAL: 5 } },
			],
			"report('settings', s.settings());",
		);
		expect(result(r, 'settings')).toEqual({ high: 20, low: 1, interval: 5 });
		expect(events(r.lines, 'installed').map((e) => [e?.point, e?.detail])).toEqual([
			['limits', { file: FILE, target: 'LIMITS', values: { high: 20 } }],
			['interval', { file: FILE, target: '', values: { INTERVAL: 5 } }],
		]);
	});

	it('logs a set hook as missing and writes nothing when a key is absent or not writable', async () => {
		const r = await run(
			[
				{
					point: 'absent',
					kind: 'set',
					file: FILE,
					target: 'LIMITS',
					values: { high: 20, mid: 3 },
				},
				{ point: 'getter', kind: 'set', file: FILE, target: '', values: { ALIAS: 5 } },
				{ point: 'nowhere', kind: 'set', file: FILE, target: 'NONE', values: { a: 1 } },
			],
			"report('settings', s.settings());",
		);
		expect(result(r, 'settings')).toEqual({ high: 2, low: 1, interval: 10 });
		expect(events(r.lines, 'installed')).toEqual([]);
		expect(events(r.lines, 'missing').map((e) => [e?.point, e?.detail.keys])).toEqual([
			['absent', ['mid']],
			['getter', ['ALIAS']],
			['nowhere', ['a']],
		]);
	});

	it('logs a method hook as missing when its method or target cannot be patched', async () => {
		const r = await run(
			[
				{ point: 'getter', file: FILE, target: '', method: 'run' },
				{ point: 'broken', file: FILE, target: 'BROKEN', method: 'work' },
			],
			"await settle('first', () => s.work({ value: 1 }));",
		);
		expect(events(r.lines, 'missing').map((e) => e?.point)).toEqual(['getter', 'broken']);
		expect(result(r, 'first')).toEqual({ doubled: 2 });
	});

	it('logs an error and lets the call through when a where path throws', async () => {
		arm('work');
		const r = await run(
			[
				{
					...service,
					point: 'work',
					method: 'work',
					where: [{ path: 'args.0.bad', truthy: true }],
				},
			],
			"await settle('first', () => s.work({ value: 1, get bad() { throw new Error('bad getter'); } }));",
		);
		expect(events(r.lines, 'error').map((e) => [e?.point, e?.detail])).toEqual([
			['work', { reason: 'bad getter' }],
		]);
		expect(result(r, 'first')).toEqual({ doubled: 2 });
	});

	it('logs the hit when a detail path throws', async () => {
		const r = await run(
			[
				{
					...service,
					point: 'seen',
					method: 'work',
					kind: 'observe',
					detail: { bad: 'args.0.bad', value: 'args.0.value' },
				},
			],
			"await settle('first', () => s.work({ value: 1, get bad() { throw new Error('bad getter'); } }));",
		);
		expect(events(r.lines, 'hit').map((e) => e?.detail)).toEqual([
			{ bad: '[unreadable]', value: 1 },
		]);
		expect(result(r, 'first')).toEqual({ doubled: 2 });
	});

	it('logs a distinct line for each hit in the same millisecond', async () => {
		const r = await run(
			[{ ...service, point: 'seen', method: 'work', kind: 'observe' }],
			`Date.prototype.toISOString = () => '2026-11-10T16:00:00.000Z';
			await Promise.all([s.work({ value: 1 }), s.work({ value: 1 })]);`,
		);
		const hits = r.lines.filter((line) => parseHookLine(line)?.event === 'hit');
		expect(new Set(hits).size).toBe(2);
	});
});
