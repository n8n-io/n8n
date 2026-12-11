import { Gym, type GymOptions } from './core/gym';
import { builtInProviders } from './providers/registry';
import { WorkerGym, type WorkerGymOptions } from './worker/worker-gym';

export { Gym } from './core/gym';
export type { CreateTenantOptions, GymOptions } from './core/gym';
export {
	Tenant,
	CapacityExceededError,
	SnapshotFormatError,
	TENANT_SNAPSHOT_FORMAT,
	TENANT_SNAPSHOT_VERSION,
} from './core/tenant';
export type {
	ProviderSnapshot,
	RequestHandler,
	RequestHandlerOptions,
	TenantSnapshot,
} from './core/tenant';
export type {
	LazyServiceDefinition,
	ServiceContext,
	ServiceDefinition,
	ServiceReply,
} from './core/service';
export type {
	ProviderAuth,
	ProviderCredentialType,
	ProviderDefinition,
	ProviderManifest,
	ProviderService,
} from './core/provider';
export { ServiceRegistry } from './core/gym';
export type { ParsedRequest } from './core/http';
export { DEFAULT_LIMITS } from './core/types';
export { jsonBytes } from './core/store';
export { GymWorkerExitedError, WorkerGym, WorkerTenant } from './worker/worker-gym';
export type { WorkerGymOptions } from './worker/worker-gym';
export type {
	CredentialResult,
	GymEvent,
	GymLimits,
	GymManifest,
	GymRequest,
	GymResponse,
	ManifestVendor,
} from './core/types';
export { BUILT_IN_PROVIDERS, builtInProviders } from './providers/registry';

export interface CreateAiGymOptions extends Partial<GymOptions> {
	/**
	 * The IDs of the built-in providers to serve, for example `['slack', 'linear']`. All of them
	 * when undefined. Ignored when `providers` holds definitions.
	 */
	enabledProviders?: string[];
}

/** A Gym with the built-in providers of this package, or the ones of `enabledProviders`. */
export async function createAiGym(options: CreateAiGymOptions = {}): Promise<Gym> {
	const { enabledProviders, ...rest } = options;
	const providers = rest.providers ?? (rest.services ? [] : builtInProviders(enabledProviders));
	return await Gym.create({ ...rest, providers });
}

/**
 * A Gym with the built-in providers of this package, in a worker thread with a heap cap. The
 * worker starts with the first tenant.
 */
export async function createWorkerAiGym(options: WorkerGymOptions = {}): Promise<WorkerGym> {
	return await WorkerGym.create(options);
}
