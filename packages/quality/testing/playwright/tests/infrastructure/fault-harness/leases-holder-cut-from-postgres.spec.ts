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
	lostBeforeTakeover,
	network,
	oneHolderPerKey,
	Scenario,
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
	'leases: a holder cut off from Postgres lets go of its leases before another main takes them',
	{ annotation: [{ type: 'owner', description: 'Core Application' }] },
	async () => {
		const harness = await HarnessStack.start({
			name: 'lease-holder-cut',
			mains: 2,
			workers: 1,
			runners: 'internal',
			scale: 1,
			hooks: LEASE_HOOKS,
			env: testLeases(KEYS),
		});
		const s = new Scenario('leases-holder-cut-from-postgres', harness, test.info().outputPath());

		await s.run(test.info(), async () => {
			const holder = holderContainer(harness, await waitForHolders(harness, KEYS, 60_000), 'a');
			s.mark('holder', holder.name);

			const cutAt = Date.now();
			await network.cut(holder.container, harness.container(/-postgres$/));
			s.mark('holder-cut');
			try {
				await waitForHolders(
					harness,
					KEYS,
					TAKEOVER_LIMIT_MS + 10_000,
					(term) => term.instance !== holder.name,
				);
				s.mark('taken-over');
			} finally {
				await network.restore(holder.container);
				s.mark('holder-restored');
			}

			const events = await leaseEvents(harness);
			const takeover = takeoverMs(events, holder.name, cutAt);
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
					['holder lets go before the takeover', lostBeforeTakeover(events, holder.name), is([])],
					['one holder per key', oneHolderPerKey(events), is([])],
					['tokens only grow', tokensOnlyGrow(events), is([])],
					['stored tokens match', storedTokensMatch(events, stored), is([])],
				],
			});
			expect(failed).toEqual([]);
		});
	},
);
