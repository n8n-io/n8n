// Write the setup of the simulated services (`simSetup`) into eval case files.
//
// A `--mocking sim` run needs the user's accounts on the simulated services, and
// for each scenario what changes in them, what arrives and what fails. This
// command writes that once, from the case text, checks it on the AI Gym of an eval
// instance, and stores it in the case file. A run then only reads it.
//
//   pnpm eval:sim-setup --base-url http://localhost:5678 my-new-case
//   pnpm eval:sim-setup --base-url http://localhost:5678 --filter gmail --rewrite

import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { isRecord } from '@n8n/utils/is-record';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { N8nClient } from '../clients/n8n-client';
import { createLogger } from '../harness/logger';
import { setupThatLoads, simCaseInfoOf, simSetupFor, type SimCaseData } from '../sim/case-data';
import { contextFor } from '../sim/sim-runner';
import { loadEvalCasesFromDir, type WorkflowTestCaseWithFile } from '../utils/load-eval-cases';

interface CliArgs {
	baseUrl: string;
	email?: string;
	password?: string;
	dir: string;
	slugs: string[];
	filter?: string;
	all: boolean;
	rewrite: boolean;
	check: boolean;
	examplesDir?: string;
	concurrency: number;
	verbose: boolean;
}

const HELP = `Write the setup of the simulated services (simSetup) into eval case files.

Usage:
  eval:sim-setup --base-url <eval instance> [selectors] [options]

Selectors (at least one):
  <slugs...>            Exact file slugs (e.g. contact-form-automation)
  --filter <csv>        Substring match on the file slug
  --all                 Every case of the directory

Options:
  --base-url <url>      An eval instance that has the AI Gym package (default http://localhost:5678)
  --email, --password   Login of the eval instance (default: N8N_EVAL_EMAIL / N8N_EVAL_PASSWORD)
  --dir <path>          Directory of the case files (default evaluations/data/workflows)
  --rewrite             Write the whole setup again. Default: keep what still fits the case text
  --check               Load each stored setup into the AI Gym, and write again what it refuses.
                        Use it after an AI Gym upgrade
  --sim-examples <dir>  Example data for services whose examples the AI Gym does not serve
  --concurrency <n>     Cases written at the same time (default 4)
  --verbose             Log each step
  -h, --help            Show this help

The command changes only the simSetup key of a case file. Read the gaps it prints: a gap is
a part of the case that a simulated service cannot hold.`;

