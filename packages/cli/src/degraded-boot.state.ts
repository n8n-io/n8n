import { Service } from '@n8n/di';

/**
 * Generalized fail-closed degraded-mode boot state unifying single-main
 * (CP-3847) and multi-main (CAP-213) license boot failures.
 *
 * When license initialization fails on boot, the process stays alive in
 * `degraded` mode instead of crashlooping, exposing only health, admin auth,
 * and license recovery routes while blocking all workflow intake with HTTP 503.
 */

export type DegradedBootReason =
	| 'LICENSE_EXPIRED'
	| 'LICENSE_UNAVAILABLE'
	| 'LICENSE_INVALID'
	| 'MULTI_MAIN_LICENSE_REQUIRED';

export interface DegradedBootSnapshot {
	readonly mode: 'normal' | 'degraded';
	readonly reason?: DegradedBootReason;
	readonly enteredAt?: string;
	readonly allowedRoutePrefixes: readonly string[];
}

export const DEFAULT_DEGRADED_ALLOWED_ROUTE_PREFIXES: readonly string[] = [
	'/healthz',
	'/rest/login',
	'/rest/logout',
	'/rest/me',
	'/rest/settings',
	'/rest/license',
];

@Service()
export class DegradedBootState {
	private mode: 'normal' | 'degraded' = 'normal';
	private reason?: DegradedBootReason;
	private enteredAt?: string;

	constructor(
		private readonly allowedRoutePrefixes: readonly string[] = DEFAULT_DEGRADED_ALLOWED_ROUTE_PREFIXES,
	) {}

	get isDegraded(): boolean {
		return this.mode === 'degraded';
	}

	enterDegradedMode(reason: DegradedBootReason, now: Date = new Date()): void {
		this.mode = 'degraded';
		this.reason = reason;
		this.enteredAt = now.toISOString();
	}

	/** Restores normal operation without process restart after a valid license is applied. */
	recover(): void {
		this.mode = 'normal';
		this.reason = undefined;
		this.enteredAt = undefined;
	}

	snapshot(): DegradedBootSnapshot {
		return {
			mode: this.mode,
			...(this.reason ? { reason: this.reason } : {}),
			...(this.enteredAt ? { enteredAt: this.enteredAt } : {}),
			allowedRoutePrefixes: [...this.allowedRoutePrefixes],
		};
	}

	isRouteAllowed(pathname: string): boolean {
		if (this.mode === 'normal') return true;
		const normalized = pathname.split('?')[0] ?? pathname;
		return this.allowedRoutePrefixes.some(
			(prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
		);
	}
}
