// ---------------------------------------------------------------------------
// The data of a case for runs against simulated services: the user's accounts,
// and per scenario what changes in them, what arrives and what fails.
//
// Written once from the case text, never from a workflow, and kept. A run only
// reads it, so every build of the case meets the same accounts, and a workflow
// that targets a resource the case never gives finds it missing.
// ---------------------------------------------------------------------------

import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

import { type AuthorContext, authorCase, authorScenario, type SimRequest } from './data-author';
import {
	applyArrivals,
	bareId,
	type CaseId,
	dropTenant,
	errorText,
	newToken,
	seed,
	type SeedError,
} from './seeding';
import {
	CALLED_SERVICES_INSTRUCTIONS,
	type FailedTry,
	pickServices,
	type ScenarioChanges,
	writeCaseWorlds,
	writeScenarioChanges,
} from './setup-writers';
import type { SimAdminClient, SimArrival, SimService } from './sim-admin-client';
import { transcriptPrefixFromSeed } from '../harness/conversation-seed';
import type { EvalLogger } from '../harness/logger';
import type { CaseSeed } from '../harness/schema';
import type { ExecutionScenario, WorkflowTestCase } from '../types';
import { conversationUserTurnsAsText, transcriptAsText } from '../utils/conversation-text';

const worldsSchema = z.record(z.string(), z.record(z.string(), z.unknown()));

const scenarioDataSchema = z.object({
	/** Digest of the scenario text the data was written from. */
	source: z.string(),
	/** The services whose data differs from the case's in this scenario: each world replaces the case's. */
	worlds: worldsSchema,
	arrivals: z.array(
		z.object({
			service: z.string(),
			type: z.string(),
			params: z.record(z.string(), z.unknown()),
		}),
	),
	faults: z.array(
		z.object({
			service: z.string(),
			type: z.enum(['force_429', 'force_status', 'revoke_tokens']),
			code: z.number().int().optional(),
			count: z.number().int().optional(),
			contains: z.string().optional(),
			path: z.string().optional(),
		}),
	),
	notes: z.string(),
	/** What a service could not hold of this scenario's data, one line each. */
	gaps: z.array(z.string()).default([]),
});

const caseDataSchema = z.object({
	/** Digest of the request the accounts were written from. */
	source: z.string(),
	/** The simulated services the user's accounts cover. */
	services: z.array(z.string()),
	/** Those of them whose data did not seed: the LLM mock answers them. */
	unseeded: z.array(z.string()),
	/** The user's accounts when the request is made, one world document per service. */
	worlds: worldsSchema,
	/** Ids the case text names that their service does not keep, with the world ref each stands for. */
	ids: z.array(z.object({ text: z.string(), ref: z.string() })),
	/** What a service could not hold of the accounts, one line each. */
	gaps: z.array(z.string()).default([]),
	scenarios: z.record(z.string(), scenarioDataSchema),
});

export type SimCaseData = z.infer<typeof caseDataSchema>;
type StoredScenario = z.infer<typeof scenarioDataSchema>;

export interface SimCaseInfo {
	userRequest: string;
	/** What the case gives before the live turns: the earlier conversation and the user's workflows. */
	history?: string;
	/** Every scenario of the case: the accounts are written to fit them all. */
	scenarios?: ExecutionScenario[];
	/** The setup that the case carries (`simSetup`), as it was read from the case. */
	setup?: unknown;
}

/** The case as its setup is written from it: the same text for the build and for each scenario. */
export function simCaseInfoOf(
	testCase: Pick<WorkflowTestCase, 'conversation' | 'seed' | 'simSetup'> | undefined,
	scenarios: ExecutionScenario[] | undefined,
	liveTurn?: string,
): SimCaseInfo {
	return {
		userRequest: [liveTurn, conversationUserTurnsAsText(testCase?.conversation, testCase?.seed)]
			.filter(Boolean)
			.join('\n---\n')
			.slice(0, 6000),
		history: seededHistory(testCase?.seed),
		scenarios,
		setup: testCase?.simSetup,
	};
}

/** What one scenario's run starts from. */
export interface ScenarioData {
	/** The services the data holds seeded accounts for. */
	services: string[];
	/** Services the case names whose data did not seed: the LLM mock answers them. */
	unseeded: string[];
	worlds: Record<string, unknown>;
	ids: CaseId[];
	arrivals: SimArrival[];
	faults: StoredScenario['faults'];
	notes: string;
}

/**
 * The workflows and the earlier conversation of an inline seed, as the text the data is written
 * from. The workflows come first: their node parameters hold the names and ids of the resources.
 */
