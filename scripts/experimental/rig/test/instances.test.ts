import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_SLOT, parseTopology, saveTopology, servicePort } from '../src/config/env-yaml';
import { envsDir } from '../src/config/paths';
import { envPaths, RigEnv } from '../src/environment';
import { instanceId, readInstances } from '../src/instances';
import { type ComponentState, writeState } from '../src/runtime/state';
import {
	buildCompose,
	instanceVolumes,
	removeInstanceVolumes,
	writeCompose,
} from '../src/services/compose';
import { freeSlot, slotsInUse } from '../src/topology/slots';

let root: string;

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), 'rig-instances-')));
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(envsDir(), { recursive: true, force: true });
	rmSync(root, { recursive: true, force: true });
});

function checkout(path: string): string {
	const dir = join(root, path);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'n8n-monorepo' }));
	return dir;
}

function saveEnv(name: string, input: Record<string, unknown> = {}) {
	const paths = envPaths(name);
	mkdirSync(paths.root, { recursive: true });
	saveTopology(paths.envYaml, parseTopology({ name, ...input }));
}

function loadIn(dir: string, name = 'web'): RigEnv {
	vi.stubEnv('INIT_CWD', dir);
	return new RigEnv(name, envPaths(name));
}

function goneInstance(): RigEnv {
	saveEnv('web', { db: 'postgres' });
	loadIn(checkout('a')).registerInstance();
	const gone = loadIn(checkout('b'));
	gone.registerInstance();
	rmSync(join(root, 'b'), { recursive: true });
	return gone;
}

function fakeDocker(running: boolean, containers: string, volumes: string | null = ''): string {
	const bin = join(root, 'bin');
	mkdirSync(bin, { recursive: true });
	const log = join(bin, 'calls.log');
	const file = join(bin, 'docker');
	writeFileSync(
		file,
		`#!/bin/sh\necho "$@" >> "${log}"\ncase "$1" in\n  --version) echo docker;;\n  info) ${running ? 'echo 9.9' : 'exit 1'};;\n  ps) echo "${containers}";;\n  volume) [ "$2" != ls ] || ${volumes === null ? 'exit 1' : `printf "${volumes}"`};;\nesac\n`,
	);
	chmodSync(file, 0o755);
	vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
	vi.stubEnv('RIG_CONTAINER_RUNTIME', 'docker');
	return log;
}

describe('instance ids', () => {
	it('should turn the directory name into a name that rig allows', () => {
		expect(instanceId('/work/Rig_Worktree.Env')).toBe('rig-worktree-env');
		expect(instanceId('/work/--feature--')).toBe('feature');
		expect(instanceId('/work/___')).toBe('local');
	});

	it('should add a stable suffix when another checkout has the same directory name', () => {
		saveEnv('web');
		loadIn(checkout('one/n8n')).registerInstance();
		const other = checkout('two/n8n');
		const first = loadIn(other);
		const again = loadIn(other);

		expect(first.instance.id).toMatch(/^n8n-[0-9a-f]{6}$/);
		expect(again.instance.id).toBe(first.instance.id);
		expect(first.instance.primary).toBe(false);
	});
});

