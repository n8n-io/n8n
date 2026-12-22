// ---------------------------------------------------------------------------
// Runs one execution scenario against simulated services instead of the LLM mock.
//
// The build happens as usual. The scenario then runs on the build instance: the
// eval instance runs the stored workflow as it was built, with the credentials
// the AI Gym issued. The AI Gym runs inside the eval instance and answers the
// requests to the services the case has data for; the LLM mock answers the others.
// Per run: a fresh tenant seeded from the case's stored data, the trigger's
// items, the run, and the evidence the verifier reads.
// ---------------------------------------------------------------------------

import type { InstanceAiEvalExecutionResult } from '@n8n/api-types';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { isRecord } from '@n8n/utils/is-record';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';
import { sleep } from '@n8n/utils/sleep';
import path from 'node:path';

import { openBuildSpace, repoint, type SimBuildSpace } from './build-space';
import { calledServicesData, scenarioDataFor, type SimCaseInfo } from './case-data';
import type { SimRequest } from './data-author';
import {
	buildCatalog,
	classifyNode,
	hostMatches,
	indexNodeTypes,
	type NodeCoverage,
	staticHost,
	type NodeTypeIndex,
	type SimCatalog,
} from './coverage';
import { attachSimEvents, emptySetupFields, flagSimRun, type ServiceEvent } from './evidence';
import {
	applyArrivals,
	assignedId,
	dropTenant,
	errorText,
	type RefsByService,
	replaceWholeId,
	sameAccountServices,
	seed,
	substituteStrings,
} from './seeding';
import { type TriggerInput, writeTriggerInput } from './setup-writers';
import {
	GENERIC_HTTP,
	httpRoutes,
	routeHosts,
	type SimArrival,
	SimAdminClient,
	type SimService,
} from './sim-admin-client';
import type { CliArgs } from '../cli/args';
import type { N8nClient, WorkflowNodeResponse, WorkflowResponse } from '../clients/n8n-client';
import type { EvalLogger } from '../harness/logger';
import type { ExecutionScenario } from '../types';

export type { SimBuildSpace, SimCaseInfo };

/** The user's accounts for one build of the case, on the build instance's AI Gym. */
/**
 * The status and the number of calls of a stored fault. A stored fault always fails a call: a
 * code outside 5xx or a count below 1 would not. Revoked access answers 401 on its service for
 * the whole run: a revoke of the tenant's tokens would also fail every other service, and it
 * does nothing to a credential that the run issues after it.
 */
export function faultPlan(fault: { type: string; code?: number; count?: number }): {
	status: number;
	count: number;
} {
	if (fault.type === 'revoke_tokens') return { status: 401, count: 1000 };
	const code = fault.code !== undefined && fault.code >= 500 && fault.code <= 599;
	return {
		status: fault.type === 'force_429' ? 429 : code ? (fault.code ?? 503) : 503,
		count: Math.max(1, fault.count ?? 1),
	};
}

export async function openSimBuildSpace(
	options: SimOptions,
	client: N8nClient,
	caseInfo: SimCaseInfo,
	logger: EvalLogger,
): Promise<SimBuildSpace | undefined> {
	const context = await contextFor(options, client);
	return await openBuildSpace({ ...context, dataDir: options.dataDir }, caseInfo, logger);
}

export interface SimOptions {
	/** Where the data of each case is kept: written once, then read by every run. */
	dataDir: string;
	/** Folder of example worlds for services whose example the AI Gym does not serve yet. */
	examplesDir?: string;
	/** Keep the run's tenants after the run, for inspection. */
	keepArtifacts?: boolean;
}

