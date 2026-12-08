import { Service } from '@n8n/di';
import type { User } from '@n8n/db';
import type { Result, SsoLoginSettings } from '@n8n/inbound-auth';

/** The caller of a trusted source that holds the SSO login, as the SSO login would see them. */
export type SsoLoginCaller = {
	subject: string;
	email?: string;
	emailVerified?: boolean;
	claims: Readonly<Record<string, unknown>>;
};

/** `provisioned` means the provider created the user, so the binding is a JIT binding. */
export type SsoLoginMatch = { user: User; outcome: 'existing' | 'linked' | 'provisioned' };

/**
 * Maps a caller to the n8n user that the SSO login maps them to, with the same rules: the SSO
 * auth identity first, then the email, else a new user. It writes the SSO auth identity when it
 * links or creates, so a later browser login finds the same user.
 */
export interface SsoLoginIdentityProvider {
	resolveUser(caller: SsoLoginCaller, login: SsoLoginSettings): Promise<Result<SsoLoginMatch>>;
}

/** Lets the identity layer use the SSO login rules without importing the SSO modules. */
@Service()
export class SsoLoginIdentityProxy {
	private readonly providers = new Map<'oidc', SsoLoginIdentityProvider>();

	registerProvider(protocol: 'oidc', provider: SsoLoginIdentityProvider): void {
		this.providers.set(protocol, provider);
	}

	/** Undefined until the SSO module of the protocol registers itself; the caller decides how to fail. */
	getProvider(protocol: 'oidc'): SsoLoginIdentityProvider | undefined {
		return this.providers.get(protocol);
	}
}
