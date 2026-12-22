// The simulated services of one Agent scenario. The Agent's node tools, and the nodes of the
// workflows it calls, reach a tenant of the AI Gym that holds the scenario's data, in every
// turn of the scenario. The LLM mock answers every other tool.
//
// ponytail: the steps after `coverScenario` repeat `runScenarioInSim` without its trigger and
// setup-field parts. Give both one function when a change must be made in both.

import type { AgentJsonConfig, InstanceAiEvalAgentExecutionRequest } from '@n8n/api-types';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';

import type { SimCaseInfo } from './case-data';
import type { NodeCoverage } from './coverage';
import { flagSimRun, type ServiceEvent } from './evidence';
import { applyArrivals, dropTenant, errorText, sameAccountServices, seed } from './seeding';
import { GENERIC_HTTP, routeHosts, type SimArrival, type SimService } from './sim-admin-client';
import {
	contextFor,
	coverScenario,
	emptyAccountNote,
	faultPlan,
	type SimOptions,
} from './sim-runner';
import type { N8nClient, WorkflowNodeResponse } from '../clients/n8n-client';
import type { EvalLogger } from '../harness/logger';
import type { ExecutionScenario } from '../types';

export type AgentSimFields = NonNullable<InstanceAiEvalAgentExecutionRequest['sim']>;

/** The services' side of an Agent scenario, for the verifier. */
export interface AgentSimReport {
	services: string[];
	/** Tools that the LLM mock answered, each with the reason. */
	llmMocked: string[];
	worldNotes: string;
	startingWorlds: Record<string, unknown>;
	arrivals: SimArrival[];
	requests: ServiceEvent[];
	finalState: Record<string, unknown>;
	/** Calls that the simulation does not implement. */
	gaps: string[];
}

export interface AgentSim {
	/** Sent with every turn of the scenario. */
	fields: AgentSimFields;
	/** Reads what the services hold after the turns, then drops the tenant. */
	finish(): Promise<AgentSimReport>;
}

/** The Agent's node tools and the nodes of the workflows it calls, as nodes. */
export async function agentToolNodes(
	config: Pick<AgentJsonConfig, 'tools'>,
	workflowNodes: (workflowId: string) => Promise<WorkflowNodeResponse[]>,
): Promise<WorkflowNodeResponse[]> {
	const nodes: WorkflowNodeResponse[] = [];
	for (const tool of config.tools ?? []) {
		if (tool.type === 'node') {
			nodes.push({
				name: tool.name,
				type: tool.node.nodeType,
				typeVersion: tool.node.nodeTypeVersion,
				parameters: tool.node.nodeParameters,
				credentials: tool.node.credentials,
			});
		} else if (tool.type === 'workflow' && tool.workflowId) {
			const called = await workflowNodes(tool.workflowId);
			nodes.push(
				...called
					.filter((node) => !node.disabled)
					.map((node) => ({ ...node, name: `${tool.name} › ${node.name}` })),
			);
		}
	}
	return nodes;
}

