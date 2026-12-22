/**
 * The last check result of one example, for the line at the top of an open example. It reads the
 * runs of the model the agent uses in the finished comparisons.
 */
import type { ModelComparisonReport } from '@n8n/api-types';

export type ExampleResult =
	| { kind: 'reached'; comparisonId: string }
	| { kind: 'notReached'; since: string; comparisonId: string };

function baselineReached(report: ModelComparisonReport, threadId: string): boolean | null {
	const row = report.cases.find((item) => item.originalThreadId === threadId);
	const runs = row?.byModel[report.baselineModelKey];
	if (!runs?.length) return null;
	const graded = runs.filter((run) => run.verdict !== null);
	if (!graded.length) return null;
	return graded.every((run) => run.verdict === 'achieved');
}

export function exampleLastResult(
	threadId: string,
	reports: ModelComparisonReport[],
): ExampleResult | null {
	const results = reports
		.filter((report) => report.status === 'completed')
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
		.flatMap((report) => {
			const reached = baselineReached(report, threadId);
			return reached === null ? [] : [{ report, reached }];
		});
	const [latest] = results;
	if (!latest) return null;
	if (latest.reached) return { kind: 'reached', comparisonId: latest.report.id };

	// The first check of the run of failures that ends with the newest one.
	let since = latest.report;
	for (const result of results) {
		if (result.reached) break;
		since = result.report;
	}
	return { kind: 'notReached', since: since.createdAt, comparisonId: latest.report.id };
}
