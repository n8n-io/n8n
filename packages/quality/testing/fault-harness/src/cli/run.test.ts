import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { MANIFEST_PATH, PLAYWRIGHT_DIR } from './manifest';
import {
	formatTable,
	parseRunArgs,
	refreshImage,
	runFailed,
	variantEnv,
	variantImage,
} from './run';

vi.mock('node:child_process', () => ({ spawnSync: vi.fn(() => ({ status: 0 })) }));

const row = { name: 'a', variant: 'before' as const, image: 'n8nio/n8n:1', passed: 2, total: 2 };

describe('runFailed', () => {
	it('fails when a variant did not pass every run', () => {
		expect(runFailed([row, { ...row, variant: 'after', passed: 1 }])).toBe(true);
	});

	it('passes when every variant passed every run', () => {
		expect(runFailed([row, { ...row, variant: 'after' }])).toBe(false);
	});

	it('fails when Playwright exits non-zero after every run passed', () => {
		expect(runFailed([row, { ...row, exitCode: 1 }])).toBe(true);
	});

	it('fails when Playwright ends on a signal', () => {
		expect(runFailed([row, { ...row, exitCode: null }])).toBe(true);
	});

	it('fails when an image is missing', () => {
		expect(runFailed([row, { ...row, passed: 0, note: 'image missing' }])).toBe(true);
	});

	it('does not fail on a variant with no image', () => {
		expect(runFailed([row, { ...row, image: '-', passed: 0, total: 0, note: 'no image' }])).toBe(
			false,
		);
	});
});

describe('formatTable', () => {
	it('lists the failures of a variant under its row', () => {
		expect(formatTable([{ ...row, passed: 1, failures: ['run 2: boom'] }, row])).toBe(
			[
				'scenario | variant | image | passed',
				'a | before | n8nio/n8n:1 | 1/2',
				'  run 2: boom',
				'a | before | n8nio/n8n:1 | 2/2',
			].join('\n'),
		);
	});
});

describe('refreshImage', () => {
	const pulledImages = () =>
		vi
			.mocked(spawnSync)
			.mock.calls.filter(([, args]) => args?.[0] === 'pull')
			.map(([, args]) => args?.at(-1));

	beforeEach(() => {
		vi.mocked(spawnSync).mockClear();
		vi.spyOn(console, 'log').mockImplementation(() => {});
	});

	it('pulls both images when Docker already has them', () => {
		refreshImage('n8nio/n8n:nightly');

		expect(pulledImages()).toEqual(['n8nio/n8n:nightly', 'n8nio/runners:nightly']);
	});

	it('does not pull a local build', () => {
		refreshImage('n8nio/n8n:local');

		expect(pulledImages()).toEqual([]);
	});
});

describe('variantImage', () => {
	const scenario = { spec: 'a.spec.ts', before: 'n8nio/n8n:1', after: 'n8nio/n8n:2' };
	const nightly = 'n8nio/n8n:nightly';

	it('replaces the after image', () => {
		expect(variantImage(scenario, 'after', nightly)).toBe(nightly);
	});

	it('keeps the before image', () => {
		expect(variantImage(scenario, 'before', nightly)).toBe('n8nio/n8n:1');
	});

	it('keeps a scenario without a fix out of the run', () => {
		expect(variantImage({ ...scenario, after: null }, 'after', nightly)).toBeNull();
	});
});

describe('variantEnv', () => {
	afterEach(() => vi.unstubAllEnvs());

	it('uses the runners image of the variant over one set in the shell', () => {
		vi.stubEnv('TEST_IMAGE_TASK_RUNNER', 'ghcr.io/n8n-io/runners:nightly');

		expect(variantEnv('n8nio/n8n:2.38.3', 'before', '/out/a.json')).toMatchObject({
			TEST_IMAGE_N8N: 'n8nio/n8n:2.38.3',
			TEST_IMAGE_TASK_RUNNER: 'n8nio/runners:2.38.3',
		});
	});
});

describe('parseRunArgs', () => {
	const now = new Date('2026-01-02T03:04:05.678Z');

	it('runs every scenario five times in both variants by default', () => {
		expect(parseRunArgs([], now)).toEqual({
			scenarios: [],
			runs: 5,
			variants: ['before', 'after'],
			out: join(tmpdir(), 'fault-harness-results', '2026-01-02T03-04-05-678Z'),
			manifest: MANIFEST_PATH,
			playwrightDir: PLAYWRIGHT_DIR,
		});
	});

	it('reads scenarios, runs, variant, after image, out, manifest and playwright dir', () => {
		expect(
			parseRunArgs(
				'one two --runs 3 --variant after --after-image n8nio/n8n:nightly --out /out --manifest /m.json --playwright-dir /pw'.split(
					' ',
				),
				now,
			),
		).toEqual({
			scenarios: ['one', 'two'],
			runs: 3,
			variants: ['after'],
			afterImage: 'n8nio/n8n:nightly',
			out: '/out',
			manifest: '/m.json',
			playwrightDir: '/pw',
		});
	});

	it.each(['0', '-1', '1.5', 'x'])('rejects --runs %s', (runs) => {
		expect(() => parseRunArgs([`--runs=${runs}`])).toThrow('--runs must be a positive integer');
	});

	it.each(['', 'n8nio/n8n', 'n8nio/runners:nightly'])('rejects --after-image "%s"', (image) => {
		expect(() => parseRunArgs([`--after-image=${image}`])).toThrow(
			'--after-image must look like n8nio/n8n:<tag>',
		);
	});

	it('rejects an unknown variant', () => {
		expect(() => parseRunArgs(['--variant', 'middle'])).toThrow(
			'--variant must be before or after',
		);
	});
});