describe('instance resolution', () => {
	it('should give each checkout its own instance of an auto environment', () => {
		saveEnv('web');
		const a = checkout('a');
		const b = checkout('b');

		const first = loadIn(join(a, 'packages'));
		expect(first.instance).toMatchObject({
			id: 'a',
			checkout: a,
			primary: true,
			registered: false,
		});
		first.registerInstance();
		const second = loadIn(b);
		second.registerInstance();

		expect(loadIn(a).instance).toMatchObject({ id: 'a', primary: true, registered: true });
		expect(loadIn(b).instance).toMatchObject({
			id: 'b',
			slot: 1,
			primary: false,
			registered: true,
		});
		expect(readInstances(envPaths('web'))).toEqual({
			a: { checkout: a },
			b: { checkout: b, slot: 1 },
		});
	});

	it('should reject an instance id that is not a valid name', () => {
		saveEnv('web');
		loadIn(checkout('a')).registerInstance();
		const paths = envPaths('web');
		writeFileSync(
			paths.instancesFile,
			JSON.stringify({
				...readInstances(paths),
				'../escape': { checkout: join(root, 'x'), slot: 1 },
			}),
		);

		expect(() => loadIn(checkout('b'))).toThrow('Invalid instance id "../escape"');
	});

	it('should register against the registry as another checkout left it', () => {
		saveEnv('web');
		const a = checkout('a');
		const b = checkout('b');
		const c = checkout('c');
		const first = loadIn(a);
		const second = loadIn(b);
		first.registerInstance();

		expect(second.instance.primary).toBe(true);
		expect(() => second.registerInstance()).toThrow(
			'Another checkout registered an instance of web',
		);
		const third = loadIn(c);
		third.registerInstance();

		expect(readInstances(envPaths('web'))).toEqual({
			a: { checkout: a },
			b: { checkout: b, slot: 1 },
			c: { checkout: c, slot: 2 },
		});
	});

	it('should give a slot that another checkout took meanwhile to nobody else', () => {
		saveEnv('web');
		loadIn(checkout('a')).registerInstance();
		const b = loadIn(checkout('b'));
		const c = loadIn(checkout('c'));
		b.registerInstance();

		expect(c.instance.slot).toBe(1);
		expect(() => c.registerInstance()).toThrow('Another checkout registered an instance of web');
		expect(readInstances(envPaths('web')).c).toEqual({ checkout: join(root, 'c'), slot: 2 });
		expect(loadIn(join(root, 'c')).topology.slot).toBe(2);
	});

	it('should match a checkout by its real path', () => {
		saveEnv('web');
		const a = checkout('a');
		loadIn(a).registerInstance();
		symlinkSync(a, join(root, 'link'));

		expect(loadIn(join(root, 'link')).instance).toMatchObject({ id: 'a', primary: true });
	});

	it('should keep the definition shared and the runtime files per instance', () => {
		saveEnv('web', { db: 'postgres' });
		loadIn(checkout('a')).registerInstance();
		const env = loadIn(checkout('b'));
		const { paths } = env;
		const envRoot = envPaths('web').root;

		expect([paths.envYaml, paths.secrets, paths.layerFile('shared')]).toEqual([
			join(envRoot, 'env.yaml'),
			join(envRoot, 'secrets.env'),
			join(envRoot, 'env/shared.env'),
		]);
		for (const file of [
			paths.dataRoot,
			paths.logsDir,
			paths.stateDir,
			paths.tunnelState,
			paths.engineTlsDir,
			paths.compose,
		]) {
			expect(file.startsWith(join(envRoot, 'instances/b/'))).toBe(true);
		}
		expect(env.instanceKey).toBe('web_b');
		const compose = buildCompose(env.instanceKey, env.topology) as {
			name: string;
			services: Record<string, { container_name: string; ports: string[] }>;
			volumes: Record<string, { name: string }>;
		};
		expect(compose.name).toBe('rig-web_b');
		expect(compose.services.postgres.container_name).toBe('rig-web_b-postgres');
		expect(compose.services.postgres.ports).toEqual(['127.0.0.1:5433:5432']);
		expect(compose.volumes.pgdata.name).toBe('rig-web_b-pgdata');
	});

	it('should create the directory of a new instance when it registers', () => {
		saveEnv('web', { db: 'postgres' });
		loadIn(checkout('a')).registerInstance();
		const env = loadIn(checkout('b'));
		env.registerInstance();

		expect(existsSync(env.paths.instanceRoot)).toBe(true);
		expect(() => writeCompose(env.instanceKey, env.topology, env.paths)).not.toThrow();
		expect(existsSync(env.paths.compose)).toBe(true);
	});
});

