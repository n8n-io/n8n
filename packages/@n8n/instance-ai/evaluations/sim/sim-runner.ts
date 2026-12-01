// ---------------------------------------------------------------------------
// Runs one execution scenario against simulated services instead of the LLM mock.
//
// The build happens as usual. The scenario then runs on the build instance, in
// the environment the workflow was built in: the eval instance runs the stored
// workflow with setup fields bound to seeded data and the credentials the AI Gym
// issued. The AI Gym runs inside the eval instance and answers the requests to
// the services it has data for; the LLM mock answers the others.
// Per run: fresh service data seeded from the scenario, the trigger's items, the
// run, and the evidence the verifier reads.
// ---------------------------------------------------------------------------

import type { InstanceAiEvalExecutionResult } from '@n8n/api-types';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { isRecord } from '@n8n/utils/is-record';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
	buildCatalog,
	classifyNode,
	indexNodeTypes,
	type NodeCoverage,
	type NodeTypeIndex,
	type SimCatalog,
} from './coverage';
import {
	attachSimEvents,
	caseFields,
	type CaseFields,
	flagSimRun,
	type ServiceEvent,
	wholeId,
} from './evidence';
import {
	ADOPT_INSTRUCTIONS,
	bareId,
	type BindingPlan,
	parseWorldPlan,
	type TriggerInput,
	WORLD_INSTRUCTIONS,
	type WorldPlan,
	writeBindingPlan,
	writeTriggerInput,
	writeWorldPlan,
} from './setup-writers';
import { type SimArrival, SimAdminClient, type SimService } from './sim-admin-client';
import type { CliArgs } from '../cli/args';
import type { N8nClient, WorkflowNodeResponse, WorkflowResponse } from '../clients/n8n-client';
import type { EvalLogger } from '../harness/logger';
import type { ExecutionScenario } from '../types';

export interface SimOptions {
	/** Where written worlds are kept, so later runs of the same scenario reuse them. */
	worldCacheDir: string;
	/** Folder of example worlds for services whose example the AI Gym does not serve yet. */
	examplesDir?: string;
	/** Keep the run's tenants after the run, for inspection. */
	keepArtifacts?: boolean;
}

/** Sim options from the CLI args; `undefined` unless `--mocking sim`. */
export function simOptionsFromArgs(args: CliArgs): SimOptions | undefined {
	if (args.mocking !== 'sim') return undefined;
	return {
		worldCacheDir: args.simWorldCache ?? path.join(args.outputDir ?? process.cwd(), 'sim-worlds'),
		examplesDir: args.simExamples,
		keepArtifacts: args.keepWorkflows,
	};
}

export interface SimCaseInfo {
	userRequest: string;
}

/** What the verifier gets on top of node results: the services' side of the run. */
export interface SimScenarioReport {
	services: string[];
	worldNotes: string;
	startingWorlds: Record<string, unknown>;
	/** Simulated-user actions sent during the scenario; for a polling trigger, after its first poll. */
	arrivals: SimArrival[];
	arrivalsAfterFirstPoll: boolean;
	finalState: Record<string, unknown>;
	unattributed: ServiceEvent[];
}

export type SimScenarioOutcome =
	| { kind: 'ran'; evalResult: InstanceAiEvalExecutionResult; report: SimScenarioReport }
	| { kind: 'not-covered'; reasons: string[] };

interface SimContext {
	admin: SimAdminClient;
	services: SimService[];
	catalog: SimCatalog;
	nodeTypes: Promise<NodeTypeIndex>;
	options: SimOptions;
}

/** One context per build instance: each runs its own AI Gym, and lanes may run different n8n builds. */
const contexts = new Map<string, Promise<SimContext>>();

async function createContext(options: SimOptions, client: N8nClient): Promise<SimContext> {
	const admin = new SimAdminClient(
		async (method, path, body) => await client.simAdmin({ method, path, body }),
		options.examplesDir,
	);
	const services = await admin.discover();
	if (services.length === 0) {
		throw new Error(`the AI Gym of ${client.baseUrl} simulates no services`);
	}
	return {
		admin,
		services,
		catalog: buildCatalog(services),
		nodeTypes: client.getNodeTypes().then(indexNodeTypes),
		options,
	};
}

