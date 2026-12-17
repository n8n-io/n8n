#!/usr/bin/env node

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const PLAYWRIGHT_DIR = path.resolve(import.meta.dirname, '..');
const SNAPSHOT = path.resolve(PLAYWRIGHT_DIR, '../../../../.github/test-metrics/playwright.json');

export async function fetchSpecPerformance(apiKey, projectId, group, signal) {
	const specs = {};
	// Use the same seven-day window for every page.
	const end = new Date();
	const url = new URL(`https://api.currents.dev/v1/projects/${projectId}/spec-files`);
	url.searchParams.set('limit', '50');
	url.searchParams.set('spec', 'tests/e2e/');
	if (group) url.searchParams.set('groups[]', group);
	url.searchParams.set('date_start', new Date(end.getTime() - 7 * 86_400_000).toISOString());
	url.searchParams.set('date_end', end.toISOString());

	for (let page = 0; page < 100; page++) {
		url.searchParams.set('page', String(page));
		const res = await fetch(url, {
			headers: { Authorization: `Bearer ${apiKey}` },
			signal,
		});
		if (!res.ok) throw new Error(`Currents API error: ${res.status}`);

		const { data } = await res.json();
		for (const { spec, metrics } of data.list) {
			if (!spec.startsWith('tests/e2e/')) continue;
			// Missing measurements must not override the saved duration or the planner's default.
			if (!Number.isFinite(metrics.avgDuration) || metrics.avgDuration <= 0) continue;
			specs[spec] = {
				avgDuration: Math.max(1, Math.round(metrics.avgDuration)),
				testCount: metrics.suiteSize,
				flakyRate: Math.round(metrics.flakeRate * 10000) / 10000,
			};
		}
		if (data.nextPage === false) return specs;
		if (data.nextPage !== page + 1) throw new Error('Unexpected Currents pagination');
	}
	throw new Error('Too many Currents pages');
}

async function main() {
	const { values } = parseArgs({
		options: { project: { type: 'string' }, 'live-output': { type: 'string' } },
	});
	const projectId = values.project;
	const livePath = values['live-output'];
	const apiKey = process.env.CURRENTS_API_KEY;
	if (!projectId) throw new Error('Specify the Currents project with --project=<id>');
	if (!apiKey) throw new Error('CURRENTS_API_KEY required');

	const specs = await fetchSpecPerformance(
		apiKey,
		projectId,
		livePath ? 'multi-main:e2e' : undefined,
		AbortSignal.timeout(livePath ? 5000 : 30000),
	);
	// Keep deleted specs out of the committed snapshot. CI selects runnable specs separately.
	if (!livePath) {
		for (const spec of Object.keys(specs)) {
			if (!existsSync(path.join(PLAYWRIGHT_DIR, spec))) delete specs[spec];
		}
	}

	const destination = livePath || SNAPSHOT;
	const output = { updatedAt: new Date().toISOString(), source: 'currents', projectId, specs };
	mkdirSync(path.dirname(destination), { recursive: true });
	writeFileSync(destination, JSON.stringify(output, null, 2) + '\n');
	console.log(`Wrote ${Object.keys(specs).length} specs`);
}

if (import.meta.main) {
	main().catch((error) => {
		console.error(error.message);
		process.exitCode = 1;
	});
}