export function seededHistory(seed: CaseSeed | undefined): string | undefined {
	if (seed?.mode !== 'inline') return undefined;
	const workflows = seed.workflows.map(
		(workflow) =>
			`Workflow "${workflow.name}": ${JSON.stringify(
				workflow.nodes.map(({ name, type, parameters }) => ({ name, type, parameters })),
			)}`,
	);
	// With the tool calls: a lookup of an earlier turn can be the only place that names a resource.
	const conversation = transcriptAsText(transcriptPrefixFromSeed(seed.messages));
	return [...workflows, conversation].filter(Boolean).join('\n\n') || undefined;
}

export interface CaseDataContext {
	admin: SimAdminClient;
	services: SimService[];
	/** Where the data of each case is kept. */
	dataDir: string;
	/**
	 * Sends a request to a simulated service inside a tenant. With it, the writer reads its
	 * data back on the gym and corrects it; without it, the data is written in one answer.
	 */
	request?: SimRequest;
}

const authorContext = (context: CaseDataContext): AuthorContext | undefined =>
	context.request ? { admin: context.admin, request: context.request } : undefined;

const sha = (value: unknown) =>
	createHash('sha1').update(JSON.stringify(value)).digest('hex').slice(0, 12);

// A digest of the case text only: a change of the writer's instructions leaves a stored setup valid.
const scenarioSource = (scenario: ExecutionScenario) =>
	sha([scenario.name, scenario.description, scenario.dataSetup, scenario.successCriteria]);

/** Seeds a throwaway tenant: the only proof that the services accept the data. */
async function trySeed(
	context: CaseDataContext,
	services: SimService[],
	worlds: Record<string, unknown>,
	ids: CaseId[],
	arrivals: SimArrival[],
): Promise<{ errors: SeedError[]; refs: Record<string, string> }> {
	const check = await seed(context.admin, services, worlds, ids);
	const arrivalErrors =
		check.errors.length === 0 ? await applyArrivals(context.admin, services, check, arrivals) : [];
	await dropTenant(context.admin, check);
	const missing = services
		.filter((s) => !worlds[s.slug])
		.map((s) => ({
			service: s.slug,
			message: 'no world document, or one that is not a JSON object',
		}));
	return { errors: [...missing, ...check.errors, ...arrivalErrors], refs: check.refs };
}

const WRITE_TRIES = 3;

/**
 * The user's accounts, written from the request and the scenarios. A service that has no
 * example world and still does not seed on the last try is listed as `unseeded`.
 */
async function writeCase(
	context: CaseDataContext,
	caseInfo: SimCaseInfo,
	source: string,
	logger: EvalLogger,
): Promise<SimCaseData> {
	const scenarios = caseInfo.scenarios ?? [];
	const candidates = context.services.filter((s) => !s.modelProvider);
	const picked = await pickServices({
		services: candidates,
		userRequest: caseInfo.userRequest,
		history: caseInfo.history,
		scenarios,
	});
	const services = candidates.filter((s) => picked.includes(s.slug));
	const withGym = authorContext(context);
	if (withGym && services.length > 0) {
		const authored = await authorCase(withGym, {
			services,
			userRequest: caseInfo.userRequest,
			history: caseInfo.history,
			scenarios,
			check: async (worlds, ids) => await trySeed(context, services, worlds, ids, []),
		});
		for (const gap of authored.gaps) logger.warn(`    sim gap: ${gap}`);
		return {
			source,
			services: services.map((s) => s.slug),
			unseeded: [],
			worlds: authored.worlds,
			ids: authored.ids.filter((id) => {
				const native = authored.refs[id.ref];
				return native !== undefined && bareId(native) !== id.text;
			}),
			gaps: authored.gaps,
			scenarios: {},
		};
	}
	const unseeded = new Set<string>();
	let previous: FailedTry | undefined;
	for (let attempt = 1; attempt <= WRITE_TRIES; attempt++) {
		const trying = services.filter((s) => !unseeded.has(s.slug));
		const written =
			trying.length > 0
				? await writeCaseWorlds({
						services: trying,
						userRequest: caseInfo.userRequest,
						history: caseInfo.history,
						scenarios,
						previous,
					})
				: { worlds: {}, ids: [] };
		const check = await trySeed(context, trying, written.worlds, written.ids, []);
		// The service's own error is what the writer corrects towards. Only after the last try does
		// a service without an example world go to the LLM mock.
		const hopeless = new Set(
			attempt < WRITE_TRIES
				? []
				: check.errors.flatMap((e) => {
						const service = services.find((s) => s.slug === e.service);
						return service && !service.example ? [service.slug] : [];
					}),
		);
		if (hopeless.size > 0) {
			for (const slug of hopeless) unseeded.add(slug);
			logger.warn(
				`    sim: no seeded data for ${[...hopeless].join(', ')} (${errorText(check.errors)}); the LLM mock answers it`,
			);
		}
		const errors = check.errors.filter((e) => !e.service || !unseeded.has(e.service));
		if (errors.length === 0) {
			return {
				source,
				services: services.map((s) => s.slug),
				unseeded: [...unseeded],
				worlds: Object.fromEntries(
					Object.entries(written.worlds).filter(([slug]) => !unseeded.has(slug)),
				),
				// A service that keeps the id its world gives needs no mapping.
				ids: written.ids.filter((id) => {
					const native = check.refs[id.ref];
					return native !== undefined && bareId(native) !== id.text;
				}),
				gaps: [],
				scenarios: {},
			};
		}
		previous = { answer: written, errors: errorText(errors) };
		logger.warn(`    sim case data, try ${String(attempt)}, did not seed: ${previous.errors}`);
	}
	throw new Error(`sim case data did not seed: ${previous?.errors ?? ''}`);
}

