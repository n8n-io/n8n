import { createHash } from 'node:crypto';
import { UnexpectedError } from '@n8n/errors';

import type { GymAdmin } from './gym-admin';
import { HttpGuardRouter, withIdMap } from './http-router';
import type { HttpVendorProfile } from './http-profiles';
import { createGymSender, createHttpToolCaller, isReadToolName } from './http-tool-caller';
import { createPlanLlm, type HydrationModel } from './hydration-llm';
import { PLAN_INSTRUCTIONS } from './hydration-prompts';
import { sendToNetwork, type CapturedRequest } from './network';
import type { TenantState } from './shared-tenants';
import { fillPathSecret, fillQuerySecrets } from './path-secret';
import { PlanHydrator } from './plan-hydrator';
import { seedRecording } from './replay-seed';
import type { ReplayStore } from './replay-store';
import { SeededEntities } from './seeded-entities';
import { isReadShaped } from './request-classifier';
import { currentRequestContext, withRequestSignal } from './request-context';
import { matchesVendor, type VendorKnowledge } from './vendor-knowledge';

export interface HttpRun {
	tenant: string;
	// The epoch of the tenant when the run was made. A later epoch means the tenant was made again.
	epoch: number;
	lastUsed: number;
	router: HttpGuardRouter;
}

export interface HttpRunConfig {
	profile: HttpVendorProfile;
	vendor: VendorKnowledge;
	admin: GymAdmin;
	// Address of the gym that serves the vendors over HTTP.
	gymUrl: string;
	// Sends a real read. It defaults to the global `fetch`.
	send?: (req: CapturedRequest) => Promise<Response>;
	// What the vendors of one tenant share, see SharedTenantAdmin.
	stateFor?: (tenant: string) => TenantState;
	// Keeps what the gym took for a run that records, see ReplayStore.
	replay?: ReplayStore;
}

// One request to the gym or to the real service.
export const REQUEST_TIMEOUT_MS = 60_000;

// A value of a nested object. A dot separates the keys.
function valueAt(value: unknown, field: string): unknown {
	return field
		.split('.')
		.reduce<unknown>(
			(current, key) =>
				typeof current === 'object' && current !== null
					? (current as Record<string, unknown>)[key]
					: undefined,
			value,
		);
}

const IDLE_MS = 6 * 60 * 60 * 1000;

/** One gym tenant for each chat of an agent, for one HTTP vendor. */
export class HttpRunRegistry {
	private readonly runs = new Map<string, HttpRun>();

	// Runs that are being created. A second request for the same run waits for the first.
	private readonly creating = new Map<string, Promise<HttpRun>>();

	constructor(private readonly cfg: HttpRunConfig) {}

	async getOrCreate(runId: string, model: HydrationModel): Promise<HttpRun> {
		const existing = this.runs.get(runId);
		if (existing) {
			// Mark the run as used before the check, so the idle cleanup does not delete it meanwhile.
			existing.lastUsed = Date.now();
			const { admin } = this.cfg;
			// Someone can delete the tenant in the gym. Then build the run again. When another vendor
			// already made the tenant again (a later epoch), this run has a stale credential too.
			// The epoch is read again after the wait: another vendor can act while this one asks the gym.
			const alive =
				existing.epoch === admin.tenantEpoch(existing.tenant) &&
				(await admin.tenantExists(existing.tenant));
			const current = existing.epoch === admin.tenantEpoch(existing.tenant);
			if (alive && current) return existing;
			if (current) admin.forgetTenant(existing.tenant);
			this.runs.delete(runId);
		}
		let creating = this.creating.get(runId);
		if (!creating) {
			creating = this.create(runId, model).finally(() => this.creating.delete(runId));
			this.creating.set(runId, creating);
		}
		return await creating;
	}

