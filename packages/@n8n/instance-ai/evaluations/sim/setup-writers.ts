// ---------------------------------------------------------------------------
// The LLM steps of a simulated run.
//
// Once per case, from the case text ONLY (never a workflow), so a workflow that
// targets the wrong resource finds it missing, as it would for a real user:
//   1. service picker: the simulated services the user's accounts cover;
//   2. case writer: those accounts when the user makes the request;
//   3. scenario writer: what one scenario changes in them, what arrives and what fails.
// Per run:
//   4. trigger writer: the start node and the items it emits.
// What each service accepts comes from its manifest, not from this file.
// Steps 2 and 3 run with access to the AI Gym (data-author.ts); the one-answer
// writers here are what they fall back to without it.
// ---------------------------------------------------------------------------

import { isRecord } from '@n8n/utils/is-record';
import { DateTime } from 'luxon';
import { z } from 'zod/v3';

import { createEvalAgent } from '../../src';
import { bareId, type CaseId } from './seeding';
import { GENERIC_HTTP, type SimArrival, type SimService } from './sim-admin-client';
import type { WorkflowResponse } from '../clients/n8n-client';
import type { ExecutionScenario } from '../types';

const WORLD_FORMAT = `A world document is one JSON object, written once and projected into its service:
{"world_version": 1, "timezone": "Europe/Berlin",
 "persona": {"ref": "person:me", "name": "...", "email": "...@acme.test"},
 "people": [{"ref": "person:jo", "name": "...", "email": "...", "org": "org:acme"}],
 "orgs": [{"ref": "org:acme", "name": "Acme GmbH", "domain": "acme.test"}],
 "entities": [{"ref": "<kind>:<name>", "kind": "<one of the service's kinds>", ...fields from the kind's schema}],
 "placement": {"<entity ref>": ["<service slug>"]},
 "timeline": [{"at": "+10m", "ref": "<entity ref>", "action": "deliver", "service": "<slug>"}],
 "native": {"<service>": {...}}}
Refs are stable logical names. The service gives each entity a native id; an entity keeps the id you set in its "id"
field. Times are relative ("-3d", "+1d 10:00") and resolve against the real clock: never set a fixed "now". "native"
passes service-specific objects through as-is, for what the neutral kinds cannot express; follow the service's native
schema.

Documents. A document that travels with a message (an invoice, a CV, a report, a contract) is a file in real life. Give
the message the file as an attachment, as a PDF unless the case names another format, with the text of the document as
its content, in the form the service's example shows. Keep the facts of the document in the body of the message too,
unless the case says that they are only in the file.`;

const cap = (value: unknown, max: number): string => {
	const text = typeof value === 'string' ? value : JSON.stringify(value);
	return text.length > max ? `${text.slice(0, max)} …` : text;
};

const GENERIC_HTTP_DOC = `This service answers for an API or a web page that no other listed service covers: a company's own API,
a public test API, a page that a workflow reads. A route is the answer to one request: "host", "method", "path",
"status" and "body" (JSON, or text with a "content_type" such as text/html). A path part in braces, as in
/orders/{id}, matches any value. Write one route for each request that the case or the scenario describes, with the
host and the path that the text gives. When the text gives no path, write the path that such an API usually has. The
body holds the records that the text describes, with its exact values, in the shape that this kind of API returns. A
route answers the same on every call of one scenario, and a scenario can have routes of its own. A body is fixed
text: it cannot repeat a value of the request. When the answer holds a value of the request (the date or the id of
the path), write one route for each value that the records of the scenario use, with the value in the path and in
the body. When one path answers differently for different query values (the pages of a list), write one route for
each answer and give it a "query": an object of the query values, as strings, that the request must have. The
route with the most matching query values answers. A request with no route gets 404. Never write a route for a host of another listed service or
of an AI model provider. The service also refuses the host of a product that the simulation covers with a service of
its own, listed here or not (error simulated_host_conflict): leave such a host out.`;