async function contextFor(options: SimOptions, client: N8nClient): Promise<SimContext> {
	const key = client.baseUrl;
	let context = contexts.get(key);
	if (!context) {
		context = createContext(options, client);
		context.catch(() => contexts.delete(key));
		contexts.set(key, context);
	}
	return await context;
}

const PERSONA_WORLD = {
	world_version: 1,
	persona: { ref: 'person:me', name: 'Eval Owner', email: 'owner@acme.test' },
};

const newToken = () => randomBytes(16).toString('hex');

/** Prefix of the eval instance's warnings about what the run could not simulate. */
const SIM_NOT_COVERED = 'SIM NOT COVERED:';
/** A polling trigger that found no record: the run stopped at the trigger, as an empty poll does in production. */
export const TRIGGER_FOUND_NOTHING = 'TRIGGER FOUND NOTHING:';

const sha = (value: unknown) =>
	createHash('sha1').update(JSON.stringify(value)).digest('hex').slice(0, 12);

const safeName = (value: string) => value.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 80);

/** Why a service's data did not get into the tenant; no `service` when the tenant itself failed. */
interface SeedError {
	service?: string;
	message: string;
}

const errorText = (errors: SeedError[]) =>
	errors.map((e) => (e.service ? `${e.service}: ${e.message}` : e.message)).join('; ');

interface SeededTenant {
	tenant: string;
	refs: Record<string, string>;
	errors: SeedError[];
}

/**
 * One tenant holds the run's data for every service; each service is seeded from its own world.
 * The services give their records their own ids. So a service whose data names a record of
 * another service by the case's id (`ids`) is seeded after it, with that id rewritten.
 */
export async function seed(
	context: Pick<SimContext, 'admin'>,
	services: SimService[],
	worlds: Record<string, unknown>,
	ids: WorldPlan['idSubstitutions'] = [],
): Promise<SeededTenant> {
	const seeded: SeededTenant = { tenant: `ev-${newToken().slice(0, 12)}`, refs: {}, errors: [] };
	try {
		await context.admin.createTenant(
			seeded.tenant,
			services.map((s) => s.slug),
		);
	} catch (error) {
		seeded.errors.push({ message: getErrorMessage(error) });
		return seeded;
	}
	const text = (slug: string) => JSON.stringify(worlds[slug] ?? {});
	const owned = ids.flatMap((id) => {
		const owner = services.find((s) => text(s.slug).includes(JSON.stringify(id.ref)));
		return owner ? [{ ...id, owner: owner.slug }] : [];
	});
	const waitsFor = (slug: string) =>
		owned
			.filter((id) => id.owner !== slug && wholeId(id.text).test(text(slug)))
			.map((id) => id.owner);
	const pending = [...services];
	const known = new Map<string, string>();
	while (pending.length > 0) {
		// Two services that name each other's records cannot both come second: the first one keeps the case's id.
		const service =
			pending.find((s) =>
				waitsFor(s.slug).every((owner) => !pending.some((p) => p.slug === owner)),
			) ?? pending[0];
		pending.splice(pending.indexOf(service), 1);
		const world = structuredClone(worlds[service.slug] ?? PERSONA_WORLD);
		substituteStrings(world, (value) =>
			[...known].reduce((result, [from, to]) => replaceWholeId(result, from, to), value),
		);
		try {
			Object.assign(seeded.refs, await context.admin.seedWorld(seeded.tenant, service.slug, world));
		} catch (error) {
			seeded.errors.push({ service: service.slug, message: getErrorMessage(error) });
		}
		for (const id of owned) {
			const native = id.owner === service.slug ? seeded.refs[id.ref] : undefined;
			if (native !== undefined) known.set(id.text, bareId(native));
		}
	}
	return seeded;
}

/** Sends the scenario's arrivals to the seeded tenant, world refs resolved to the services' ids; returns the errors. */
async function applyArrivals(
	context: SimContext,
	services: SimService[],
	seeded: SeededTenant,
	arrivals: SimArrival[],
): Promise<SeedError[]> {
	const errors: SeedError[] = arrivals
		.filter((a) => !services.some((s) => s.slug === a.service))
		.map((a) => ({ service: a.service, message: `arrival ${a.type}: not a service of this run` }));
	for (const service of services) {
		const events = arrivals
			.filter((a) => a.service === service.slug)
			.map(({ type, params }) => {
				const resolved = structuredClone(params);
				substituteStrings(resolved, (text) => seeded.refs[text] ?? text);
				return { type, params: resolved };
			});
		if (events.length === 0) continue;
		await context.admin
			.applyEvents(seeded.tenant, service.slug, events)
			.catch((error: unknown) =>
				errors.push({ service: service.slug, message: `arrivals: ${getErrorMessage(error)}` }),
			);
	}
	return errors;
}