/** Sim options from the CLI args; `undefined` unless `--mocking sim`. */
export function simOptionsFromArgs(args: CliArgs): SimOptions | undefined {
	if (args.mocking !== 'sim') return undefined;
	return {
		dataDir: args.simData ?? path.join(args.outputDir ?? process.cwd(), 'sim-data'),
		examplesDir: args.simExamples,
		keepArtifacts: args.keepWorkflows,
	};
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

export interface SimContext {
	admin: SimAdminClient;
	services: SimService[];
	catalog: SimCatalog;
	nodeTypes: Promise<NodeTypeIndex>;
	options: SimOptions;
	/** Sends a request to a simulated service inside a tenant: the data writer reads its data back with it. */
	request: SimRequest;
	/** The time zone of the instance: a workflow that sets none runs in it. */
	timeZone: string;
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
	// Awaited here, so a failed read drops the context and the next scenario reads again.
	const nodeTypes = indexNodeTypes(await client.getNodeTypes());
	return {
		admin,
		services,
		catalog: buildCatalog(services),
		nodeTypes: Promise.resolve(nodeTypes),
		options,
		request: async (request) => await client.simRequest(request),
		timeZone: await client.getTimezone(),
	};
}

export async function contextFor(options: SimOptions, client: N8nClient): Promise<SimContext> {
	const key = client.baseUrl;
	let context = contexts.get(key);
	if (!context) {
		context = createContext(options, client);
		context.catch(() => contexts.delete(key));
		contexts.set(key, context);
	}
	return await context;
}

/** The mock route takes this many characters of hints. */
const HINTS_LIMIT = 2000;

/** Prefix of the eval instance's warnings about what the run could not simulate. */
const SIM_NOT_COVERED = 'SIM NOT COVERED:';
/** The eval instance filled a setup field with the only option of the user's account. */
const SETUP_FIELD_PICKED = 'SETUP FIELD PICKED:';
/** A polling trigger that found no record: the run stopped at the trigger, as an empty poll does in production. */
export const TRIGGER_FOUND_NOTHING = 'TRIGGER FOUND NOTHING:';

/** The world of the generic HTTP service with the routes of `a`, then those of `b`. */
export const withRoutes = (a: unknown, b: unknown): unknown => ({
	...(isRecord(a) ? a : {}),
	world_version: 1,
	native: { [GENERIC_HTTP]: { routes: [...httpRoutes(a), ...httpRoutes(b)] } },
});

export const emptyAccountNote = (slugs: string[]) =>
	`The case names no data for ${slugs.join(', ')}. The user has an account there with no records, and the service checks each request. A request that needs a record there fails because the case has none, not because of the workflow.`;

/**
 * Whether the user's messages or a scenario name the host. A host that only a workflow names,
 * built or seeded, has no answers that the case defines: routes written for it would be a guess.
 */
export function caseNames(caseInfo: SimCaseInfo, host: string): boolean {
	const text = JSON.stringify([caseInfo.userRequest, caseInfo.scenarios])
		.toLowerCase()
		.replace(/\\[nrt]/g, ' ');
	const name = host.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	// The whole host only: `api.acme.test` does not name `x.api.acme.test` or `api.acme.test.io`.
	return new RegExp(`(?<![a-z0-9.-])${name}(?![a-z0-9-]|\\.[a-z0-9])`).test(text);
}

/**
 * Method and URL of a node that calls the URL in its parameters, for the data writer: on any
 * other node, a `url` is data. The secrets of the URL stay out.
 */
export function httpRequestLine(node: WorkflowNodeResponse): string | undefined {
	const url = node.parameters?.url ?? node.parameters?.endpoint;
	if (staticHost(node) === undefined || typeof url !== 'string') return undefined;
	const key = node.type.startsWith('n8n-nodes-base.graphql') ? 'requestMethod' : 'method';
	const set = node.parameters?.[key];
	const method = typeof set === 'string' ? set : key === 'requestMethod' ? 'POST' : 'GET';
	return `${method} ${scrubSecretsInText(url).slice(0, 300)}`;
}

/**
 * Which service answers each node, and the scenario's data for those services. The nodes are
 * a workflow's nodes, or the tools of an Agent.
 */
export async function coverScenario(input: {
	context: SimContext;
	nodeTypes: NodeTypeIndex;
	nodes: WorkflowNodeResponse[];
	scenario: ExecutionScenario;
	caseInfo: SimCaseInfo;
	logger: EvalLogger;
	/** The coverage of a node that the LLM mock answers whatever it calls, else undefined. */
	mockInstead?: (node: WorkflowNodeResponse, coverage: NodeCoverage) => NodeCoverage | undefined;
}) {
	const { context, nodeTypes, nodes: enabled, scenario, caseInfo, logger } = input;
	const dataContext = {
		admin: context.admin,
		services: context.services,
		dataDir: context.options.dataDir,
		request: context.request,
	};
	const classify = (withData: string[]) =>
		new Map<string, NodeCoverage>(
			enabled.map((n) => [n.name, classifyNode(n, nodeTypes, context.catalog, withData)]),
		);
	// The case data only changes which service a node gets, not whether it gets one.
	const unseededCoverage = [...classify([])];
	if (!unseededCoverage.some(([, c]) => c.kind === 'service')) {
		return {
			kind: 'not-covered' as const,
			reasons: [
				'no node calls a simulated service',
				...unseededCoverage.flatMap(([name, c]) =>
					c.kind === 'mocked' ? [`${name}: ${c.reason}`] : [],
				),
			],
		};
	}
	// Written from the case text alone and stored: the data never follows the workflow.
	const stored = await scenarioDataFor(dataContext, caseInfo, scenario, logger);
	const coverage = classify(stored.services);
	for (const node of enabled) {
		const now = coverage.get(node.name);
		const instead = now && input.mockInstead?.(node, now);
		if (instead) coverage.set(node.name, instead);
	}
	// The workflow can call a service that the case text does not name: the build picked a
	// provider for a part the user left open. Such a service gets the scenario's data now. The
	// writer learns which services they are, and nothing else about the workflow.
	const cannotSignIn = new Set(
		[...coverage.values()].flatMap((c) => (c.kind === 'mocked' && c.service ? [c.service] : [])),
	);
	// The generic service has data for a host, not for the service as a whole.
	const hasData = (c: NodeCoverage, has: { services: string[]; worlds: Record<string, unknown> }) =>
		c.kind === 'service' &&
		(c.host === undefined
			? has.services.includes(c.service.slug)
			: routeHosts(has.worlds[GENERIC_HTTP]).some((pattern) => hostMatches(pattern, c.host ?? '')));
	for (const [name, c] of coverage) {
		if (c.kind !== 'service' || c.host === undefined || hasData(c, stored)) continue;
		if (!caseNames(caseInfo, c.host)) {
			coverage.set(name, { kind: 'mocked', reason: `the case does not name ${c.host}` });
		}
	}
	const unnamed = [
		...new Set(
			[...coverage.values()]
				.flatMap((c) => (c.kind === 'service' && !hasData(c, stored) ? [c.service] : []))
				.filter((s) => !stored.unseeded.includes(s.slug) && !cannotSignIn.has(s)),
		),
	];
	const requests = enabled.flatMap((n) => {
		const c = coverage.get(n.name);
		if (c?.kind !== 'service' || hasData(c, stored) || !unnamed.includes(c.service)) return [];
		const line = httpRequestLine(n);
		return line ? [line] : [];
	});
	const late = await calledServicesData(dataContext, caseInfo, scenario, unnamed, requests, logger);
	const lateSlugs = Object.keys(late.worlds);
	const allWorlds: Record<string, unknown> = { ...stored.worlds, ...late.worlds };
	// The routes of the case stay: the late routes are for other hosts.
	if (stored.worlds[GENERIC_HTTP] && late.worlds[GENERIC_HTTP]) {
		allWorlds[GENERIC_HTTP] = withRoutes(stored.worlds[GENERIC_HTTP], late.worlds[GENERIC_HTTP]);
	}
	const data = {
		...stored,
		services: [...new Set([...stored.services, ...lateSlugs])],
		worlds: allWorlds,
		faults: [...stored.faults, ...late.faults],
		notes: [
			stored.notes,
			...(lateSlugs.length > 0
				? [
						`The data of ${lateSlugs.join(', ')} was written after the build, from the scenario text, the name of the service and the URLs of the workflow's HTTP requests to it. ${late.notes}`,
					]
				: []),
		]
			.filter((note) => note !== '')
			.join(' '),
	};
	// A node that signs in with the user's own key reaches a service that the case may not
	// name. With no data for that service, the LLM mock holds what the scenario describes.
	for (const [name, c] of coverage) {
		if (c.kind !== 'service' || !c.withDataOnly || hasData(c, data)) continue;
		coverage.set(
			name,
			c.host === undefined
				? {
						kind: 'mocked',
						reason: `generic credential on a call to ${c.service.slug}, and the case has no data for it`,
						service: c.service,
					}
				: // Only this host stays with the LLM mock: the other hosts of the generic service have routes.
					{ kind: 'mocked', reason: `no simulated service for ${c.host}` },
		);
	}
	return { kind: 'covered' as const, coverage, data };
}

/** Runs one scenario against the simulated services, on the build instance. */
export async function runScenarioInSim(input: {
	options: SimOptions;
	buildClient: N8nClient;
	workflow: WorkflowResponse;
	scenario: ExecutionScenario;
	caseInfo: SimCaseInfo;
	/** World ref -> id, per service, in the tenant the workflow was built against, when the build had one. */
	buildRefs?: RefsByService;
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

	const reasons: string[] = [];
	if (triggers.length === 0) reasons.push('the workflow has no trigger node to start from');
	if (reasons.length > 0) return { kind: 'not-covered', reasons };

	const covered = await coverScenario({
		context,
		nodeTypes,
		nodes: enabled,
		scenario,
		caseInfo,
		logger,
		// No person is there to answer a send-and-wait node, so the eval instance gives its answer.
		// Only that node: the other nodes of the workflow still run on the services.
		mockInstead: (node) =>
			node.parameters?.operation === 'sendAndWait' && !isTrigger(node)
				? { kind: 'mocked', reason: 'a send-and-wait node waits for a person to answer' }
				: undefined,
	});
	if (covered.kind === 'not-covered') return covered;
	const { coverage, data } = covered;

	// A polling trigger the simulation serves polls it, as when the workflow is published: a
	// first poll sets where it starts reading, then the scenario's records arrive.
	const polls = (name: string) =>
		coverage.get(name)?.kind === 'service' &&
		!!nodeTypes.get(enabled.find((n) => n.name === name)?.type ?? '')?.isPolling;
	const onlyTrigger = triggers.length === 1 ? coverage.get(triggers[0]) : undefined;
	// The trigger would poll with another sign-in than its own, for example a service account
	// in place of the user: the user's records refuse that identity.
	if (onlyTrigger?.kind === 'service' && onlyTrigger.signIn && polls(triggers[0])) {
		coverage.set(triggers[0], {
			kind: 'mocked',
			reason: 'the simulation does not issue the credential type of this polling trigger',
			service: onlyTrigger.service,
		});
	}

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

	const pollTrigger = triggers.length === 1 && polls(triggers[0]) ? triggers[0] : undefined;

	// The AI Gym answers every simulated service that the workflow calls. The case has data
	// for some of them. On each other one the user gets an empty account, so the service
	// checks the workflow's requests: the LLM mock accepts any request. The other services
	// of the same accounts are there too, as for a real user.
	const withData = candidates.filter((s) => data.services.includes(s.slug));
	const called = candidates.filter((s) => !withData.includes(s));
	const pollService = pollTrigger ? coverage.get(pollTrigger) : undefined;
	if (pollService?.kind === 'service' && !withData.includes(pollService.service)) {
		return nothingSimulated(`the polling trigger "${pollTrigger}" has no seeded data to poll`);
	}
	const worlds = Object.fromEntries(withData.map((s) => [s.slug, data.worlds[s.slug]]));
	// The generic service answers for the hosts of its seeded routes.
	const hostsOf = (service: SimService) =>
		service.slug === GENERIC_HTTP ? routeHosts(worlds[GENERIC_HTTP]) : service.hosts;
	const arrivals = data.arrivals.filter((a) => withData.some((s) => s.slug === a.service));
	const empty = [...called, ...sameAccountServices(context.services, candidates)];
	const ownZone = workflow.settings?.timezone;
	const timeZone =
		typeof ownZone === 'string' && ownZone !== 'DEFAULT' ? ownZone : context.timeZone;
	const seeded = await seed(context.admin, withData, worlds, data.ids, empty, timeZone);
	const services = [...withData, ...empty.filter((s) => seeded.emptyAccounts.includes(s.slug))];
	// A service that takes no empty account stays with the LLM mock.
	const refused = called.filter((s) => !services.includes(s)).map((s) => s.slug);
	const emptySlugs = called.filter((s) => services.includes(s)).map((s) => s.slug);
	const simulated = (name: string) => {
		const c = coverage.get(name);
		return c?.kind === 'service' && services.includes(c.service);
	};
	/** Why the LLM mock answers a node that calls a service. */
	const mockReason = (name: string) => {
		const c = coverage.get(name);
		if (c?.kind !== 'service') return c?.kind === 'mocked' ? c.reason : 'no reason known';
		return leftToMock.has(c.service.slug)
			? `the LLM mock answers another node of ${c.service.slug}`
			: `${c.service.slug} took no empty account`;
	};
	try {
		if (seeded.errors.length > 0) {
			throw new Error(`sim seeding failed: ${errorText(seeded.errors)}`);
		}
		if (refused.length > 0) {
			logger.warn(
				`    [${scenario.name}] sim: ${refused.join(', ')} took no empty account; the LLM mock answers it`,
			);
		}
		const sendArrivals = async () => {
			const errors = await applyArrivals(context.admin, services, seeded, arrivals);
			if (errors.length > 0) throw new Error(`sim arrivals failed: ${errorText(errors)}`);
		};
		// Failures the run's request guard answers itself. A tenant-wide setting on the sim
		// server would fail the next request of any service, not the one the scenario means.
		const guardFaults: Array<{
			hosts: string[];
			status: number;
			count: number;
			contains?: string;
			path?: string;
		}> = [];
		const applyFaults = async () => {
			for (const fault of data.faults) {
				const service = services.find((s) => s.slug === fault.service);
				if (!service) continue;
				const { status, count } = faultPlan(fault);
				// The service's own flag answers in the vendor's error format, but it cannot pick one call.
				const flag =
					fault.contains || fault.path || fault.type === 'revoke_tokens'
						? undefined
						: service.faultFlags.find((f) => f.status === status);
				if (flag) await context.admin.setFault(seeded.tenant, flag.name, count);
				else {
					guardFaults.push({
						hosts: hostsOf(service),
						status,
						count,
						...(fault.contains ? { contains: fault.contains } : {}),
						...(fault.path ? { path: fault.path } : {}),
					});
				}
			}
		};
		// Any other trigger finds the arrived records in place when it fires.
		if (!pollTrigger) await sendArrivals();

		// The credentials the AI Gym issued, one per service and type; the eval instance stores them for the run.
		const nodes = structuredClone(workflow.nodes);
		const issuedByType = new Map<string, Record<string, unknown>>();
		const runCredentials: Array<{ nodeName: string; type: string; data: Record<string, unknown> }> =
			[];
		for (const node of nodes) {
			const c = coverage.get(node.name);
			if (c?.kind !== 'service' || !c.credentialType || !simulated(node.name)) continue;
			// Two services can issue one type (`aws`): each node gets the credential of its own service.
			const issuedKey = `${c.service.slug}:${c.credentialType}`;
			let issued = issuedByType.get(issuedKey);
			if (!issued) {
				const source = context.catalog.credentialSource(c.credentialType, {
					services: [c.service.slug],
				});
				if (!source) throw new Error(`no source for ${c.credentialType}`);
				issued = (await context.admin.issueCredential(seeded.tenant, source.request)).data;
				issuedByType.set(issuedKey, issued);
			}
			runCredentials.push({ nodeName: node.name, type: c.credentialType, data: issued });
			if (c.signIn) node.parameters = { ...node.parameters, ...c.signIn };
		}

		// The scenario's failures hit the run, not a polling trigger's first poll.
		if (!pollTrigger) await applyFaults();

		// A field the build left for the user to fill stays as built: the harness sets no value.
		const emptyFields = emptySetupFields(nodes.filter((n) => simulated(n.name)));
		const llmMocked = enabled
			.filter((n) => coverage.get(n.name)?.kind !== 'internal' && !simulated(n.name))
			.map((n) => n.name);
		logger.verbose(`    [${scenario.name}] sim worlds: ${JSON.stringify(worlds)}`);
		logger.info(
			`    [${scenario.name}] sim: ${[
				withData.map((s) => s.slug).join(', '),
				...(emptySlugs.length > 0 ? [`empty account: ${emptySlugs.join(', ')}`] : []),
				...(llmMocked.length > 0 ? [`LLM mock: ${llmMocked.join(', ')}`] : []),
				...(emptyFields.length > 0 ? [`setup fields left empty: ${emptyFields.join(', ')}`] : []),
			]
				.filter((part) => part !== '')
				.join('; ')}`,
		);
		// An id the case names that its service did not keep: the same record has the service's id.
		const substitutions = data.ids.flatMap((id) => {
			const to = assignedId(id.text, seeded.refs[id.ref]);
			return to === undefined ? [] : [{ from: id.text, to }];
		});
		const substitute = (text: string) =>
			substitutions.reduce((t, s) => replaceWholeId(t, s.from, s.to), text);
		for (const node of nodes) {
			// An id the build looked up belongs to the build's tenant: the same record has another id here.
			if (input.buildRefs) repoint(node.parameters, input.buildRefs, seeded.refsByService);
			substituteStrings(node.parameters, substitute);
		}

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
		const simHosts = [...new Set(services.flatMap(hostsOf))];
		// A node of a service with no data, or a send-and-wait node, can share a host with a seeded service.
		const mockNodes = llmMocked;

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
			// A service stamps an arriving record with a whole second, and the next poll asks for
			// records from the time of this poll. So the records arrive in the second after it.
			await sleep(1050 - (Date.now() % 1000));
			await sendArrivals();
			await applyFaults();
			trigger = { startNode: pollTrigger, items: [] };
			pollState = firstPoll.pollState;
		} else {
			const state: Record<string, unknown> = {};
			for (const service of services) {
				state[service.slug] = await context.admin
					.state(seeded.tenant, service.slug)
					.catch(() => ({}));
			}
			trigger = await writeTriggerInput({
				workflow: { ...workflow, nodes },
				triggerNodes: triggers,
				scenario: {
					...scenario,
					dataSetup: substitute(scenario.dataSetup),
					successCriteria: substitute(scenario.successCriteria),
				},
				refs: seeded.refs,
				state,
				timeZone,
			});
		}
		const startNode = trigger.startNode;

		const dataSetup = substitute(scenario.dataSetup);
		// A mock run with the `sim` option: the AI Gym answers the seeded services, and the run
		// treats everything else as a plain mock run does.
		const result = await input.buildClient.executeWithLlmMock(
			workflow.id,
			// The route takes 2,000 characters of hints. The services' data travels whole, in `dataContext`.
			dataSetup.slice(0, HINTS_LIMIT),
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
					...(mockNodes.length > 0 ? { mockNodes } : {}),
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
					dataContext: [
						// What the hints above cut off.
						...(dataSetup.length > HINTS_LIMIT ? [`Data setup: ${dataSetup}`] : []),
						JSON.stringify(worlds),
						...(emptySlugs.length > 0 ? [emptyAccountNote(emptySlugs)] : []),
					]
						.join('\n\n')
						.slice(0, 20_000),
				},
			},
		);
		// The run filled these fields itself: the user's account has one option for each.
		const pickedFields = new Set(
			result.hints.warnings
				.filter((w) => w.startsWith(SETUP_FIELD_PICKED))
				.map((w) => w.slice(SETUP_FIELD_PICKED.length).split(' = ')[0].trim()),
		);
		const leftEmpty = emptyFields.filter((field) => !pickedFields.has(field));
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
						...(emptySlugs.length > 0 ? [`EMPTY ACCOUNT: ${emptyAccountNote(emptySlugs)}`] : []),
						...llmMocked.map(
							(name) => `${SIM_NOT_COVERED} the LLM mock answered "${name}" (${mockReason(name)})`,
						),
						...leftEmpty.map(
							(f) => `SETUP FIELD LEFT EMPTY: ${f} (the build left it for the user to fill)`,
						),
					],
				},
			},
			report: {
				services: services.map((s) => s.slug),
				worldNotes: data.notes,
				startingWorlds: worlds,
				arrivals,
				arrivalsAfterFirstPoll: pollTrigger !== undefined,
				finalState,
				unattributed,
			},
		};
	} finally {
		if (!input.options.keepArtifacts) await dropTenant(context.admin, seeded);
	}
}
