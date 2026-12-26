import { parseHookLine } from './hooks/control';
import type { HookSpec } from './hooks/spec';
import { FILES } from './hooks/spec';
import type { LeadershipEvent } from './invariants';
import { finishedAt, logs, until } from './process';
import type { HarnessStack } from './stack';

const leaderHook = (point: string, method: string): HookSpec => ({
	point,
	file: FILES.multiMainSetup,
	target: 'MultiMainSetup.prototype',
	method,
	kind: 'observe',
	phase: 'after',
	roles: ['main'],
});

/** Observe hooks that log every leader takeover and step-down in the mains. */
export const LEADER_HOOKS: HookSpec[] = [
	leaderHook('leader-takeover', 'takeOverAsLeader'),
	leaderHook('leader-stepdown', 'stepDownToFollower'),
];

/** Leader check timings, in seconds, short enough for a test to wait through a handover. */
export const fastLeaderElection = (ttlS: number, intervalS: number) => ({
	N8N_MULTI_MAIN_SETUP_ENABLED: 'true',
	N8N_MULTI_MAIN_SETUP_KEY_TTL: String(ttlS),
	N8N_MULTI_MAIN_SETUP_CHECK_INTERVAL: String(intervalS),
});

const ROLES = new Map<string, LeadershipEvent['role']>([
	['leader-takeover', 'leader'],
	['leader-stepdown', 'follower'],
]);

const mains = (harness: HarnessStack) =>
	harness.n8nContainers().filter(({ name }) => name.startsWith('main'));

/** Leadership events of every main, read from their logs; the last exit of a main also ends its term. */
export async function leadershipEvents(harness: HarnessStack): Promise<LeadershipEvent[]> {
	const all = await Promise.all(
		mains(harness).map(async ({ name, container }) => {
			const text = await logs(container);
			const exitedAt = await finishedAt(container);
			const events = text.split('\n').flatMap((line): LeadershipEvent[] => {
				const hit = parseHookLine(line);
				const role = hit?.event === 'hit' ? ROLES.get(hit.point) : undefined;
				return hit && role ? [{ instance: name, at: hit.at, role }] : [];
			});
			if (exitedAt !== undefined) events.push({ instance: name, at: exitedAt, role: 'follower' });
			return events;
		}),
	);
	return all.flat().sort((a, b) => a.at - b.at);
}

export async function currentLeader(harness: HarnessStack) {
	let leaders: ReturnType<typeof mains> = [];
	await until(
		'one leader',
		async () => {
			const latest = new Map<string, LeadershipEvent['role']>();
			for (const event of await leadershipEvents(harness)) latest.set(event.instance, event.role);
			leaders = mains(harness).filter(({ name }) => latest.get(name) === 'leader');
			return leaders.length === 1;
		},
		30_000,
	);
	const [leader] = leaders;
	return { leader, followers: mains(harness).filter(({ name }) => name !== leader.name) };
}