async function writeScenario(
	context: CaseDataContext,
	data: SimCaseData,
	caseInfo: SimCaseInfo,
	scenario: ExecutionScenario,
	logger: EvalLogger,
): Promise<StoredScenario> {
	const source = scenarioSource(scenario);
	const services = context.services.filter(
		(s) => data.services.includes(s.slug) && !data.unseeded.includes(s.slug),
	);
	if (services.length === 0) {
		return { source, worlds: {}, arrivals: [], faults: [], notes: '', gaps: [] };
	}
	const withGym = authorContext(context);
	if (withGym) {
		const authored = await authorScenario(withGym, {
			services,
			caseWorlds: data.worlds,
			caseIds: data.ids,
			userRequest: caseInfo.userRequest,
			scenario,
			check: async (worlds, arrivals) =>
				await trySeed(context, services, { ...data.worlds, ...worlds }, data.ids, arrivals),
		});
		for (const gap of authored.gaps) logger.warn(`    [${scenario.name}] sim gap: ${gap}`);
		return { ...authored, source };
	}
	let previous: FailedTry | undefined;
	for (let attempt = 1; attempt <= WRITE_TRIES; attempt++) {
		let written: ScenarioChanges;
		try {
			written = await writeScenarioChanges({
				services,
				caseWorlds: data.worlds,
				userRequest: caseInfo.userRequest,
				scenario,
				previous,
			});
		} catch (error) {
			// An answer the writer cannot read back (arrival params that are no JSON object) gets the next try too.
			previous = { answer: previous?.answer ?? {}, errors: getErrorMessage(error) };
			continue;
		}
		const worlds = Object.fromEntries(
			Object.entries(written.worlds).filter(([slug]) => services.some((s) => s.slug === slug)),
		);
		const check = await trySeed(
			context,
			services,
			{ ...data.worlds, ...worlds },
			data.ids,
			written.arrivals,
		);
		if (check.errors.length === 0) return { ...written, source, worlds, gaps: [] };
		previous = { answer: written, errors: errorText(check.errors) };
		logger.warn(
			`    [${scenario.name}] sim scenario data, try ${String(attempt)}, did not seed: ${previous.errors}`,
		);
	}
	throw new Error(`sim scenario data did not seed: ${previous?.errors ?? ''}`);
}

const gapNote = (gap: string) =>
	`The simulated service could not hold this part of the scenario: ${gap}`;

/** What `calledServicesData` wrote, by case, scenario and services: every try of a case gets the same data. */
const calledData = new Map<string, Promise<Omit<ScenarioData, 'services' | 'unseeded' | 'ids'>>>();

/**
 * The scenario's data for services that the built workflow calls and the case text does not
 * name, such as the search provider that the build picked. The writer gets the names of the
 * services and the scenario, never the workflow. A service that it leaves out stays empty.
 */
