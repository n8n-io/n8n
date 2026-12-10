#!/usr/bin/env node
/**
 * Ratchet guard for the import graph of `editor-ui/src`. It stops two kinds of new debt:
 *
 * - an import that is part of an import cycle at load time
 * - an import from one feature of `src/features` to a different feature
 *
 * `src` has a backlog of both, so the check fails only on what is not in
 * `.feature-boundaries-baseline.json`. The baseline holds each import that is part of a cycle, and
 * the number of imports for each pair of features. A number does not change when a file moves
 * inside its feature.
 *
 * dependency-cruiser makes the graph (`.dependency-cruiser.cjs`). `feature-boundaries.mjs` holds
 * the rules.
 *
 *   node scripts/check-feature-boundaries.mjs           fail on an entry above the baseline
 *   node scripts/check-feature-boundaries.mjs --write   write the current graph as the baseline
 *   node scripts/check-feature-boundaries.mjs --lower   lower the baseline, and never raise it
 *
 * The nightly `util-update-boundaries-baseline.yml` runs `--lower`. Nothing raises the baseline
 * automatically.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	compare,
	crossFeatureImports,
	findCycle,
	lower,
	measure,
	runtimeGraph,
	serialize,
} from './feature-boundaries.mjs';

const editorUiDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const baselineFile = join(editorUiDir, '.feature-boundaries-baseline.json');
const BASELINE = 'packages/frontend/editor-ui/.feature-boundaries-baseline.json';

/** A pair of features can have many imports. The message shows this many of them. */
const MAX_LISTED_IMPORTS = 20;

const mode = process.argv.includes('--write')
	? 'write'
	: process.argv.includes('--lower')
		? 'lower'
		: 'check';

function cruise() {
	const result = spawnSync(
		'pnpm',
		['exec', 'depcruise', 'src', '--config', '.dependency-cruiser.cjs', '--output-type', 'json'],
		// The graph of `src` is approximately 10 MB of JSON.
		{ cwd: editorUiDir, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 },
	);

	let modules;
	try {
		modules = JSON.parse(result.stdout).modules;
	} catch {
		modules = undefined;
	}

	if (result.status !== 0 || !Array.isArray(modules)) {
		console.error(
			`Could not read the output of dependency-cruiser (exit code ${result.status}).\n` +
				`${result.error?.message ?? ''}${result.stderr ?? ''}${(result.stdout ?? '').slice(0, 2000)}`,
		);
		process.exit(2);
	}

	// dependency-cruiser does not fail when it finds no compiler for a file type. It reads no
	// import from those files, and the check then passes on an empty graph.
	for (const [extension, compiler] of [
		['.ts', 'typescript'],
		['.vue', '@vue/compiler-sfc'],
	]) {
		const hasImports = modules.some(
			({ source, dependencies }) => source.endsWith(extension) && dependencies.length > 0,
		);
		if (!hasImports) {
			console.error(
				`dependency-cruiser read no import from a \`${extension}\` file, so it did not find \`${compiler}\`. Run \`pnpm install\`.`,
			);
			process.exit(2);
		}
	}

	return modules;
}

const total = (pairs) => Object.values(pairs).reduce((sum, count) => sum + count, 0);

const describe = ({ cycles, crossFeatureImports: pairs }) =>
	`${cycles.length} imports in cycles, ${total(pairs)} imports between features in ${Object.keys(pairs).length} feature pairs`;

const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

function reportFailure(modules, { newCycles, grown }) {
	const lines = ['', `Feature boundaries check failed. The baseline is ${BASELINE}.`];
	const annotations = [];

	if (newCycles.length > 0) {
		const graph = runtimeGraph(modules);
		lines.push('', `New import cycle (${plural(newCycles.length, 'import')} not in the baseline):`);

		for (const edge of newCycles) {
			const [from, to] = edge.split(' -> ');
			const cycle = findCycle(graph, from, to)?.join(' -> ') ?? edge;
			lines.push(`  ${edge}`, `    cycle: ${cycle}`);
			annotations.push({
				file: `packages/frontend/editor-ui/${from}`,
				title: 'New import cycle',
				text: `The import of ${to} is part of an import cycle: ${cycle}`,
			});
		}

		lines.push(
			'  How to fix: move the code that the files share to a file that imports none of them.',
			'  If the import needs only types, use `import type`. A dynamic `import()` also breaks the cycle.',
		);
	}

	if (grown.length > 0) {
		const imports = crossFeatureImports(modules);
		lines.push(
			'',
			`New import between features (${plural(grown.length, 'feature pair')} above the baseline):`,
		);

		for (const { pair, count, allowed } of grown) {
			const listed = imports.get(pair) ?? [];
			lines.push(`  ${pair}: ${plural(count, 'import')}, and the baseline allows ${allowed}`);
			for (const edge of listed.slice(0, MAX_LISTED_IMPORTS)) lines.push(`    ${edge}`);
			if (listed.length > MAX_LISTED_IMPORTS) {
				lines.push(`    … and ${listed.length - MAX_LISTED_IMPORTS} more`);
			}
			annotations.push({
				title: 'New import between features',
				text: `${pair} has ${plural(count, 'import')}, and the baseline allows ${allowed}. A feature must not import a different feature.`,
			});
		}

		lines.push(
			'  The list shows each import of the pair. The new import is in a file that you changed.',
			'  How to fix: a feature must not import a different feature. Move the shared code to',
			'  `src/features/shared` or to a platform package (for example `@n8n/stores` or',
			'  `@n8n/composables`), or let the shell connect the two features.',
		);
	}

	lines.push(
		'',
		'If you only moved or renamed a file that is part of a known cycle, run `pnpm feature-boundaries:baseline` and commit the result.',
		'Re-check with `pnpm feature-boundaries:check`.',
	);
	console.error(lines.join('\n'));

	if (process.env.GITHUB_ACTIONS) {
		for (const { file, title, text } of annotations) {
			console.log(`::error ${file ? `file=${file},` : ''}title=${title}::${text}`);
		}
	}
}

const modules = cruise();
const current = measure(modules);

if (mode === 'write') {
	writeFileSync(baselineFile, serialize(current));
	console.log(`Wrote baseline: ${describe(current)}.`);
	process.exit(0);
}

const baseline = JSON.parse(readFileSync(baselineFile, 'utf8'));
const difference = compare(baseline, current);

console.log(`editor-ui feature boundaries: ${describe(current)}.`);
console.log(`Baseline: ${describe(baseline)}.`);

if (difference.newCycles.length > 0 || difference.grown.length > 0) {
	reportFailure(modules, difference);
	if (mode === 'lower') console.error('\nThe baseline is not raised. Fix the regression.');
	process.exit(1);
}

const below = difference.fixedCycles.length + difference.shrunk.length;

if (mode === 'lower') {
	if (below > 0) writeFileSync(baselineFile, serialize(lower(baseline, current)));
	console.log(
		below > 0
			? `Lowered ${plural(below, 'baseline entry').replace('entrys', 'entries')}.`
			: 'Baseline unchanged.',
	);
} else if (below > 0) {
	console.log(
		`\nNice — ${plural(below, 'baseline entry').replace('entrys', 'entries')} can go down.\n` +
			'Run `pnpm feature-boundaries:lower` to lock in the win.',
	);
}

process.exit(0);
