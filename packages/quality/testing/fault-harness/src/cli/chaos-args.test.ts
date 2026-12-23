import { resolve } from 'node:path';

import { parseChaosArgs, replayCommand } from './chaos-args';

describe('parseChaosArgs', () => {
	it('rejects a fractional count', () => {
		expect(() => parseChaosArgs(['--faults', '1.5'])).toThrow('Usage:');
	});

	it('rejects a duration or rate that needs a delay over the Node timer limit', () => {
		expect(() => parseChaosArgs(['--duration', '2147484'])).toThrow('Node cannot wait');
		expect(() => parseChaosArgs(['--rate', '0.0000001'])).toThrow('Node cannot wait');
		expect(parseChaosArgs(['--duration', '2147483']).durationMs).toBe(2_147_483_000);
	});

	it('accepts seed 0', () => {
		expect(parseChaosArgs(['--seed', '0']).seed).toBe(0);
	});

	it('selects the engine profile with no workers and a shorter settle time', () => {
		const inProcess = parseChaosArgs(['--engine', 'in-process']);
		expect(inProcess).toMatchObject({ engine: 'in-process', workers: 0, settleMs: 60_000 });
		expect(inProcess.kinds).toEqual(['freeze', 'delay', 'cut', 'hook']);
		expect(parseChaosArgs(['--engine', 'remote']).kinds).toContain('kill');
		expect(parseChaosArgs(['--engine', 'remote']).engine).toBe('container');
		expect(parseChaosArgs([])).toMatchObject({ engine: undefined, workers: 2, settleMs: 120_000 });
	});

	it('rejects an unknown engine mode or workers with an engine', () => {
		expect(() => parseChaosArgs(['--engine', 'container'])).toThrow('in-process or remote');
		expect(() => parseChaosArgs(['--engine', 'toString'])).toThrow('in-process or remote');
		expect(() => parseChaosArgs(['--engine', 'remote', '--workers', '1'])).toThrow('no workers');
		expect(() => parseChaosArgs(['--engine', 'in-process', '--kinds', 'kill'])).toThrow(
			'cannot kill or stop the main',
		);
	});

	it('resolves a relative --schedule against the current directory', () => {
		expect(parseChaosArgs(['--schedule', 'shrunk.json']).scheduleFile).toBe(resolve('shrunk.json'));
	});
});

describe('replayCommand', () => {
	it('gives the flags that rebuild the same run', () => {
		const args = parseChaosArgs(
			[
				'--seed',
				'9',
				'--faults',
				'6',
				'--duration',
				'90',
				'--rate',
				'2',
				'--workers',
				'3',
				'--kinds',
				'kill,cut',
				'--settle',
				'30',
				'--schedule',
				'/tmp/s.json',
			],
			Math.random,
			'n8nio/n8n:2.42.2',
		);
		const [env, , , ...flags] = replayCommand(args).split(' ');
		const replayed = parseChaosArgs(flags, Math.random, env.replace('TEST_IMAGE_N8N=', ''));
		expect({ ...replayed, outDir: args.outDir }).toEqual(args);
	});

	it('quotes a schedule path that has a space', () => {
		const args = parseChaosArgs(
			['--schedule', '/tmp/my runs/s.json'],
			Math.random,
			'n8nio/n8n:2.42.2',
		);
		expect(replayCommand(args)).toContain("--schedule '/tmp/my runs/s.json'");
	});

	it('gives the engine mode in place of workers for an engine run', () => {
		const args = parseChaosArgs(['--engine', 'remote', '--seed', '5'], Math.random, 'n8n:x');
		const [env, , , ...flags] = replayCommand(args).split(' ');
		const replayed = parseChaosArgs(flags, Math.random, env.replace('TEST_IMAGE_N8N=', ''));
		expect({ ...replayed, outDir: args.outDir }).toEqual(args);
	});
});
