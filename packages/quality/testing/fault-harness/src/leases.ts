import { parseHookLine } from './hooks/control';
import type { HookSpec } from './hooks/spec';
import { FILES } from './hooks/spec';
import type { LeaseEvent, LeaseTerm } from './invariants';
import { leaseTerms } from './invariants';
import { logs, until } from './process';
import type { HarnessStack } from './stack';

const TEST_LEASE_KIND = 'test-kind';

const holderHook = (point: string, method: string, reason?: boolean): HookSpec => ({
	point,
	file: FILES.testLeaseKind,
	target: 'TestLeaseHolder.prototype',
	method,
	kind: 'observe',
	detail: { key: 'args.0', token: 'args.1', ...(reason ? { reason: 'args.2' } : {}) },
	roles: ['main'],
});

/** Observe hooks that log each gain, beat and loss of a test lease in the mains. */
export const LEASE_HOOKS: HookSpec[] = [
	holderHook('lease-gained', 'gained'),
	holderHook('lease-beat', 'beat'),
	holderHook('lease-lost', 'lost', true),
];

/**
 * Lease timings, in seconds, short enough for a test to wait through a takeover. They keep the
 * startup rules of the durable-leases module: renew at most (lease - margin) / 3, claim poll
 * below one renewal, hand-over at least the lease and three renewals plus the margin.
 */
export const FAST_LEASES = {
	leaseS: 8,
	renewS: 2,
	marginS: 2,
	claimPollMs: 1000,
	claimPollJitter: 0.2,
	handoverS: 12,
} as const;

/** Env that enables the durable-leases module with the test lease kind and `FAST_LEASES`. */
export const testLeases = (keys: string[]) => ({
	N8N_ENABLED_MODULES: 'durable-leases',
	N8N_LEASES_TEST_KIND_KEYS: keys.join(','),
	N8N_LEASES_LEASE_SECONDS: String(FAST_LEASES.leaseS),
	N8N_LEASES_RENEW_SECONDS: String(FAST_LEASES.renewS),
	N8N_LEASES_MARGIN_SECONDS: String(FAST_LEASES.marginS),
	N8N_LEASES_CLAIM_POLL_MS: String(FAST_LEASES.claimPollMs),
	N8N_LEASES_CLAIM_POLL_JITTER_RATIO: String(FAST_LEASES.claimPollJitter),
	N8N_LEASES_HANDOVER_SECONDS: String(FAST_LEASES.handoverS),
});

const POINTS = new Map<string, LeaseEvent['event']>([
	['lease-gained', 'gained'],
	['lease-beat', 'beat'],
	['lease-lost', 'lost'],
]);

const mains = (harness: HarnessStack) =>
	harness.n8nContainers().filter(({ name }) => name.startsWith('main'));

/** Test lease events of every main, read from their logs. */
export async function leaseEvents(harness: HarnessStack): Promise<LeaseEvent[]> {
	const all = await Promise.all(
		mains(harness).map(async ({ name, container }) =>
			(await logs(container)).split('\n').flatMap((line): LeaseEvent[] => {
				const hit = parseHookLine(line);
				const event = hit?.event === 'hit' ? POINTS.get(hit.point) : undefined;
				if (!hit || !event) return [];
				const { key, token, reason } = hit.detail;
				return [
					{
						instance: name,
						at: hit.at,
						key: String(key),
						token: Number(token),
						event,
						...(typeof reason === 'string' ? { reason } : {}),
					},
				];
			}),
		),
	);
	return all.flat().sort((a, b) => a.at - b.at);
}

/** The latest term of each key that has not ended. */
export function currentHolders(events: LeaseEvent[]): Map<string, LeaseTerm> {
	const latest = new Map<string, LeaseTerm>();
	for (const term of leaseTerms(events)) latest.set(term.key, term);
	for (const [key, term] of latest) if (term.lostAt !== undefined) latest.delete(key);
	return latest;
}

/** Waits until every key has a holder that `accept` accepts, and returns the holders. */
export async function waitForHolders(
	harness: HarnessStack,
	keys: string[],
	timeoutMs: number,
	accept: (term: LeaseTerm) => boolean = () => true,
): Promise<Map<string, LeaseTerm>> {
	let holders = new Map<string, LeaseTerm>();
	await until(
		`holders of ${keys.join(', ')}`,
		async () => {
			holders = currentHolders(await leaseEvents(harness));
			return keys.every((key) => {
				const term = holders.get(key);
				return term !== undefined && accept(term);
			});
		},
		timeoutMs,
		250,
	);
	return holders;
}

/** The main container that holds `key`. */
export function holderContainer(
	harness: HarnessStack,
	holders: Map<string, LeaseTerm>,
	key: string,
) {
	const instance = holders.get(key)?.instance;
	const found = mains(harness).find(({ name }) => name === instance);
	if (!found) throw new Error(`no main holds ${key}`);
	return found;
}

/** Fencing token stored in each row of the test lease kind, by key. */
export async function storedTokens(harness: HarnessStack): Promise<Record<string, number>> {
	const rows = await harness.db.sql(
		`select "key", "fencingToken" from lease where "leaseKind" = '${TEST_LEASE_KIND}' order by "key"`,
	);
	return Object.fromEntries(
		rows
			.split('\n')
			.filter(Boolean)
			.map((row) => {
				const [key, token] = row.split('|');
				return [key, Number(token)];
			}),
	);
}
