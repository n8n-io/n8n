import { z } from 'zod';

/** Deterministic pseudo-random numbers from a 32-bit seed (mulberry32). */
export function random(seed: number) {
	let state = seed >>> 0;
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return {
		next,
		int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
		pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)],
	};
}

const upstream = z.enum(['postgres', 'redis']);
const ms = z.number().int().nonnegative();
const target = z.string().min(1);

const faultSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('kill'), target }),
	z.object({ kind: z.literal('stop'), target }),
	z.object({ kind: z.literal('freeze'), target, forMs: ms }),
	z.object({ kind: z.literal('delay'), target, to: upstream, ms, forMs: ms }),
	z.object({ kind: z.literal('cut'), target, to: upstream, forMs: ms }),
	z.object({ kind: z.literal('hook'), target, point: z.string().min(1), forMs: ms }),
]);

const scheduleSchema = z.array(z.object({ atMs: ms, fault: faultSchema }));

export type Upstream = z.infer<typeof upstream>;

/** One fault the chaos driver can apply. Targets are n8n container names: main, worker-1, ... */
export type Fault = z.infer<typeof faultSchema>;

export type FaultKind = Fault['kind'];

export interface ScheduledFault {
	atMs: number;
	fault: Fault;
}

export interface MenuOptions {
	targets: string[];
	/** Targets that `kill` and `stop` may pick; a restarted container gets a new host port, so keep the main out. */
	restartTargets?: string[];
	/** Targets that `hook` may pick: containers that run the hooked methods. */
	hookTargets?: string[];
	kinds: FaultKind[];
	/** Hook points declared for the stack that a `hook` fault may arm. */
	hookPoints?: string[];
	maxFaultMs?: number;
}

const usableKinds = (menu: MenuOptions) =>
	menu.kinds.filter(
		(kind) => kind !== 'hook' || (!!menu.hookPoints?.length && menu.hookTargets?.length !== 0),
	);

const maxFaultMs = (menu: MenuOptions) => menu.maxFaultMs ?? 8_000;

function faultFrom(rng: ReturnType<typeof random>, menu: MenuOptions): Fault {
	const maxMs = maxFaultMs(menu);
	const kind = rng.pick(usableKinds(menu));
	const pool =
		kind === 'kill' || kind === 'stop'
			? (menu.restartTargets ?? menu.targets)
			: kind === 'hook'
				? (menu.hookTargets ?? menu.targets)
				: menu.targets;
	const target = rng.pick(pool);
	const forMs = rng.int(1_000, maxMs);
	const to = rng.pick(['postgres', 'redis'] as const);
	switch (kind) {
		case 'kill':
		case 'stop':
			return { kind, target };
		case 'freeze':
			return { kind, target, forMs };
		case 'delay':
			return { kind, target, to, ms: rng.int(100, 2_000), forMs };
		case 'cut':
			return { kind, target, to, forMs };
		case 'hook':
			return { kind, target, point: rng.pick(menu.hookPoints ?? []), forMs };
	}
}

/** The same seed and menu always give the same schedule. */
export function generateSchedule(
	seed: number,
	menu: MenuOptions,
	count: number,
	durationMs: number,
): ScheduledFault[] {
	if (menu.targets.length === 0 || usableKinds(menu).length === 0)
		throw new Error('empty fault menu');
	if (menu.restartTargets?.length === 0 && menu.kinds.some((k) => k === 'kill' || k === 'stop')) {
		throw new Error('kill and stop need a restart target');
	}
	const rng = random(seed);
	const window = ({ atMs, fault }: ScheduledFault) => ({
		from: atMs,
		to: atMs + ('forMs' in fault ? fault.forMs : maxFaultMs(menu)),
	});
	const overlaps = (a: ScheduledFault, b: ScheduledFault) => {
		const [x, y] = [window(a), window(b)];
		return a.fault.target === b.fault.target && x.from <= y.to && y.from <= x.to;
	};
	const schedule: ScheduledFault[] = [];
	for (let attempt = 0; schedule.length < count; attempt++) {
		if (attempt >= count * 100)
			throw new Error(
				`${count} faults on separate times per target do not fit in ${durationMs} ms`,
			);
		const candidate = { atMs: rng.int(0, durationMs), fault: faultFrom(rng, menu) };
		if (!schedule.some((entry) => overlaps(entry, candidate))) schedule.push(candidate);
	}
	return schedule.sort((a, b) => a.atMs - b.atMs);
}

export const parseSchedule = (json: string): ScheduledFault[] =>
	scheduleSchema.parse(JSON.parse(json));

export const describeFault = (fault: Fault): string =>
	Object.entries(fault)
		.map(([key, value]) => `${key}=${String(value)}`)
		.join(' ');
