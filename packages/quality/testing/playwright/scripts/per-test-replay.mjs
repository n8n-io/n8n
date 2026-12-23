import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseLcov } from '@n8n/test-impact';

export function selectCases(cases, keys, hits) {
	if (
		!keys.length ||
		cases.some((c) => c.grouped || c.missing || c.attempts !== 1 || c.status !== 'passed')
	)
		return cases;
	const keep = new Set();
	for (const key of keys) {
		const ids = hits.get(key);
		const matched = cases.filter((c) => ids?.has(c.id));
		// Never count a lost function or spec as a saving.
		if (!matched.length) return cases;
		for (const c of matched) keep.add(c.id);
	}
	return cases.filter((c) => keep.has(c.id));
}

function main(dir, out) {
	const plan = JSON.parse(readFileSync(new URL('./per-test-plan.json', import.meta.url), 'utf8'));
	const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(
		(f) => f.isFile() && f.parentPath.endsWith('/by-spec'),
	);
	const read = (f) => readFileSync(resolve(f.parentPath, f.name), 'utf8');
	const manifests = files.filter((f) => f.name === 'cases.json');
	const cases = manifests.flatMap((f) => JSON.parse(read(f)));
	const hits = new Map(),
		backend = new Set(),
		frontend = new Set();
	const root = resolve('../../../..');
	const bySpec = new Map();
	for (const c of cases) {
		const file = c.file.replace('credentials/crud.spec.ts', 'credentials/credentials.spec.ts');
		const index = plan.suite.indexOf(file);
		assert(index >= 0, file);
		if (!bySpec.has(index)) bySpec.set(index, []);
		bySpec.get(index).push(c);
	}
	assert.equal(new Set(cases.map((c) => c.id)).size, cases.length, 'duplicate case IDs');
	for (const f of files.filter((f) => f.name.endsWith('.lcov'))) {
		const isBackend = f.name.endsWith('-backend.lcov');
		const raw = read(f);
		const id = raw.split('\n', 1)[0].slice(3).trim();
		if (id === '<boot>') continue;
		(isBackend ? backend : frontend).add(id);
		// Keep the same function-start locations as the paired replay.
		for (const rec of parseLcov(raw)) {
			const file = rec.file.startsWith(root + '/') ? relative(root, rec.file) : rec.file;
			if (!Object.hasOwn(plan.edges, file)) continue;
			for (const fn of rec.fns) {
				if (!fn.hits || !plan.edges[file][fn.line]) continue;
				const key = file + '#' + fn.line;
				if (!hits.has(key)) hits.set(key, new Set());
				hits.get(key).add(id);
			}
		}
	}
	const complete =
		bySpec.size === plan.suite.length && cases.length === 1221 && manifests.length === 20;
	for (const [index, group] of bySpec) {
		const source = readFileSync(group[0].file, 'utf8');
		const shared = /\b(?:beforeAll|afterAll|serial)\b/.test(source);
		const browser = group.some((c) => frontend.has(c.id)) || plan.browser.includes(index);
		for (const c of group) {
			c.grouped ||= shared;
			c.missing = !backend.has(c.id) || (browser && !frontend.has(c.id));
		}
	}
	const rows = plan.prs.map((pr) => {
		const indices = pr.specs === 'all' ? plan.suite.map((_, i) => i) : pr.specs;
		const before = [],
			after = [];
		const keys = new Map();
		for (const [file, lines] of Object.entries(pr.lines ?? {}))
			for (const line of lines) {
				for (const i of plan.edges[file][line]) {
					if (!keys.has(i)) keys.set(i, []);
					keys.get(i).push(file + '#' + line);
				}
			}
		for (const i of indices) {
			const group = bySpec.get(i) ?? [];
			before.push(...group);
			const relevant = pr.whole?.includes(i) ? [] : (keys.get(i) ?? []);
			after.push(...selectCases(group, relevant, hits));
		}
		const ms = (arr) => arr.reduce((n, c) => n + c.duration, 0);
		const selected = new Set(after.map((c) => c.id));
		return {
			pr: pr.id,
			specs: indices.length,
			before: before.length,
			after: after.length,
			saved: before.length - after.length,
			beforeMs: ms(before),
			afterMs: ms(after),
			savedMs: ms(before) - ms(after),
			omitted: before.filter((c) => !selected.has(c.id)).map((c) => c.id),
		};
	});
	const columns = Object.keys(rows[0]).filter((k) => k !== 'omitted');
	const totals = Object.fromEntries(
		columns.slice(1).map((k) => [k, rows.reduce((n, r) => n + r[k], 0)]),
	);
	const stats = {
		complete,
		shards: manifests.length,
		specs: bySpec.size,
		tests: cases.length,
		backend: backend.size,
		frontend: frontend.size,
		missing: cases.filter((c) => c.missing).length,
		passed: cases.filter((c) => c.status === 'passed').length,
		changed: rows.filter((r) => r.saved).length,
		totals,
	};
	mkdirSync(out, { recursive: true });
	writeFileSync(
		resolve(out, 'replay.json'),
		JSON.stringify({
			source: plan.source,
			pin: plan.pin,
			stats,
			rows,
			cases,
			hits: Object.fromEntries([...hits].map(([k, v]) => [k, [...v]])),
		}),
	);
	writeFileSync(
		resolve(out, 'replay.tsv'),
		[columns, ...rows.map((r) => columns.map((k) => r[k]))]
			.map((row) => row.join('\t'))
			.join('\n') + '\n',
	);
	console.log(stats);
	assert(
		complete && backend.size > 0 && frontend.size > 0 && hits.size > 0,
		'Incomplete collection; inspect replay.json',
	);
	assert.equal(rows.length, 100);
	assert.equal(totals.specs, 11843);
	assert.equal(totals.before, 51020);
	if (process.env.GITHUB_STEP_SUMMARY)
		appendFileSync(
			process.env.GITHUB_STEP_SUMMARY,
			[
				'### Per-test selection · 100 PRs',
				totals.before +
					' → ' +
					totals.after +
					' planned cases (' +
					totals.saved +
					' fewer, ' +
					((100 * totals.saved) / totals.before).toFixed(2) +
					'%). ' +
					stats.changed +
					' PRs changed.',
				(totals.savedMs / 60000).toFixed(1) +
					' minutes of summed case duration saved (' +
					((100 * totals.savedMs) / totals.beforeMs).toFixed(2) +
					'%), not wall-clock time.',
				stats.passed +
					' of ' +
					stats.tests +
					' passed. Retain full specs for shared setup, serial groups, retries, non-passes, missing attribution, AST or dependency matches and full-suite PRs. This estimates selection, not test independence.',
			].join('\n\n'),
		);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
	main(process.argv[2], process.argv[3]);
