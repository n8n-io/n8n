import { test as base } from '@playwright/test';

import {
	atMost,
	currentLeader,
	fastLeaderElection,
	finishedAt,
	is,
	LEADER_HOOKS,
	leadershipEvents,
	msUntilLog,
	oneLeaderAtATime,
	scenarioFixture,
	type ScenarioFixtures,
	signal,
} from '@n8n/fault-harness';

const TTL_S = 4;
const INTERVAL_S = 1;
const HANDOVER_LIMIT_MS = (TTL_S + 2 * INTERVAL_S) * 1000 + 2000;

const test = base.extend<ScenarioFixtures>({ scenario: scenarioFixture });

test(
	'multi-main: a follower takes over within the lease when the leader is killed',
	{ annotation: [{ type: 'owner', description: 'Core Execution' }] },
	async ({ scenario }) => {
		const { s, harness } = await scenario('multi-main-leader-killed', {
			mains: 2,
			workers: 1,
			runners: 'internal',
			scale: 1,
			hooks: LEADER_HOOKS,
			env: fastLeaderElection(TTL_S, INTERVAL_S),
		});

		const { leader, followers } = await currentLeader(harness);
		s.mark('leader', leader.name);

		let killedAt = 0;
		const handover = msUntilLog(
			followers.map((f) => f.container),
			' hit leader-takeover ',
			HANDOVER_LIMIT_MS + 10_000,
			() => killedAt,
		);
		killedAt = await signal(leader.container, 'SIGKILL');
		s.mark('leader-killed');
		const handoverMs = await handover;
		s.mark('follower-took-over', handoverMs);

		const events = [
			...(await leadershipEvents(harness)),
			{
				instance: leader.name,
				at: await finishedAt(leader.container),
				role: 'follower' as const,
			},
		];
		s.set({ leader: leader.name, handoverMs, events, leaderKey: await harness.redis.leader() });

		s.verify({
			always: [
				['handover within the lease and two checks', handoverMs, atMost(HANDOVER_LIMIT_MS)],
				['one leader at a time', oneLeaderAtATime(events), is([])],
			],
		});
	},
);