/** What one service accepts: an example world and the events it takes. */
export function serviceMaterial(service: SimService): string {
	if (service.slug === GENERIC_HTTP) {
		return [
			`### Service "${GENERIC_HTTP}" (hosts: every host that no other listed service covers)`,
			GENERIC_HTTP_DOC,
			`Example world: ${cap(service.example, 6000)}`,
		].join('\n');
	}
	const lines = [`### Service "${service.slug}" (hosts: ${service.hosts.join(', ')})`];
	if (service.example) lines.push(`Example world: ${cap(service.example, 6000)}`);
	if (service.events?.length) lines.push(`Events (arrivals): ${cap(service.events, 6000)}`);
	if (!service.example) {
		lines.push(
			'It has no example world. Use the neutral kinds that fit (email_thread, table, chat_message, channel, document, crm_contact, task); a seeding error names what it rejects.',
		);
	}
	return lines.join('\n');
}

/** Who n8n can sign in as on each service. A build picks one, so the data must hold for each. */
function identities(services: SimService[]): string[] {
	const lines = services.flatMap((service) =>
		service.credentialInfo
			.filter((c) => c.n8nType)
			.map((c) => {
				const who = /\b(bot|app)\b/i.test(c.doc ?? '') ? '' : '; signs in as the persona';
				return `${service.slug}: ${String(c.n8nType)}${c.doc ? ` (${c.doc}${who})` : ''}`;
			}),
	);
	return [
		'## Who n8n signs in as',
		[
			'Each line is a credential a workflow can use. A user or member credential acts as the persona and sees',
			"what the persona sees; a bot credential acts as the app's bot. When a scenario says a call fails for lack",
			'of access, take that access away from every identity of that service, so the service refuses the call as',
			'it really would.',
		].join(' '),
		...lines,
	];
}

const scenarioText = (scenario: ExecutionScenario): string =>
	[
		`## Scenario "${scenario.name}"`,
		`description: ${scenario.description}`,
		`dataSetup: ${scenario.dataSetup}`,
		`successCriteria: ${scenario.successCriteria}`,
	].join('\n');

/** A try that did not seed, shown to the writer so it corrects its answer. */
export interface FailedTry {
	answer: unknown;
	errors: string;
}

/** What the case gives before the live turns. It is part of the case, so the accounts must fit it. */
const historySection = (history: string | undefined): string[] =>
	history
		? [
				'## Before this conversation (the workflows the user already has, and the earlier conversation)',
				cap(history, 60000),
			]
		: [];

const failedTry = (previous: FailedTry | undefined): string[] =>
	previous
		? [
				'## Your previous answer failed to seed',
				cap(previous.answer, 20000),
				'Errors:',
				previous.errors,
				'Fix it and answer again in full.',
			]
		: [];

// Structured output closes every object (additionalProperties: false), so free-form JSON travels as strings.
const worldEntriesSchema = z.array(
	z.object({
		service: z.string().describe('the service slug'),
		world: z.string().describe('the world document, as a JSON object'),
	}),
);

/** Parses JSON-string worlds; an entry that is not a JSON object is left out. */
export function parseWorlds(entries: Array<{ service: string; world: string }>) {
	const worlds: Record<string, Record<string, unknown>> = {};
	for (const { service, world } of entries) {
		try {
			const parsed: unknown = JSON.parse(world);
			if (isRecord(parsed)) worlds[service] = parsed;
		} catch {}
	}
	return worlds;
}

const PICK_INSTRUCTIONS = `You get one test case of an AI agent that builds n8n workflows for a user: the user's request and
the test scenarios, and sometimes an earlier conversation and the workflows the user already has. You also get the list of SaaS services that a simulation can stand in for. Pick the services of the
list that the user has an account on in this case: a service the request or a scenario names, or one a workflow must
call to do what the request asks. Answer with slugs from the list only. A service that is not on the list is left
out.

The list can have the entry "${GENERIC_HTTP}". It is not a product and the user needs no account for it: it stands
for every API and web page that no other entry covers. Pick it when the request, the earlier conversation or a
scenario gives the URL or the host of such an API or page (an example host such as api.example.com counts), or
describes an API or a site of the user's own that a workflow must call.`;

const pickSchema = z.object({ services: z.array(z.string()) });

