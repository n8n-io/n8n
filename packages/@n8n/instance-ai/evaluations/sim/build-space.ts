// ---------------------------------------------------------------------------
// The user's accounts during a build against simulated services.
//
// Before the conversation, one tenant of the AI Gym is seeded with the case's
// accounts. The build thread's node requests go to it: a credential the user
// connects is a real account there, so the Assistant can look up its channels
// and sheets. Each scenario later runs on a fresh tenant of its own, and the ids
// the build took from this one are pointed at the same records there.
// ---------------------------------------------------------------------------

import { isRecord } from '@n8n/utils/is-record';

import { caseDataFor, type SimCaseInfo } from './case-data';
import type { SimRequest } from './data-author';
import type { SimCatalog } from './coverage';
import { wholeId } from './evidence';
import {
	bareId,
	dropTenant,
	errorText,
	type RefsByService,
	sameAccountServices,
	seed,
	substituteStrings,
} from './seeding';
import type { SimAdminClient, SimService } from './sim-admin-client';
import type { EvalLogger } from '../harness/logger';

export interface SimBuildSpace {
	tenant: string;
	/** The simulated services the user has an account on, by slug. */
	services: string[];
	/** World ref -> the id the record has in this tenant, per service. */
	refs: RefsByService;
	/** What the user knows of their own accounts: names and ids, no secrets. */
	accountNotes: string;
	/** The data of a credential of this type on the user's account; `undefined` when no simulated service issues the type. */
	credentialData(type: string): Promise<Record<string, unknown> | undefined>;
	close(): Promise<void>;
}

const NAME_KEYS = ['name', 'title'];
const LIST_KEYS = ['sheets', 'tabs'];

const strings = (value: unknown): string[] =>
	Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

const child = (list: unknown, index: number): unknown =>
	Array.isArray(list) ? list[index] : undefined;

/** A tab of a spreadsheet with its header row: `<title> (columns: a, b)`. */
function tabNote(tab: unknown): string | undefined {
	if (typeof tab === 'string') return tab;
	if (!isRecord(tab)) return undefined;
	const title = tab.title ?? tab.name;
	if (typeof title !== 'string') return undefined;
	const header = strings(tab.columns).length > 0 ? tab.columns : child(tab.rows, 0);
	const columns = strings(header);
	return columns.length > 0 ? `${title} (columns: ${columns.join(', ')})` : title;
}

/** One line per named thing of a world that the service gave an id: `<kind> "<name>" (id ...)`. */
function namedThings(world: unknown, refs: Record<string, string>): string[] {
	const lines: string[] = [];
	const visit = (value: unknown) => {
		if (Array.isArray(value)) return value.forEach(visit);
		if (!isRecord(value)) return;
		const { ref } = value;
		const name = NAME_KEYS.map((key) => value[key]).find((v) => typeof v === 'string');
		const id = typeof ref === 'string' ? refs[ref] : undefined;
		if (typeof ref === 'string' && typeof name === 'string' && id !== undefined) {
			const kind = typeof value.kind === 'string' ? value.kind : ref.split(':')[0];
			// A record can have more ids than its own: a Notion database and its data source.
			const ids = Object.entries(refs)
				.filter(([key]) => key.startsWith(`${ref}#`))
				.map(([key, sub]) => `${key.slice(ref.length + 1).replace(/_/g, ' ')} id ${bareId(sub)}`);
			const details = LIST_KEYS.flatMap((key) => {
				const tabs = (Array.isArray(value[key]) ? value[key] : []).flatMap(
					(tab) => tabNote(tab) ?? [],
				);
				return tabs.length > 0 ? [`${key}: ${tabs.join(', ')}`] : [];
			});
			// A table of one tab names the tab and its columns on itself.
			const own = tabNote({ title: value.sheet, columns: value.columns });
			if (own) details.push(`sheets: ${own}`);
			else if (strings(value.columns).length > 0) {
				details.push(`columns: ${strings(value.columns).join(', ')}`);
			}
			lines.push(
				`- ${kind} "${name}" (${[`id ${bareId(id)}`, ...ids].join('; ')})${details.length > 0 ? `; ${details.join('; ')}` : ''}`,
			);
		}
		Object.values(value).forEach(visit);
	};
	visit(world);
	return lines;
}

