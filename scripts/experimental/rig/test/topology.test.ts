import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import {
	copyUnknownKeys,
	loadTopology,
	parseTopology,
	requiredServices,
	saveTopology,
} from '../src/config/env-yaml';
import { envPaths } from '../src/environment';
import { PRESETS } from '../src/config/presets';
import { resolveProcessEnv } from '../src/env/resolve';
import { RigError } from '../src/errors';
import {
	launcherComponents,
	portsOf,
	processComponents,
	startStages,
} from '../src/topology/components';
import { validateTopology } from '../src/topology/validate';

describe('presets', () => {
	it.each(Object.entries(PRESETS))('should produce a valid topology for %s', (name, preset) => {
		expect(() => validateTopology(parseTopology({ name, ...preset.topology }))).not.toThrow();
	});
});

describe('validateTopology', () => {
	it.each([
		[{ workers: 1 }, 'Workers need queue mode.'],
		[{ mains: 2 }, 'Multi-main needs queue mode.'],
		[{ queue: true }, 'Queue mode needs Postgres.'],
		[
			{ engine: 'in-process', db: 'postgres', queue: true },
			'Engine v2 in-process mode does not support queue mode',
		],
		[{ engine: 'in-process' }, 'Engine v2 needs Postgres'],
		[{ webhooks: 1 }, 'Webhook processes need queue mode.'],
		[
			{ webhooks: 1, db: 'postgres', queue: true, engine: 'remote' },
			'Engine v2 does not support webhook processes.',
		],
	])('should reject %j', (input, message) => {
		const topology = parseTopology({ name: 'x', ...input });
		expect(() => validateTopology(topology)).toThrow(RigError);
		expect(() => validateTopology(topology)).toThrow(message);
	});
});

describe('parseTopology', () => {
	it('should report the path of an invalid key', () => {
		expect(() => parseTopology({ name: 'x', mains: 0 })).toThrow('Invalid env.yaml at "mains"');
	});

	it('should reject more webhook processes than the slot ports fit', () => {
		expect(() => parseTopology({ name: 'x', webhooks: 3 })).toThrow(
			'Invalid env.yaml at "webhooks"',
		);
	});

	it('should reject unknown keys', () => {
		expect(() => parseTopology({ name: 'x', extra: true })).toThrow(RigError);
	});
});

describe('loadTopology', () => {
	const envYaml = (text: string) => {
		const file = join(mkdtempSync(join(tmpdir(), 'rig-env-yaml-')), 'env.yaml');
		writeFileSync(file, text);
		return file;
	};

	it('should load a file with unknown keys, warn once, and keep the keys on save', () => {
		const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
		const file = envYaml('name: x\nqueue: true\nfuture: true\nservices:\n  future: true\n');

		const topology = loadTopology(file);
		loadTopology(file);

		expect(topology.queue).toBe(true);
		expect(topology).not.toHaveProperty('future');
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0][0]).toContain('does not know: services.future, future');

		saveTopology(file, { ...topology, workers: 2 });
		const saved = parse(readFileSync(file, 'utf8'));
		expect(saved).toMatchObject({ future: true, services: { future: true }, workers: 2 });
		expect(saved).not.toHaveProperty('owner');
		expect(saved).not.toHaveProperty('services.mode');
		expect(saved).not.toHaveProperty('webhooks');
		warn.mockRestore();
	});

	it('should write the unknown keys of the source file to a copy', () => {
		const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
		const source = envYaml('name: a\nfuture: true\n');
		const target = join(mkdtempSync(join(tmpdir(), 'rig-env-yaml-')), 'env.yaml');

		const topology = loadTopology(source);
		copyUnknownKeys(source, target);
		saveTopology(target, { ...topology, name: 'b' });

		expect(parse(readFileSync(target, 'utf8'))).toMatchObject({ name: 'b', future: true });
		warn.mockRestore();
	});

	it('should warn when a reload finds unknown keys that the first load did not', () => {
		const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
		const file = envYaml('name: x\n');
		loadTopology(file);

		writeFileSync(file, 'name: x\nfuture: true\n');
		loadTopology(file);

		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0][0]).toContain('does not know: future');
		warn.mockRestore();
	});

	it('should still reject an invalid value next to an unknown key', () => {
		const file = envYaml('name: x\nmains: 0\nfuture: true\n');

		expect(() => loadTopology(file)).toThrow('Invalid');
	});
});