async function dropTenant(context: SimContext, seeded: SeededTenant) {
	await context.admin.deleteTenant(seeded.tenant).catch(() => {});
}

/**
 * Written once per scenario and kept on disk; the same worlds seed every run. With
 * `adopt`, the base plan is revised once per build to the container names it uses
 * where the case leaves them open. A service that has no example world gets one try:
 * when its data does not seed, the plan lists it as `unseeded` and the LLM mock answers it.
 */
async function worldPlanFor(
	context: SimContext,
	services: SimService[],
	credentials: string[],
	caseInfo: SimCaseInfo,
	scenario: ExecutionScenario,
	logger: EvalLogger,
	/** How the run starts, when that decides what is starting data: a polling trigger's service. */
	runStart: string | undefined,
	adopt?: { base: WorldPlan; resources: string[] },
): Promise<WorldPlan> {
	// Keyed by the case alone, not by what one build uses: every build of the scenario, and
	// a copy of the case in another suite, replays the same starting data. The plan lists the
	// services it holds data for.
	const key = sha([
		WORLD_INSTRUCTIONS,
		caseInfo.userRequest,
		scenario,
		adopt ? [ADOPT_INSTRUCTIONS, adopt.resources] : null,
		...(runStart ? [runStart] : []),
	]);
	const file = path.join(
		context.options.worldCacheDir,
		`${safeName(scenario.name)}.${key}${adopt ? '.adopted' : ''}.json`,
	);
	const cached = await readFile(file, 'utf8').then(parseWorldPlan, () => undefined);
	if (cached) return cached;
	let plan: WorldPlan | undefined;
	let errors: SeedError[] = [];
	const unseeded = new Set<string>();
	for (let attempt = 1; attempt <= 3; attempt++) {
		const trying = services.filter((s) => !unseeded.has(s.slug));
		plan = await writeWorldPlan({
			services: trying,
			credentials,
			userRequest: caseInfo.userRequest,
			scenario,
			runStart,
			...(plan && errors.length > 0
				? {
						previousPlan: plan,
						previousErrors: [errorText(errors)],
						...(adopt ? { adoptFrom: adopt.resources } : {}),
					}
				: adopt
					? { previousPlan: adopt.base, adoptFrom: adopt.resources }
					: {}),
		});
		const worlds = plan.worlds;
		const check = await seed(context, trying, worlds, plan.idSubstitutions);
		const arrivalErrors =
			check.errors.length === 0 ? await applyArrivals(context, trying, check, plan.arrivals) : [];
		await dropTenant(context, check);
		errors = [
			...trying
				.filter((s) => !worlds[s.slug])
				.map((s) => ({
					service: s.slug,
					message: 'no world document, or one that is not a JSON object',
				})),
			...check.errors,
			...arrivalErrors,
		];
		// Without an example the writer has no format to correct towards: a retry does not help.
		const hopeless = errors.flatMap((e) => {
			const service = services.find((s) => s.slug === e.service);
			return service && !service.example ? [service.slug] : [];
		});
		if (hopeless.length > 0) {
			for (const slug of hopeless) unseeded.add(slug);
			logger.warn(
				`    [${scenario.name}] sim: no seeded data for ${[...new Set(hopeless)].join(', ')} (${errorText(errors)}); the LLM mock answers it`,
			);
			errors = errors.filter((e) => !e.service || !unseeded.has(e.service));
		}
		if (errors.length === 0) break;
		logger.warn(
			`    [${scenario.name}] sim world attempt ${String(attempt)} did not seed: ${errorText(errors)}`,
		);
	}
	if (!plan || errors.length > 0) throw new Error(`sim world did not seed: ${errorText(errors)}`);
	plan = {
		...plan,
		services: services.map((s) => s.slug),
		unseeded: [...unseeded],
		worlds: Object.fromEntries(Object.entries(plan.worlds).filter(([slug]) => !unseeded.has(slug))),
		arrivals: plan.arrivals.filter((a) => !unseeded.has(a.service)),
	};
	await mkdir(context.options.worldCacheDir, { recursive: true });
	// Write then rename: another run reading the shared cache never sees half a file.
	const partial = `${file}.${newToken().slice(0, 8)}.tmp`;
	await writeFile(partial, JSON.stringify(plan, null, 2));
	await rename(partial, file);
	return plan;
}

