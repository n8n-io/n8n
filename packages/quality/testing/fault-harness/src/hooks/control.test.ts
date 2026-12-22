import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { hitBetween, hook, parseHookLine } from './control';
import type { Container } from '../process';

describe('parseHookLine', () => {
	it('parses a line with detail', () => {
		expect(
			parseHookLine('[fault-harness] 2026-11-10T16:00:00.000Z pid=12 hit job-start {"jobId":"7"}'),
		).toEqual({
			at: Date.parse('2026-11-10T16:00:00.000Z'),
			event: 'hit',
			point: 'job-start',
			detail: { jobId: '7' },
		});
	});

	it('parses a line without detail after a log prefix', () => {
		expect(
			parseHookLine(
				'worker-1 | [fault-harness] 2026-11-10T16:00:00.000Z pid=1 installed job-start',
			),
		).toEqual({
			at: Date.parse('2026-11-10T16:00:00.000Z'),
			event: 'installed',
			point: 'job-start',
			detail: {},
		});
	});

	it('keeps an empty detail when the JSON is invalid', () => {
		expect(
			parseHookLine('[fault-harness] 2026-11-10T16:00:00.000Z pid=1 hit p {broken')?.detail,
		).toEqual({});
	});

	it.each([
		'Enqueued execution 1',
		'[fault-harness]',
		'[fault-harness] 2026-11-10T16:00:00.000Z hit p',
		'[other] 2026-11-10T16:00:00.000Z pid=1 hit p',
	])('ignores %j', (line) => {
		expect(parseHookLine(line)).toBeUndefined();
	});
});

describe('hitBetween', () => {
	const at = (iso: string) => Date.parse(iso);
	const log = [
		'[fault-harness] 2026-11-10T16:00:01.000Z pid=1 hit p {}',
		'[fault-harness] 2026-11-10T16:00:05.000Z pid=1 hit q {}',
		'[fault-harness] 2026-11-10T16:00:06.000Z pid=1 release p {}',
	].join('\n');

	it('finds a hit of the point inside the window', () => {
		expect(hitBetween(log, 'p', at('2026-11-10T16:00:00Z'), at('2026-11-10T16:00:02Z'))).toBe(true);
	});

	it('ignores hits outside the window, of other points, and other events', () => {
		expect(hitBetween(log, 'p', at('2026-11-10T16:00:02Z'), at('2026-11-10T16:00:09Z'))).toBe(
			false,
		);
		expect(hitBetween(log, 'q', at('2026-11-10T16:00:00Z'), at('2026-11-10T16:00:02Z'))).toBe(
			false,
		);
	});
});

describe('hook disarm', () => {
	const container = (name: string) => {
		const scripts: string[] = [];
		const c = {
			getName: () => name,
			exec: async (command: string[]) => {
				scripts.push(command[2]);
				return { exitCode: 0, output: '' };
			},
		} as unknown as Container;
		return { c, scripts };
	};

	it('removes the arm and leaves a paused call paused by default', async () => {
		const a = container('a');
		await hook([a.c], 'p').disarm();
		expect(a.scripts).toHaveLength(1);
		expect(a.scripts[0]).toContain('rmSync');
		expect(a.scripts[0]).toContain('p.arm');
	});

	it('writes a release after removing the arm when asked', async () => {
		const a = container('a');
		await hook([a.c], 'p').disarm(undefined, { release: true });
		expect(a.scripts).toHaveLength(2);
		expect(a.scripts[1]).toContain('writeFileSync');
		expect(a.scripts[1]).toContain('p.release');
	});

	it('skips the excepted container', async () => {
		const a = container('a');
		const b = container('b');
		await hook([a.c, b.c], 'p').disarm(b.c, { release: true });
		expect(a.scripts).toHaveLength(2);
		expect(b.scripts).toHaveLength(0);
	});
});

describe('hook waitHit', () => {
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'fault-harness-control-'));
		const docker = join(root, 'docker');
		writeFileSync(docker, '#!/bin/sh\nfor id; do :; done\nexec tail -n +1 -f "$id"\n');
		chmodSync(docker, 0o755);
		vi.stubEnv('PATH', `${root}:${process.env.PATH}`);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(root, { recursive: true, force: true });
	});

	const hitLine = (value: number) =>
		`[fault-harness] 2026-11-10T16:00:00.000Z pid=1 hit p {"value":${value}}\n`;

	const container = (name: string, log: string) => {
		const id = join(root, name);
		writeFileSync(id, log);
		return { getName: () => name, getId: () => id } as unknown as Container;
	};

	it('returns each hit of a container once', async () => {
		const point = hook([container('a', hitLine(1) + hitLine(2))], 'p');
		expect((await point.waitHit(2000)).detail).toEqual({ value: 1 });
		expect((await point.waitHit(2000)).detail).toEqual({ value: 2 });
	});

	it('returns hits that two containers logged at the same time', async () => {
		const point = hook([container('a', hitLine(1)), container('b', hitLine(1))], 'p');
		const first = await point.waitHit(2000);
		const second = await point.waitHit(2000);
		expect([first, second].map((hit) => hit.container.getName()).sort()).toEqual(['a', 'b']);
	});
});