describe('instance slots', () => {
	it('should give a new instance the lowest slot that no instance of any environment uses', () => {
		saveEnv('api', { slot: 1 });
		saveEnv('web', { slot: 3 });
		loadIn(checkout('a')).registerInstance();
		const b = loadIn(checkout('b'));
		b.registerInstance();

		expect(b.topology.slot).toBe(0);
		expect(servicePort(b.topology, 'postgres')).toBe(5432);
		expect(slotsInUse().get(0)).toEqual(['web (b)']);
		expect(freeSlot()).toBe(2);
	});

	it('should keep the slot of env.yaml for the first instance', () => {
		saveEnv('web', { slot: 4 });
		const env = loadIn(checkout('a'));
		env.registerInstance();
		saveTopology(env.paths.envYaml, { ...env.definition, slot: 5 });

		expect(loadIn(checkout('a')).topology.slot).toBe(5);
	});

	it('should give the slot of an instance whose checkout is gone to a new instance and keep its id', () => {
		saveEnv('web');
		loadIn(checkout('a')).registerInstance();
		const gone = loadIn(checkout('b'));
		gone.registerInstance();
		mkdirSync(gone.paths.dataRoot, { recursive: true });
		rmSync(join(root, 'b'), { recursive: true });

		const env = loadIn(checkout('c'));
		env.registerInstance();

		expect(env.topology.slot).toBe(1);
		expect(readInstances(envPaths('web'))).toEqual({
			a: { checkout: join(root, 'a') },
			b: { checkout: join(root, 'b'), retired: true },
			c: { checkout: join(root, 'c'), slot: 1 },
		});
		expect(slotsInUse().get(1)).toEqual(['web (c)']);
		expect(
			loadIn(join(root, 'c'))
				.instances()
				.map((instance) => instance.instance.id),
		).toEqual(['a', 'c']);
		expect(existsSync(gone.paths.dataRoot)).toBe(true);

		const again = loadIn(checkout('b'));
		again.registerInstance();

		expect(again.instance).toMatchObject({ id: 'b', slot: 2, registered: false });
		expect(again.paths.instanceRoot).toBe(gone.paths.instanceRoot);
		expect(loadIn(join(root, 'b')).instance).toMatchObject({ id: 'b', slot: 2, registered: true });
	});

	it('should give another checkout with the same directory name a new id', () => {
		goneInstance();
		const other = checkout('other/b');

		const env = loadIn(other);
		env.registerInstance();

		expect(env.instance.id).toMatch(/^b-[0-9a-f]{6}$/);
		expect(env.topology.slot).toBe(1);
		expect(readInstances(envPaths('web')).b).toEqual({ checkout: join(root, 'b'), retired: true });
		expect(loadIn(other).instance).toMatchObject({ id: env.instance.id, registered: true });
	});

	it('should keep the slot of an instance whose checkout is gone while a process of it runs', () => {
		const gone = goneInstance();
		const running: ComponentState = {
			component: 'main-1',
			pid: process.pid,
			ownerPid: null,
			ownerTty: null,
			startedAt: new Date().toISOString(),
			envHash: 'hash',
			ports: [],
			processStart: '',
			source: null,
		};
		writeState(gone.paths, running);

		const env = loadIn(checkout('c'));
		env.registerInstance();

		expect(env.topology.slot).toBe(2);
		expect(readInstances(envPaths('web')).b).toEqual({ checkout: join(root, 'b'), slot: 1 });
	});

	it('should keep the slot of an instance whose checkout is gone while a container of it runs', () => {
		const gone = goneInstance();
		writeCompose(gone.instanceKey, gone.topology, gone.paths);
		const log = fakeDocker(true, 'f00d');

		const env = loadIn(checkout('c'));
		env.registerInstance();

		expect(env.topology.slot).toBe(2);
		expect(readInstances(envPaths('web')).b).toBeDefined();
		expect(readFileSync(log, 'utf8')).toContain('label=com.docker.compose.project=rig-web_b');
	});

	it('should remove the containers of an instance whose checkout is gone and keep its volumes', () => {
		const gone = goneInstance();
		writeCompose(gone.instanceKey, gone.topology, gone.paths);
		mkdirSync(gone.paths.stateDir, { recursive: true });
		writeFileSync(gone.paths.tunnelState, JSON.stringify({ url: 'https://old.trycloudflare.com' }));
		const log = fakeDocker(true, '');

		const env = loadIn(checkout('c'));
		env.registerInstance();

		expect(existsSync(gone.paths.tunnelState)).toBe(false);
		expect(env.topology.slot).toBe(1);
		expect(readInstances(envPaths('web')).b).toEqual({ checkout: join(root, 'b'), retired: true });
		const calls = readFileSync(log, 'utf8');
		expect(calls).toContain(`compose -p rig-web_b -f ${gone.paths.compose} down --remove-orphans`);
		expect(calls).not.toContain('--volumes');
	});

	it('should remove the volumes of every later instance of an environment', async () => {
		const gone = goneInstance();
		writeCompose(gone.instanceKey, gone.topology, gone.paths);
		const log = fakeDocker(true, '', 'rig-web_b-pgdata\\nrig-web-pgdata\\nrig-web-2_c-pgdata\\n');

		const volumes = instanceVolumes('web', envPaths('web'));
		await removeInstanceVolumes(volumes);

		expect(volumes?.names).toEqual(['rig-web_b-pgdata']);
		expect(readFileSync(log, 'utf8')).toContain('volume rm rig-web_b-pgdata\n');
	});

	it('should skip the volumes that are already gone when it removes the volumes of later instances', async () => {
		const gone = goneInstance();
		writeCompose(gone.instanceKey, gone.topology, gone.paths);
		fakeDocker(true, '', 'rig-web_b-pgdata\\nrig-web_c-pgdata\\n');
		const volumes = instanceVolumes('web', envPaths('web'));
		const log = fakeDocker(true, '', 'rig-web_c-pgdata\\n');

		await removeInstanceVolumes(volumes);

		const calls = readFileSync(log, 'utf8');
		expect(calls).toContain('volume rm rig-web_c-pgdata\n');
		expect(calls).not.toContain('rig-web_b-pgdata');
	});

	it('should fail to remove the volumes of later instances when the volumes cannot be listed again', async () => {
		const gone = goneInstance();
		writeCompose(gone.instanceKey, gone.topology, gone.paths);
		fakeDocker(true, '', 'rig-web_b-pgdata\\n');
		const volumes = instanceVolumes('web', envPaths('web'));
		fakeDocker(true, '', null);

		await expect(removeInstanceVolumes(volumes)).rejects.toThrow('Could not list the volumes');
	});

	it('should fail to list the volumes of an environment that used services without a running runtime', () => {
		const gone = goneInstance();
		writeCompose(gone.instanceKey, gone.topology, gone.paths);

		fakeDocker(false, '');
		expect(() => instanceVolumes('web', envPaths('web'))).toThrow('Docker is not running.');
		fakeDocker(true, '', null);
		expect(() => instanceVolumes('web', envPaths('web'))).toThrow(
			'Could not list the volumes of web',
		);
	});

	it('should need no container runtime for the volumes of an environment that never used services', () => {
		goneInstance();
		fakeDocker(false, '');

		expect(instanceVolumes('web', envPaths('web'))).toBeUndefined();
	});

	it('should keep the slot of an instance whose checkout is gone when no container runtime runs', () => {
		const gone = goneInstance();
		writeCompose(gone.instanceKey, gone.topology, gone.paths);
		fakeDocker(false, '');

		const env = loadIn(checkout('c'));
		env.registerInstance();

		expect(env.topology.slot).toBe(2);
		expect(readInstances(envPaths('web')).b).toBeDefined();
	});

	it('should fail to start a new instance when no slot is free', () => {
		for (let slot = 0; slot <= MAX_SLOT; slot++) saveEnv(`e${slot}`, { slot });
		saveEnv('web', { slot: 0 });
		loadIn(checkout('a')).registerInstance();
		const env = loadIn(checkout('b'));

		expect(() => env.registerInstance()).toThrow('No port slot is free for a new instance of web');
		expect(() => env.requireSlot()).toThrow('No port slot is free for a new instance of web');
		expect(() => env.editorUrl()).toThrow('No port slot is free for a new instance of web');
		expect(readInstances(envPaths('web')).b).toBeUndefined();
	});
});

