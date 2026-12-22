import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { runCommand } from 'citty';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { attachCommand, runCommand as rigRunCommand, upCommand } from '../src/commands/running';
import { parseTopology, saveTopology } from '../src/config/env-yaml';
import { envsDir } from '../src/config/paths';
import { envPaths, RigEnv } from '../src/environment';
import { RigError } from '../src/errors';
import { Session, type SessionOptions } from '../src/runtime/session';
import { type ComponentState, readState, writeState } from '../src/runtime/state';
import type { Supervisor } from '../src/runtime/supervisor';
import { PrefixPrinter } from '../src/ui/output';

function makeEnv(name: string): RigEnv {
	const paths = envPaths(name);
	mkdirSync(paths.layersDir, { recursive: true });
	saveTopology(paths.envYaml, parseTopology({ name, slot: 9 }));
	writeFileSync(paths.secrets, '');
	return new RigEnv(name, paths);
}

function fakeSupervisor(ready: (name: string) => 'ready' | 'exited' = () => 'ready') {
	const fake = {
		start: vi.fn(async (_component: { name: string }, _owner: unknown) => 4242),
		waitReady: vi.fn(async (component: { name: string }) => ready(component.name)),
		isComponentReady: vi.fn(async () => true),
		stop: vi.fn(async () => true),
		adopt: vi.fn(),
		follow: vi.fn(),
		unfollowAll: vi.fn(),
		release: vi.fn(),
		isStopping: vi.fn(() => false),
		exitReason: vi.fn(() => undefined),
		setEnv: vi.fn(),
		hash: vi.fn(() => 'hash'),
	};
	return { fake, supervisor: fake as unknown as Supervisor };
}

function session(env: RigEnv, supervisor: Supervisor, options: Partial<SessionOptions>) {
	return new Session({
		env,
		supervisor,
		printer: new PrefixPrinter(),
		targets: env.components(),
		dependencies: 'none',
		autoRestart: false,
		withRunners: true,
		...options,
	});
}

function liveMain(ownerPid: number | null = null, ownerTty: string | null = null): ComponentState {
	return {
		component: 'main-1',
		pid: process.pid,
		ownerPid,
		ownerTty,
		startedAt: '2026-01-01T00:00:00.000Z',
		envHash: 'hash',
		ports: [14678],
		processStart: '',
		source: null,
	};
}

function interactive() {
	const stdin = process.stdin as NodeJS.ReadStream & { setRawMode?: unknown };
	const previous = {
		stdinTty: stdin.isTTY,
		stdoutTty: process.stdout.isTTY,
		setRawMode: stdin.setRawMode,
	};
	Object.defineProperty(stdin, 'isTTY', { value: true, configurable: true, writable: true });
	Object.defineProperty(process.stdout, 'isTTY', {
		value: true,
		configurable: true,
		writable: true,
	});
	stdin.setRawMode = vi.fn(() => stdin);
	onTestFinished(() => {
		stdin.isTTY = previous.stdinTty;
		process.stdout.isTTY = previous.stdoutTty;
		stdin.setRawMode = previous.setRawMode;
		stdin.pause();
	});
}

let output: string[];

beforeEach(() => {
	output = [];
	vi.spyOn(console, 'log').mockImplementation((line: string) => output.push(String(line)));
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(envsDir(), { recursive: true, force: true });
});

describe('detached session', () => {
	it('should start every component in the background, print the editor URL, and return', async () => {
		const env = makeEnv('det');
		const { fake, supervisor } = fakeSupervisor();

		await session(env, supervisor, { mode: 'detach' }).run();

		expect(fake.start.mock.calls.map(([c, owner]) => [c.name, owner])).toEqual([
			['main-1', 'background'],
			['launcher@main-1', 'background'],
		]);
		expect(fake.stop).not.toHaveBeenCalled();
		expect(fake.follow).not.toHaveBeenCalled();
		expect(output.join('\n')).toContain('http://localhost:14678/');
	});

	it('should fail when a component exits, and leave the started ones running', async () => {
		const env = makeEnv('det-fail');
		const { fake, supervisor } = fakeSupervisor((name) => (name === 'main-1' ? 'exited' : 'ready'));

		await expect(session(env, supervisor, { mode: 'detach' }).run()).rejects.toThrow(
			'did not start completely',
		);
		expect(fake.start).toHaveBeenCalledTimes(1);
		expect(fake.stop).not.toHaveBeenCalled();
	});

	it('should name the components that another terminal owns', async () => {
		const env = makeEnv('det-owned');
		writeState(env.paths, liveMain(process.ppid, 'ttys001'));
		const { fake, supervisor } = fakeSupervisor();

		await session(env, supervisor, { mode: 'detach' }).run();

		expect(fake.start.mock.calls.map(([c]) => c.name)).toEqual(['launcher@main-1']);
		const printed = output.join('\n');
		expect(printed).toContain('main-1 runs in another terminal and stops when it quits.');
		expect(printed).not.toContain('runs in the background.');
	});
});

