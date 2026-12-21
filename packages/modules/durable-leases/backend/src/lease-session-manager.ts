import type { Logger } from '@n8n/backend-common';
import type { LeaseKindRepository, LeaseSessionRepository } from '@n8n/db';
import { OperationalError } from '@n8n/errors';
import type { LeaseMetrics } from '@n8n/leases';
import { randomUUID } from 'node:crypto';

import { settled, track } from './promises';

export interface SessionClock {
	monotonicMs(): number;
	wallMs(): number;
}

export const systemClock: SessionClock = {
	monotonicMs: () => performance.now(),
	wallMs: () => Date.now(),
};

export interface LeaseSessionManagerDeps {
	kind: string;
	leaseSeconds: number;
	renewSeconds: number;
	renewJitterRatio: number;
	marginSeconds: number;
	hostId: string;
	bootId: string;
	kinds: LeaseKindRepository;
	sessions: LeaseSessionRepository;
	clock: SessionClock;
	logger: Logger;
	metrics: LeaseMetrics;
}

export interface LeaseSessionListener {
	onSessionStarted(sessionId: string): void;
	onSessionRenewed(sessionId: string): void;
	onSessionLost(sessionId: string): void;
}

interface InsertInFlight {
	id: string;
	startedMono: number;
	done: Promise<void>;
	// False when the lease length passes or the manager gives up the wait before the insert finishes.
	finished: Promise<boolean>;
	giveUp: () => void;
}

interface ClockReading {
	mono: number;
	wall: number;
}

const WATCHDOG_INTERVAL_MS = 100;

export class LeaseSessionManager {
	private currentId: string | undefined;

	private deadline: ClockReading = { mono: 0, wall: 0 };

	private started = false;

	private stopped = false;

	private stopping: Promise<void> | undefined;

	private beatTimer: NodeJS.Timeout | undefined;

	private watchdogTimer: NodeJS.Timeout | undefined;

	private inFlightRenewal: { id: string; done: Promise<void> } | undefined;

	private inFlightInsert: InsertInFlight | undefined;

	private inFlightCount: Promise<void> | undefined;

	private queuedCountId: string | undefined;

	private readonly pendingDeletes = new Set<Promise<void>>();

	private readonly abandonedInserts = new Set<Promise<void>>();

	private listener: LeaseSessionListener | undefined;

	constructor(private readonly deps: LeaseSessionManagerDeps) {}

	get currentSessionId(): string | undefined {
		return this.currentId;
	}

	get remainingMs(): number | undefined {
		if (this.currentId === undefined) return undefined;
		const now = this.readClock();
		return Math.min(this.deadline.mono - now.mono, this.deadline.wall - now.wall);
	}

	setListener(listener: LeaseSessionListener): void {
		this.listener = listener;
	}

	async start(): Promise<void> {
		if (this.stopped) return;
		if (!this.started) {
			this.started = true;
			this.watchdogTimer = setInterval(() => this.checkDeadlines(), WATCHDOG_INTERVAL_MS);
			this.scheduleBeat();
		}
		await this.ensureSession();
	}

	private async ensureSession(): Promise<void> {
		if (this.stopped || this.currentId !== undefined) return;
		this.inFlightInsert ??= this.startInsert();
		const finished = await this.inFlightInsert.finished;
		if (!finished && !this.stopped) {
			throw new OperationalError(
				`Lease session insert for kind "${this.deps.kind}" did not finish within the lease length`,
			);
		}
	}

	private startInsert(): InsertInFlight {
		const id = randomUUID();
		const startedMono = this.deps.clock.monotonicMs();
		const done = this.insertSession(id).finally(() => {
			if (this.inFlightInsert?.id === id) this.inFlightInsert = undefined;
		});
		return { id, startedMono, done, ...this.raceLease(done) };
	}

