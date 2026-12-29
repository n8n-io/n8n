import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { logs } from './process';
import type { HarnessStack } from './stack';

export type Variant = 'before' | 'after';

export const variant = (): Variant =>
	process.env.FAULT_HARNESS_VARIANT === 'before' ? 'before' : 'after';

interface Expectation {
	describe: string;
	test: (actual: unknown) => boolean;
}

export const is = (expected: unknown): Expectation => ({
	describe: `is ${JSON.stringify(expected)}`,
	test: (actual) => isDeepStrictEqual(actual, expected),
});

export const isNot = (unexpected: unknown): Expectation => ({
	describe: `is not ${JSON.stringify(unexpected)}`,
	test: (actual) => !isDeepStrictEqual(actual, unexpected),
});

export const below = (limit: number): Expectation => ({
	describe: `is below ${limit}`,
	test: (actual) => typeof actual === 'number' && actual < limit,
});

export const atMost = (limit: number): Expectation => ({
	describe: `is at most ${limit}`,
	test: (actual) => typeof actual === 'number' && actual <= limit,
});

export const includes = (item: unknown): Expectation => ({
	describe: `includes ${JSON.stringify(item)}`,
	test: (actual) =>
		(Array.isArray(actual) && actual.some((value) => isDeepStrictEqual(value, item))) ||
		(typeof actual === 'string' && typeof item === 'string' && actual.includes(item)),
});

export const excludes = (item: unknown): Expectation => ({
	describe: `excludes ${JSON.stringify(item)}`,
	test: (actual) =>
		(Array.isArray(actual) || typeof actual === 'string') && !includes(item).test(actual),
});

export const anything: Expectation = { describe: 'is anything', test: () => true };

type Check = [label: string, actual: unknown, expected: Expectation];

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export interface ScenarioTestInfo {
	readonly error?: { message?: string };
	outputPath(...segments: string[]): string;
	attach(name: string, options: { body: string; contentType: string }): Promise<void>;
}

export class Scenario {
	readonly variant: Variant = variant();

	readonly result: Record<string, unknown>;

	private readonly started = Date.now();

	private readonly timeline: Array<{ step: string; ms: number; note?: unknown }> = [];

	constructor(
		readonly name: string,
		readonly harness: Pick<HarnessStack, 'n8nContainers' | 'stop'>,
		private readonly outputDir: string,
	) {
		this.result = {
			scenario: name,
			variant: this.variant,
			image: process.env.TEST_IMAGE_N8N ?? 'n8nio/n8n:local',
		};
	}

	mark(step: string, note?: unknown) {
		this.timeline.push({ step, ms: Date.now() - this.started, note });
	}

	async step<T>(label: string, action: () => Promise<T>): Promise<T> {
		const value = await action();
		this.mark(label);
		return value;
	}

	/** Resolves with the key of the first promise that settles successfully. */
	async race<K extends string>(label: string, entries: Record<K, Promise<unknown>>): Promise<K> {
		const winner = await Promise.any(
			(Object.entries(entries) as Array<[K, Promise<unknown>]>).map(async ([key, promise]) => {
				await promise;
				return key;
			}),
		);
		this.mark(label, winner);
		return winner;
	}

	set(values: Record<string, unknown>) {
		Object.assign(this.result, values);
	}

	/** Runs the checks for this variant, adds the failures to those of earlier calls and returns the new ones. */
	verify(checks: Partial<Record<Variant | 'always', Check[]>>): string[] {
		const failed = [...(checks.always ?? []), ...(checks[this.variant] ?? [])]
			.filter(([, actual, expected]) => !expected.test(actual))
			.map(
				([label, actual, expected]) => `${label}: ${JSON.stringify(actual)} ${expected.describe}`,
			);
		const earlier = (this.result.failedChecks as string[] | undefined) ?? [];
		this.result.failedChecks = [...earlier, ...failed];
		return failed;
	}

	/** Writes every n8n container log to the output dir and returns them by name; throws when one fails. */
	async collectLogs(): Promise<Record<string, string>> {
		const out: Record<string, string> = {};
		const unsaved: string[] = [];
		const dir = join(this.outputDir, 'logs');
		mkdirSync(dir, { recursive: true });
		for (const { name, container } of this.harness.n8nContainers()) {
			try {
				out[name] = await logs(container);
				writeFileSync(join(dir, `${name}.log`), out[name]);
			} catch (error) {
				unsaved.push(`${name}: ${message(error)}`);
			}
		}
		if (unsaved.length > 0) throw new Error(`logs not saved: ${unsaved.join('; ')}`);
		return out;
	}

	/** Saves the logs, stops the stack and attaches the record; returns what failed besides the test itself. */
	async finish(testInfo: Pick<ScenarioTestInfo, 'error' | 'attach'>): Promise<string[]> {
		// A test body that timed out still runs and can add to `result` while the stack stops.
		const record: Record<string, unknown> = { ...this.result, timeline: [...this.timeline] };
		const failures = ((record.failedChecks as string[] | undefined) ?? []).map(
			(check) => `failed check: ${check}`,
		);
		if (testInfo.error) record.error = testInfo.error.message;
		try {
			await this.collectLogs();
		} catch (error) {
			record.logsError = message(error);
		}
		try {
			await this.harness.stop();
		} catch (error) {
			record.stopError = message(error);
			failures.push(`the stack did not stop: ${message(error)}`);
		}
		record.scenarioMs = Date.now() - this.started;
		await testInfo.attach('scenario', {
			body: JSON.stringify(record, null, 2),
			contentType: 'application/json',
		});
		return failures;
	}
}
