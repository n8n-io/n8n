import { expect, test } from '@playwright/test';

import {
	atMost,
	FAST_LEASES,
	freeze,
	HarnessStack,
	holderContainer,
	is,
	LEASE_HOOKS,
	leaseEvents,
	leaseOverlaps,
	leaseTerms,
	oneHolderPerKey,
	Scenario,
	stopAllStacks,
	storedTokens,
	storedTokensMatch,
	takeoverMs,
	testLeases,
	tokensOnlyGrow,
	until,
	waitForHolders,
} from '@n8n/fault-harness';

const KEYS = ['a', 'b', 'c', 'd'];
const { leaseS, claimPollMs, claimPollJitter } = FAST_LEASES;
const TAKEOVER_LIMIT_MS = leaseS * 1000 + claimPollMs * (1 + claimPollJitter) + 2000;
const LOST_AFTER_THAW_LIMIT_MS = 1000;

test.afterEach(async () => await stopAllStacks());

test(
	'leases: a frozen holder does not act after another main takes its leases, and lets go when it thaws',
	{ annotation: [{ type: 'owner', description: 'Core Application' }] },
	async () => {
		const harness = await HarnessStack.start({
			name: 'lease-holder-frozen',
			mains: 2,
			workers: 1,
			runners: 'internal',
			scale: 1,
			hooks: LEASE_HOOKS,
			env: testLeases(KEYS),
		});
		const s = new Scenario('leases-holder-frozen', harness, test.info().outputPath());

		await s.run(test.info(), async () => {
			const before = await waitForHolders(harness, KEYS, 60_000);
			const holder = holderContainer(harness, before, 'a');
			const held = KEYS.filter((key) => before.get(key)?.instance === holder.name);
			s.mark('holder', holder.name);

			const frozenAt = Date.now();
			await freeze(holder.container, true);
			s.mark('holder-frozen');
			await waitForHolders(
				harness,
				KEYS,
				TAKEOVER_LIMIT_MS + 10_000,
				(term) => term.instance !== holder.name,
			);
			s.mark('taken-over');

			const thawedAt = Date.now();
			await freeze(holder.container, false);
			s.mark('holder-thawed');
			const lostAt = await until(
				'frozen holder lets go',
				async () => {
					const terms = leaseTerms(await leaseEvents(harness));
					return held.every((key) =>
						terms.some(
							(t) => t.instance === holder.name && t.key === key && t.lostAt !== undefined,
						),
					);
				},
				10_000,
			).catch(() => undefined);
			s.mark('holder-let-go');

			const events = await leaseEvents(harness);
			const terms = leaseTerms(events);
			const reasons = terms.filter((t) => t.instance === holder.name).map((t) => t.reason);
			const lostAfterThaw = Math.max(
				...terms
					.filter((t) => t.instance === holder.name)
					.map((t) => (t.lostAt ?? Infinity) - thawedAt),
			);
			const takeover = takeoverMs(events, holder.name, frozenAt);
			const stored = await storedTokens(harness);
			await s.collectLogs();
			s.set({
				holder: holder.name,
				held,
				takeoverMs: takeover,
				lostAfterThawMs: lostAfterThaw,
				lostSeenAt: lostAt,
				overlaps: leaseOverlaps(events),
				terms,
				stored,
			});

			const failed = s.verify({
				always: [
					['takeover within the lease and one claim poll', takeover, atMost(TAKEOVER_LIMIT_MS)],
					['frozen holder does not act after the takeover', oneHolderPerKey(events), is([])],
					['frozen holder lets go of every lease as lost', reasons, is(held.map(() => 'lost'))],
					[
						'frozen holder lets go soon after it thaws',
						lostAfterThaw,
						atMost(LOST_AFTER_THAW_LIMIT_MS),
					],
					['tokens only grow', tokensOnlyGrow(events), is([])],
					['stored tokens match', storedTokensMatch(events, stored), is([])],
				],
			});
			expect(failed).toEqual([]);
		});
	},
);
