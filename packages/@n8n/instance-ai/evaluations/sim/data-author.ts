// ---------------------------------------------------------------------------
// The writer of a case's data, with access to the AI Gym.
//
// It loads its data into a scratch tenant, reads it back through the service's
// own API, as the workflow will, and corrects it. Its answer counts only when
// it loads into a fresh tenant. What a service cannot hold is listed as a gap.
// ---------------------------------------------------------------------------

import { Tool } from '@n8n/agents';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { isRecord } from '@n8n/utils/is-record';
import { z } from 'zod/v3';

import { createEvalAgent } from '../../src';
import {
	applyArrivals,
	bareId,
	type CaseId,
	dropTenant,
	errorText,
	seed,
	type SeededTenant,
	type SeedError,
} from './seeding';
import {
	type CaseWorlds,
	caseWriterPrompt,
	CASE_INSTRUCTIONS,
	parseArrivals,
	parseWorlds,
	type ScenarioChanges,
	scenarioFaultsSchema,
	SCENARIO_INSTRUCTIONS,
	scenarioWriterPrompt,
} from './setup-writers';
import type { SimAdminClient, SimArrival, SimService } from './sim-admin-client';
import type { ExecutionScenario } from '../types';

/** One request to a simulated service, sent inside a tenant. */
export type SimRequest = (request: {
	tenant: string;
	method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
	url: string;
	headers?: Record<string, string>;
	body?: Record<string, unknown> | unknown[] | string;
}) => Promise<{ status: number; body: unknown }>;

export interface AuthorContext {
	admin: SimAdminClient;
	request: SimRequest;
}

/** The result of loading an answer into a fresh tenant. */
export interface AnswerCheck {
	errors: SeedError[];
	refs: Record<string, string>;
}

/** One tool round shows the writer this many characters of a service's answer. */
const SHOWN = 12_000;
/** Tool rounds of one writing session. */
const ROUNDS = 40;

const shown = (value: unknown): string => {
	const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
	return text.length > SHOWN ? `${text.slice(0, SHOWN)} … (cut)` : text;
};

const PROCEDURE = `## How you work

You have a scratch copy of the services. Use it before you answer:
1. load_data: load your world documents. Read the errors and the ids each record got.
2. call_api: read your data back through the service's real API, with the calls a workflow would make (list the
   rows of the sheet, the messages of the channel, the issues of the team). get_credential gives you the token to
   send. read_state shows what the service holds when you do not know which call to make.
3. Compare what comes back with the case text: every name, value, date and link between records. A field that
   comes back empty, a default value in place of yours, or a literal placeholder is a mistake in your data: correct
   it and load again.
4. submit your answer. It is loaded into a fresh copy: when that fails you get the errors, and you submit again.
   The first answer that loads is final. Submit the whole answer, never a part of it as a test.

Dates. The data is kept and used on later days. Never write a calendar date that is only right today. For a date
that the case gives relative to now ("due in 2 days", "received yesterday"), write {{date:+2d}} or {{date:-1d}}
(a YYYY-MM-DD date) or {{datetime:-3h}} (an ISO time) inside the value: it is filled in when the data is loaded,
and you see the result when you read it back. For another format, add it after a "|", from YYYY, MM, DD, HH and
mm: {{date:+2d|DD/MM}}. Count calendar months with "mo": last month is {{date:-1mo|YYYY-MM}}, never a number of
days. For a day of this week or of last week, count from the Monday of this week with "week": the Tuesday of last
week is {{date:week-6d}}, the Friday of this week is {{date:week+4d}}. The date is the date where the workflow runs. Set the "timezone" of the world to the time zone that the case names. A date the
case gives as a fixed date stays as written. When the case works on the records of a period (yesterday's orders,
last week's tickets), a workflow asks the service for that period only: give each of those records a time inside
the period ("-1d" for yesterday), not the time of loading.

Gaps. When a service cannot hold something the case needs (a field it drops, a past date it will not take, an
action it does not have), try another way to write it, at most three ways. If none works, leave it out and name
it in "gaps", one line each: the service, what the case needs, and what the service did. Never hide a gap by
changing what the case says. A gap is about a listed service only. A service that is not listed, a company's own
API or a website is answered elsewhere: say nothing about it. What a later scenario changes is not a gap either.

Stop after submit accepts your answer.`;