function nextArg(argv: string[], i: number, flag: string): string {
	const value = argv[i + 1];
	if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for ${flag}`);
	return value;
}

export function parseArgs(
	argv: string[],
): { helpRequested: true } | { helpRequested: false; args: CliArgs } {
	const args: CliArgs = {
		baseUrl: 'http://localhost:5678',
		dir: path.resolve(__dirname, '../data/workflows'),
		slugs: [],
		all: false,
		rewrite: false,
		check: false,
		concurrency: 4,
		verbose: false,
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		switch (arg) {
			case '-h':
			case '--help':
				return { helpRequested: true };
			case '--base-url':
				args.baseUrl = nextArg(argv, i++, arg);
				break;
			case '--email':
				args.email = nextArg(argv, i++, arg);
				break;
			case '--password':
				args.password = nextArg(argv, i++, arg);
				break;
			case '--dir':
				args.dir = path.resolve(nextArg(argv, i++, arg));
				break;
			case '--filter':
				args.filter = nextArg(argv, i++, arg);
				break;
			case '--sim-examples':
				args.examplesDir = nextArg(argv, i++, arg);
				break;
			case '--concurrency': {
				const value = Number(nextArg(argv, i++, arg));
				if (!Number.isInteger(value) || value < 1) {
					throw new Error('--concurrency must be a whole number above 0');
				}
				args.concurrency = value;
				break;
			}
			case '--all':
				args.all = true;
				break;
			case '--rewrite':
				args.rewrite = true;
				break;
			case '--check':
				args.check = true;
				break;
			case '--verbose':
				args.verbose = true;
				break;
			default:
				if (arg.startsWith('--')) throw new Error(`Unknown flag ${arg}`);
				args.slugs.push(arg);
		}
	}
	if (args.slugs.length === 0 && args.filter === undefined && !args.all) {
		throw new Error('Name the cases: file slugs, --filter or --all');
	}
	return { helpRequested: false, args };
}

/** Why a case gets no setup; `undefined` when it gets one. */
export function skipReason(testCase: WorkflowTestCaseWithFile['testCase']): string | undefined {
	if (testCase.agentRun !== undefined) return 'a direct Agent run builds no workflow';
	if (testCase.conversation === undefined) {
		return 'a replay case takes its request from its trace during the build';
	}
	return undefined;
}

/** The case file with its `simSetup` replaced, in the layout of the case files. */
export function withSimSetup(fileText: string, setup: SimCaseData): string {
	const parsed: unknown = JSON.parse(fileText);
	if (!isRecord(parsed)) throw new Error('the case file is not a JSON object');
	return `${JSON.stringify({ ...parsed, simSetup: setup }, null, '\t')}\n`;
}

const gapsOf = (setup: SimCaseData): string[] => [
	...setup.gaps,
	...Object.entries(setup.scenarios).flatMap(([name, scenario]) =>
		scenario.gaps.map((gap) => `[${name}] ${gap}`),
	),
];

async function main(): Promise<void> {
	const parsed = parseArgs(process.argv.slice(2));
	if (parsed.helpRequested) {
		console.log(HELP);
		return;
	}
	const { args } = parsed;
	const logger = createLogger(args.verbose);

	const cases = loadEvalCasesFromDir(
		args.dir,
		args.filter,
		undefined,
		undefined,
		args.slugs.length > 0 ? { slugs: new Set(args.slugs) } : {},
	);
	const missing = args.slugs.filter((slug) => !cases.some((c) => c.fileSlug === slug));
	if (missing.length > 0) throw new Error(`No case file for: ${missing.join(', ')}`);
	if (cases.length === 0) throw new Error(`No case matches in ${args.dir}`);

	const client = new N8nClient(args.baseUrl);
	await client.login(args.email, args.password);
	const dataDir = await mkdtemp(path.join(tmpdir(), 'eval-sim-setup-'));
	const base = await contextFor({ dataDir, examplesDir: args.examplesDir }, client);
	const context = { ...base, dataDir };

	console.log(
		`Writing the simSetup of ${String(cases.length)} case(s) on ${args.baseUrl} (${String(base.services.length)} simulated services)`,
	);
	let failed = 0;
	const queue = [...cases];
	const work = async () => {
		for (let entry = queue.shift(); entry; entry = queue.shift()) {
			const { testCase, fileSlug } = entry;
			const reason = skipReason(testCase);
			if (reason) {
				console.log(`- ${fileSlug}: skipped, ${reason}`);
				continue;
			}
			try {
				const stored = args.rewrite
					? undefined
					: args.check && testCase.simSetup !== undefined
						? await setupThatLoads(context, testCase.simSetup, logger)
						: testCase.simSetup;
				const setup = await simSetupFor(
					context,
					simCaseInfoOf({ ...testCase, simSetup: stored }, testCase.executionScenarios),
					logger,
				);
				const file = path.join(args.dir, `${fileSlug}.json`);
				await writeFile(file, withSimSetup(await readFile(file, 'utf8'), setup));
				const gaps = gapsOf(setup);
				console.log(
					`- ${fileSlug}: ${setup.services.join(', ') || 'no simulated service'}; ${String(Object.keys(setup.scenarios).length)} scenario(s); ${String(gaps.length)} gap(s)`,
				);
				for (const gap of gaps) console.log(`    gap: ${gap}`);
			} catch (error) {
				failed++;
				console.log(`- ${fileSlug}: FAILED, ${getErrorMessage(error)}`);
			}
		}
	};
	try {
		await Promise.all(Array.from({ length: args.concurrency }, work));
	} finally {
		await rm(dataDir, { recursive: true, force: true });
	}
	if (failed > 0) {
		throw new Error(`${String(failed)} case(s) got no setup`);
	}
}

if (require.main === module) {
	main().catch((error: unknown) => {
		console.error(getErrorMessage(error));
		process.exit(1);
	});
}