/** The simulated services the case's accounts cover, by slug. */
export async function pickServices(input: {
	services: SimService[];
	userRequest: string;
	history?: string;
	scenarios: ExecutionScenario[];
}): Promise<string[]> {
	const prompt = [
		'## Simulated services',
		input.services
			.map((s) => {
				if (s.slug === GENERIC_HTTP) {
					return `- ${GENERIC_HTTP} (any API or web page that no other service of this list covers)`;
				}
				const types = s.credentialInfo.flatMap((c) => (c.n8nType ? [c.n8nType] : []));
				return `- ${s.slug} (hosts: ${s.hosts.join(', ')}${types.length > 0 ? `; n8n credentials: ${types.join(', ')}` : ''})`;
			})
			.join('\n'),
		...historySection(input.history),
		"## The user's request",
		input.userRequest,
		...input.scenarios.map(scenarioText),
	].join('\n\n');
	const agent = createEvalAgent('eval-sim-service-picker', {
		instructions: PICK_INSTRUCTIONS,
		cache: true,
	}).structuredOutput(pickSchema);
	const picked = pickSchema.safeParse((await agent.generate(prompt)).structuredOutput);
	if (!picked.success) throw new Error(`service picker returned no list: ${picked.error.message}`);
	const known = new Set(input.services.map((s) => s.slug));
	return [...new Set(picked.data.services.filter((slug) => known.has(slug)))];
}

const caseWorldsSchema = z.object({
	worlds: worldEntriesSchema.describe('One world document per listed service.'),
	ids: z
		.array(z.object({ text: z.string(), ref: z.string() }))
		.describe('Ids the request or a scenario names, with the ref of the entity each belongs to.'),
});

/** How the case's accounts are written; stored data written under other instructions is written again. */
export const CASE_INSTRUCTIONS = `You prepare simulated SaaS services for the test of an AI agent that builds n8n workflows for a user.
You write the user's accounts ONCE, from the case alone: the user's request, the test scenarios and, when the case has
them, the earlier conversation and the workflows the user already has. The workflow that the agent builds or changes
in this case is not shown to you. A workflow that later uses a resource the case never mentions must find it missing,
as it would for a real user. The accounts hold every resource that the earlier conversation or the user's own
workflows name, with the names and ids they use.

A listed service stands for the user's account on that product, also when the case calls it another instance, a second
account or the installation of another team (another n8n instance, a self-hosted GitLab). The data goes into that
service: it is the only one that a workflow can reach. Name in "gaps" only what one account cannot show, such as
records that the case spreads over several instances.

Write one world document per listed service, following its kinds, schemas and example: the user's accounts as they are
when the user makes the request. Create every container the request or a scenario names or implies (a channel, a
spreadsheet with its tabs and columns, a database), with the exact names they use. A container a workflow must read or
write but nobody names (the sheet it logs to, the channel it posts in) gets a plausible name: the real user picks one
at setup. The same holds when the user tells the agent to leave such a choice as a placeholder or for later: the
resource exists in the account, and only the field of the workflow stays empty. Fill the containers with the records the first scenario's dataSetup describes, with the exact values given,
and add only a small realistic background (the persona; a chat workspace's #general). Leave out what the scenarios say
does not exist. Do not add structure that the case does not name: a file that the case puts in a bucket or a drive
sits at its top level, with no folder and no prefix in its name.

When the request or a scenario names an id that a call will use (a spreadsheet, channel, user, database, page or
message id), set that id in the "id" field of its entity, and list it in "ids" with the entity's ref. Whole ids only;
never a short number that is not an id.

${WORLD_FORMAT}`;

export interface CaseWorlds {
	worlds: Record<string, Record<string, unknown>>;
	ids: CaseId[];
}

interface CaseWriterInput {
	services: SimService[];
	userRequest: string;
	history?: string;
	scenarios: ExecutionScenario[];
	previous?: FailedTry;
}

/** What the case writer reads: the services, who n8n signs in as, and the case text. */
export const caseWriterPrompt = (input: CaseWriterInput): string =>
	[
		`## Services to prepare: ${input.services.map((s) => s.slug).join(', ')}`,
		...input.services.map(serviceMaterial),
		...identities(input.services),
		...historySection(input.history),
		"## The user's request",
		input.userRequest,
		...input.scenarios.map(scenarioText),
		...failedTry(input.previous),
	].join('\n\n');

