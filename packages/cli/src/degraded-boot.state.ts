import { Service } from '@n8n/di';
import { posix } from 'node:path';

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

const DOT_DOT_SEGMENT_RE = /(?:^|\/)\.\.(?:\/|$)/;

/**
 * Canonicalizes a request pathname for fail-closed degraded-mode routing.
 * Returns `null` when the path is malformed or contains traversal segments
 * (`..`), backslashes, or null bytes.
 */
export function canonicalizeDegradedRoutePath(pathname: string): string | null {
	const raw = (pathname.split(/[?#]/)[0] ?? '').trim();
	if (!raw || raw.includes('\0') || raw.includes('\\') || DOT_DOT_SEGMENT_RE.test(raw)) {
		return null;
	}

	let decoded: string;
	try {
		decoded = decodeURIComponent(raw);
	} catch {
		return null;
	}

	if (decoded.includes('\0') || decoded.includes('\\') || DOT_DOT_SEGMENT_RE.test(decoded)) {
		return null;
	}

	const normalized = posix.normalize(decoded.startsWith('/') ? decoded : `/${decoded}`);
	if (DOT_DOT_SEGMENT_RE.test(normalized)) {
		return null;
	}

	const stripped = normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
	return stripped.toLowerCase();
}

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
		const canonical = canonicalizeDegradedRoutePath(pathname);
		if (canonical === null || canonical === '/healthz/readiness') {
			return false;
		}
		return this.allowedRoutePrefixes.some((prefix) => {
			const normalizedPrefix = prefix.toLowerCase().replace(/\/+$/, '');
			return canonical === normalizedPrefix || canonical.startsWith(`${normalizedPrefix}/`);
		});
	}
}
