import { readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';

import { z } from 'zod';

const errorsSchema = z.array(z.object({ message: z.string().optional() }));

const specSchema = z.object({
	tests: z.array(
		z.object({
			status: z.string(),
			results: z.array(
				z.object({
					status: z.string().optional(),
					errors: errorsSchema,
					attachments: z.array(z.object({ name: z.string(), body: z.string().optional() })),
				}),
			),
		}),
	),
});

type Spec = z.infer<typeof specSchema>;
type Result = Spec['tests'][number]['results'][number];

interface Suite {
	specs: Spec[];
	suites?: Suite[];
}

const suiteSchema: z.ZodType<Suite> = z.lazy(() =>
	z.object({ specs: z.array(specSchema), suites: z.array(suiteSchema).optional() }),
);

const reportSchema = z.object({
	suites: z.array(suiteSchema),
	errors: errorsSchema,
	stats: z.object({ expected: z.number() }),
});

const recordSchema = z.object({
	failedChecks: z.array(z.string()).default([]),
	error: z.string().optional(),
	stopError: z.string().optional(),
});

const firstLine = (text: string): string => stripVTControlCharacters(text).split('\n')[0];

const specsOf = (suite: Suite): Spec[] => [
	...suite.specs,
	...(suite.suites ?? []).flatMap(specsOf),
];

function recordedReasons(result: Result): string[] {
	const body = result.attachments.find(({ name }) => name === 'scenario')?.body ?? '';
	try {
		const { failedChecks, error, stopError } = recordSchema.parse(
			JSON.parse(Buffer.from(body, 'base64').toString('utf8')),
		);
		return [...failedChecks, error, stopError].filter((reason) => reason !== undefined);
	} catch {
		return [];
	}
}

/** The run number with the suffix of its output folder, which Playwright counts from the second run. */
const runLabel = (index: number): string =>
	index === 0 ? 'run 1' : `run ${index + 1} (repeat${index})`;

function failureReason(result: Result | undefined): string {
	const recorded = result ? recordedReasons(result) : [];
	const reasons =
		recorded.length > 0
			? recorded
			: [result?.errors[0]?.message ?? result?.status ?? 'did not run'];
	return reasons.map(firstLine).join('; ');
}

export interface ReportSummary {
	passed: number;
	failures: string[];
}

/** Counts the passed runs in a Playwright JSON report and gives one line for each run that did not pass. */
export function readReport(file: string): ReportSummary {
	try {
		const { suites, errors, stats } = reportSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
		const runFailures = suites
			.flatMap(specsOf)
			.flatMap(({ tests }) =>
				tests.flatMap(({ status, results }, index) =>
					status === 'expected' ? [] : [`${runLabel(index)}: ${failureReason(results.at(-1))}`],
				),
			);
		const otherErrors = errors.map(({ message }) => firstLine(message ?? 'unknown error'));
		return { passed: stats.expected, failures: [...runFailures, ...otherErrors] };
	} catch {
		return { passed: 0, failures: ['no readable Playwright report'] };
	}
}
