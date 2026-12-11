import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createAiGym, createWorkerAiGym } from '../../index';
import {
	CONFORMANCE_MODES,
	compareWithGolden,
	type ConformanceDifference,
	type ConformanceGym,
	type ConformanceMode,
	type GoldenFile,
	type RecordedReply,
	runConformance,
} from '../conformance';
import { PROVIDER_CONFORMANCE } from '../providers';

const PROVIDERS_DIR = join(__dirname, '..', '..', 'providers');

function readGolden(provider: string): GoldenFile {
	return JSON.parse(
		readFileSync(join(PROVIDERS_DIR, provider, 'golden.json'), 'utf8'),
	) as GoldenFile;
}

const show = (differences: ConformanceDifference[]) =>
	differences
		.slice(0, 40)
		.map((d) => `${d.mode} | ${d.call} | ${d.path} | golden ${d.golden} | actual ${d.actual}`)
		.join('\n');

async function runAll(gym: ConformanceGym, provider: string) {
	const conformance = PROVIDER_CONFORMANCE[provider];
	const replies = {} as Record<ConformanceMode, RecordedReply[]>;
	for (const mode of CONFORMANCE_MODES) {
		replies[mode] = await runConformance(gym, conformance, mode, `conformance-${provider}-${mode}`);
	}
	return replies;
}

/**
 * The conformance test of one provider: this Gym, in this thread and in a worker thread, against
 * the golden file that the reference Gym recorded. The reference Gym is not needed.
 */
export function describeConformance(provider: string): void {
	const conformance = PROVIDER_CONFORMANCE[provider];
	const golden = readGolden(provider);

	describe(`${provider} conformance with ${golden.header.producedBy}`, () => {
		it('runs the cases of the golden file, on the services of the golden file', () => {
			expect(conformance.services).toEqual(golden.services);
			for (const mode of CONFORMANCE_MODES) {
				expect(golden.modes[mode].map((reply) => reply.name)).toEqual(
					conformance.cases.map((call) => call.name),
				);
			}
		});

		it('matches the golden file, except for the allowed differences', async () => {
			const gym = await createAiGym();
			try {
				const result = compareWithGolden(golden, await runAll(gym, provider), conformance.allowed);
				expect(show(result.unexpected)).toBe('');
				expect(result.unusedAllowances).toEqual([]);
				console.info(
					`${provider}: ${result.matchingCalls}/${result.calls} calls match in full, ${result.matchingPaths}/${result.comparedPaths} paths, ${result.accepted.length} allowed differences`,
				);
			} finally {
				gym.close();
			}
		});

		it('answers the same in a worker thread', async () => {
			const inProcess = await createAiGym();
			const worker = await createWorkerAiGym();
			try {
				const here = await runAll(inProcess, provider);
				const there = await runAll(worker, provider);
				const result = compareWithGolden({ ...golden, modes: here }, there, []);
				expect(show(result.unexpected)).toBe('');
			} finally {
				inProcess.close();
				worker.close();
			}
		});
	});
}
