import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { withTimeout } from '@n8n/utils/promise/with-timeout';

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

const TEARDOWN_MS = 60_000;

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

	/** Limits the body to the test timeout and extends the test, so a late body still leaves its logs and record. */
	async run(
		testInfo: {
			readonly timeout: number;
			setTimeout(timeoutMs: number): void;
			attach(name: string, options: { body: string; contentType: string }): Promise<void>;
		},
		body: () => Promise<void>,
	) {
		const errors: unknown[] = [];
		const bodyMs = testInfo.timeout;
		if (bodyMs > 0) testInfo.setTimeout(2 * bodyMs + TEARDOWN_MS);
		try {
			const finished = body();
			await (bodyMs > 0
				? withTimeout(
						finished,
						bodyMs,
						() => new Error(`scenario body did not finish in ${bodyMs}ms`),
					)
				: finished);
		} catch (error) {
			errors.push(error);
			this.result.error = message(error);
			await this.collectLogs().catch((logError: unknown) => {
				this.result.logsError = message(logError);
			});
		}
		try {
			await this.harness.stop();
		} catch (error) {
			errors.push(error);
			this.result.stopError = message(error);
		}
		const failed = (this.result.failedChecks as string[] | undefined) ?? [];
		if (errors.length === 0 && failed.length > 0)
			errors.push(new Error(`failed checks: ${failed.join('; ')}`));
		this.result.scenarioMs = Date.now() - this.started;
		this.result.timeline = this.timeline;
		await testInfo.attach('scenario', {
			body: JSON.stringify(this.result, null, 2),
			contentType: 'application/json',
		});
		if (errors.length > 0) throw errors[0];
	}
}
