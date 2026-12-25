import { generateSchedule, parseSchedule, random } from './schedule';
import type { MenuOptions, ScheduledFault } from './schedule';

const menu: MenuOptions = {
	targets: ['main', 'worker-1', 'worker-2'],
	restartTargets: ['worker-1', 'worker-2'],
	kinds: ['kill', 'stop', 'freeze', 'delay', 'cut', 'hook'],
	hookPoints: ['chaos-fail-job'],
	maxFaultMs: 5_000,
};

const end = ({ atMs, fault }: ScheduledFault) => atMs + ('forMs' in fault ? fault.forMs : 5_000);

describe('random', () => {
	it('repeats the same sequence for the same seed', () => {
		const [a, b] = [random(42), random(42)];
		expect(Array.from({ length: 5 }, () => a.next())).toEqual(
			Array.from({ length: 5 }, () => b.next()),
		);
		expect(random(1).next()).not.toBe(random(2).next());
	});
});

describe('generateSchedule', () => {
	it('gives the same schedule for the same seed and menu', () => {
		expect(generateSchedule(99, menu, 8, 120_000)).toEqual(generateSchedule(99, menu, 8, 120_000));
		expect(generateSchedule(99, menu, 8, 120_000)).not.toEqual(
			generateSchedule(100, menu, 8, 120_000),
		);
	});

	it('orders faults in time inside the duration, keeps them inside the menu and apart on one target', () => {
		const schedule = generateSchedule(5, menu, 30, 600_000);
		expect(schedule.map((s) => s.atMs)).toEqual(
			[...schedule.map((s) => s.atMs)].sort((a, b) => a - b),
		);
		for (const [index, entry] of schedule.entries()) {
			expect(entry.atMs).toBeGreaterThanOrEqual(0);
			expect(entry.atMs).toBeLessThanOrEqual(600_000);
			expect(menu.targets).toContain(entry.fault.target);
			if ('forMs' in entry.fault) expect(entry.fault.forMs).toBeLessThanOrEqual(5_000);
			const next = schedule
				.slice(index + 1)
				.find((other) => other.fault.target === entry.fault.target);
			if (next) expect(next.atMs).toBeGreaterThan(end(entry));
		}
	});

	it('restarts only restart targets', () => {
		const restarts = generateSchedule(
			11,
			{ ...menu, restartTargets: ['worker-2'] },
			40,
			600_000,
		).filter((s) => s.fault.kind === 'kill' || s.fault.kind === 'stop');
		expect(restarts.length).toBeGreaterThan(0);
		expect(new Set(restarts.map((s) => s.fault.target))).toEqual(new Set(['worker-2']));
	});

	it('aims hook faults only at hook targets', () => {
		const hooks = generateSchedule(13, { ...menu, hookTargets: ['worker-1'] }, 40, 600_000).filter(
			(s) => s.fault.kind === 'hook',
		);
		expect(hooks.length).toBeGreaterThan(0);
		expect(new Set(hooks.map((s) => s.fault.target))).toEqual(new Set(['worker-1']));
	});

	it('cuts or delays each target only towards its listed upstreams', () => {
		const upstreams = { main: ['postgres', 'engine'], 'worker-1': ['redis'] } as const;
		const network = generateSchedule(17, { ...menu, upstreams }, 60, 900_000).flatMap((s) =>
			s.fault.kind === 'delay' || s.fault.kind === 'cut' ? [s.fault] : [],
		);
		for (const fault of network) {
			expect(upstreams[fault.target as keyof typeof upstreams] ?? ['postgres', 'redis']).toContain(
				fault.to,
			);
		}
		expect(network.some((f) => f.to === 'engine')).toBe(true);
	});

	it('leaves hook faults out when no hook point is declared', () => {
		const kinds = generateSchedule(3, { ...menu, hookPoints: [] }, 40, 600_000).map(
			(s) => s.fault.kind,
		);
		expect(kinds).not.toContain('hook');
	});

	it('rejects a menu with no usable fault or restarts with nothing to restart', () => {
		expect(() => generateSchedule(1, { ...menu, kinds: [] }, 1, 1)).toThrow('empty fault menu');
		expect(() => generateSchedule(1, { ...menu, kinds: ['hook'], hookPoints: [] }, 1, 1)).toThrow(
			'empty fault menu',
		);
		expect(() => generateSchedule(1, { ...menu, restartTargets: [] }, 1, 1)).toThrow(
			'restart target',
		);
	});
});

describe('parseSchedule', () => {
	it('reads back a generated schedule', () => {
		const schedule = generateSchedule(7, menu, 6, 60_000);
		expect(parseSchedule(JSON.stringify(schedule), menu)).toEqual(schedule);
	});

	it('rejects a fault of an unknown kind', () => {
		expect(() =>
			parseSchedule(JSON.stringify([{ atMs: 0, fault: { kind: 'boom', target: 'main' } }]), menu),
		).toThrow();
	});

	it('rejects a time that Node cannot wait', () => {
		const fault = { kind: 'freeze', target: 'worker-1', forMs: 3_000_000_000 };
		expect(() => parseSchedule(JSON.stringify([{ atMs: 0, fault }]), menu)).toThrow();
	});

	it.each([
		{ kind: 'kill', target: 'main' },
		{ kind: 'freeze', target: 'worker-3', forMs: 1_000 },
		{ kind: 'hook', target: 'worker-1', point: 'unknown', forMs: 1_000 },
		{ kind: 'cut', target: 'main', to: 'engine', forMs: 1_000 },
	])('rejects a fault the menu does not allow: %j', (fault) => {
		expect(() => parseSchedule(JSON.stringify([{ atMs: 0, fault }]), menu)).toThrow(
			'outside the fault menu',
		);
	});
});
