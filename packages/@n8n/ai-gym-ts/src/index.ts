import { Gym, type GymOptions } from './core/gym';
import { builtInProviders } from './providers/registry';

export { Gym, ServiceRegistry } from './core/gym';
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
	TenantExport,
	TenantSnapshot,
} from './core/tenant';
export type { StoreSnapshot } from './core/store';
export type {
	LazyServiceDefinition,
	SeedOptions,
	ServiceContext,
	ServiceDefinition,
	ServiceReply,
} from './core/service';
export type {
	BasicAuth,
	HeaderAuth,
	QueryAuth,
	ProviderAuth,
	ProviderCredentialType,
	ProviderDefinition,
	ProviderManifest,
	ProviderService,
} from './core/provider';
export type { ParsedRequest } from './core/http';
export { DEFAULT_LIMITS } from './core/types';
export { jsonBytes } from './core/store';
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