export async function writeCaseWorlds(input: CaseWriterInput): Promise<CaseWorlds> {
	const prompt = caseWriterPrompt(input);
	const agent = createEvalAgent('eval-sim-case-writer', {
		instructions: CASE_INSTRUCTIONS,
		cache: true,
	}).structuredOutput(caseWorldsSchema);
	const written = caseWorldsSchema.safeParse((await agent.generate(prompt)).structuredOutput);
	if (!written.success) {
		throw new Error(`case writer returned no valid worlds: ${written.error.message}`);
	}
	return { worlds: parseWorlds(written.data.worlds), ids: written.data.ids };
}

export const scenarioFaultsSchema = z
	.array(
		z.object({
			service: z.string(),
			type: z.enum(['force_429', 'force_status', 'revoke_tokens']),
			code: z.number().int().optional().describe('force_status only: 500-599'),
			count: z.number().int().optional().describe('how many of the next calls fail'),
			contains: z
				.string()
				.optional()
				.describe('only a call that holds this exact text fails (a recipient, a record id)'),
			path: z
				.string()
				.optional()
				.describe(
					'only a call whose URL path ends with this fails ("/v1/pages"); never with a record id',
				),
		}),
	)
	.describe('Failures the scenario describes. A missing record is not a fault.');

const scenarioChangesSchema = z.object({
	worlds: worldEntriesSchema.describe(
		"One world document per service whose data differs from the case's in this scenario.",
	),
	arrivals: z
		.array(
			z.object({
				service: z.string().describe('the service slug'),
				type: z.string().describe("one of the service's events"),
				params: z.string().describe('the event params, as a JSON object'),
			}),
		)
		.describe(
			'Records that come in from outside during the scenario and start the workflow, in order. Not in the worlds.',
		),
	faults: scenarioFaultsSchema,
	notes: z.string(),
});

export interface ScenarioChanges {
	worlds: Record<string, Record<string, unknown>>;
	arrivals: SimArrival[];
	faults: z.infer<typeof scenarioChangesSchema>['faults'];
	notes: string;
}

/** How a scenario's changes are written; stored data written under other instructions is written again. */
export const SCENARIO_INSTRUCTIONS = `You prepare simulated SaaS services for ONE test scenario of an n8n workflow evaluation.
The user's accounts are already written from the user's request: the case's worlds, below. The workflow under test is
NOT shown to you on purpose. A workflow that uses a resource the request and the scenario never mention must find it
missing, as it would for a real user. Write what this scenario changes.

worlds. For each service whose data must differ from the case's world in this scenario, write that service's world
document again in full. Keep every ref, id and name of the case's world, and change only what the scenario's dataSetup
says: put every record it describes into the world, with the exact values given, and take out the records that
contradict it. When the scenario says something does not exist, is empty, was deleted or cannot be found, leave it
out: the service answers like the real one. Leave a service out of your answer only when the case's world already
holds exactly the data this scenario describes.

arrivals. The records that this scenario's run takes in as its input (the email it handles, the row it reacts to, the
message it answers) come in during the scenario: write each as an arrival, with the service's event that brings it
(from its listed events) and that event's params, and keep it out of the worlds. Do this whenever the service lists
such an event, also when the scenario words the record as data that is already there ("the mailbox returns one
email"): a workflow that reads on a schedule finds an arrived record in place, and a workflow that waits for new
records reacts only to arrivals. Keep a record in the worlds only when it must exist before the run (history, a record
with a given past date, a row that the run updates) or when no event can bring it. Refer to world records by their
refs, and to a spreadsheet's tab by its title. Arrivals carry no past time. Events are never failures.

faults. When the scenario says a service FAILS, add a fault instead of data: a rate limit is force_429; an outage or
server error is force_status with its 5xx code; revoked access, an invalid or expired credential is revoke_tokens.
"count" is how many of the service's next calls fail; a failure that then recovers is 1. When only the call for one
record fails (the email to one recipient, the update of one row), give "contains": a text that only that call holds,
copied exactly from the scenario (the recipient's address, the record's id). A workflow often looks a record up
before it writes it, and the lookup holds the same text. So when the scenario names the operation that fails and
the URL path of that API call ends with a fixed part (the page creation "/v1/pages", the message send), also give
"path": that end of the URL path. Leave "path" out when the URL path ends with a record id (the update or the delete
of one record). A missing record is not a fault.

${WORLD_FORMAT}`;