const bindingCache = new Map<string, Promise<BindingPlan>>();

/** Per build and scenario: the build decides which fields are setup placeholders. */
async function bindingFor(
	context: SimContext,
	services: SimService[],
	workflow: WorkflowResponse,
	plan: WorldPlan,
	caseInfo: SimCaseInfo,
	scenario: ExecutionScenario,
	fields: CaseFields,
) {
	const key = sha([workflow.nodes, plan.worlds, caseInfo.userRequest, scenario, fields.setup]);
	let cached = bindingCache.get(key);
	if (!cached) {
		cached = (async () => {
			const check = await seed(context, services, plan.worlds, plan.idSubstitutions);
			try {
				// The served records show ids the ref map lacks (a message inside a thread).
				const state: Record<string, unknown> = {};
				for (const service of services) {
					state[service.slug] = await context.admin
						.state(check.tenant, service.slug)
						.catch(() => ({}));
				}
				return await writeBindingPlan({
					workflow,
					worlds: plan.worlds,
					refs: check.refs,
					state,
					setupFields: fields.setup,
					userRequest: caseInfo.userRequest,
					scenario,
				});
			} finally {
				await dropTenant(context, check);
			}
		})();
		cached.catch(() => bindingCache.delete(key));
		bindingCache.set(key, cached);
	}
	return await cached;
}

/** One step into the parameters: a field of an object, or an item of a list. */
const child = (parent: unknown, key: string): unknown =>
	Array.isArray(parent) ? parent[Number(key)] : isRecord(parent) ? parent[key] : undefined;

/** The value at a parameter path; a resource locator gives its `value`. */
function getParameter(params: Record<string, unknown>, dotPath: string): unknown {
	const found = dotPath.split('.').reduce(child, params);
	return isRecord(found) && found.__rl ? found.value : found;
}

/**
 * Sets a bound value; a resource locator switches to the matching mode. Returns false
 * when the parameters have no such path.
 */
export function setParameter(
	params: Record<string, unknown>,
	dotPath: string,
	value: string,
	mode: string,
): boolean {
	const keys = dotPath.split('.');
	const last = keys.pop() ?? '';
	const target = keys.reduce(child, params);
	const current = child(target, last);
	const next = isRecord(current) && current.__rl ? { ...current, mode, value } : value;
	if (Array.isArray(target)) target[Number(last)] = next;
	else if (isRecord(target)) target[last] = next;
	else return false;
	return true;
}

function findRecord(node: unknown, ref: string): Record<string, unknown> | undefined {
	if (!isRecord(node) && !Array.isArray(node)) return undefined;
	if (isRecord(node) && node.ref === ref) return node;
	for (const value of Object.values(node)) {
		const found = findRecord(value, ref);
		if (found) return found;
	}
	return undefined;
}

function resolveRef(
	ref: string,
	attr: string | undefined,
	refs: Record<string, string>,
	state: Record<string, unknown>,
): string | undefined {
	if (attr) {
		const record = findRecord(state, ref);
		const value = attr
			.split('.')
			.reduce<unknown>((o, k) => (isRecord(o) ? o[k] : undefined), record);
		return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
	}
	const id = refs[ref];
	return id === undefined ? undefined : bareId(id);
}

const replaceWholeId = (text: string, from: string, to: string) =>
	text.replace(wholeId(from, 'g'), to);

/** Rewrites every string inside `value` in place (node parameters hold ids anywhere, URLs included). */
function substituteStrings(value: unknown, substitute: (text: string) => string): void {
	if (Array.isArray(value)) {
		value.forEach((item, index) => {
			if (typeof item === 'string') value[index] = substitute(item);
			else substituteStrings(item, substitute);
		});
	} else if (isRecord(value)) {
		for (const [key, item] of Object.entries(value)) {
			if (typeof item === 'string') value[key] = substitute(item);
			else substituteStrings(item, substitute);
		}
	}
}

