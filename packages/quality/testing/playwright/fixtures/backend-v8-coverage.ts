import type { Fixtures } from '@playwright/test';
import { request } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
	BACKEND_BOOT_DIR,
	BACKEND_BY_SPEC_DIR,
	COVERAGE_ENABLED,
	slugify,
	specId,
} from '../coverage-options';

export type BackendCoverage = {
	beforeRestart: () => Promise<void>;
	afterRestart: () => Promise<void>;
};
type BackendCoverageTestFixtures = {
	backendCoverage: BackendCoverage | undefined;
	mainUrls: string[];
};
type BackendCoverageWorkerFixtures = { backendUrl: string };

let warnedMultiMain = false;
let warnedHookError = false;

/**
 * Per-spec BACKEND V8 coverage (DEVP-370).
 *
 * The frontend fixture (`v8-coverage.ts`) collects the browser's `page.coverage`
 * per spec; this is its server-side counterpart. Around each test it brackets a
 * coverage window on the n8n main via the test-only `/rest/e2e/coverage` hook:
 * `start` (reset window) before the test, `take` (this spec's window) after, then
 * writes the raw V8 `{result}` to `BACKEND_BY_SPEC_DIR/<slug>/` exactly like the
 * frontend fixture writes browser raws. The first `start` on a container also
 * returns the coverage of its boot, which goes to `BACKEND_BOOT_DIR`.
 * `emit-spec-backend-lcovs` later resolves
 * these to repo `.ts` source and the impact map gains backend rows, so a backend
 * change (e.g. an If-node edit) scopes E2E instead of running the whole suite.
 *
 * Auto fixture so it also covers API-only tests (no page). No-op unless
 * COVERAGE_ENABLED — normal runs pay nothing, and any hook/IO failure is
 * swallowed (fail-open: a missing backend raw just means no backend rows, never
 * a failed test or a skipped spec).
 *
 * SINGLE-WORKER ONLY: precise coverage is process-global, so the start→take
 * window is attributable to one spec only when specs don't run concurrently.
 * The coverage project runs `--workers=1`; do not parallelise it.
 */
export const backendV8CoverageFixtures: Fixtures<
	BackendCoverageTestFixtures,
	BackendCoverageWorkerFixtures
> = {
	// Tests that restart the main close the current window and open a new one after readiness.
	backendCoverage: [
		async ({ backendUrl, mainUrls }, use, testInfo) => {
			// Target the main directly via backendUrl (always set for a container run);
			// mainUrls is only populated for multi-main and is used here just to warn.
			if (!COVERAGE_ENABLED || !backendUrl) {
				await use(undefined);
				return;
			}
			if (mainUrls.length > 1 && !warnedMultiMain) {
				warnedMultiMain = true;
				console.warn(
					`backend coverage: ${mainUrls.length} mains detected — attributing main-1 only ` +
						'(DEVP-370 phase 1; multi-main union deferred).',
				);
			}

			await collectBackendCoverage(
				backendUrl,
				specId(testInfo),
				`${testInfo.testId}-${testInfo.retry}`,
				use,
			);
		},
		{ auto: true },
	],
};

/**
 * POST to a coverage hook on a new connection. A connection kept open from
 * `start` can be closed by the server's keep-alive timeout as `take` reuses it,
 * which fails `take` with "socket hang up".
 */
async function postHook(baseURL: string, path: string) {
	await using ctx = await request.newContext({ baseURL });
	const res = await ctx.post(path);
	const { data } = (await res.json()) as {
		data?: { success?: boolean; boot?: boolean | unknown[]; result?: unknown[] };
	};
	if (res.status() < 200 || res.status() >= 300 || data?.success !== true) {
		throw new Error(`${path} failed (HTTP ${res.status()})`);
	}
	return data;
}

function warnOnce(error: unknown) {
	if (warnedHookError) return;
	warnedHookError = true;
	console.warn(`backend coverage: ${String(error)}`);
}

export async function collectBackendCoverage(
	backendUrl: string,
	spec: string,
	testId: string,
	use: (value: BackendCoverage | undefined) => Promise<void>,
) {
	const specDir = join(BACKEND_BY_SPEC_DIR, slugify(spec));
	let active = false;
	let part = 0;

	function writeRaw(dir: string, result: unknown[], kind: string) {
		mkdirSync(dir, { recursive: true });
		const name = `raw-${slugify(testId)}-${part}-${kind}.json`;
		writeFileSync(join(dir, name), JSON.stringify({ result }));
	}

	async function start() {
		active = false;
		part++;
		try {
			const { boot } = await postHook(backendUrl, '/rest/e2e/coverage/start');
			if (Array.isArray(boot) && boot.length) writeRaw(BACKEND_BOOT_DIR, boot, 'boot');
			active = true;
		} catch (error) {
			warnOnce(error);
		}
	}

	async function take() {
		if (!active) return;
		active = false;
		try {
			const { boot, result } = await postHook(backendUrl, '/rest/e2e/coverage/take');
			if (!Array.isArray(result) || !result.length) throw new Error('Empty coverage window');
			// If the process changed without a boundary, the window includes startup.
			if (boot === true) {
				writeRaw(BACKEND_BOOT_DIR, result, 'mixed');
				return;
			}
			writeRaw(specDir, result, 'test');
			writeFileSync(join(specDir, '.spec'), spec);
		} catch (error) {
			warnOnce(error);
		}
	}

	await start();
	await use({ beforeRestart: take, afterRestart: start });
	await take();
}
