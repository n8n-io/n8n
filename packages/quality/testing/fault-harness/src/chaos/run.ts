import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { sleep } from '@n8n/utils/sleep';

import type { AppliedFault } from './execute';
import { runSchedule } from './execute';
import type { Fault, FaultKind, MenuOptions, ScheduledFault, Upstream } from './schedule';
import { generateSchedule } from './schedule';
import { hitCount, hook } from '../hooks/control';
import type { HookSpec } from '../hooks/spec';
import { FILES } from '../hooks/spec';
import type { Violation } from '../invariants';
import { checkWorkload } from '../invariants';
import { network } from '../network';
import { docker, freeze, logs, signal, startAgain, waitForExit } from '../process';
import { HarnessStack } from '../stack';
import { scaledTimeouts } from '../timeouts';
import { Workload } from '../workload';

/** Fault hooks a chaos schedule can arm; declared on every chaos stack. */
export const CHAOS_HOOKS: HookSpec[] = [
	{
		point: 'chaos-skip-lock-renewal',
		file: FILES.bullScripts,
		target: '',
		method: 'extendLock',
		kind: 'drop',
		returns: 0,
		lazy: true,
	},
	{
		point: 'chaos-fail-job',
		file: FILES.jobProcessor,
		target: 'JobProcessor.prototype',
		method: 'processJob',
		kind: 'fault',
		phase: 'before',
	},
];

const SCALE = 6;

/** Twice the scaled Bull lock duration. */
const LONG_JOB_MS = 2 * Number(scaledTimeouts(SCALE).QUEUE_WORKER_LOCK_DURATION);

export interface ChaosOptions {
	seed: number;
	faults: number;
	durationMs: number;
	perSecond: number;
	workers: number;
	kinds: FaultKind[];
	settleMs: number;
	outDir?: string;
	/** The TEST_IMAGE_N8N value, kept for the replay command and record.json; the stack reads the variable itself. */
	image?: string;
}

export interface ChaosResult {
	seed: number;
	schedule: ScheduledFault[];
	applied: AppliedFault[];
	requests: number;
	accepted: number;
	executions: number;
	violations: Violation[];
}

export function chaosMenu(options: Pick<ChaosOptions, 'workers' | 'kinds'>): MenuOptions {
	const workers = Array.from({ length: options.workers }, (_, i) => `worker-${i + 1}`);
	return {
		targets: ['main', ...workers],
		restartTargets: workers,
		hookTargets: workers,
		kinds: options.kinds,
		hookPoints: CHAOS_HOOKS.map((h) => h.point),
	};
}

export function chaosSchedule(options: ChaosOptions): ScheduledFault[] {
	return generateSchedule(options.seed, chaosMenu(options), options.faults, options.durationMs);
}

/** Applies chaos faults to a harness stack; each fault heals itself when its time is up. */
function harnessExecutor(harness: HarnessStack) {
	const byName = (name: string) => {
		const found = harness.n8nContainers().find((c) => c.name === name);
		if (!found) throw new Error(`no container ${name}`);
		return found.container;
	};
	const upstream = (to: Upstream) =>
		harness.container(to === 'postgres' ? /-postgres$/ : /-redis$/);

	return async (fault: Fault): Promise<Pick<AppliedFault, 'hit'> | undefined> => {
		const container = byName(fault.target);
		switch (fault.kind) {
			case 'kill':
			case 'stop':
				await signal(container, fault.kind === 'kill' ? 'SIGKILL' : 'SIGTERM');
				if (!(await waitForExit(container, 120_000)))
					throw new Error(`${fault.target} did not exit within 120 s`);
				await startAgain(container);
				return;
			case 'freeze':
				await freeze(container, true);
				await sleep(fault.forMs);
				await freeze(container, false);
				return;
			case 'delay':
				await network.delay(container, upstream(fault.to), fault.ms);
				await sleep(fault.forMs);
				await network.restore(container);
				return;
			case 'cut':
				await network.cut(container, upstream(fault.to));
				await sleep(fault.forMs);
				await network.restore(container);
				return;
			case 'hook': {
				const point = hook([container], fault.point);
				const before = await logs(container);
				await point.arm();
				await sleep(fault.forMs);
				await point.disarm();
				const after = await logs(container);
				return { hit: hitCount(after, fault.point) > hitCount(before, fault.point) };
			}
		}
	};
}

/** Brings every n8n container back to running, unfrozen, with a clean network and no armed hooks. */
async function heal(harness: HarnessStack) {
	for (const { container } of harness.n8nContainers()) {
		const status = (
			await docker('inspect', '--format', '{{.State.Status}}', container.getId())
		).trim();
		if (status === 'paused') await freeze(container, false);
		if (status === 'exited') await startAgain(container);
		if (status !== 'exited') await network.restore(container).catch(() => undefined);
		for (const { point } of CHAOS_HOOKS) await hook([container], point).disarm();
	}
}

/** One chaos run: a stack, a steady workload, the scheduled faults, then the invariants. */
export async function chaosRun(
	options: ChaosOptions,
	schedule = chaosSchedule(options),
): Promise<ChaosResult> {
	const harness = await HarnessStack.start({
		name: `chaos-${options.seed}`,
		workers: options.workers,
		runners: 'internal',
		scale: SCALE,
		hooks: CHAOS_HOOKS,
	});
	let started: Workload | undefined;
	try {
		await harness.api.signIn();
		const workload = await Workload.setup(harness);
		started = workload;
		workload.start(options.perSecond, LONG_JOB_MS);
		const applied = await runSchedule(schedule, harnessExecutor(harness), { now: Date.now, sleep });
		const remaining = options.durationMs - Math.max(0, ...applied.map((a) => a.endedMs));
		if (remaining > 0) await sleep(remaining);
		const requests = await workload.stop();
		await heal(harness);
		const record = await workload.record(requests, LONG_JOB_MS + options.settleMs);
		if (options.outDir) {
			const dir = join(options.outDir, `seed-${options.seed}-${Date.now()}`);
			mkdirSync(dir, { recursive: true });
			for (const { name, container } of harness.n8nContainers()) {
				writeFileSync(join(dir, `${name}.log`), await logs(container).catch(() => ''));
			}
			writeFileSync(
				join(dir, 'record.json'),
				JSON.stringify({ options, schedule, applied, record }, null, 2),
			);
		}
		return {
			seed: options.seed,
			schedule,
			applied,
			requests: requests.length,
			accepted: requests.filter((r) => r.accepted).length,
			executions: Object.keys(record.executions).length,
			violations: checkWorkload(
				record,
				applied.map((a) => a.fault),
			),
		};
	} finally {
		await started?.stop();
		await harness.stop();
	}
}