describe('attached session', () => {
	it('should not adopt or stop a background component when it quits', async () => {
		const env = makeEnv('att');
		writeState(env.paths, {
			component: 'main-1',
			pid: process.pid,
			ownerPid: null,
			ownerTty: null,
			startedAt: '2026-01-01T00:00:00.000Z',
			envHash: 'hash',
			ports: [14678],
			processStart: '',
			source: null,
		});
		const { fake, supervisor } = fakeSupervisor();
		const main = env.components().filter((c) => c.name === 'main-1');

		const running = session(env, supervisor, { mode: 'attach', targets: main }).run();
		await vi.waitFor(() => expect(fake.follow).toHaveBeenCalledWith('main-1', true));
		process.emit('SIGHUP', 'SIGHUP');
		await running;

		expect(fake.start).not.toHaveBeenCalled();
		expect(fake.adopt).not.toHaveBeenCalled();
		expect(fake.stop).not.toHaveBeenCalled();
		expect(readState(env.paths, 'main-1')?.ownerPid).toBeNull();
		expect(output.join('\n')).toContain('Ctrl+C to detach');
	});

	it('should add a component that starts after the attach, and restart it with R', async () => {
		interactive();
		const env = makeEnv('att-new');
		writeState(env.paths, liveMain());
		const { fake, supervisor } = fakeSupervisor();
		const main = env.components().filter((c) => c.name === 'main-1');

		const running = session(env, supervisor, {
			mode: 'attach',
			targets: main,
			withRunners: false,
		}).run();
		await vi.waitFor(() => expect(fake.follow).toHaveBeenCalledWith('main-1', true));
		expect(fake.follow).not.toHaveBeenCalledWith('launcher@main-1', expect.anything());
		writeState(env.paths, { ...liveMain(), component: 'launcher@main-1' });
		await vi.waitFor(() => expect(fake.follow).toHaveBeenCalledWith('launcher@main-1', false), {
			timeout: 3000,
		});
		process.stdin.emit('data', Buffer.from('R'));
		await vi.waitFor(() => expect(fake.start).toHaveBeenCalledTimes(2));
		process.emit('SIGHUP', 'SIGHUP');
		await running;

		expect(fake.start.mock.calls.map(([c]) => c.name)).toEqual(['main-1', 'launcher@main-1']);
	});

	it('should follow the logs of a target that does not run yet', async () => {
		const env = makeEnv('att-later');
		const { fake, supervisor } = fakeSupervisor();

		const running = session(env, supervisor, { mode: 'attach' }).run();
		await vi.waitFor(() => expect(fake.follow).toHaveBeenCalledWith('main-1', true));
		process.emit('SIGHUP', 'SIGHUP');
		await running;

		expect(fake.follow).toHaveBeenCalledWith('launcher@main-1', true);
		expect(fake.start).not.toHaveBeenCalled();
	});

	it('should finish a restart when it detaches while a component stops', async () => {
		interactive();
		const env = makeEnv('att-quit');
		writeState(env.paths, liveMain());
		const { fake, supervisor } = fakeSupervisor();
		fake.stop.mockImplementation(async () => {
			process.emit('SIGHUP', 'SIGHUP');
			return true;
		});
		const main = env.components().filter((c) => c.name === 'main-1');

		const running = session(env, supervisor, {
			mode: 'attach',
			targets: main,
			withRunners: false,
		}).run();
		await vi.waitFor(() => expect(fake.follow).toHaveBeenCalledWith('main-1', true));
		process.stdin.emit('data', Buffer.from('R'));
		await running;

		expect(fake.start.mock.calls.map(([c, owner]) => [c.name, owner])).toEqual([
			['main-1', 'background'],
		]);
	});
});

describe('commands', () => {
	it('should refuse --detach with --split or --auto-restart', async () => {
		await expect(runCommand(upCommand, { rawArgs: ['-d', '--split'] })).rejects.toThrow(RigError);
		await expect(
			runCommand(upCommand, { rawArgs: ['--detach', '--auto-restart'] }),
		).rejects.toThrow(RigError);
		await expect(
			runCommand(rigRunCommand, { rawArgs: ['main-1', '-d', '--auto-restart'] }),
		).rejects.toThrow(RigError);
	});

	it('should warn that a restart drops the one-off values of run --detach', async () => {
		await expect(
			runCommand(rigRunCommand, { rawArgs: ['main-1', '-d', '-e', 'KEY=VAL', '--env', 'absent'] }),
		).rejects.toThrow('Environment "absent" does not exist.');

		expect(output.join('\n')).toContain('-e and --inherit-env apply to this start only.');
	});

	it('should say that nothing runs when there is nothing to attach to', async () => {
		makeEnv('idle');
		await expect(runCommand(attachCommand, { rawArgs: ['--env', 'idle'] })).rejects.toThrow(
			'No component of idle is running.',
		);
	});

	it('should attach without starting runners that do not run', async () => {
		const env = makeEnv('att-cmd');
		writeState(env.paths, liveMain());
		const run = vi.spyOn(Session.prototype, 'run').mockResolvedValue();

		await runCommand(attachCommand, { rawArgs: ['--env', 'att-cmd'] });

		expect(Reflect.get(run.mock.contexts[0] as Session, 'options')).toMatchObject({
			mode: 'attach',
			withRunners: false,
		});
	});
});