/** Runs one scenario against the simulated services, on the build instance. */
export async function runScenarioInSim(input: {
	options: SimOptions;
	buildClient: N8nClient;
	workflow: WorkflowResponse;
	scenario: ExecutionScenario;
	caseInfo: SimCaseInfo;
	/** Data tables the harness reseeded with this scenario's rows; the server fills the others. */
	seededDataTableIds?: string[];
	timeoutMs: number;
	logger: EvalLogger;
}): Promise<SimScenarioOutcome> {
	const { scenario, caseInfo, logger, workflow } = input;
	const context = await contextFor(input.options, input.buildClient);
	const nodeTypes = await context.nodeTypes;
	const enabled = workflow.nodes.filter((n) => !n.disabled);
	const isTrigger = (n: WorkflowNodeResponse) =>
		nodeTypes.get(n.type)?.isTrigger ?? /Trigger$/.test(n.type);
	const triggers = enabled.filter(isTrigger).map((n) => n.name);
	const actions = enabled.filter((n) => !isTrigger(n));

	const coverage = new Map<string, NodeCoverage>(
		enabled.map((n) => [n.name, classifyNode(n, nodeTypes, context.catalog)]),
	);
	const reasons: string[] = [];
	if (actions.some((n) => n.parameters?.operation === 'sendAndWait')) {
		reasons.push('a send-and-wait node waits for a person to answer');
	}
	if (triggers.length === 0) reasons.push('the workflow has no trigger node to start from');
	if (reasons.length > 0) return { kind: 'not-covered', reasons };

	// A service that one node cannot sign in to is left to the LLM mock for every node:
	// requests are routed by host, so the two answers would mix.
	const mocked = [...coverage.entries()].flatMap(([name, c]) =>
		c.kind === 'mocked' ? [{ name, ...c }] : [],
	);
	const leftToMock = new Set(mocked.flatMap((m) => (m.service ? [m.service.slug] : [])));
	const candidates = [
		...new Map(
			[...coverage.values()]
				.filter((c): c is Extract<NodeCoverage, { kind: 'service' }> => c.kind === 'service')
				.filter((c) => !leftToMock.has(c.service.slug))
				.map((c) => [c.service.slug, c.service]),
		).values(),
	];
	const nothingSimulated = (why: string): SimScenarioOutcome => ({
		kind: 'not-covered',
		reasons: [why, ...mocked.map((m) => `${m.name}: ${m.reason}`)],
	});
	if (candidates.length === 0) return nothingSimulated('no node calls a simulated service');

	// The world writer models access for the identities n8n signs in as (a bot is not every member).
	const credentials = [
		...new Set(
			[...coverage.values()].flatMap((c) => {
				if (c.kind !== 'service' || !c.credentialType || leftToMock.has(c.service.slug)) return [];
				const source = context.catalog.credentialSource(c.credentialType);
				const info = source?.service.credentialInfo.find((i) => i.id === source.request.credential);
				const who = /\b(bot|app)\b/i.test(info?.doc ?? '') ? '' : '; signs in as the persona';
				return [`${c.service.slug}: ${c.credentialType}${info?.doc ? ` (${info.doc}${who})` : ''}`];
			}),
		),
	];
	// A polling trigger the simulation serves polls it, as when the workflow is published: a
	// first poll sets where it starts reading, then the scenario's records arrive.
	const polls = (name: string) =>
		coverage.get(name)?.kind === 'service' &&
		!!nodeTypes.get(enabled.find((n) => n.name === name)?.type ?? '')?.isPolling;
	const pollTrigger = triggers.length === 1 && polls(triggers[0]) ? triggers[0] : undefined;
	const pollCoverage = pollTrigger ? coverage.get(pollTrigger) : undefined;
	const runStart =
		pollCoverage?.kind === 'service'
			? `a polling trigger on ${pollCoverage.service.slug}`
			: undefined;
	const casePlan = await worldPlanFor(
		context,
		candidates,
		credentials,
		caseInfo,
		scenario,
		logger,
		runStart,
	);
	// The services the AI Gym answers in this run: the ones the scenario's stored data
	// covers. The LLM mock answers every other request.
	const stored = (plan: WorldPlan) => (s: SimService) =>
		plan.services.includes(s.slug) && !plan.unseeded.includes(s.slug);
	let services = candidates.filter(stored(casePlan));
	const uncovered = candidates.filter((s) => !casePlan.services.includes(s.slug));
	if (uncovered.length > 0) {
		logger.warn(
			`    [${scenario.name}] sim: the stored data has nothing for ${uncovered.map((s) => s.slug).join(', ')}; the LLM mock answers it`,
		);
	}
	const simulated = (name: string) => {
		const c = coverage.get(name);
		return c?.kind === 'service' && services.includes(c.service);
	};
	const caseText = [
		caseInfo.userRequest,
		scenario.description,
		scenario.dataSetup,
		scenario.successCriteria,
	].join('\n');
	const fields = caseFields(
		workflow.nodes.filter((n) => simulated(n.name)),
		caseText,
	);
	let plan = casePlan;
	let adoption = '';
	if (fields.openNames.length > 0) {
		try {
			const adopted = await worldPlanFor(
				context,
				services,
				credentials,
				caseInfo,
				scenario,
				logger,
				runStart,
				{ base: casePlan, resources: fields.resources },
			);
			// Adoption renames or adds containers; faults and id substitutions stay the case's.
			plan = {
				...casePlan,
				worlds: adopted.worlds,
				arrivals: adopted.arrivals,
				notes: adopted.notes,
			};
			services = services.filter(stored(adopted));
			adoption = "; worlds adopted the build's open names";
		} catch (error) {
			adoption = `; name adoption failed, kept the case's worlds (${getErrorMessage(error)})`;
		}
	}
	if (services.length === 0)
		return nothingSimulated('no simulated service has data for this scenario');
	if (pollTrigger && !simulated(pollTrigger)) {
		return nothingSimulated(`the polling trigger "${pollTrigger}" has no seeded data to poll`);
	}
	const worlds = plan.worlds;
	const binding = await bindingFor(context, services, workflow, plan, caseInfo, scenario, fields);
	const seeded = await seed(context, services, worlds, plan.idSubstitutions);
	try {
		if (seeded.errors.length > 0) {
			throw new Error(`sim seeding failed: ${errorText(seeded.errors)}`);
		}
		const sendArrivals = async () => {
			const errors = await applyArrivals(context, services, seeded, plan.arrivals);
			if (errors.length > 0) throw new Error(`sim arrivals failed: ${errorText(errors)}`);
		};
		// Failures the run's request guard answers itself. A tenant-wide setting on the sim
		// server would fail the next request of any service, not the one the scenario means.
		const guardFaults: Array<{
			hosts: string[];
			status: number;
			count: number;
			contains?: string;
		}> = [];
		const applyFaults = async () => {
			for (const fault of plan.faults) {
				const service = services.find((s) => s.slug === fault.service);
				if (!service) continue;
				if (fault.type === 'revoke_tokens') await context.admin.revokeTokens(seeded.tenant);
				if (fault.type !== 'force_429' && fault.type !== 'force_status') continue;
				const status = fault.type === 'force_429' ? 429 : (fault.code ?? 503);
				const count = fault.count ?? 1;
				// The service's own flag answers in the vendor's error format, but it cannot pick one call.
				const flag = fault.contains
					? undefined
					: service.faultFlags.find((f) => f.status === status);
				if (flag) await context.admin.setFault(seeded.tenant, flag.name, count);
				else {
					guardFaults.push({
						hosts: service.hosts,
						status,
						count,
						...(fault.contains ? { contains: fault.contains } : {}),
					});
				}
			}
		};
		// Any other trigger finds the arrived records in place when it fires.
		if (!pollTrigger) await sendArrivals();

		// The credentials the AI Gym issued, one per type; the eval instance stores them for the run.
		const nodes = structuredClone(workflow.nodes);
		const issuedByType = new Map<string, Record<string, unknown>>();
		const runCredentials: Array<{ nodeName: string; type: string; data: Record<string, unknown> }> =
			[];
		for (const node of nodes) {
			const c = coverage.get(node.name);
			if (c?.kind !== 'service' || !c.credentialType || !simulated(node.name)) continue;
			let data = issuedByType.get(c.credentialType);
			if (!data) {
				const source = context.catalog.credentialSource(c.credentialType);
				if (!source) throw new Error(`no source for ${c.credentialType}`);
				const issued = await context.admin.issueCredential(seeded.tenant, source.request);
				data = issued.data;
				issuedByType.set(c.credentialType, data);
			}
			runCredentials.push({ nodeName: node.name, type: c.credentialType, data });
			if (c.authValue) node.parameters = { ...node.parameters, authentication: c.authValue };
		}

		// The scenario's failures hit the run, not a polling trigger's first poll.
		if (!pollTrigger) await applyFaults();

		const state: Record<string, unknown> = {};
		for (const service of services) {
			state[service.slug] = await context.admin
				.state(seeded.tenant, service.slug)
				.catch(() => ({}));
		}
		const unresolved: string[] = [];
		const ignored: string[] = [];
		const applied = new Set<string>();
		const setupPaths = new Set(fields.setup.map((f) => f.path));
		for (const b of binding.bindings) {
			// A binding may name a resource locator by its `value`; a setup field names the locator.
			const named = `${b.node}.${b.parameter}`;
			const path = setupPaths.has(named) ? named : named.replace(/\.value$/, '');
			const parameter = path.slice(b.node.length + 1);
			// Only setup fields: a value the build chose stays as written, so a wrong one fails the run.
			if (!setupPaths.has(path)) {
				ignored.push(path);
				continue;
			}
			const node = nodes.find((n) => n.name === b.node);
			const value =
				b.value ?? (b.ref ? resolveRef(b.ref, undefined, seeded.refs, state) : undefined);
			const current = node ? getParameter(node.parameters ?? {}, parameter) : undefined;
			// An expression computes its value at run time: it is the workflow's logic, not a setup field.
			if (typeof current === 'string' && current.startsWith('=')) continue;
			const mode = b.value !== undefined ? 'name' : 'id';
			if (node?.parameters && value !== undefined) {
				if (setParameter(node.parameters, parameter, value, mode)) applied.add(path);
			} else {
				unresolved.push(`${b.node}.${b.parameter} -> ${b.ref ?? b.value ?? '?'}`);
			}
		}
		const unbound = fields.setup.filter((f) => !applied.has(f.path)).map((f) => f.path);
		const llmMocked = enabled
			.filter((n) => coverage.get(n.name)?.kind !== 'internal' && !simulated(n.name))
			.map((n) => n.name);
		logger.verbose(
			`    [${scenario.name}] sim binding: ${JSON.stringify(binding)}\n    sim worlds: ${JSON.stringify(worlds)}`,
		);
		logger.info(
			`    [${scenario.name}] sim: ${services.map((s) => s.slug).join(', ')}${llmMocked.length > 0 ? `; LLM mock: ${llmMocked.join(', ')}` : ''}; ${String(applied.size)}/${String(binding.bindings.length - ignored.length)} bindings${unresolved.length > 0 ? ` (unresolved: ${unresolved.join('; ')}; refs: ${Object.keys(seeded.refs).slice(0, 12).join(', ')})` : ''}${unbound.length > 0 ? `; unbound setup fields: ${unbound.join(', ')}` : ''}${ignored.length > 0 ? `; ignored bindings outside setup fields: ${ignored.join(', ')}` : ''}${adoption}`,
		);
		const substitutions = plan.idSubstitutions
			.map((s) => ({ from: s.text, to: resolveRef(s.ref, undefined, seeded.refs, state) }))
			.filter((s): s is { from: string; to: string } => !!s.from && s.to !== undefined);
		const substitute = (text: string) =>
			substitutions.reduce((t, s) => replaceWholeId(t, s.from, s.to), text);
		for (const node of nodes) substituteStrings(node.parameters, substitute);
		const triggerIds = binding.triggerIds
			.map((t) => ({ field: t.field, id: resolveRef(t.ref, t.attr, seeded.refs, state) }))
			.filter((t) => t.id !== undefined);
		const triggerIdNote =
			triggerIds.length > 0
				? `Trigger ids: the services hold the triggering record under these exact ids, so the trigger's items must carry them: ${triggerIds.map((t) => `${t.field} = ${String(t.id)}`).join('; ')}.\n\n`
				: '';
		const dataSetup = `${substitute(scenario.dataSetup)}\n\n${triggerIdNote}`.trimEnd();

		// Only what changed travels: the run uses the stored workflow for everything else.
		const original = new Map(
			workflow.nodes.map((n) => [n.name, JSON.stringify(n.parameters ?? {})]),
		);
		const nodeParameters = Object.fromEntries(
			nodes
				.filter((n) => JSON.stringify(n.parameters ?? {}) !== original.get(n.name))
				.map((n) => [n.name, n.parameters ?? {}]),
		);

		// Only the seeded services: the LLM mock answers a request to any other host.
		const simHosts = [...new Set(services.flatMap((service) => service.hosts))];

		let trigger: TriggerInput;
		let pollState: Record<string, unknown> | undefined;
		if (pollTrigger) {
			const firstPoll = await input.buildClient.pollWithSim(workflow.id, {
				startNodeName: pollTrigger,
				nodeParameters,
				credentials: runCredentials,
				simHosts,
				simTenant: seeded.tenant,
			});
			if (firstPoll.error) throw new Error(`sim first poll failed: ${firstPoll.error}`);
			await sendArrivals();
			await applyFaults();
			trigger = { startNode: pollTrigger, items: [] };
			pollState = firstPoll.pollState;
		} else {
			trigger = await writeTriggerInput({
				workflow: { ...workflow, nodes },
				triggerNodes: triggers,
				scenario: { ...scenario, successCriteria: substitute(scenario.successCriteria) },
				dataSetup,
				refs: seeded.refs,
			});
		}
		const startNode = trigger.startNode;

		// A mock run with the `sim` option: the AI Gym answers the seeded services, and the run
		// treats everything else as a plain mock run does.
		const result = await input.buildClient.executeWithLlmMock(
			workflow.id,
			// The route takes 2,000 characters of hints. The services' data travels whole, in `dataContext`.
			substitute(scenario.dataSetup).slice(0, 2000),
			input.timeoutMs,
			undefined,
			input.seededDataTableIds,
			scenario.description,
			{
				startNodeName: startNode,
				...(pollState ? {} : { triggerItems: trigger.items }),
				sim: {
					nodeParameters,
					credentials: runCredentials,
					simHosts,
					simTenant: seeded.tenant,
					...(pollState ? { pollState } : {}),
					...(guardFaults.length > 0
						? {
								// The text names a record by the case's id; the request holds the service's id.
								faults: guardFaults.map((fault) => ({
									...fault,
									...(fault.contains ? { contains: substitute(fault.contains) } : {}),
								})),
							}
						: {}),
					dataContext: `${triggerIdNote}${JSON.stringify(worlds)}`.slice(0, 20_000),
				},
			},
		);
		const notCovered = result.hints.warnings
			.filter((w) => w.startsWith(SIM_NOT_COVERED))
			.map((w) => w.slice(SIM_NOT_COVERED.length).trim());
		if (notCovered.length > 0) return { kind: 'not-covered', reasons: notCovered };

		// A failed read would pass for "no calls, no writes": let it fail the run as a framework issue.
		const log = await context.admin.events(seeded.tenant);
		const events: ServiceEvent[] = log.map((e) => ({ ...e, service: e.service ?? '' }));
		const finalState: Record<string, unknown> = {};
		for (const service of services) {
			finalState[service.slug] = await context.admin
				.state(seeded.tenant, service.slug)
				.catch((error: unknown) => {
					// The AI Gym caps an answer's size. The requests still show what the run wrote.
					if (!getErrorMessage(error).includes('response_too_large')) throw error;
					return { note: 'This state is too large to read. Use the requests in the trace.' };
				});
		}
		const typesByName = Object.fromEntries(nodes.map((n) => [n.name, n.type]));
		const unattributed = attachSimEvents(result.nodeResults, typesByName, events);
		const flags = flagSimRun(events);
		const triggerContent = pollState ? result.hints.triggerContent : (trigger.items[0] ?? {});
		const nothing = pollState
			? 'polled the simulated service and got no record'
			: trigger.items.length === 0 && 'fires with no item in this scenario';
		const emptyTrigger =
			nothing && Object.keys(triggerContent).length === 0
				? [`${TRIGGER_FOUND_NOTHING} "${startNode}" ${nothing}, so the run stopped at the trigger`]
				: [];

		return {
			kind: 'ran',
			evalResult: {
				...result,
				hints: {
					...result.hints,
					triggerContent,
					warnings: [
						...result.hints.warnings,
						...emptyTrigger,
						...flags.gaps.map((g) => `SIMULATION GAP: ${g}`),
						...unbound.map((u) => `UNBOUND SETUP FIELD: ${u} (the harness left it unset)`),
					],
				},
			},
			report: {
				services: services.map((s) => s.slug),
				worldNotes: plan.notes,
				startingWorlds: worlds,
				arrivals: plan.arrivals,
				arrivalsAfterFirstPoll: pollTrigger !== undefined,
				finalState,
				unattributed,
			},
		};
	} finally {
		if (!input.options.keepArtifacts) await dropTenant(context, seeded);
	}
}
