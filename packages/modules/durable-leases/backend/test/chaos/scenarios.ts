import { LeasesConfig } from '@n8n/config';

import type { Profile, Scenario, Setup, Step } from './types';

/**
 * `CHAOS_PROFILE=gate` runs the scenarios with the engine settings that ship, in about 8 minutes.
 * Without it, they run with shortened timings, in about 1 minute.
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
			pauseSeconds: 22,
			lockSeconds: 18,
			longTransactionSeconds: 20,
			churnEverySeconds: 3,
			settleSeconds: 120,
			parallel: false,
		}
	: {
			leaseSeconds: 8,
			renewSeconds: 2,
			marginSeconds: 2,
			claimPollMs: 500,
			handoverSeconds: 6,
			syncLockSeconds: 6,
			fullPassSeconds: 10,
			backoffBaseSeconds: 1,
			backoffMaxSeconds: 2,
			mains: 4,
			keys: 50,
			freezeSeconds: 13,
			pauseSeconds: 9,
			lockSeconds: 7,
			longTransactionSeconds: 8,
			churnEverySeconds: 2,
			settleSeconds: 45,
			parallel: true,
		};

const POSTGRES = {
	database: 'postgres',
	mains: profile.mains,
	keys: profile.keys,
	fenced: true,
} as const satisfies Partial<Setup>;

const SQLITE = {
	database: 'sqlite',
	mains: 1,
	keys: profile.keys,
	fenced: true,
} as const satisfies Partial<Setup>;

const CHURN_ROUNDS = 5;

export const controls: Setup[] = [
	{
		...POSTGRES,
		name: 'control: a holder without the fence writes after a freeze',
		fenced: false,
		steps: [{ at: 0, do: 'freeze', seconds: profile.freezeSeconds }],
	},
	{
		...SQLITE,
		name: 'control: a holder without the fence writes after a long transaction on SQLite',
		fenced: false,
		steps: [
			{ at: 0, do: 'longTransaction', seconds: profile.longTransactionSeconds },
			{
				at: profile.longTransactionSeconds,
				do: 'wait',
				seconds: profile.leaseSeconds + profile.handoverSeconds,
			},
		],
	},
];

export const scenarios: Scenario[] = [
	{
		...POSTGRES,
		name: 'kill -9 of the busiest main',
		steps: [{ at: 0, do: 'kill', target: 'busiest' }],
		effect: 'takeover',
	},
	{
		...POSTGRES,
		name: 'kill -9 of every main, then restart',
		steps: [
			{ at: 0, do: 'kill', target: 'all' },
			{ at: 1, do: 'restart' },
		],
		effect: 'takeover-of-every-key',
	},
	{
		...POSTGRES,
		name: 'freeze of the busiest main',
		steps: [{ at: 0, do: 'freeze', seconds: profile.freezeSeconds }],
		effect: 'takeover-before-thaw',
	},
	{
		...POSTGRES,
		name: 'lock on the lease table',
		keys: 6,
		postgresPoolSize: 10,
		steps: [{ at: 0, do: 'lockTable', table: 'lease', seconds: profile.lockSeconds }],
		effect: 'writes-blocked-sessions-kept',
	},
	{
		...POSTGRES,
		name: 'lock on the lease_session table',
		steps: [{ at: 0, do: 'lockTable', table: 'lease_session', seconds: profile.lockSeconds }],
		effect: 'leases-reclaimed',
	},
	{
		...POSTGRES,
		name: 'churn with concurrent syncs',
		steps: Array.from(
			{ length: CHURN_ROUNDS },
			(_, round): Step => ({
				at: round * profile.churnEverySeconds,
				do: 'churn',
				seed: 802 + round,
			}),
		),
		effect: 'recreated-keys-claimed',
	},
	{
		...POSTGRES,
		name: 'database pause',
		steps: [{ at: 0, do: 'pauseDatabase', seconds: profile.pauseSeconds }],
		effect: 'leases-reclaimed',
	},
	{
		...SQLITE,
		name: 'crash and restart on SQLite',
		steps: [
			{ at: 0, do: 'kill', target: 'all' },
			{ at: 1, do: 'restart' },
		],
		effect: 'takeover-of-every-key',
	},
	{
		...SQLITE,
		name: 'long transaction on SQLite',
		steps: [{ at: 0, do: 'longTransaction', seconds: profile.longTransactionSeconds }],
		effect: 'leases-reclaimed',
	},
	...(GATE
		? [
				{
					...POSTGRES,
					database: 'postgres-16',
					name: 'freeze of the busiest main on Postgres 16',
					steps: [{ at: 0, do: 'freeze', seconds: profile.freezeSeconds }],
					effect: 'takeover-before-thaw',
				} satisfies Scenario,
			]
		: []),
];
