import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';

import { N8N_COMMIT } from './n8n-commit';
import { EVAL_RESULTS_SCHEMA_VERSION } from './schema';

interface EvalResultsBody {
	timestamp: string;
	duration: number;
	totalRuns: number;
	testCases: object[];
}

/**
 * Writes `eval-results.json` to `outputDir` and returns its path. All writers use this
 * function, so each file has the format version and the n8n commit.
 *
 * It does not check the results against `./schema`: a mismatch must not make a finished
 * run lose its results. The tests do that check.
 */
export function writeEvalResultsFile(outputDir: string, results: EvalResultsBody): string {
	mkdirSync(outputDir, { recursive: true });
	const jsonPath = join(outputDir, 'eval-results.json');
	const file = {
		schemaVersion: EVAL_RESULTS_SCHEMA_VERSION,
		n8nCommit: N8N_COMMIT,
		...results,
	};
	writeFileSync(jsonPath, JSON.stringify(file, null, 2));
	return jsonPath;
}