const ACTIONS = `
do_action: an action of a person other than the workflow (a customer sends a message, a mail arrives). Use it to
find the action type and the params the service takes, and read the record back afterwards. An arrival you submit
must have worked here first. Refer to records by their world refs or by the ids load_data gave. A service may list
no events: its action types are then not written down, so find them here. The error of a wrong type or a missing
param is your guide, and so is how the real service names what a person does.`;

const worldEntries = z
	.array(
		z.object({ service: z.string(), world: z.string().describe('the world, as a JSON object') }),
	)
	.describe('One world document per service.');

class Scratch {
	seeded: SeededTenant | undefined;

	constructor(
		private readonly context: AuthorContext,
		private readonly services: SimService[],
		/** Worlds that every load starts from; the writer's worlds replace them per service. */
		private readonly base: Record<string, unknown>,
		private readonly ids: () => CaseId[],
	) {}

	async load(worlds: Record<string, unknown>): Promise<string> {
		await this.close();
		this.seeded = await seed(
			this.context.admin,
			this.services,
			{ ...this.base, ...worlds },
			this.ids(),
		);
		const ids = Object.fromEntries(
			Object.entries(this.seeded.refsByService).map(([service, refs]) => [
				service,
				Object.fromEntries(Object.entries(refs).map(([ref, id]) => [ref, bareId(id)])),
			]),
		);
		return shown({
			loaded: this.seeded.errors.length === 0,
			errors: this.seeded.errors,
			ids,
		});
	}

	async close(): Promise<void> {
		if (this.seeded) await dropTenant(this.context.admin, this.seeded);
		this.seeded = undefined;
	}
}

const NOT_LOADED = 'Nothing is loaded yet: call load_data first.';

