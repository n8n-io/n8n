import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import type { Scenario } from './manifest';
import {
	imageSchema,
	loadManifest,
	MANIFEST_PATH,
	PLAYWRIGHT_DIR,
	runnersImage,
	SPEC_DIR,
} from './manifest';
import { readReport } from './report';
import type { Variant } from '../scenario';

const USAGE = `Usage: pnpm scenarios [scenario ...] [--runs N] [--variant before|after]
       [--after-image IMAGE] [--out DIR] [--manifest FILE] [--playwright-dir DIR]`;

interface RunOptions {
	scenarios: string[];
	runs: number;
	variants: Variant[];
	afterImage?: string;
	out: string;
	manifest: string;
	playwrightDir: string;
}

export function parseRunArgs(argv: string[], now = new Date()): RunOptions {
	const { values, positionals } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			runs: { type: 'string', default: '5' },
			variant: { type: 'string' },
			'after-image': { type: 'string' },
			out: { type: 'string' },
			manifest: { type: 'string', default: MANIFEST_PATH },
			'playwright-dir': { type: 'string', default: PLAYWRIGHT_DIR },
		},
	});
	const runs = Number(values.runs);
	if (!Number.isInteger(runs) || runs < 1)
		throw new Error(`--runs must be a positive integer\n${USAGE}`);
	if (values.variant !== undefined && values.variant !== 'before' && values.variant !== 'after') {
		throw new Error(`--variant must be before or after\n${USAGE}`);
	}
	const afterImage = values['after-image'];
	if (afterImage !== undefined && !imageSchema.safeParse(afterImage).success) {
		throw new Error(`--after-image must look like n8nio/n8n:<tag>\n${USAGE}`);
	}
	return {
		scenarios: positionals,
		runs,
		variants: values.variant ? [values.variant] : ['before', 'after'],
		afterImage,
		out: resolve(
			values.out ??
				join(tmpdir(), 'fault-harness-results', now.toISOString().replace(/[:.]/g, '-')),
		),
		manifest: values.manifest,
		playwrightDir: values['playwright-dir'],
	};
}

interface Row {
	name: string;
	variant: Variant;
	image: string;
	passed: number;
	total: number;
	note?: 'no image' | 'image missing';
	exitCode?: number | null;
	failures?: string[];
}

const exitedBadly = (row: Row) => row.exitCode !== undefined && row.exitCode !== 0;

export function runFailed(rows: Row[]): boolean {
	return rows.some(
		(row) =>
			row.note === 'image missing' || (!row.note && (row.passed !== row.total || exitedBadly(row))),
	);
}

export function formatTable(rows: Row[]): string {
	return [
		'scenario | variant | image | passed',
		...rows.flatMap((r) => [
			`${r.name} | ${r.variant} | ${r.image} | ${r.note ?? `${r.passed}/${r.total}`}${exitedBadly(r) ? ` (exit ${r.exitCode})` : ''}`,
			...(r.failures ?? []).map((failure) => `  ${failure}`),
		]),
	].join('\n');
}

function pullImage(image: string): boolean {
	console.log(`pulling ${image}`);
	return spawnSync('docker', ['pull', image], { stdio: 'inherit' }).status === 0;
}

function ensureImage(image: string): boolean {
	return (
		spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status === 0 ||
		pullImage(image)
	);
}

/** Pulls the image and its runners image over any local copy, because a tag such as `nightly` moves. A `local` tag exists only on this machine. */
export function refreshImage(image: string): void {
	const names = image.endsWith(':local') ? [] : [image, runnersImage(image)];
	for (const name of names) {
		if (!pullImage(name)) console.warn(`could not pull ${name}, a local copy can be out of date`);
	}
}

/** The image a variant runs on; `afterImage` replaces only an `after` image that the scenario has. */
export const variantImage = (
	scenario: Scenario,
	variant: Variant,
	afterImage?: string,
): string | null =>
	variant === 'after' && scenario.after ? (afterImage ?? scenario.after) : scenario[variant];

export const variantEnv = (
	image: string,
	variant: Variant,
	report: string,
	scenarioEnv?: Record<string, string>,
): NodeJS.ProcessEnv => ({
	...process.env,
	...scenarioEnv,
	TEST_IMAGE_N8N: image,
	TEST_IMAGE_TASK_RUNNER: runnersImage(image),
	FAULT_HARNESS_VARIANT: variant,
	PLAYWRIGHT_JSON_OUTPUT_NAME: report,
});

function main() {
	const options = parseRunArgs(process.argv.slice(2));
	const manifest = loadManifest(options.manifest, join(options.playwrightDir, SPEC_DIR));
	const selected = options.scenarios.length ? options.scenarios : Object.keys(manifest);
	const unknown = selected.filter((name) => !manifest[name]);
	if (unknown.length) {
		console.error(
			`unknown scenario ${unknown.join(', ')}; known: ${Object.keys(manifest).join(', ')}`,
		);
		process.exit(2);
	}

	if (options.afterImage && options.variants.includes('after')) refreshImage(options.afterImage);

	mkdirSync(options.out, { recursive: true });
	const rows: Row[] = [];
	for (const name of selected) {
		const scenario = manifest[name];
		for (const variant of options.variants) {
			const image = variantImage(scenario, variant, options.afterImage);
			const total = options.runs;
			if (!image) {
				rows.push({ name, variant, image: '-', passed: 0, total: 0, note: 'no image' });
				continue;
			}
			if (!ensureImage(image) || !ensureImage(runnersImage(image))) {
				rows.push({ name, variant, image, passed: 0, total, note: 'image missing' });
				continue;
			}
			const report = join(options.out, `${name}.${variant}.json`);
			rmSync(report, { force: true });
			console.log(`\n== ${name} ${variant} (${image}) x${total}`);
			const { status } = spawnSync(
				'npx',
				[
					'playwright',
					'test',
					'--project=fault-harness',
					'--reporter=line,json',
					`--repeat-each=${total}`,
					`--output=${join(options.out, `${name}.${variant}`)}`,
					join(SPEC_DIR, scenario.spec),
				],
				{
					cwd: options.playwrightDir,
					stdio: 'inherit',
					env: variantEnv(image, variant, report, scenario.env),
				},
			);
			rows.push({ name, variant, image, total, exitCode: status, ...readReport(report) });
		}
	}

	console.log(`\nResults in ${options.out}\n\n${formatTable(rows)}`);
	process.exit(runFailed(rows) ? 1 : 0);
}

if (require.main === module) main();
