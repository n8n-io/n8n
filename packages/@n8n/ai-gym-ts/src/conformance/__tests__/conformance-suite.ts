import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createAiGym, type Gym } from '../../index';
import {
	compareWithGolden,
	type ConformanceDifference,
	type ConformanceMode,
	type GoldenFile,
	modesOf,
	type ProviderConformance,
	type RecordedReply,
	runConformance,
} from '../conformance';
import { PROVIDER_CONFORMANCE } from '../providers';

const PROVIDERS_DIR = join(__dirname, '..', '..', 'providers');

export function readGolden(file: string): GoldenFile {
	return JSON.parse(readFileSync(file, 'utf8')) as GoldenFile;
}

/** What one conformance test runs: the cases, the golden file and a Gym that serves the provider. */
export interface ConformanceSource {
	conformance: ProviderConformance;
	golden: GoldenFile;
	createGym: () => Promise<Gym>;
}

/** A built-in provider: its entry in `PROVIDER_CONFORMANCE` and its `__tests__/golden.json`. */
function builtInSource(provider: string): ConformanceSource {
	const conformance = PROVIDER_CONFORMANCE[provider];
	if (!conformance) throw new Error(`No conformance cases for the provider ${provider}.`);
	return {
		conformance,
		golden: readGolden(join(PROVIDERS_DIR, provider, '__tests__', 'golden.json')),
		createGym: async () => await createAiGym({ enabledProviders: [provider] }),
	};
}

const show = (differences: ConformanceDifference[]) =>
	differences
		.slice(0, 40)
		.map((d) => `${d.mode} | ${d.call} | ${d.path} | golden ${d.golden} | actual ${d.actual}`)
		.join('\n');

/**
 * The conformance test of one provider: this Gym against the golden file that the reference Gym
 * recorded. The reference Gym is not needed.
 */
export function describeConformance(
	provider: string,
	source: ConformanceSource = builtInSource(provider),
): void {
	const { conformance, golden } = source;

	describe(`${provider} conformance with ${golden.header.producedBy}`, () => {
		it('runs the cases of the golden file, on the services of the golden file', () => {
			expect(conformance.services).toEqual(golden.services);
			expect(Object.keys(golden.modes)).toEqual([...modesOf(conformance)]);
			for (const mode of modesOf(conformance)) {
				expect(golden.modes[mode]?.map((reply) => reply.name)).toEqual(
					conformance.cases.map((call) => call.name),
				);
			}
		});

		it('matches the golden file, except for the allowed differences', async () => {
			const gym = await source.createGym();
			try {
				const replies: Partial<Record<ConformanceMode, RecordedReply[]>> = {};
				for (const mode of modesOf(conformance)) {
					replies[mode] = await runConformance(
						gym,
						conformance,
						mode,
						`conformance-${provider}-${mode}`,
					);
				}
				const result = compareWithGolden(golden, replies, conformance.allowed);
				expect(show(result.unexpected)).toBe('');
				expect(result.unusedAllowances).toEqual([]);
				console.info(
					`${provider}: ${result.matchingCalls}/${result.calls} calls match in full, ${result.matchingPaths}/${result.comparedPaths} paths, ${result.accepted.length} allowed differences`,
				);
			} finally {
				gym.close();
			}
		});
	});
}