	private async create(runId: string, model: HydrationModel): Promise<HttpRun> {
		const { admin, profile, vendor, gymUrl, stateFor, replay } = this.cfg;
		await this.deleteIdle();
		// All vendors of a chat share one tenant, so an object of one vendor is there for the others.
		// The hash keeps two run ids that clean to the same name apart.
		const hash = createHash('sha256').update(runId).digest('hex').slice(0, 8);
		const tenant = `guard-${runId}`.toLowerCase().replace(/[^a-z0-9-]/g, '-') + `-${hash}`;
		const state = stateFor?.(tenant);
		await admin.createTenant(tenant);
		const epoch = admin.tenantEpoch(tenant);
		// A failure after this point must give the tenant back, or the lease stays for ever.
		try {
			// The gym issues a credential only for a tenant with an account. Seed one placeholder account.
			await admin.seed(tenant, profile.placeholderSeed);
			// The vendors of a chat share what was seeded. Without a shared state this run keeps its own.
			const seeded = state?.seeded ?? new SeededEntities();
			const replaySession = replay?.replayFor(runId);
			// A comparison run starts with the data of the baseline run.
			if (replaySession) await seedRecording(admin, tenant, replaySession.recording, seeded);
			const service = profile.gymService ?? profile.name;
			// A profile with `gymFacts` needs the whole credential, not only the token.
			let credentialData: Record<string, unknown> | undefined;
			let token: string;
			if (profile.gymFacts) {
				credentialData = await admin.issueCredentialData(tenant, service, profile.credentialKind);
				const found = valueAt(credentialData, profile.credentialField);
				if (typeof found !== 'string') {
					throw new UnexpectedError(`gym credential has no ${profile.credentialField}`);
				}
				token = found;
			} else {
				token = await admin.issueMcpCredential(
					tenant,
					service,
					profile.credentialKind,
					profile.credentialField,
				);
			}

			// The real reads use the credential of the request that is being answered.
			const sendReal =
				this.cfg.send ??
				(async (req: CapturedRequest) =>
					await sendToNetwork(req, { timeoutMs: REQUEST_TIMEOUT_MS }));
			const upstream = createHttpToolCaller({
				origin: () => currentRequestContext().origin,
				// The path has a placeholder where the API wants a secret. Fill it only on the way out.
				send: async (req) =>
					await sendReal(
						fillQuerySecrets(
							fillPathSecret(req, profile.pathSecret, currentRequestContext().pathSecret),
							currentRequestContext().querySecrets,
						),
					),
				headers: () => {
					const { authorization } = currentRequestContext();
					return { accept: 'application/json', ...(authorization && { authorization }) };
				},
				enrich: profile.enrich,
				// The model writes the args of a real read. Code checks the request they make: it must use
				// HTTPS, be read-shaped, be on the host of the node, and be inside the vendor.
				allow: (req) =>
					req.url.protocol === 'https:' &&
					isReadShaped(req, vendor.readPaths, vendor.graphqlPaths, vendor.strictReads) &&
					matchesVendor(vendor, req.url.hostname, req.url.pathname),
			});
			const sendToGym = createGymSender({
				gymUrl,
				bearer: () => token,
				timeoutMs: REQUEST_TIMEOUT_MS,
			});
			const gym = createHttpToolCaller({
				origin: () => currentRequestContext().origin,
				// An API with a secret in the path finds the tenant by it. Use the token of the tenant there.
				send: async (req) => await sendToGym(fillPathSecret(req, profile.pathSecret, token)),
				headers: () => ({ accept: 'application/json' }),
			});
			// The hydrator replays calls with real ids. Give it a gym caller that maps them, as the router does.
			const hydratorGym = profile.idMap
				? withIdMap(gym, profile.idMap, async () => await admin.refs(tenant))
				: gym;
			const hydrator = new PlanHydrator({
				admin,
				tenant,
				upstream,
				gym: hydratorGym,
				readTools: isReadToolName,
				instructions: `${PLAN_INSTRUCTIONS}\n${vendor.instructions}`,
				// A timeout of the guarded call aborts the model call of the hydration too.
				llm: createPlanLlm({ ...model, fetch: withRequestSignal(model.fetch) }),
				lookups: profile.lookups,
				finalize: profile.finalize,
				opaqueIds: profile.opaqueIds,
				partialRead: profile.partialRead,
				seeded,
				// Looked up at each seed, so a recording can start after the run was made.
				record: (key, overlay, shallow) =>
					replay?.recordingFor(runId)?.record(key, overlay, shallow),
			});
			let facts: Promise<Record<string, string>> | undefined;
			const gymFacts =
				profile.gymFacts && credentialData
					? async () => {
							// The gym ids do not change in a tenant, so ask once. A failed ask is asked again.
							facts ??= profile.gymFacts!(credentialData, async (path) => {
								const res = await gym.callTool('read_get_object', { method: 'GET', path });
								// An error body is JSON too. Throw, so the failed ask is not kept and asked again.
								if (res.isError) throw new UnexpectedError(`gym could not answer ${path}`);
								return JSON.parse(
									res.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join(''),
								);
							});
							return await facts.catch((error: unknown) => {
								facts = undefined;
								throw error;
							});
						}
					: undefined;
			const router = new HttpGuardRouter({
				upstream,
				gym,
				hydrator,
				profile,
				gymIds: state?.gymIds,
				refs: profile.idMap ? async () => await admin.refs(tenant) : undefined,
				gymFacts,
				replay: replaySession,
			});
			const run: HttpRun = { tenant, epoch, lastUsed: Date.now(), router };
			this.runs.set(runId, run);
			return run;
		} catch (error) {
			// After a forget the lease is gone. A delete would take the lease of another vendor.
			if (epoch === admin.tenantEpoch(tenant)) await admin.deleteTenant(tenant).catch(() => {});
			throw error;
		}
	}

	// A chat that nobody has used for a while is over. Remove its tenant, so the gym does not fill up.
	private async deleteIdle(): Promise<void> {
		const cutoff = Date.now() - IDLE_MS;
		for (const [runId, run] of this.runs) {
			if (run.lastUsed < cutoff) await this.delete(runId).catch(() => undefined);
		}
	}

	async delete(runId: string): Promise<boolean> {
		const run = this.runs.get(runId);
		if (!run) return false;
		// Forget the run only after the gym deleted the tenant, so a failed delete is tried again.
		// A run of an older epoch holds no lease: the guard forgot it when the tenant was lost.
		const { admin } = this.cfg;
		if (run.epoch === admin.tenantEpoch(run.tenant)) await admin.deleteTenant(run.tenant);
		this.runs.delete(runId);
		return true;
	}
}
