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
	oneHolderPerKey,
	Scenario,
	signal,
	stopAllStacks,
	storedTokens,
	storedTokensMatch,
	takeoverMs,
	testLeases,
	tokensOnlyGrow,
	waitForExit,
	waitForHolders,
} from '@n8n/fault-harness';

const KEYS = ['a', 'b', 'c', 'd'];
const { claimPollMs, claimPollJitter } = FAST_LEASES;
const TAKEOVER_LIMIT_MS = claimPollMs * (1 + claimPollJitter) + 4000;

test.afterEach(async () => await stopAllStacks());

test(
	'leases: a holder that stops releases its leases, and another main takes them within one claim poll',
	{ annotation: [{ type: 'owner', description: 'Core Application' }] },
	async () => {
		const harness = await HarnessStack.start({
			name: 'lease-holder-stopped',
			mains: 2,
			workers: 1,
			runners: 'internal',
			scale: 1,
			hooks: LEASE_HOOKS,
			env: testLeases(KEYS),
		});
		const s = new Scenario('leases-holder-stopped', harness, test.info().outputPath());

		await s.run(test.info(), async () => {
			const before = await waitForHolders(harness, KEYS, 60_000);
			const holder = holderContainer(harness, before, 'a');
			const held = KEYS.filter((key) => before.get(key)?.instance === holder.name);
			s.mark('holder', holder.name);

			const stoppedAt = await signal(holder.container, 'SIGTERM');
			s.mark('holder-stopped');
			await waitForHolders(
				harness,
				KEYS,
				TAKEOVER_LIMIT_MS + 10_000,
				(term) => term.instance !== holder.name,
			);
			s.mark('taken-over');
			const exit = await waitForExit(holder.container, 60_000);

			const events = await leaseEvents(harness);
			const terms = leaseTerms(events);
			const reasons = terms.filter((t) => t.instance === holder.name).map((t) => t.reason);
			const takeover = takeoverMs(events, holder.name, stoppedAt);
			const stored = await storedTokens(harness);
			await s.collectLogs();
			s.set({
				holder: holder.name,
				held,
				takeoverMs: takeover,
				exitCode: exit?.exitCode,
				overlaps: leaseOverlaps(events),
				terms,
				stored,
			});

			const failed = s.verify({
				always: [
					['takeover within one claim poll', takeover, atMost(TAKEOVER_LIMIT_MS)],
					['holder releases every lease on shutdown', reasons, is(held.map(() => 'shutdown'))],
					['holder lets go before the takeover', lostBeforeTakeover(events, holder.name), is([])],
					['one holder per key', oneHolderPerKey(events), is([])],
					['tokens only grow', tokensOnlyGrow(events), is([])],
					['stored tokens match', storedTokensMatch(events, stored), is([])],
					['holder exit code', exit?.exitCode, is(0)],
				],
			});
			expect(failed).toEqual([]);
		});
	},
);
