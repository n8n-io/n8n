import type { LogEntry } from 'n8n-containers';

import { test, expect } from '../../../fixtures/containers';
import type { EnvironmentProcess } from '../../../fixtures/sut';

test.use({ capability: 'observability' });

function electedMain(processes: EnvironmentProcess[], entry: LogEntry | null) {
	const name = entry?.container_name ?? entry?.container;
	const main = processes.find((p) => p.role === 'main' && p.name === name);
	if (!main) throw new Error(`No election log for a known main. Reported leader: ${name}`);
	return main;
}

test(
	'Leader election @mode:multi-main @chaostest',
	{ annotation: [{ type: 'owner', description: 'Core Execution' }] },
	async ({ environment }) => {
		const { logs } = environment.services.observability;
		const first = await logs.waitForLog('Leader is now this | sort by (_time desc) | limit 1', {
			start: '-5m',
		});
		const leader = electedMain(environment.processes, first);
		expect(leader.stop, 'The provider must support stopping a main').toBeDefined();

		// A previous election must not count as recovery from this stop.
		const start = new Date().toISOString();
		await leader.stop!();
		const next = await logs.waitForLog(`Leader is now this AND NOT container_name:${leader.name}`, {
			start,
		});
		expect(electedMain(environment.processes, next).name).not.toBe(leader.name);
	},
);
