import { Scenario, type ScenarioTestInfo } from './scenario';
import { HarnessStack, stopAllStacks, type StackOptions } from './stack';

type StartScenario = (
	name: string,
	options: Omit<StackOptions, 'name'>,
) => Promise<{ s: Scenario; harness: HarnessStack }>;

/** Type argument for the `extend` call that adds `scenarioFixture`; Playwright cannot infer it. */
export interface ScenarioFixtures {
	scenario: StartScenario;
}

/** Playwright fixture that starts scenarios and, in its teardown, finishes them and stops every stack. */
export async function scenarioFixture(
	// eslint-disable-next-line no-empty-pattern
	{}: object,
	use: (start: StartScenario) => Promise<void>,
	testInfo: ScenarioTestInfo,
): Promise<void> {
	const scenarios: Scenario[] = [];
	await use(async (name, options) => {
		const harness = await HarnessStack.start({ ...options, name });
		const s = new Scenario(name, harness, testInfo.outputPath(name));
		scenarios.push(s);
		return { s, harness };
	});
	const failures: string[] = [];
	for (const s of scenarios) failures.push(...(await s.finish(testInfo)));
	await stopAllStacks();
	if (failures.length > 0) throw new Error(failures.join('; '));
}
