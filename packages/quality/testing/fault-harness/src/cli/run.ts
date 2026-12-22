import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { z } from 'zod';

import { loadManifest, MANIFEST_PATH, PLAYWRIGHT_DIR, runnersImage, SPEC_DIR } from './manifest';
import type { Variant } from '../scenario';
import { hasLicence } from '../timeouts';

const USAGE = `Usage: pnpm scenarios [scenario ...] [--runs N] [--variant before|after]
       [--out DIR] [--manifest FILE] [--playwright-dir DIR]`;

interface RunOptions {
	scenarios: string[];
	runs: number;
	variants: Variant[];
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
	return {
		scenarios: positionals,
		runs,
		variants: values.variant ? [values.variant] : ['before', 'after'],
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
	note?: 'no image' | 'image missing' | 'needs licence';
	exitCode?: number | null;
}

const exitedBadly = (row: Row) => row.exitCode !== undefined && row.exitCode !== 0;

export function runFailed(rows: Row[]): boolean {
	return rows.some(
		(row) =>
			row.note === 'image missing' || (!row.note && (row.passed !== row.total || exitedBadly(row))),
	);
}

function formatTable(rows: Row[]): string {
	return [
		'scenario | variant | image | passed',
		...rows.map(
			(r) =>
				`${r.name} | ${r.variant} | ${r.image} | ${r.note ?? `${r.passed}/${r.total}`}${exitedBadly(r) ? ` (exit ${r.exitCode})` : ''}`,
		),
	].join('\n');
}

function ensureImage(image: string): boolean {
	if (spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status === 0)
		return true;
	console.log(`pulling ${image}`);
	return spawnSync('docker', ['pull', '-q', image], { stdio: 'inherit' }).status === 0;
}

const reportSchema = z.object({ stats: z.object({ expected: z.number() }) });

function passedInReport(file: string): number {
	try {
		const report = reportSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
		return report.success ? report.data.stats.expected : 0;
	} catch {
		return 0;
	}
}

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

	mkdirSync(options.out, { recursive: true });
	const rows: Row[] = [];
	for (const name of selected) {
		const scenario = manifest[name];
		for (const variant of options.variants) {
			const image = scenario[variant];
			const total = options.runs;
			if (!image) {
				rows.push({ name, variant, image: '-', passed: 0, total: 0, note: 'no image' });
				continue;
			}
			if (scenario.needsLicence && !hasLicence()) {
				rows.push({ name, variant, image, passed: 0, total: 0, note: 'needs licence' });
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
					env: {
						...process.env,
						...scenario.env,
						TEST_IMAGE_N8N: image,
						FAULT_HARNESS_VARIANT: variant,
						PLAYWRIGHT_JSON_OUTPUT_NAME: report,
					},
				},
			);
			rows.push({ name, variant, image, passed: passedInReport(report), total, exitCode: status });
		}
	}

	console.log(`\nResults in ${options.out}\n\n${formatTable(rows)}`);
	process.exit(runFailed(rows) ? 1 : 0);
}

if (require.main === module) main();
