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
}

const PERSONA_WORLD = {
	world_version: 1,
	persona: { ref: 'person:me', name: 'Eval Owner', email: 'owner@acme.test' },
};

export const replaceWholeId = (text: string, from: string, to: string) =>
	text.replace(wholeId(from, 'g'), to);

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

const DATE_TOKEN = /\{\{(date|datetime):([+-]\d+)([dhm])(?:\|([^}]+))?\}\}/g;
const UNIT_MS = { d: 86_400_000, h: 3_600_000, m: 60_000 };

/**
 * Stored data is used on later days: a date the case gives relative to now is kept as
 * `{{date:+2d}}` (`YYYY-MM-DD`) or `{{datetime:-3h}}` (an ISO time), and filled in here. A
 * format can follow a `|`, from YYYY, MM, DD, HH and mm: `{{date:+2d|DD/MM}}`.
 */
export const fillDates = (text: string, now = Date.now()): string =>
	text.replace(
		DATE_TOKEN,
		(_, kind: string, amount: string, unit: keyof typeof UNIT_MS, format?: string) => {
			// ponytail: UTC only; add the world's timezone when a case needs a local date near midnight.
			const iso = new Date(now + Number(amount) * UNIT_MS[unit]).toISOString();
			if (!format) return kind === 'date' ? iso.slice(0, 10) : iso;
			const parts: Record<string, string> = {
				YYYY: iso.slice(0, 4),
				MM: iso.slice(5, 7),
				DD: iso.slice(8, 10),
				HH: iso.slice(11, 13),
				mm: iso.slice(14, 16),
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
): Promise<SeededTenant> {
	const seeded: SeededTenant = {
		tenant: `ev-${newToken().slice(0, 12)}`,
		refs: {},
		refsByService: {},
		errors: [],
	};
	try {
		await admin.createTenant(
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
			[...known].reduce((result, [from, to]) => replaceWholeId(result, from, to), fillDates(value)),
		);
		try {
			Object.assign(seeded.refs, await admin.seedWorld(seeded.tenant, service.slug, world));
		} catch (error) {
			seeded.errors.push({ service: service.slug, message: getErrorMessage(error) });
		}
		for (const id of owned) {
			const native = id.owner === service.slug ? seeded.refs[id.ref] : undefined;
			if (native !== undefined && bareId(native) !== id.text) known.set(id.text, bareId(native));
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
					return id === undefined ? fillDates(text) : bareId(id);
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