export async function calledServicesData(
	context: CaseDataContext,
	caseInfo: SimCaseInfo,
	scenario: ExecutionScenario,
	services: SimService[],
	/** Method and URL of each plain HTTP request that the workflow sends to these services. */
	requests: string[],
	logger: EvalLogger,
): Promise<Omit<ScenarioData, 'services' | 'unseeded' | 'ids'>> {
	const empty = { worlds: {}, arrivals: [], faults: [], notes: '' };
	const withGym = authorContext(context);
	if (!withGym || services.length === 0) return empty;
	const slugs = services.map((s) => s.slug).sort();
	// ponytail: kept for this process only, so each CI run writes it again; store it on the case when that costs too much.
	const key = [caseSource(caseInfo), scenarioSource(scenario), ...slugs, sha(requests)].join(':');
	let written = calledData.get(key);
	if (!written) {
		written = authorScenario(withGym, {
			services,
			caseWorlds: {},
			caseIds: [],
			userRequest: caseInfo.userRequest,
			scenario,
			also: [
				CALLED_SERVICES_INSTRUCTIONS,
				...(requests.length > 0
					? [`The workflow's HTTP requests to these services:\n${requests.join('\n')}`]
					: []),
			].join('\n\n'),
			check: async (worlds) =>
				await trySeed(
					context,
					services.filter((s) => worlds[s.slug]),
					worlds,
					[],
					[],
				),
		}).then((authored) => {
			for (const gap of authored.gaps) logger.warn(`    [${scenario.name}] sim gap: ${gap}`);
			const left = slugs.filter((slug) => !authored.worlds[slug]);
			if (left.length > 0) {
				logger.info(
					`    [${scenario.name}] sim: no data written for ${left.join(', ')} after the build. ${authored.notes}`,
				);
			}
			return {
				worlds: authored.worlds,
				arrivals: [],
				faults: authored.faults,
				notes: [authored.notes, ...authored.gaps.map(gapNote)].filter(Boolean).join('\n'),
			};
		});
		calledData.set(key, written);
		written.catch(() => calledData.delete(key));
	}
	// The data is best effort: without it, the services stay empty.
	try {
		return await written;
	} catch (error) {
		logger.warn(
			`    [${scenario.name}] sim data for ${slugs.join(', ')} not written, they stay empty: ${error instanceof Error ? error.message : String(error)}`,
		);
		return empty;
	}
}

async function readStored(file: string): Promise<SimCaseData | undefined> {
	try {
		const parsed = caseDataSchema.safeParse(JSON.parse(await readFile(file, 'utf8')));
		return parsed.success ? parsed.data : undefined;
	} catch {
		return undefined;
	}
}

async function writeStored(file: string, data: SimCaseData): Promise<void> {
	await mkdir(path.dirname(file), { recursive: true });
	// Write then rename: a reader of the shared folder never sees half a file.
	const partial = `${file}.${newToken().slice(0, 8)}.tmp`;
	await writeFile(partial, JSON.stringify(data, null, 2));
	await rename(partial, file);
}

/** One writer per case at a time: the scenarios of a case share its accounts. */
const inProgress = new Map<string, Promise<unknown>>();

async function inTurn<T>(file: string, work: () => Promise<T>): Promise<T> {
	const turn = (inProgress.get(file) ?? Promise.resolve()).catch(() => {}).then(work);
	inProgress.set(file, turn);
	return await turn;
}

// Two cases can share a request and differ in what came before it.
const caseFile = (context: CaseDataContext, caseInfo: SimCaseInfo) =>
	path.join(context.dataDir, `${sha([caseInfo.userRequest, caseInfo.history ?? ''])}.json`);

const caseSource = (caseInfo: SimCaseInfo) => sha([caseInfo.userRequest, caseInfo.history ?? '']);

/**
 * The setup that the case carries, when it was written from the case's current text. A
 * scenario whose text changed since is left out, so it is written again.
 */
function setupOfCase(
	caseInfo: SimCaseInfo,
	source: string,
	logger: EvalLogger,
): SimCaseData | undefined {
	if (caseInfo.setup === undefined) return undefined;
	const parsed = caseDataSchema.safeParse(caseInfo.setup);
	if (!parsed.success || parsed.data.source !== source) {
		logger.warn(
			`    sim: the case's simSetup ${parsed.success ? 'is older than the case text' : 'is not valid'}: it is written again for this run. Run \`pnpm eval:sim-setup\` and store the result.`,
		);
		return undefined;
	}
	const current = new Map((caseInfo.scenarios ?? []).map((s) => [s.name, scenarioSource(s)]));
	return {
		...parsed.data,
		scenarios: Object.fromEntries(
			Object.entries(parsed.data.scenarios).filter(
				([name, scenario]) => current.get(name) === scenario.source,
			),
		),
	};
}

/**
 * The part of a setup that the AI Gym still accepts: a newer AI Gym can refuse data that an
 * older one took. A scenario that no longer loads is left out, so it is written again.
 * `undefined` when the accounts of the case no longer load: the whole setup is then written
 * again.
 */
