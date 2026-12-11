import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createCommand } from '../src/commands/lifecycle';
import { wizard } from '../src/commands/wizard';
import {
	describeTopology,
	loadTopology,
	parseTopology,
	requiredServices,
	servicePorts,
} from '../src/config/env-yaml';
import { EnvPaths } from '../src/config/paths';
import { PRESETS } from '../src/config/presets';
import { resolveProcessEnv } from '../src/env/resolve';
import { buildCompose, serviceAddress } from '../src/services/compose';
import {
	launcherComponents,
	processComponents,
	runnerComponents,
} from '../src/topology/components';
import { envPaths, RigEnv } from '../src/environment';

vi.mock('../src/ui/prompt', async (importOriginal) => ({
	...(await importOriginal<typeof import('../src/ui/prompt')>()),
	isInteractive: () => true,
}));
vi.mock('../src/commands/wizard', () => ({ wizard: vi.fn() }));
vi.mock('../src/services/runtime', async (importOriginal) => ({
	...(await importOriginal<typeof import('../src/services/runtime')>()),
	ensureContainerRuntime: vi.fn(),
}));

let root: string;
let paths: EnvPaths;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'rig-code-sandbox-'));
	paths = new EnvPaths(root);
	mkdirSync(paths.stateDir, { recursive: true });
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

type Compose = {
	services: Record<string, Record<string, unknown>>;
	volumes: Record<string, unknown>;
};

describe('code sandbox topology', () => {
	it('should accept the short form with the default version and port', () => {
		const topology = parseTopology({ name: 'c', codeSandbox: 'local' });
		expect(topology.codeSandbox).toMatchObject({
			provider: 'local',
			version: '1.19.0',
			port: 8090,
		});
		expect(requiredServices(topology)).toEqual(['sandbox-api', 'sandbox-runner']);
		expect(describeTopology(topology)).toContain('code sandbox: local 1.19.0');
		expect(describeTopology(topology)).not.toContain('runners:');
	});

	it('should be off by default', () => {
		const topology = parseTopology({ name: 'c' });
		expect(topology.codeSandbox.provider).toBe('off');
		expect(requiredServices(topology)).toEqual([]);
	});

	it('should move the API port with the slot and publish no runner port', () => {
		const topology = parseTopology({ name: 'c', codeSandbox: 'local', slot: 2 });
		expect(servicePorts(topology, 'sandbox-api')).toEqual([8092]);
		expect(servicePorts(topology, 'sandbox-runner')).toEqual([]);
		expect(serviceAddress(topology, paths, 'sandbox-api')).toBe('http://127.0.0.1:8092');
	});

	it('should start no launcher and no task runner', () => {
		const offloads = () => false;
		const viaLauncher = parseTopology({ name: 'c', codeSandbox: 'local' });
		expect(launcherComponents(viaLauncher, processComponents(viaLauncher), offloads)).toEqual([]);

		const viaDirect = parseTopology({
			name: 'c',
			codeSandbox: 'local',
			runners: { via: 'direct' },
		});
		expect(runnerComponents(viaDirect, processComponents(viaDirect), offloads)).toEqual([]);
	});
});