/** Added to the scenario instructions when the services come from the built workflow, not from the case text. */
export const CALLED_SERVICES_INSTRUCTIONS = `The services listed here are a special set. The built workflow calls them, and the case gives them no account
data: the user's request names no provider for that part (a flight search, a weather forecast, a job list), and the
build picked one. You do not see the workflow. When it calls such a service with a plain HTTP request, you get the
method and the URL of that request, and nothing else. For each service, write the records that the scenario says such
a provider returns or holds, with the exact values of the scenario's dataSetup, in the form of the service's example:
the data as the vendor holds it. A resource that a URL names (an actor, a dataset, a board) is the one that holds
those records: give it the id or the name that the URL uses. You do not know the values that the workflow searches
with (dates, limits, sort order). So give a record only the search fields that the scenario states, and leave out a
field that would make the record match one date or one query only. Leave a service out when the scenario gives
nothing that it would return or hold, for example a service that only sends: its account stays empty. Write no
arrivals for these services.`;

interface ScenarioWriterInput {
	services: SimService[];
	caseWorlds: Record<string, unknown>;
	userRequest: string;
	scenario: ExecutionScenario;
	previous?: FailedTry;
}

/** What the scenario writer reads: the services, the case's accounts and the scenario text. */
export const scenarioWriterPrompt = (input: ScenarioWriterInput): string =>
	[
		`## Services: ${input.services.map((s) => s.slug).join(', ')}`,
		...input.services.map(serviceMaterial),
		...identities(input.services),
		"## The case's worlds (the user's accounts)",
		cap(input.caseWorlds, 30000),
		"## The user's request",
		input.userRequest,
		scenarioText(input.scenario),
		...failedTry(input.previous),
	].join('\n\n');

/** Arrivals as the writer gives them, with their params parsed; throws on params that are no JSON object. */
export function parseArrivals(
	arrivals: Array<{ service: string; type: string; params: string }>,
): SimArrival[] {
	return arrivals.map((arrival) => {
		let params: unknown;
		try {
			params = JSON.parse(arrival.params);
		} catch {}
		if (!isRecord(params)) {
			throw new Error(
				`scenario writer returned ${arrival.service} ${arrival.type} params that are not a JSON object`,
			);
		}
		return { ...arrival, params };
	});
}

export async function writeScenarioChanges(input: ScenarioWriterInput): Promise<ScenarioChanges> {
	const prompt = scenarioWriterPrompt(input);
	const agent = createEvalAgent('eval-sim-scenario-writer', {
		instructions: SCENARIO_INSTRUCTIONS,
		cache: true,
	}).structuredOutput(scenarioChangesSchema);
	const written = scenarioChangesSchema.safeParse((await agent.generate(prompt)).structuredOutput);
	if (!written.success) {
		throw new Error(`scenario writer returned no valid answer: ${written.error.message}`);
	}
	return {
		worlds: parseWorlds(written.data.worlds),
		arrivals: parseArrivals(written.data.arrivals),
		faults: written.data.faults,
		notes: written.data.notes,
	};
}

const triggerSchema = z.object({
	startNode: z.string().describe('the trigger node this scenario starts from'),
	items: z.array(z.string()).describe('the json of each item it emits, each as a JSON object'),
});

export interface TriggerInput {
	startNode: string;
	items: Array<Record<string, unknown>>;
}