export async function setupThatLoads(
	context: CaseDataContext,
	setup: unknown,
	logger: EvalLogger,
): Promise<SimCaseData | undefined> {
	const parsed = caseDataSchema.safeParse(setup);
	if (!parsed.success) return undefined;
	const data = parsed.data;
	const services = context.services.filter(
		(s) => data.services.includes(s.slug) && !data.unseeded.includes(s.slug),
	);
	const accounts = await trySeed(context, services, data.worlds, data.ids, []);
	if (accounts.errors.length > 0) {
		logger.warn(`    sim: the stored accounts no longer load: ${errorText(accounts.errors)}`);
		return undefined;
	}
	const scenarios: SimCaseData['scenarios'] = {};
	for (const [name, scenario] of Object.entries(data.scenarios)) {
		const check = await trySeed(
			context,
			services,
			{ ...data.worlds, ...scenario.worlds },
			data.ids,
			scenario.arrivals,
		);
		if (check.errors.length === 0) scenarios[name] = scenario;
		else
			logger.warn(`    [${name}] sim: the stored data no longer loads: ${errorText(check.errors)}`);
	}
	return { ...data, scenarios };
}

/**
 * The setup of the case. The one the case carries comes first. The local store keeps what a
 * run had to write: the whole setup of a case that carries none, or a scenario that the
 * case's setup lacks.
 */
async function storedCase(
	context: CaseDataContext,
	caseInfo: SimCaseInfo,
	logger: EvalLogger,
): Promise<SimCaseData> {
	const file = caseFile(context, caseInfo);
	const source = caseSource(caseInfo);
	const stored = await readStored(file);
	const local = stored?.source === source ? stored : undefined;
	const carried = setupOfCase(caseInfo, source, logger);
	if (carried) {
		return { ...carried, scenarios: { ...local?.scenarios, ...carried.scenarios } };
	}
	if (local) return local;
	const data = await writeCase(context, caseInfo, source, logger);
	await writeStored(file, data);
	return data;
}

/**
 * The whole setup of a case, to store with the case: the accounts and every scenario. What is
 * missing or older than the case text is written first.
 */
export async function simSetupFor(
	context: CaseDataContext,
	caseInfo: SimCaseInfo,
	logger: EvalLogger,
): Promise<SimCaseData> {
	await caseDataFor(context, caseInfo, logger);
	for (const scenario of caseInfo.scenarios ?? []) {
		await scenarioDataFor(context, caseInfo, scenario, logger);
	}
	const data = await caseDataFor(context, caseInfo, logger);
	const names = new Set((caseInfo.scenarios ?? []).map((s) => s.name));
	return {
		...data,
		scenarios: Object.fromEntries(
			Object.entries(data.scenarios).filter(([name]) => names.has(name)),
		),
	};
}

/** The user's accounts when the request is made: what a build meets. */
export async function caseDataFor(
	context: CaseDataContext,
	caseInfo: SimCaseInfo,
	logger: EvalLogger,
): Promise<SimCaseData> {
	return await inTurn(
		caseFile(context, caseInfo),
		async () => await storedCase(context, caseInfo, logger),
	);
}

/**
 * The stored data of one scenario: the case's accounts with this scenario's changes. What
 * the store lacks is written first, and so is what was written from another text.
 */
export async function scenarioDataFor(
	context: CaseDataContext,
	caseInfo: SimCaseInfo,
	scenario: ExecutionScenario,
	logger: EvalLogger,
): Promise<ScenarioData> {
	const file = caseFile(context, caseInfo);
	const data = await inTurn(file, async () => {
		const stored = await storedCase(context, caseInfo, logger);
		if (stored.scenarios[scenario.name]?.source !== scenarioSource(scenario)) {
			stored.scenarios[scenario.name] = await writeScenario(
				context,
				stored,
				caseInfo,
				scenario,
				logger,
			);
			// Another process may have added scenarios of the case meanwhile: keep them.
			const latest = await readStored(file);
			if (latest?.source === stored.source) {
				stored.scenarios = { ...latest.scenarios, ...stored.scenarios };
			}
			await writeStored(file, stored);
		}
		return stored;
	});
	const changes = data.scenarios[scenario.name];
	return {
		services: data.services.filter((slug) => !data.unseeded.includes(slug)),
		unseeded: data.unseeded,
		worlds: { ...data.worlds, ...changes.worlds },
		ids: data.ids,
		arrivals: changes.arrivals,
		faults: changes.faults,
		notes: [changes.notes, ...[...data.gaps, ...changes.gaps].map(gapNote)]
			.filter(Boolean)
			.join('\n'),
	};
}