	/** `finished` is true when `done` resolves first, false after one lease length or `giveUp`. */
	private raceLease(done: Promise<void>): Pick<InsertInFlight, 'finished' | 'giveUp'> {
		let timer: NodeJS.Timeout | undefined;
		let outOfTime: (finished: false) => void = () => {};
		const finished = Promise.race([
			done.then(() => true),
			new Promise<false>((resolve) => {
				outOfTime = resolve;
				timer = setTimeout(() => resolve(false), this.leaseMs);
			}),
		]);
		const clear = () => clearTimeout(timer);
		void done.then(clear, clear);
		const giveUp = () => {
			clear();
			outOfTime(false);
		};
		return { finished, giveUp };
	}

	async stop(): Promise<void> {
		this.stopping ??= this.shutDown();
		await this.stopping;
	}

	private async shutDown(): Promise<void> {
		this.stopped = true;
		clearTimeout(this.beatTimer);
		clearInterval(this.watchdogTimer);
		this.beatTimer = undefined;
		this.watchdogTimer = undefined;
		this.inFlightInsert?.giveUp();

		// No `onSessionLost` here: the claimer stops first and aborts its leases with `shutdown`.
		const id = this.currentId;
		this.currentId = undefined;
		if (id !== undefined) this.deleteRow(id);

		await this.waitForInserts();
		const deletesAndCount = Promise.all([...this.pendingDeletes, this.inFlightCount]).then(
			() => {},
		);
		await this.raceLease(deletesAndCount).finished;
	}

	private async waitForInserts(): Promise<void> {
		const inserts = [...this.abandonedInserts];
		if (this.inFlightInsert !== undefined) inserts.push(settled(this.inFlightInsert.done));
		if (inserts.length === 0) return;
		// The manager deletes a row that lands after this wait; the row expires only if that delete fails.
		await this.raceLease(Promise.all(inserts).then(() => {})).finished;
	}

	private async insertSession(id: string): Promise<void> {
		const { kind, hostId, bootId, leaseSeconds, kinds, sessions } = this.deps;

		await kinds.insertIfMissing(kind, {});

		// Deadlines count from before the request, so a slow response never extends them.
		const sent = this.readClock();
		await sessions.insertSession(
			{ id, leaseKind: kind, hostId, bootId, leaseDurationSeconds: leaseSeconds },
			{},
		);

		if (this.stopped || this.inFlightInsert?.id !== id) {
			this.deleteRow(id);
			return;
		}
		this.currentId = id;
		this.moveDeadlines(sent);
		this.notifySessionStarted(id);
	}

	private notifySessionStarted(id: string): void {
		try {
			this.listener?.onSessionStarted(id);
		} catch (error) {
			this.warn('Lease session listener failed', { sessionId: id, error });
		}
	}

	private notifySessionRenewed(id: string): void {
		try {
			this.listener?.onSessionRenewed(id);
		} catch (error) {
			this.warn('Lease session listener failed', { sessionId: id, error });
		}
	}

	private notifySessionLost(id: string): void {
		try {
			this.listener?.onSessionLost(id);
		} catch (error) {
			this.warn('Lease session listener failed', { sessionId: id, error });
		}
	}

	private scheduleBeat(): void {
		if (this.stopped) return;
		const jitter = 1 + (Math.random() * 2 - 1) * this.deps.renewJitterRatio;
		this.beatTimer = setTimeout(
			() => {
				this.beatTimer = undefined;
				this.beat();
				this.scheduleBeat();
			},
			this.deps.renewSeconds * 1000 * jitter,
		);
	}

	private beat(): void {
		if (this.stopped) return;

		const id = this.currentId;
		if (id === undefined) {
			this.abandonStaleInsert();
			void this.ensureSession().catch((error: unknown) => {
				this.warn('Failed to start lease session', { error });
			});
			return;
		}

		if (this.inFlightRenewal?.id === id) return;
		const renewal = {
			id,
			done: this.renew(id).finally(() => {
				if (this.inFlightRenewal === renewal) this.inFlightRenewal = undefined;
			}),
		};
		this.inFlightRenewal = renewal;
	}

