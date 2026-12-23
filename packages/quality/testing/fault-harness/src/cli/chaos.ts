import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { chaosMenu, chaosRun, chaosSchedule } from '../chaos/run';
import { describeFault, parseSchedule } from '../chaos/schedule';
import { shrink } from '../chaos/shrink';
import { parseChaosArgs, replayCommand, USAGE } from './chaos-args';
import { breaksAnyOf } from '../invariants';
import { stopAllStacks } from '../stack';

async function main(): Promise<number> {
	const args = parseChaosArgs(process.argv.slice(2));
	if (args.help) {
		console.log(USAGE);
		return 0;
	}
	if (!args.image) throw new Error(`set TEST_IMAGE_N8N\n${USAGE}`);

	const schedule = args.scheduleFile
		? parseSchedule(readFileSync(args.scheduleFile, 'utf8'), chaosMenu(args))
		: chaosSchedule(args);
	const profile = args.engine ? `engine v2 ${args.engine}` : `queue mode, ${args.workers} workers`;
	console.log(
		`seed ${args.seed} (${profile}): ${schedule.length} faults over ${args.durationMs / 1000} s`,
	);
	for (const { atMs, fault } of schedule) console.log(`  +${atMs} ms ${describeFault(fault)}`);

	const result = await chaosRun(args, schedule);
	console.log(
		`\n${result.requests} requests, ${result.accepted} accepted, ${result.executions} executions, ${result.violations.length} violations`,
	);
	for (const v of result.violations) console.log(`  ${v.invariant}: ${JSON.stringify(v.detail)}`);
	const failedFaults = result.applied.filter((f) => f.error);
	for (const a of failedFaults)
		console.log(`  fault failed: ${describeFault(a.fault)}: ${a.error}`);
	for (const a of result.applied.filter((f) => f.hit === false))
		console.log(`  hook fault never hit: ${describeFault(a.fault)}`);

	if (result.violations.length && args.shrink) {
		console.log(
			`\nshrinking: ${args.repeats} runs per candidate, ${args.minFailures} failures to keep it`,
		);
		const violated = new Set(result.violations.map((v) => v.invariant));
		let candidateRuns = 0;
		const shrunk = await shrink(
			schedule,
			async (candidate) => {
				candidateRuns += 1;
				let fails = false;
				let outcome: string;
				try {
					const { violations } = await chaosRun({ ...args, outDir: undefined }, candidate);
					fails = breaksAnyOf(violated, violations);
					outcome = fails ? 'fails' : 'passes';
				} catch (error) {
					outcome = `could not run: ${error instanceof Error ? error.message : String(error)}`;
				}
				console.log(`  run ${candidateRuns}: ${candidate.length} faults, ${outcome}`);
				return fails;
			},
			{
				repeats: args.repeats,
				minFailures: args.minFailures,
				maxRuns: 100,
				budgetMs: args.budgetMs,
			},
		);
		console.log(
			`smallest failing schedule after ${shrunk.runs} runs${shrunk.exhausted ? ' (budget ran out)' : ''}:`,
		);
		for (const { atMs, fault } of shrunk.schedule)
			console.log(`  +${atMs} ms ${describeFault(fault)}`);
		const shrunkFile = join(args.outDir, `seed-${args.seed}-shrunk-${Date.now()}.json`);
		mkdirSync(args.outDir, { recursive: true });
		writeFileSync(shrunkFile, JSON.stringify(shrunk.schedule, null, 2));
		console.log(`replay it with: ${replayCommand({ ...args, scheduleFile: shrunkFile })}`);
	}
	console.log(`\nlogs and records in ${args.outDir}; replay with: ${replayCommand(args)}`);
	return result.violations.length || failedFaults.length ? 1 : 0;
}

if (require.main === module) {
	let interrupted = false;
	process.on('SIGINT', () => {
		if (interrupted) process.exit(130);
		interrupted = true;
		console.error('interrupted; stopping stacks');
		void stopAllStacks()
			.catch((error: unknown) => console.error(error instanceof Error ? error.message : error))
			.finally(() => process.exit(130));
	});
	void main()
		.catch((error: unknown) => {
			console.error(error instanceof Error ? error.message : error);
			return 2;
		})
		.then((code) => {
			if (!interrupted) process.exit(code);
		});
}