/** Seeds a tenant with the scenario's data and issues the credentials of the Agent's tools. */
export async function openAgentSim(input: {
	options: SimOptions;
	client: N8nClient;
	config: Pick<AgentJsonConfig, 'tools'>;
	scenario: ExecutionScenario;
	caseInfo: SimCaseInfo;
	logger: EvalLogger;
}): Promise<AgentSim | { notCovered: string[] }> {
	const { scenario, logger } = input;
	const context = await contextFor(input.options, input.client);
	const nodes = await agentToolNodes(
		input.config,
		async (id) => (await input.client.getWorkflow(id)).nodes,
	);
	const covered = await coverScenario({
		context,
		nodeTypes: await context.nodeTypes,
		nodes,
		scenario,
		caseInfo: input.caseInfo,
		logger,
		// The eval changes how a workflow node signs in. It cannot change a tool of the Agent.
		mockInstead: (_node, c) =>
			c.kind === 'service' && c.signIn
				? {
						kind: 'mocked',
						reason: 'the tool signs in with a credential that the simulation does not issue',
						service: c.service,
					}
				: undefined,
	});
	if (covered.kind === 'not-covered') return { notCovered: covered.reasons };
	const { coverage, data } = covered;

	// A service that one tool cannot sign in to is left to the LLM mock for every tool:
	// requests are routed by host, so the two answers would mix.
	const mocked = [...coverage].flatMap(([name, c]) =>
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
	if (candidates.length === 0) {
		return {
			notCovered: [
				'no tool calls a simulated service',
				...mocked.map((m) => `${m.name}: ${m.reason}`),
			],
		};
	}

	const withData = candidates.filter((s) => data.services.includes(s.slug));
	const called = candidates.filter((s) => !withData.includes(s));
	const worlds = Object.fromEntries(withData.map((s) => [s.slug, data.worlds[s.slug]]));
	const hostsOf = (service: SimService) =>
		service.slug === GENERIC_HTTP ? routeHosts(worlds[GENERIC_HTTP]) : service.hosts;
	const arrivals = data.arrivals.filter((a) => withData.some((s) => s.slug === a.service));
	const empty = [...called, ...sameAccountServices(context.services, candidates)];
	const seeded = await seed(context.admin, withData, worlds, data.ids, empty, context.timeZone);
	const drop = async () => {
		if (!input.options.keepArtifacts) await dropTenant(context.admin, seeded);
	};
	try {
		if (seeded.errors.length > 0) {
			throw new Error(`sim seeding failed: ${errorText(seeded.errors)}`);
		}
		const services = [...withData, ...empty.filter((s) => seeded.emptyAccounts.includes(s.slug))];
		const emptySlugs = called.filter((s) => services.includes(s)).map((s) => s.slug);
		const arrivalErrors = await applyArrivals(context.admin, services, seeded, arrivals);
		if (arrivalErrors.length > 0) {
			throw new Error(`sim arrivals failed: ${errorText(arrivalErrors)}`);
		}

		// One credential per type: the eval instance gives it to every tool that asks for the type.
		const credentials = new Map<string, Record<string, unknown>>();
		for (const c of coverage.values()) {
			if (c.kind !== 'service' || !c.credentialType || !services.includes(c.service)) continue;
			if (credentials.has(c.credentialType)) continue;
			const source = context.catalog.credentialSource(c.credentialType, {
				services: [c.service.slug],
			});
			if (!source) throw new Error(`no source for ${c.credentialType}`);
			const issued = await context.admin.issueCredential(seeded.tenant, source.request);
			credentials.set(c.credentialType, issued.data);
		}

		const faults: NonNullable<AgentSimFields['faults']> = [];
		for (const fault of data.faults) {
			const service = services.find((s) => s.slug === fault.service);
			if (!service) continue;
			const { status, count } = faultPlan(fault);
			// The service's own flag answers in the vendor's error format, but it cannot pick one call.
			const flag =
				fault.contains || fault.type === 'revoke_tokens'
					? undefined
					: service.faultFlags.find((f) => f.status === status);
			if (flag) await context.admin.setFault(seeded.tenant, flag.name, count);
			else {
				faults.push({
					hosts: hostsOf(service),
					status,
					count,
					...(fault.contains ? { contains: fault.contains } : {}),
				});
			}
		}

		const llmMocked = nodes.flatMap((node) => {
			const c = coverage.get(node.name);
			if (!c || c.kind === 'internal') return [];
			if (c.kind === 'mocked') return [`${node.name} (${c.reason})`];
			if (services.includes(c.service)) return [];
			return [
				`${node.name} (${
					leftToMock.has(c.service.slug)
						? `the LLM mock answers another tool of ${c.service.slug}`
						: `${c.service.slug} took no empty account`
				})`,
			];
		});
		logger.info(
			`    [${scenario.name}] agent sim: ${[
				withData.map((s) => s.slug).join(', '),
				...(emptySlugs.length > 0 ? [`empty account: ${emptySlugs.join(', ')}`] : []),
				...(llmMocked.length > 0 ? [`LLM mock: ${llmMocked.join(', ')}`] : []),
			]
				.filter((part) => part !== '')
				.join('; ')}`,
		);

		return {
			fields: {
				simTenant: seeded.tenant,
				simHosts: [...new Set(services.flatMap(hostsOf))],
				credentials: [...credentials].map(([type, credentialData]) => ({
					type,
					data: credentialData,
				})),
				...(faults.length > 0 ? { faults } : {}),
			},
			finish: async () => {
				try {
					const events: ServiceEvent[] = (await context.admin.events(seeded.tenant)).map((e) => ({
						...e,
						service: e.service ?? '',
					}));
					const finalState: Record<string, unknown> = {};
					for (const service of services) {
						finalState[service.slug] = await context.admin
							.state(seeded.tenant, service.slug)
							.catch((error: unknown) => {
								// The AI Gym caps an answer's size. The requests still show what the run wrote.
								if (!getErrorMessage(error).includes('response_too_large')) throw error;
								return { note: 'This state is too large to read. Use the requests.' };
							});
					}
					return {
						services: services.map((s) => s.slug),
						llmMocked,
						worldNotes: [data.notes, emptySlugs.length > 0 ? emptyAccountNote(emptySlugs) : '']
							.filter((note) => note !== '')
							.join(' '),
						startingWorlds: worlds,
						arrivals,
						requests: events.filter((e) => e.kind === 'request' && e.request),
						finalState,
						gaps: flagSimRun(events).gaps,
					};
				} finally {
					await drop();
				}
			},
		};
	} catch (error) {
		await drop();
		throw error;
	}
}
