#!/usr/bin/env node

/**
 * Fetches test duration metrics from Currents API for test orchestration.
 *
 * Usage:
 *   CURRENTS_API_KEY=<key> node packages/quality/testing/playwright/scripts/fetch-currents-metrics.mjs --project=nHHLA5
 *
 * Output: .github/test-metrics/playwright.json
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execSync } from 'child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '../../../../..');
const PLAYWRIGHT_DIR = path.join(ROOT_DIR, 'packages', 'quality', 'testing', 'playwright');
const OUTPUT_PATH = path.join(ROOT_DIR, '.github', 'test-metrics', 'playwright.json');

const CURRENTS_API = 'https://api.currents.dev/v1';
const DEFAULT_DURATION = 60000; // 1 minute default for new specs (accounts for container startup)

export async function fetchSpecPerformance(apiKey, projectId, group, signal) {
	const specs = [];
	// Pin the time window so runs that start between pages cannot change the ordering.
	const end = new Date();
	const url = new URL(`${CURRENTS_API}/projects/${projectId}/spec-files`);
	url.searchParams.set('limit', '50');
	url.searchParams.set('spec', 'tests/e2e/');
	if (group) url.searchParams.set('groups[]', group);
	url.searchParams.set('date_start', new Date(end.getTime() - 7 * 86_400_000).toISOString());
	url.searchParams.set('date_end', end.toISOString());

	for (let page = 0; page < 100; page++) {
		url.searchParams.set('page', page.toString());

		const res = await fetch(url, {
			headers: { Authorization: `Bearer ${apiKey}` },
			signal,
		});

		if (!res.ok) throw new Error(`API error: ${res.status}`);
		const { data } = await res.json();
		for (const item of data.list) {
			const duration = item.metrics.avgDuration;
			if (item.spec.startsWith('tests/e2e/') && Number.isFinite(duration) && duration > 0)
				specs.push(item);
		}
		if (data.nextPage === false) return specs;
		if (data.nextPage !== page + 1) throw new Error('Unexpected Currents pagination');
	}
	throw new Error('Too many Currents pages');
}

function getPlaywrightSpecs() {
	console.log('Getting specs from Playwright...');
	try {
		const output = execSync('pnpm playwright test --list --project="multi-main:e2e"', {
			cwd: PLAYWRIGHT_DIR,
			encoding: 'utf-8',
			stdio: ['pipe', 'pipe', 'pipe'],
		});
		const specs = new Set(
			[...output.matchAll(/› (tests\/e2e\/[^\s:]+\.spec\.ts)/g)].map((m) => m[1]),
		);
		console.log(`Found ${specs.size} specs in Playwright`);
		return specs;
	} catch (e) {
		console.warn('Warning: Could not get Playwright specs, skipping validation');
		return null;
	}
}

async function main() {
	const projectId = process.argv.find((a) => a.startsWith('--project='))?.split('=')[1];
	if (!projectId) throw new Error('Specify the Currents project with --project=<id>');
	const apiKey = process.env.CURRENTS_API_KEY;
	if (!apiKey) {
		console.error('CURRENTS_API_KEY required');
		process.exit(1);
	}

	delete process.env.CURRENTS_API_KEY;
	// The matrix already discovers the selected specs. Only the manual snapshot needs a list here.
	const livePath = process.argv
		.find((a) => a.startsWith('--live-output='))
		?.slice('--live-output='.length);
	const validSpecs = livePath ? undefined : getPlaywrightSpecs();
	const specMetrics = await fetchSpecPerformance(
		apiKey,
		projectId,
		livePath ? 'multi-main:e2e' : undefined,
		AbortSignal.timeout(livePath ? 5000 : 30000),
	);

	const output = {
		updatedAt: new Date().toISOString(),
		source: 'currents',
		projectId,
		specs: {},
	};

	const staleSpecs = [];
	for (const item of specMetrics) {
		// Skip specs not in Playwright (deleted/isolated)
		if (validSpecs && !validSpecs.has(item.spec)) {
			staleSpecs.push(item.spec);
			continue;
		}
		output.specs[item.spec] = {
			avgDuration: Math.max(1, Math.round(item.metrics.avgDuration)),
			testCount: item.metrics.suiteSize,
			flakyRate: Math.round(item.metrics.flakeRate * 10000) / 10000,
		};
	}

	// Add new specs not yet in Currents
	const newSpecs = [];
	if (validSpecs) {
		for (const spec of validSpecs) {
			if (!output.specs[spec]) {
				output.specs[spec] = { avgDuration: DEFAULT_DURATION, testCount: 0, flakyRate: 0 };
				newSpecs.push(spec);
			}
		}
	}

	const destination = livePath || OUTPUT_PATH;
	fs.mkdirSync(path.dirname(destination), { recursive: true });
	fs.writeFileSync(destination, JSON.stringify(output, null, 2) + '\n');

	console.log(`Wrote ${Object.keys(output.specs).length} specs`);
	if (staleSpecs.length) {
		console.log(`\nStale specs (in Currents but not Playwright):`);
		staleSpecs.forEach((s) => console.log(`  - ${s}`));
	}
	if (newSpecs.length) {
		console.log(
			`\nNew specs (in Playwright but not Currents, using ${DEFAULT_DURATION / 1000}s default):`,
		);
		newSpecs.forEach((s) => console.log(`  - ${s}`));
	}
}

if (import.meta.main) {
	main().catch((e) => {
		console.error(e.message);
		process.exitCode = 1;
	});
}