	private async renew(id: string): Promise<void> {
		const { kind, sessions, leaseSeconds, clock, metrics } = this.deps;
		const sent = this.readClock();
		const renewalSeconds = () => (clock.monotonicMs() - sent.mono) / 1000;

		let renewed: boolean;
		try {
			renewed = await sessions.renewLive(id, leaseSeconds, {});
			metrics.recordRenewal(kind, renewalSeconds(), false);
		} catch (error) {
			metrics.recordRenewal(kind, renewalSeconds(), true);
			this.warn('Failed to renew lease session', { sessionId: id, error });
			// The session stays; the watchdog loses it when the deadline passes.
			return;
		}

		// Stop deletes the row of the current session.
		if (this.stopped) return;

		if (renewed) {
			if (this.currentId === id) {
				this.moveDeadlines(sent);
				this.notifySessionRenewed(id);
				if (this.deps.metrics.recording) this.countLiveSessions(id);
			} else {
				this.deleteRow(id);
			}
			return;
		}

		if (this.currentId === id) this.lose('renewal found the lease session expired');
	}

	private countLiveSessions(id: string): void {
		// One count at a time, so counts never land out of order; a renewal during a count queues one more.
		if (this.inFlightCount !== undefined) {
			this.queuedCountId = id;
			return;
		}
		this.inFlightCount = this.reportLiveSessions(id).finally(() => {
			this.inFlightCount = undefined;
			const queued = this.queuedCountId;
			this.queuedCountId = undefined;
			if (queued !== undefined && !this.stopped && this.currentId === queued) {
				this.countLiveSessions(queued);
			}
		});
	}

	private async reportLiveSessions(id: string): Promise<void> {
		const { kind, sessions, metrics, logger } = this.deps;
		try {
			const count = await sessions.countUnexpired(kind, {});
			if (this.stopped || this.currentId !== id) return;
			metrics.setLiveSessions(kind, count);
		} catch (error) {
			logger.debug('Failed to count live lease sessions', { kind, sessionId: id, error });
		}
	}

	private abandonStaleInsert(): void {
		const insert = this.inFlightInsert;
		if (insert === undefined) return;
		if (this.deps.clock.monotonicMs() - insert.startedMono < this.leaseMs) return;
		this.warn('Abandoned a lease session insert that did not finish', { sessionId: insert.id });
		this.inFlightInsert = undefined;
		insert.giveUp();
		track(this.abandonedInserts, settled(insert.done));
	}

	private checkDeadlines(): void {
		if (this.currentId === undefined) return;
		const now = this.readClock();
		// Either clock past its deadline loses the session, so a clock jump or a suspended process cannot extend it.
		if (now.mono > this.deadline.mono || now.wall > this.deadline.wall) {
			this.lose('lease session deadline passed');
		}
	}

	private readClock(): ClockReading {
		return { mono: this.deps.clock.monotonicMs(), wall: this.deps.clock.wallMs() };
	}

	private moveDeadlines(sent: ClockReading): void {
		const validMs = (this.deps.leaseSeconds - this.deps.marginSeconds) * 1000;
		this.deadline = { mono: sent.mono + validMs, wall: sent.wall + validMs };
	}

	private lose(reason: string): void {
		const id = this.currentId;
		if (id === undefined) return;
		this.currentId = undefined;
		this.warn('Lost lease session', { sessionId: id, reason });
		this.deps.metrics.recordSessionLost(this.deps.kind);
		this.deps.metrics.clearLiveSessions(this.deps.kind);
		this.deleteRow(id);
		this.notifySessionLost(id);
	}

	private deleteRow(id: string): void {
		track(this.pendingDeletes, this.deleteSession(id));
	}

	private async deleteSession(id: string): Promise<void> {
		try {
			await this.deps.sessions.deleteSession(id, {});
		} catch (error) {
			this.warn('Failed to delete lease session', { sessionId: id, error });
		}
	}

	private get leaseMs(): number {
		return this.deps.leaseSeconds * 1000;
	}

	private warn(message: string, meta: Record<string, unknown>): void {
		this.deps.logger.warn(message, { kind: this.deps.kind, ...meta });
	}
}
