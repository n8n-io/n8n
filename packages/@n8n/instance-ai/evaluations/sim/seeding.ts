// ---------------------------------------------------------------------------
// Puts a case's stored data into one tenant of the AI Gym.
// ---------------------------------------------------------------------------

import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { isRecord } from '@n8n/utils/is-record';
import { randomBytes } from 'node:crypto';

import { wholeId } from './evidence';
import type { SimAdminClient, SimArrival, SimService } from './sim-admin-client';

/** Some ref maps carry a type prefix ("user:123"); calls use the bare id. */
export const bareId = (id: string) => id.replace(/^[a-z_]+:(?=[^:]+$)/, '');

export const newToken = () => randomBytes(16).toString('hex');

/** An id the case text names, with the world ref it stands for. */
export interface CaseId {
	text: string;
	ref: string;
}

/** Why a service's data did not get into the tenant; no `service` when the tenant itself failed. */
export interface SeedError {
	service?: string;
	message: string;
}

export const errorText = (errors: SeedError[]) =>
	errors.map((e) => (e.service ? `${e.service}: ${e.message}` : e.message)).join('; ');

/** World ref -> id, per service: one ref can have a different id on each service. */
export type RefsByService = Record<string, Record<string, string>>;

export interface SeededTenant {
	tenant: string;
	/** World ref -> id on the service that owns the record. */
	refs: Record<string, string>;
	refsByService: RefsByService;
	errors: SeedError[];
	/** Services on which the user has an account with no records. */
	emptyAccounts: string[];
	/** Time zone of each service's world: arrivals fill their dates in it. */
	timeZones: Record<string, string>;
}

const PERSONA_WORLD = {
	world_version: 1,
	persona: { ref: 'person:me', name: 'Eval Owner', email: 'owner@acme.test' },
};

/** The user of the case with no records: the world of an account that the case says nothing about. */
export function emptyAccountWorld(worlds: unknown[]): Record<string, unknown> | undefined {
	const known = worlds.find((world) => isRecord(world) && isRecord(world.persona));
	if (!isRecord(known)) return undefined;
	return {
		world_version: 1,
		...(typeof known.timezone === 'string' ? { timezone: known.timezone } : {}),
		persona: known.persona,
	};
}

/**
 * The other services of the same account: each one shares a host with a chosen service, as
 * Google Sheets lists its spreadsheets through the Google Drive API. A model provider is
 * never one, because the eval answers AI model calls.
 */
export function sameAccountServices(all: SimService[], chosen: SimService[]): SimService[] {
	const hosts = new Set(chosen.flatMap((s) => s.hosts));
	return all.filter(
		(s) => !chosen.includes(s) && !s.modelProvider && s.hosts.some((host) => hosts.has(host)),
	);
}

export const replaceWholeId = (text: string, from: string, to: string) =>
	text.replace(wholeId(from, 'g'), to);

/** The id a service gave to the record that the case names `text`; none when the id still holds `text` (a GitHub issue is `<repo>:<number>`). */
export const assignedId = (text: string, native: string | undefined): string | undefined =>
	native === undefined || wholeId(text).test(bareId(native)) ? undefined : bareId(native);

/** Rewrites every string inside `value` in place (node parameters hold ids anywhere, URLs included). */
export function substituteStrings(value: unknown, substitute: (text: string) => string): void {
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

const DATE_TOKEN = /\{\{(date|datetime):([+-]\d+)(mo|[dhm])(?:\|([^}]+))?\}\}/g;
const UNIT_MS = { h: 3_600_000, m: 60_000 };

/** The calendar fields of a moment in a time zone. */
const localParts = (at: number, timeZone: string): Record<string, string> =>
	Object.fromEntries(
		new Intl.DateTimeFormat('en-CA', {
			timeZone,
			hourCycle: 'h23',
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
		})
			.formatToParts(at)
			.map((part) => [part.type, part.value]),
	);

/**
 * The calendar date `amount` days or months from the date of `at` in the time zone, as UTC midnight.
 * A day past the end of the target month becomes its last day.
 */
const shiftDate = (at: number, amount: number, unit: 'd' | 'mo', timeZone: string): number => {
	const local = localParts(at, timeZone);
	const [year, month, day] = [Number(local.year), Number(local.month) - 1, Number(local.day)];
	if (unit === 'd') return Date.UTC(year, month, day + amount);
	const lastDay = new Date(Date.UTC(year, month + amount + 1, 0)).getUTCDate();
	return Date.UTC(year, month + amount, Math.min(day, lastDay));
};