describe('code sandbox compose services', () => {
	it('should run the API on localhost and a runner that creates code sandboxes only', () => {
		const topology = parseTopology({
			name: 'c',
			codeSandbox: { provider: 'local', version: '1.20.0' },
		});
		const compose = buildCompose('c', topology) as Compose;

		expect(compose.services['sandbox-certs']).toMatchObject({
			image: 'n8nio/n8n-sandbox-service-api:1.20.0',
			volumes: ['sandbox-tls:/tls'],
		});
		expect(compose.services['sandbox-api']).toMatchObject({
			image: 'n8nio/n8n-sandbox-service-api:1.20.0',
			container_name: 'rig-c-sandbox-api',
			ports: ['127.0.0.1:8090:8080'],
			depends_on: { 'sandbox-certs': { condition: 'service_completed_successfully' } },
			environment: {
				SANDBOX_API_CODE_SANDBOXES_ENABLED: 'true',
				SANDBOX_API_VOLUME_STORE: 'local',
				SANDBOX_API_VOLUME_LOCAL_URL: 'https://sandbox-api:8443',
			},
		});
		expect(compose.services['sandbox-runner']).toMatchObject({
			image: 'n8nio/n8n-sandbox-service-runner-dind:1.20.0',
			container_name: 'rig-c-sandbox-runner',
			privileged: true,
			stop_grace_period: '90s',
			healthcheck: {
				test: [
					'CMD',
					'wget',
					'-q',
					'-O',
					'/dev/null',
					'--no-check-certificate',
					'https://localhost:8080/readyz',
				],
			},
			environment: {
				SANDBOX_RUNNER_SANDBOX_KINDS: 'code',
				SANDBOX_RUNNER_DOCKER_CODE_IMAGE: 'n8nio/n8n-sandbox-service-code-base:1.20.0',
				SANDBOX_RUNNER_API_GRPC_ADDR: 'sandbox-api:9090',
			},
		});
		expect(compose.services['sandbox-runner'].ports).toBeUndefined();
		expect(compose.volumes).toMatchObject({
			'sandbox-tls': { name: 'rig-c-sandbox-tls' },
			'sandbox-api-data': { name: 'rig-c-sandbox-api-data' },
			'sandbox-docker': { name: 'rig-c-sandbox-docker' },
		});
	});

	it('should give the API a volume publisher key that differs from its API key', () => {
		const topology = parseTopology({ name: 'c', codeSandbox: 'local' });
		const { environment } = (buildCompose('c', topology) as Compose).services['sandbox-api'] as {
			environment: Record<string, string>;
		};
		expect(environment.SANDBOX_API_VOLUME_PUBLISHER_KEYS).not.toBe(environment.SANDBOX_API_KEYS);
	});
});

describe('code sandbox env', () => {
	it('should point the Code nodes of mains and workers at the local sandbox service', () => {
		const topology = parseTopology({
			name: 'q',
			...PRESETS.queue.topology,
			codeSandbox: 'local',
			slot: 1,
		});
		const ctx = { topology, paths };
		const compose = buildCompose('q', topology) as Compose;
		const { environment } = compose.services['sandbox-api'] as {
			environment: Record<string, string>;
		};
		const expected = {
			N8N_CODE_TASKS_BACKEND: 'sandbox',
			N8N_CODE_SANDBOX_URL: 'http://127.0.0.1:8091',
			N8N_CODE_SANDBOX_API_KEY: environment.SANDBOX_API_KEYS,
			N8N_CODE_SANDBOX_VOLUME_PUBLISHER_API_KEY: environment.SANDBOX_API_VOLUME_PUBLISHER_KEYS,
		};
		const [main, worker] = processComponents(topology);
		expect(resolveProcessEnv(ctx, main).env).toMatchObject(expected);
		expect(resolveProcessEnv(ctx, worker).env).toMatchObject(expected);
	});

	it('should keep the task runners without a code sandbox', () => {
		const topology = parseTopology({ name: 'o' });
		const [main] = processComponents(topology);
		expect(resolveProcessEnv({ topology, paths }, main).env.N8N_CODE_TASKS_BACKEND).toBeUndefined();
	});
});

describe('rig create --code-sandbox', () => {
	it('should create the environment from the flag in a terminal, without the wizard', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		await createCommand.run?.({
			args: { _: [], name: 'cs', 'code-sandbox': true },
			rawArgs: ['cs', '--code-sandbox'],
			cmd: createCommand,
		} as never);

		expect(wizard).not.toHaveBeenCalled();
		expect(loadTopology(envPaths('cs').envYaml).codeSandbox.provider).toBe('local');
		expect(existsSync(envPaths('cs').layerFile('launcher'))).toBe(false);
		expect(new RigEnv('cs', envPaths('cs')).layerTargets()).not.toContain('launcher');
	});
});
