import { mkdirSync, rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';

import {
	MAX_SLOT,
	MAX_WEBHOOKS,
	parseTopology,
	requiredServices,
	saveTopology,
	servicePort,
	servicePorts,
	SHARED_POSTGRES_PORT,
	SHARED_REDIS_PORT,
} from '../src/config/env-yaml';
import { envsDir, EnvPaths } from '../src/config/paths';
import { PRESETS } from '../src/config/presets';
import { resolveProcessEnv } from '../src/env/resolve';
import { envPaths } from '../src/environment';
import { buildCompose } from '../src/services/compose';
import {
	engineControlPlanePort,
	engineHttpPort,
	portsOf,
	processComponents,
} from '../src/topology/components';
import { freeSlot, parseSlot } from '../src/topology/slots';

afterEach(() => {
	rmSync(envsDir(), { recursive: true, force: true });
});

function saveEnv(name: string, slot: number) {
	const paths = envPaths(name);
	mkdirSync(paths.root, { recursive: true });
	saveTopology(paths.envYaml, parseTopology({ name, slot }));
}

describe('port slots', () => {
	it('should move n8n ports by 1000, engine ports by 10, and service ports by 1', () => {
		const topology = parseTopology({ name: 's', ...PRESETS['enginev2-remote'].topology, slot: 2 });
		const processes = processComponents(topology);
		const main = processes.find((p) => p.name === 'main-1')!;
		const engine = processes.find((p) => p.name === 'engine')!;
		expect(main.ports).toMatchObject({ http: 7678, broker: 7679, inspect: 7683 });
		expect(engine.ports.http).toBe(3020);
		expect(engineControlPlanePort(topology)).toBe(7684);
		expect(engineHttpPort(topology)).toBe(3020);
		expect(portsOf(main, topology)).toEqual([7678, 7679, 7684]);
		expect(servicePort(topology, 'postgres')).toBe(5434);
		expect(servicePort(topology, 'redis')).toBe(6381);

		const env = resolveProcessEnv({ topology, paths: new EnvPaths('/tmp/s') }, main).env;
		expect(env).toMatchObject({
			N8N_PORT: '7678',
			DB_POSTGRESDB_PORT: '5434',
			N8N_ENGINE_BASE_URL: 'http://127.0.0.1:3020',
		});
		const { services } = buildCompose('s', topology) as {
			services: Record<string, { ports: string[] }>;
		};
		expect(services.postgres.ports).toEqual(['127.0.0.1:5434:5432']);
	});

	it('should give every slot its own ports, below the ephemeral range and away from common ports and the shared services', () => {
		const avoid = [3306, 5000, 5173, 7000, 8080, 9229];
		const owner = new Map<number, number | string>([
			[SHARED_POSTGRES_PORT, 'shared'],
			[SHARED_REDIS_PORT, 'shared'],
		]);
		for (let slot = 0; slot <= MAX_SLOT; slot++) {
			const topology = parseTopology({
				name: 's',
				db: 'postgres',
				queue: true,
				mains: 10,
				workers: 10,
				webhooks: MAX_WEBHOOKS,
				engine: 'remote',
				mail: 'mailpit',
				tunnel: 'cloudflare',
				slot,
			});
			const ports = [
				...processComponents(topology).flatMap(({ ports: { base, ...block } }) =>
					Object.values(block),
				),
				...requiredServices(topology).flatMap((service) => servicePorts(topology, service)),
			];
			expect(requiredServices(topology)).toEqual(['postgres', 'redis', 'tunnel', 'mailpit']);
			for (const port of ports) {
				expect(port).toBeGreaterThanOrEqual(1024);
				expect(port).toBeLessThanOrEqual(32767);
				expect(avoid).not.toContain(port);
				expect(owner.get(port), `port ${port} of slot ${slot}`).toBeUndefined();
				owner.set(port, slot);
			}
		}
	});

	it('should put the webhook ports of the second row below the next slot', () => {
		const topology = parseTopology({
			name: 's',
			db: 'postgres',
			queue: true,
			webhooks: MAX_WEBHOOKS,
			slot: 25,
		});
		const webhooks = processComponents(topology).filter((p) => p.role === 'webhook');
		expect(webhooks.map((p) => p.ports.http)).toEqual([6660, 6670]);
		expect(Math.max(...webhooks.map((p) => p.ports.controlPlane))).toBeLessThan(
			processComponents(parseTopology({ name: 's', slot: 1 }))[0].ports.base,
		);
	});

	it('should keep the default ports in slot 0', () => {
		const [main] = processComponents(parseTopology({ name: 's' }));
		expect(main.ports.http).toBe(5678);
	});

	it('should pick the lowest slot that no other environment uses', () => {
		saveEnv('a', 0);
		saveEnv('b', 1);
		expect(freeSlot()).toBe(2);
		expect(freeSlot('a')).toBe(0);
		expect(parseSlot('auto', 'new')).toBe(2);
		expect(parseSlot('4', 'new')).toBe(4);
		expect(parseSlot('49', 'new')).toBe(49);
		expect(() => parseSlot('50', 'new')).toThrow('Invalid slot');
		expect(() => parseSlot('', 'new')).toThrow('Invalid slot');
	});
});