const TRIGGER_INSTRUCTIONS = `You write the input of one n8n workflow test run.
Pick the trigger node the scenario starts from, and write the items it emits, exactly as that n8n trigger node outputs
them (field names, nesting and types of the real node), with the values the scenario's dataSetup gives. A schedule or
manual trigger emits one item with the fields that node really outputs; its time fields carry the time of the run. A webhook or form trigger emits what n8n puts
in its item for the request the scenario describes. Field names come from the trigger's own definition (its form
fields, the payload the scenario describes), never from the expressions of the nodes that read them: a reader that
asks for a field the trigger does not emit is a workflow mistake to keep. A field that holds the id or URL of a record
or resource the services hold (the message the trigger fires for, a spreadsheet, a channel) carries the id the
services give it, from the seeded resources and state below (inside the vendor's usual URL for a URL field). Emit zero
items only when the scenario says the trigger fires with nothing. Write one item for each record that the scenario
says the trigger fires for: four new rows are four items.

Files. When the trigger emits a file (a form upload, a file in a webhook request, an attachment), give that item a
top-level "binary" object with one entry for each file. The key is the name of the binary property that the real
trigger uses. A Form Trigger takes the field's name when the field has one (versions from 2.4), else the field's label,
and writes an underscore for each character that is not a letter, a digit or an underscore. A field that accepts
several files adds "_0", "_1" and so on, one for each file. An entry has "fileName", "mimeType" and "text": the name of
the file and its readable content, as the scenario gives them. The run turns each entry into a real file.`;

/** The writer sometimes gives a whole n8n item: its fields are then under `json`. */
const itemFields = (item: unknown): unknown => {
	if (!isRecord(item) || !isRecord(item.json)) return item;
	const { json, binary, ...rest } = item;
	if (Object.keys(rest).length > 0) return item;
	return binary === undefined ? json : { ...json, binary };
};

export async function writeTriggerInput(input: {
	workflow: WorkflowResponse;
	triggerNodes: string[];
	scenario: ExecutionScenario;
	refs: Record<string, string>;
	/** What the simulated services hold when the trigger fires, with their ids. */
	state: Record<string, unknown>;
	/** Where the workflow runs. */
	timeZone: string;
}): Promise<TriggerInput> {
	const triggers = input.workflow.nodes.filter((n) => input.triggerNodes.includes(n.name));
	const downstream = Object.entries(input.workflow.connections ?? {})
		.filter(([source]) => input.triggerNodes.includes(source))
		.flatMap(([, outputs]) => JSON.stringify(outputs).match(/"node":"[^"]+"/g) ?? []);
	const readers = input.workflow.nodes
		.filter((n) => downstream.some((d) => d.includes(`"${n.name}"`)))
		.map((n) => ({ name: n.name, type: n.type, parameters: n.parameters }));
	const prompt = [
		'## Trigger nodes',
		cap(
			triggers.map((n) => ({
				name: n.name,
				type: n.type,
				typeVersion: n.typeVersion,
				parameters: n.parameters,
			})),
			8000,
		),
		'## Nodes that read the trigger output',
		cap(readers, 12000),
		'## Seeded resources (ref -> native id)',
		cap(Object.fromEntries(Object.entries(input.refs).map(([ref, id]) => [ref, bareId(id)])), 6000),
		'## Seeded state (what each simulated service holds, with native ids)',
		cap(input.state, 12000),
		'## Time of the run',
		DateTime.now().setZone(input.timeZone).toFormat("yyyy-MM-dd'T'HH:mm:ssZZ (cccc, z)"),
		scenarioText(input.scenario),
	].join('\n\n');
	const agent = createEvalAgent('eval-sim-trigger-writer', {
		instructions: TRIGGER_INSTRUCTIONS,
		cache: true,
	}).structuredOutput(triggerSchema);
	const result = await agent.generate(prompt);
	const trigger = triggerSchema.safeParse(result.structuredOutput);
	if (!trigger.success)
		throw new Error(`trigger writer returned no valid input: ${trigger.error.message}`);
	if (!input.triggerNodes.includes(trigger.data.startNode)) {
		throw new Error(
			`trigger writer picked "${trigger.data.startNode}", which is not a trigger of the workflow (${input.triggerNodes.join(', ')})`,
		);
	}
	const items = trigger.data.items.map((item): unknown => {
		try {
			return itemFields(JSON.parse(item));
		} catch {
			return undefined;
		}
	});
	if (!items.every(isRecord))
		throw new Error('trigger writer returned an item that is not a JSON object');
	return { startNode: trigger.data.startNode, items };
}