function scratchTools(
	context: AuthorContext,
	services: SimService[],
	scratch: Scratch,
	withActions: boolean,
) {
	const service = (slug: string) => services.find((s) => s.slug === slug);
	const tools = [
		new Tool('load_data')
			.description(
				'Loads world documents into a new scratch copy of the services (the earlier copy is dropped). Returns the errors and the id each record got, per service.',
			)
			.input(z.object({ worlds: worldEntries }))
			.handler(async (input) => await scratch.load(parseWorlds(input.worlds)))
			.build(),
		new Tool('read_state')
			.description('Shows what one service holds in the scratch copy, with its ids.')
			.input(z.object({ service: z.string() }))
			.handler(async (input) => {
				if (!scratch.seeded) return NOT_LOADED;
				try {
					return shown(await context.admin.state(scratch.seeded.tenant, input.service));
				} catch (error) {
					return `No state: ${getErrorMessage(error)}`;
				}
			})
			.build(),
		new Tool('get_credential')
			.description(
				"Gives the credential n8n would use on one service of the scratch copy (a token, a key). Send it with call_api the way the service's API expects. A service can issue several credentials with different rights: the answer lists the other types.",
			)
			.input(
				z.object({
					service: z.string(),
					type: z
						.string()
						.describe('the n8n credential type to get, or an empty string for the default'),
				}),
			)
			.handler(async (input) => {
				if (!scratch.seeded) return NOT_LOADED;
				const info = service(input.service)?.credentialInfo;
				const credential =
					info?.find((c) => c.n8nType === input.type) ??
					info?.find((c) => c.isDefault) ??
					info?.[0];
				if (!credential) return `"${input.service}" issues no credential.`;
				try {
					const issued = await context.admin.issueCredential(scratch.seeded.tenant, {
						service: input.service,
						credential: credential.id,
					});
					const otherTypes = info?.filter((c) => c !== credential).map((c) => c.n8nType);
					return shown({ n8nType: credential.n8nType, data: issued.data, otherTypes });
				} catch (error) {
					return `No credential: ${getErrorMessage(error)}`;
				}
			})
			.build(),
		new Tool('call_api')
			.description(
				"Sends one request to a service's real API in the scratch copy, as a workflow would. The URL is the service's real URL (one of its hosts).",
			)
			.input(
				z.object({
					method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
					url: z.string(),
					headers: z
						.array(z.object({ name: z.string(), value: z.string() }))
						.describe('with the credential, the way the API expects it'),
					body: z.string().describe('the JSON body, or an empty string'),
				}),
			)
			.handler(async (input) => {
				if (!scratch.seeded) return NOT_LOADED;
				let body: Record<string, unknown> | unknown[] | string | undefined;
				if (input.body.trim()) {
					let parsed: unknown;
					try {
						parsed = JSON.parse(input.body);
					} catch {}
					body = isRecord(parsed) || Array.isArray(parsed) ? parsed : input.body;
				}
				try {
					const answer = await context.request({
						tenant: scratch.seeded.tenant,
						method: input.method,
						url: input.url,
						headers: Object.fromEntries(input.headers.map((h) => [h.name, h.value])),
						body,
					});
					return shown(answer);
				} catch (error) {
					return `The request was not sent: ${getErrorMessage(error)}`;
				}
			})
			.build(),
	];
	if (withActions) {
		tools.push(
			new Tool('do_action')
				.description(
					'Makes a person other than the workflow act on a service of the scratch copy. Returns the error, or that it worked.',
				)
				.input(
					z.object({
						service: z.string(),
						type: z.string().describe('the action type'),
						params: z.string().describe('the action params, as a JSON object'),
					}),
				)
				.handler(async (input) => {
					if (!scratch.seeded) return NOT_LOADED;
					let params: unknown;
					try {
						params = JSON.parse(input.params);
					} catch {}
					if (!isRecord(params)) return 'params is not a JSON object.';
					const errors = await applyArrivals(context.admin, services, scratch.seeded, [
						{ service: input.service, type: input.type, params },
					]);
					return errors.length === 0 ? 'It worked.' : errorText(errors);
				})
				.build(),
		);
	}
	return tools;
}

/** Runs one writing session; the answer is what the last accepted `submit` held. */
async function author<T>(input: {
	name: string;
	instructions: string;
	prompt: string;
	tools: ReturnType<typeof scratchTools>;
	submit: ReturnType<Tool['build']>;
	accepted: () => T | undefined;
	scratch: Scratch;
}): Promise<T> {
	const agent = createEvalAgent(input.name, { instructions: input.instructions, cache: true });
	agent.tool([...input.tools, input.submit]);
	try {
		await agent.generate(input.prompt, { maxIterations: ROUNDS });
	} finally {
		await input.scratch.close();
	}
	const answer = input.accepted();
	if (answer === undefined) throw new Error(`${input.name} ended with no accepted answer`);
	return answer;
}

const gapsSchema = z
	.array(z.string())
	.describe(
		'What a service could not hold, one line each; empty when the data holds all the case needs.',
	);

export interface AuthoredCase extends CaseWorlds {
	gaps: string[];
	/** World ref -> id, from the fresh tenant the answer loaded into. */
	refs: Record<string, string>;
}