describe('existing environments', () => {
	it('should give the data of an existing auto environment to the first checkout that runs it', () => {
		saveEnv('web', { db: 'postgres', slot: 2 });
		const paths = envPaths('web');
		mkdirSync(join(paths.dataRoot, 'main-1'), { recursive: true });

		const env = loadIn(checkout('a'));
		env.registerInstance();

		expect(env.paths.dataRoot).toBe(paths.dataRoot);
		expect(env.instanceKey).toBe('web');
		expect(env.topology.slot).toBe(2);
		expect(existsSync(join(env.paths.dataRoot, 'main-1'))).toBe(true);
		expect(readInstances(paths)).toEqual({ a: { checkout: join(root, 'a') } });
	});

	it('should keep the later instances when the source changes to repo:<path>', () => {
		saveEnv('web');
		const a = checkout('a');
		loadIn(a).registerInstance();
		loadIn(checkout('b')).registerInstance();
		saveEnv('web', { source: `repo:${a}` });

		expect(
			loadIn(a)
				.instances()
				.map((env) => env.instance.id),
		).toEqual(['a', 'b']);
		expect(slotsInUse().get(1)).toEqual(['web (b)']);
	});

	it('should keep one instance in the environment directory for repo:<path>', () => {
		const a = checkout('a');
		saveEnv('web', { source: `repo:${a}` });

		for (const dir of [a, checkout('b')]) {
			const env = loadIn(dir);
			env.registerInstance();
			expect(env.instance).toMatchObject({ id: 'a', checkout: a, primary: true });
			expect(env.paths.instanceRoot).toBe(envPaths('web').root);
			expect(env.instanceKey).toBe('web');
			expect(env.instances()).toHaveLength(1);
		}
		expect(existsSync(envPaths('web').instancesFile)).toBe(false);
	});
});