/**
 * Stored data is used on later days: a date the case gives relative to now is kept as
 * `{{date:+2d}}` (`YYYY-MM-DD`), `{{date:-1mo|YYYY-MM}}` or `{{datetime:-3h}}` (an ISO time),
 * and filled in here, as the date in `timeZone`. A format can follow a `|`, from YYYY, MM, DD,
 * HH and mm: `{{date:+2d|DD/MM}}`.
 */
export const fillDates = (text: string, timeZone = 'UTC', now = Date.now()): string =>
	text.replace(
		DATE_TOKEN,
		(_, kind: string, amount: string, unit: 'mo' | 'd' | 'h' | 'm', format?: string) => {
			let at = now;
			let local: Record<string, string>;
			if (unit === 'h' || unit === 'm') {
				at += Number(amount) * UNIT_MS[unit];
				local = localParts(at, timeZone);
			} else {
				// Days and months move the calendar date, so a clock change on the way cannot move the day.
				const date = shiftDate(now, Number(amount), unit, timeZone);
				at += date - shiftDate(now, 0, 'd', timeZone);
				const [year, month, day] = new Date(date).toISOString().slice(0, 10).split('-');
				local = { ...localParts(at, timeZone), year, month, day };
			}
			if (!format) {
				return kind === 'date'
					? `${local.year}-${local.month}-${local.day}`
					: new Date(at).toISOString();
			}
			const parts: Record<string, string> = {
				YYYY: local.year,
				MM: local.month,
				DD: local.day,
				HH: local.hour,
				mm: local.minute,
			};
			return format.replace(/YYYY|MM|DD|HH|mm/g, (part) => parts[part]);
		},
	);

/**
 * One tenant holds the data of every service; each service is seeded from its own world.
 * A service that does not keep an id its world gives assigns its own. So a service whose
 * data names such a record of another service (`ids`) is seeded after it, with that id rewritten.
 */
export async function seed(
	admin: SimAdminClient,
	services: SimService[],
	worlds: Record<string, unknown>,
	ids: CaseId[] = [],
	/** The user gets an account with no records on each one that takes it. */
	empty: SimService[] = [],
): Promise<SeededTenant> {
	const seeded: SeededTenant = {
		tenant: `ev-${newToken().slice(0, 12)}`,
		refs: {},
		refsByService: {},
		errors: [],
		emptyAccounts: [],
		timeZones: {},
	};
	try {
		await admin.createTenant(
			seeded.tenant,
			[...services, ...empty].map((s) => s.slug),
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
		const timeZone =
			isRecord(world) && typeof world.timezone === 'string' ? world.timezone : undefined;
		if (timeZone) seeded.timeZones[service.slug] = timeZone;
		try {
			substituteStrings(world, (value) =>
				[...known].reduce(
					(result, [from, to]) => replaceWholeId(result, from, to),
					fillDates(value, timeZone),
				),
			);
			Object.assign(seeded.refs, await admin.seedWorld(seeded.tenant, service.slug, world));
		} catch (error) {
			seeded.errors.push({ service: service.slug, message: getErrorMessage(error) });
		}
		for (const id of owned) {
			const assigned =
				id.owner === service.slug ? assignedId(id.text, seeded.refs[id.ref]) : undefined;
			if (assigned !== undefined) known.set(id.text, assigned);
		}
	}
	const emptyWorld = emptyAccountWorld(services.map((s) => worlds[s.slug])) ?? PERSONA_WORLD;
	for (const service of empty) {
		try {
			await admin.seedWorld(seeded.tenant, service.slug, structuredClone(emptyWorld));
			seeded.emptyAccounts.push(service.slug);
		} catch {
			// The service takes no empty account: the caller leaves its requests to the LLM mock.
		}
	}
	if (seeded.errors.length === 0) {
		seeded.refsByService = await admin.refsByService(seeded.tenant).catch(() => ({}));
	}
	return seeded;
}

/** Sends the scenario's arrivals to the seeded tenant, world refs resolved to the services' ids; returns the errors. */
export async function applyArrivals(
	admin: SimAdminClient,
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
				const own = seeded.refsByService[service.slug] ?? {};
				substituteStrings(resolved, (text) => {
					const id = own[text] ?? seeded.refs[text];
					return id === undefined ? fillDates(text, seeded.timeZones[service.slug]) : bareId(id);
				});
				return { type, params: resolved };
			});
		if (events.length === 0) continue;
		await admin
			.applyEvents(seeded.tenant, service.slug, events)
			.catch((error: unknown) =>
				errors.push({ service: service.slug, message: `arrivals: ${getErrorMessage(error)}` }),
			);
	}
	return errors;
}

export async function dropTenant(admin: SimAdminClient, seeded: SeededTenant) {
	await admin.deleteTenant(seeded.tenant).catch(() => {});
}
