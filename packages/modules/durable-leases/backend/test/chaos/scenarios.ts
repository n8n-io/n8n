import { LeasesConfig } from '@n8n/config';

import type { Profile, Scenario, Setup } from './types';

/**
 * `CHAOS_PROFILE=gate` runs the scenarios with the engine settings that ship.
 * Without it, they run with shortened timings.
 */
const GATE = process.env.CHAOS_PROFILE === 'gate';

/** The engine settings that ship; `new` skips the environment. */
const shipped = new LeasesConfig();

export const profile: Profile = GATE
	? {
			leaseSeconds: shipped.leaseSeconds,
			renewSeconds: shipped.renewSeconds,
			marginSeconds: shipped.marginSeconds,
			claimPollMs: shipped.claimPollMs,
			handoverSeconds: shipped.handoverSeconds,
			syncLockSeconds: shipped.syncLockSeconds,
			fullPassSeconds: shipped.fullPassSeconds,
			backoffBaseSeconds: shipped.backoffBaseSeconds,
			backoffMaxSeconds: shipped.backoffMaxSeconds,
			mains: 8,
			keys: 300,
			freezeSeconds: 31,
			settleSeconds: 120,
			parallel: false,
		}
	: {
			leaseSeconds: 8,
			renewSeconds: 2,
			marginSeconds: 2,
			claimPollMs: 500,
			handoverSeconds: 11,
			syncLockSeconds: 6,
			fullPassSeconds: 10,
			backoffBaseSeconds: 1,
			backoffMaxSeconds: 2,
			mains: 4,
			keys: 50,
			freezeSeconds: 13,
			settleSeconds: 45,
			parallel: true,
		};

const BASE = {
	mains: profile.mains,
	keys: profile.keys,
	fenced: true,
} as const satisfies Partial<Setup>;

export const controls: Setup[] = [
	{
		...BASE,
		name: 'control: a holder without the fence writes after a freeze',
		fenced: false,
		steps: [{ at: 0, do: 'freeze', seconds: profile.freezeSeconds }],
	},
];

export const scenarios: Scenario[] = [
	{
		...BASE,
		name: 'freeze of the busiest main',
		steps: [{ at: 0, do: 'freeze', seconds: profile.freezeSeconds }],
		effect: 'takeover-before-thaw',
	},
];
