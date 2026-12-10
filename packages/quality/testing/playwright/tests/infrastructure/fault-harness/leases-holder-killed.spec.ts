import { expect, test } from '@playwright/test';

import {
	atMost,
	FAST_LEASES,
	HarnessStack,
	holderContainer,
	is,
	LEASE_HOOKS,
	leaseEvents,
	leaseOverlaps,
	leaseTerms,
	oneHolderPerKey,
	Scenario,
	signal,
	stopAllStacks,
	storedTokens,
	storedTokensMatch,
	takeoverMs,
	testLeases,
	tokensOnlyGrow,
	waitForHolders,
} from '@n8n/fault-harness';

const KEYS = ['a', 'b', 'c', 'd'];
const { leaseS, claimPollMs, claimPollJitter } = FAST_LEASES;
const TAKEOVER_LIMIT_MS = leaseS * 1000 + claimPollMs * (1 + claimPollJitter) + 2000;

test.afterEach(async () => await stopAllStacks());

test(
	'leases: other mains take the leases of a killed holder within the lease, one holder at a time',
	{ annotation: [{ type: 'owner', description: 'Core Application' }] },
	async () => {
		const harness = await HarnessStack.start({
			name: 'lease-holder-killed',
			mains: 3,
			workers: 1,
			runners: 'internal',
			scale: 1,
			hooks: LEASE_HOOKS,
			env: testLeases(KEYS),
		});
		const s = new Scenario('leases-holder-killed', harness, test.info().outputPath());

		await s.run(test.info(), async () => {
			const holder = holderContainer(harness, await waitForHolders(harness, KEYS, 60_000), 'a');
			s.mark('holder', holder.name);

			const killedAt = await signal(holder.container, 'SIGKILL');
			s.mark('holder-killed');
			await waitForHolders(
				harness,
				KEYS,
				TAKEOVER_LIMIT_MS + 10_000,
				(term) => term.instance !== holder.name,
			);
			s.mark('taken-over');

			const events = await leaseEvents(harness);
			const takeover = takeoverMs(events, holder.name, killedAt);
			const stored = await storedTokens(harness);
			await s.collectLogs();
			s.set({
				holder: holder.name,
				takeoverMs: takeover,
				overlaps: leaseOverlaps(events),
				terms: leaseTerms(events),
				stored,
			});

			const failed = s.verify({
				always: [
					['takeover within the lease and one claim poll', takeover, atMost(TAKEOVER_LIMIT_MS)],
					['one holder per key', oneHolderPerKey(events), is([])],
					['tokens only grow', tokensOnlyGrow(events), is([])],
					['stored tokens match', storedTokensMatch(events, stored), is([])],
				],
			});
			expect(failed).toEqual([]);
		});
	},
);
