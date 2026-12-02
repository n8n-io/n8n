export const KIND = 'chaos';

export type WorkerCommand =
	| { do: 'sync'; keys: string[] }
	| { do: 'longTransaction'; seconds: number };

/** `busiest` is the live main that holds the most keys when the step starts. */
export type Target = 'busiest' | 'all';

export type Step = { at: number } & (
	| { do: 'kill'; target: Target }
	| { do: 'restart' }
	| { do: 'freeze'; seconds: number }
	| { do: 'pauseDatabase'; seconds: number }
	| { do: 'lockTable'; table: 'lease' | 'lease_session'; seconds: number }
	| { do: 'churn'; seed: number }
	| { do: 'longTransaction'; seconds: number }
	| { do: 'wait'; seconds: number }
);

export type Effect =
	| 'takeover'
	| 'takeover-of-every-key'
	| 'takeover-before-thaw'
	| 'writes-blocked-sessions-kept'
	| 'leases-reclaimed'
	| 'recreated-keys-claimed';

export interface Setup {
	/** The test name. */
	name: string;
	/** The database that every main of the run shares. */
	database: 'postgres' | 'postgres-16' | 'sqlite';
	/** The number of worker processes, each one n8n main with its own `hostId` and `bootId`. */
	mains: number;
	/** The number of leases of the kind `chaos`, one row in `chaos_key` each, that the mains share. */
	keys: number;
	/** The Postgres connections of each main; unset uses the n8n default. */
	postgresPoolSize?: number;
	/** Whether the holder calls `isHeld` before each write and stops on abort. */
	fenced: boolean;
	/** The faults, in the order and at the time they start. */
	steps: Step[];
}

export interface Scenario extends Setup {
	/** What the fault must change, so that a fault with no effect fails the test. */
	effect: Effect;
}

export interface Profile {
	leaseSeconds: number;
	renewSeconds: number;
	marginSeconds: number;
	claimPollMs: number;
	handoverSeconds: number;
	syncLockSeconds: number;
	fullPassSeconds: number;
	backoffBaseSeconds: number;
	backoffMaxSeconds: number;
	/** The mains of each Postgres scenario. */
	mains: number;
	/** The leases of each scenario. */
	keys: number;
	freezeSeconds: number;
	pauseSeconds: number;
	lockSeconds: number;
	longTransactionSeconds: number;
	/** The time between two churn rounds. */
	churnEverySeconds: number;
	/** The longest wait for every key to have a holder and new writes after the faults. */
	settleSeconds: number;
	/** Whether the scenarios run at the same time. */
	parallel: boolean;
}