/** The user's accounts, written and read back on the gym. */
export async function authorCase(
	context: AuthorContext,
	input: {
		services: SimService[];
		userRequest: string;
		history?: string;
		scenarios: ExecutionScenario[];
		check: (worlds: Record<string, unknown>, ids: CaseId[]) => Promise<AnswerCheck>;
	},
): Promise<AuthoredCase> {
	let ids: CaseId[] = [];
	let accepted: AuthoredCase | undefined;
	const scratch = new Scratch(context, input.services, {}, () => ids);
	const submit = new Tool('submit')
		.description(
			'Your answer: the world of every listed service. It is loaded into a fresh copy; on errors, correct and submit again.',
		)
		.input(
			z.object({
				worlds: worldEntries,
				ids: z
					.array(z.object({ text: z.string(), ref: z.string() }))
					.describe(
						'Ids the request or a scenario names, with the ref of the entity each belongs to.',
					),
				gaps: gapsSchema,
			}),
		)
		.handler(async (answer) => {
			const worlds = parseWorlds(answer.worlds);
			ids = answer.ids;
			const check = await input.check(worlds, answer.ids);
			if (check.errors.length > 0) return `Not accepted: ${errorText(check.errors)}`;
			accepted = { worlds, ids: answer.ids, gaps: answer.gaps, refs: check.refs };
			return 'Accepted. Stop now.';
		})
		.build();
	return await author({
		name: 'eval-sim-case-author',
		instructions: `${CASE_INSTRUCTIONS}\n\n${PROCEDURE}`,
		prompt: caseWriterPrompt(input),
		tools: scratchTools(context, input.services, scratch, false),
		submit,
		accepted: () => accepted,
		scratch,
	});
}

export interface AuthoredScenario extends ScenarioChanges {
	gaps: string[];
}

/** What one scenario changes in the accounts, written and read back on the gym. */
export async function authorScenario(
	context: AuthorContext,
	input: {
		services: SimService[];
		caseWorlds: Record<string, unknown>;
		caseIds: CaseId[];
		userRequest: string;
		scenario: ExecutionScenario;
		/** Instructions that this call adds to the scenario instructions. */
		also?: string;
		check: (worlds: Record<string, unknown>, arrivals: SimArrival[]) => Promise<AnswerCheck>;
	},
): Promise<AuthoredScenario> {
	let accepted: AuthoredScenario | undefined;
	const scratch = new Scratch(context, input.services, input.caseWorlds, () => input.caseIds);
	const submit = new Tool('submit')
		.description(
			'Your answer for this scenario. It is loaded into a fresh copy, arrivals included; on errors, correct and submit again.',
		)
		.input(
			z.object({
				worlds: worldEntries.describe(
					"One world document per service whose data differs from the case's in this scenario.",
				),
				arrivals: z
					.array(
						z.object({
							service: z.string(),
							type: z.string().describe('an action type that worked with do_action'),
							params: z.string().describe('the action params, as a JSON object'),
						}),
					)
					.describe(
						'Records that come in from outside during the scenario and start the workflow, in order. Not in the worlds.',
					),
				faults: scenarioFaultsSchema,
				notes: z.string(),
				gaps: gapsSchema,
			}),
		)
		.handler(async (answer) => {
			let arrivals: SimArrival[];
			try {
				arrivals = parseArrivals(answer.arrivals);
			} catch (error) {
				return `Not accepted: ${getErrorMessage(error)}`;
			}
			const known = new Set(input.services.map((s) => s.slug));
			const worlds = Object.fromEntries(
				Object.entries(parseWorlds(answer.worlds)).filter(([slug]) => known.has(slug)),
			);
			const check = await input.check(worlds, arrivals);
			if (check.errors.length > 0) return `Not accepted: ${errorText(check.errors)}`;
			accepted = {
				worlds,
				arrivals,
				faults: answer.faults,
				notes: answer.notes,
				gaps: answer.gaps,
			};
			return 'Accepted. Stop now.';
		})
		.build();
	return await author({
		name: 'eval-sim-scenario-author',
		instructions: [
			`${SCENARIO_INSTRUCTIONS}\n\n${PROCEDURE}\n${ACTIONS}`,
			...(input.also ? [input.also] : []),
		].join('\n\n'),
		prompt: scenarioWriterPrompt(input),
		tools: scratchTools(context, input.services, scratch, true),
		submit,
		accepted: () => accepted,
		scratch,
	});
}