describe('saveTopology', () => {
	it.each([
		{ owner: false, webhooks: 0 },
		{ owner: false, webhooks: 2 },
		{ owner: true, webhooks: 0 },
		{ owner: true, webhooks: 2 },
	])(
		'should omit only the defaults for owner=$owner and webhooks=$webhooks',
		({ owner, webhooks }) => {
			const dir = mkdtempSync(join(tmpdir(), 'rig-env-yaml-'));
			try {
				const file = join(dir, 'env.yaml');
				const topology = parseTopology({ name: 'x', db: 'postgres', queue: true, owner, webhooks });
				saveTopology(file, topology);
				const saved = readFileSync(file, 'utf8');
				expect(saved.includes('owner:')).toBe(owner);
				expect(saved.includes('webhooks:')).toBe(webhooks > 0);
				expect(loadTopology(file)).toEqual(topology);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		},
	);
});

describe('components', () => {
	const multiMain = parseTopology({ name: 'mm', ...PRESETS['multi-main'].topology, workers: 2 });

	it('should give each process its own port block', () => {
		const processes = processComponents(multiMain);
		expect(processes.map((p) => [p.name, p.ports.http, p.ports.broker])).toEqual([
			['main-1', 5678, 5679],
			['main-2', 5688, 5689],
			['worker-1', 5778, 5779],
			['worker-2', 5788, 5789],
		]);
	});

	it('should add launchers to mains only when they run tasks', () => {
		const processes = processComponents(multiMain);
		const offloading = launcherComponents(multiMain, processes, () => true);
		expect(offloading.map((l) => l.name)).toEqual(['launcher@worker-1', 'launcher@worker-2']);

		const notOffloading = launcherComponents(multiMain, processes, () => false);
		expect(notOffloading.map((l) => l.name)).toEqual([
			'launcher@main-1',
			'launcher@main-2',
			'launcher@worker-1',
			'launcher@worker-2',
		]);
	});

	it('should add no launchers in internal runner mode', () => {
		const topology = parseTopology({ name: 'x', runners: { mode: 'internal' } });
		expect(launcherComponents(topology, processComponents(topology), () => false)).toEqual([]);
	});

	it('should start main-1 first and launchers after their hosts', () => {
		const processes = processComponents(multiMain);
		const components = [...processes, ...launcherComponents(multiMain, processes, () => true)];
		expect(startStages(components).map((stage) => stage.map((c) => c.name))).toEqual([
			['main-1'],
			['main-2', 'worker-1', 'worker-2'],
			['launcher@worker-1', 'launcher@worker-2'],
		]);
	});

	it('should start webhook processes after main-1, on their own ports, without launchers', () => {
		const topology = parseTopology({
			name: 'wh',
			...PRESETS['queue-webhook'].topology,
			webhooks: 2,
		});
		const processes = processComponents(topology);
		expect(processes.map((p) => [p.name, p.ports.http])).toEqual([
			['main-1', 5678],
			['worker-1', 5778],
			['webhook-1', 5888],
			['webhook-2', 5898],
		]);
		expect(portsOf(processes[2], topology)).toEqual([5888]);
		const components = [...processes, ...launcherComponents(topology, processes, () => false)];
		expect(startStages(components).map((stage) => stage.map((c) => c.name))).toEqual([
			['main-1'],
			['worker-1', 'webhook-1', 'webhook-2', 'launcher@main-1'],
			['launcher@worker-1'],
		]);
	});

	it('should add the engine and the control plane port in remote mode', () => {
		const topology = parseTopology({ name: 'ev', ...PRESETS['enginev2-remote'].topology });
		const processes = processComponents(topology);
		expect(processes.map((p) => p.name)).toEqual(['main-1', 'worker-1', 'engine']);
		expect(portsOf(processes[0], topology)).toEqual([5678, 5679, 5684]);
		expect(portsOf(processes[2], topology)).toEqual([3000, 5879]);
		expect(requiredServices(topology)).toEqual(['postgres', 'redis']);
	});

	it('should give each main its own control plane port, and point the engine at main-1', () => {
		const topology = parseTopology({
			name: 'mm',
			...PRESETS['enginev2-remote'].topology,
			mains: 2,
		});
		expect(() => validateTopology(topology)).not.toThrow();
		const processes = processComponents(topology);
		const byName = (name: string) => processes.find((p) => p.name === name)!;
		const paths = envPaths('mm');
		const env = (name: string) => resolveProcessEnv({ topology, paths }, byName(name)).env;

		expect(env('main-1').N8N_ENGINE_CONTROL_PLANE_PORT).toBe('5684');
		expect(env('main-2').N8N_ENGINE_CONTROL_PLANE_PORT).toBe('5694');
		expect(env('engine').N8N_ENGINE_CONTROL_PLANE_BASE_URL).toBe('http://127.0.0.1:5684');
		expect(env('worker-1').N8N_ENGINE_MODE).toBeUndefined();
	});

	it('should give the main the engine ports of its slot in in-process mode', () => {
		const topology = parseTopology({ name: 'ei', ...PRESETS['enginev2-local'].topology, slot: 2 });
		const [main] = processComponents(topology);
		expect(portsOf(main, topology)).toEqual(
			expect.arrayContaining([3020, 7684, main.ports.http, main.ports.broker]),
		);
	});
});
