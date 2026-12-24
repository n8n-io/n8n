/**
 * Renders the `master` baseline for `test-visual-baseline.yml` into
 * REFERENCE_DIR, with the JSON report beside the screenshots.
 *
 * The output `complete` is `true` only when every story rendered. A baseline
 * with gaps would show the missing screenshots as new on every PR, so the
 * workflow uploads only a complete baseline. Without one, PR jobs render
 * their base.
 *
 * Env: REFERENCE_DIR. Output: `complete`.
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { ensureEnvVar, writeGithubOutput } from '../github-helpers.mjs';
import { BASE_REPORT, isCompleteRender, readReport, runVisualTests } from './compare-visual.mjs';

export async function main() {
	const referenceDir = ensureEnvVar('REFERENCE_DIR');
	const reportFile = path.join(referenceDir, BASE_REPORT);
	mkdirSync(referenceDir, { recursive: true });
	// `-u` goes last, because it reads the next word as its value.
	const { code, unhandledErrors } = await runVisualTests(process.cwd(), referenceDir, reportFile, [
		'-u',
	]);
	const complete = code === 0 && !unhandledErrors && isCompleteRender(readReport(reportFile));
	if (!complete) {
		console.log(
			`::warning::Some stories did not render (exit code ${code}). The workflow uploads no baseline, so PRs render their base.`,
		);
	}
	writeGithubOutput({ complete: String(complete) });
}

if (import.meta.url === `file://${process.argv[1]}`) {
	await main();
}