/** The user's accounts as the user knows them, per service: each thing with the id that service gives it. */
export function accountNotes(worlds: Record<string, unknown>, refs: RefsByService): string {
	return Object.entries(worlds)
		.map(([slug, world]) => {
			const persona = isRecord(world) && isRecord(world.persona) ? world.persona : {};
			const who = [persona.name, persona.email].filter((v) => typeof v === 'string').join(', ');
			return [
				`${slug}${who ? ` (signed in as ${who})` : ''}:`,
				...namedThings(world, refs[slug] ?? {}),
			].join('\n');
		})
		.join('\n');
}

/**
 * The account notes as a section for a judge. A setup step stores the id of a record (a
 * channel, a sheet), and a judge that has only the workflow cannot tell which record it is.
 */
export const accountNotesForJudge = (notes: string | undefined): string | undefined =>
	notes?.trim()
		? [
				"## The user's accounts on the connected services",
				'',
				'A workflow value can hold the id of a record in place of its name. Each line gives a record with the id that its service gave it.',
				'',
				notes,
			].join('\n')
		: undefined;

// A shorter id (a row number) would also match unrelated numbers in free text.
const SHORTEST_REPOINTED_ID = 6;

/**
 * Points the ids a build took from its own tenant at the same records of another
 * tenant: each id is replaced, as a whole token and longest first, by the id the
 * same ref has there on the same service.
 */
export function repoint(value: unknown, from: RefsByService, to: RefsByService): void {
	const swaps = new Map<string, string>();
	for (const [service, refs] of Object.entries(from)) {
		for (const [ref, id] of Object.entries(refs)) {
			const next = to[service]?.[ref];
			const [old, now] = [bareId(id), next === undefined ? undefined : bareId(next)];
			if (now !== undefined && now !== old && old.length >= SHORTEST_REPOINTED_ID) {
				swaps.set(old, now);
			}
		}
	}
	if (swaps.size === 0) return;
	const longestFirst = [...swaps].sort(([a], [b]) => b.length - a.length);
	substituteStrings(value, (text) =>
		longestFirst.reduce((result, [old, now]) => result.replace(wholeId(old, 'g'), now), text),
	);
}

/** Seeds the case's accounts into a tenant for the build; `undefined` when the case has none to simulate. */
export async function openBuildSpace(
	context: {
		admin: SimAdminClient;
		services: SimService[];
		catalog: SimCatalog;
		dataDir: string;
		request?: SimRequest;
		timeZone?: string;
	},
	caseInfo: SimCaseInfo,
	logger: EvalLogger,
): Promise<SimBuildSpace | undefined> {
	const data = await caseDataFor(context, caseInfo, logger);
	const seededSlugs = data.services.filter((slug) => !data.unseeded.includes(slug));
	const services = context.services.filter((s) => seededSlugs.includes(s.slug));
	if (services.length === 0) return undefined;
	// The other services of the same accounts, with no records: a lookup of one service can
	// go through another one of its account.
	const seeded = await seed(
		context.admin,
		services,
		data.worlds,
		data.ids,
		sameAccountServices(context.services, services),
		context.timeZone,
	);
	if (seeded.errors.length > 0) {
		await dropTenant(context.admin, seeded);
		throw new Error(`sim build accounts did not seed: ${errorText(seeded.errors)}`);
	}
	const accounts = [...seededSlugs, ...seeded.emptyAccounts];
	const issued = new Map<string, Record<string, unknown>>();
	return {
		tenant: seeded.tenant,
		services: accounts,
		refs: seeded.refsByService,
		accountNotes: accountNotes(data.worlds, seeded.refsByService),
		async credentialData(type) {
			// A build knows only the type: the service that the user has an account on issues it.
			const source = context.catalog.credentialSource(type, { services: accounts });
			if (!source || !accounts.includes(source.service.slug)) return undefined;
			let credential = issued.get(type);
			if (!credential) {
				credential = (await context.admin.issueCredential(seeded.tenant, source.request)).data;
				issued.set(type, credential);
			}
			return credential;
		},
		close: async () => await dropTenant(context.admin, seeded),
	};
}
