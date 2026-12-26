export const KIND = 'chaos';

export type Step = { at: number } & { do: 'freeze'; seconds: number };

export type Effect = 'takeover-before-thaw';

export interface Setup {
	/** The test name. */
	name: string;
	/** The number of worker processes, each one n8n main with its own `hostId` and `bootId`. */
	mains: number;
	/** The number of leases of the kind `chaos`, one row in `chaos_key` each, that the mains share. */
	keys: number;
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
	/** The mains of each scenario. */
	mains: number;
	/** The leases of each scenario. */
	keys: number;
	freezeSeconds: number;
	/** The longest wait for every key to have a holder and new writes after the faults. */
	settleSeconds: number;
	/** Whether the scenarios run at the same time. */
	parallel: boolean;
}
