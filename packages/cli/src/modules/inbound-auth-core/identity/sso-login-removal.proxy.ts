import { Service } from '@n8n/di';

import type { SsoProtocol } from '../trusted-source.store';

/** What the SSO module of one protocol does when the source that holds its login is deleted. */
export interface SsoLoginRemover {
	/** True when people sign in to n8n with this protocol now. */
	isActiveLogin(): boolean;
	/** Sets the SSO settings of the protocol back to the defaults. */
	clearSettings(): Promise<void>;
}

/** Lets a trusted source delete clear the SSO settings without importing the SSO modules. */
@Service()
export class SsoLoginRemovalProxy {
	private readonly removers = new Map<SsoProtocol, SsoLoginRemover>();

	registerRemover(protocol: SsoProtocol, remover: SsoLoginRemover): void {
		this.removers.set(protocol, remover);
	}

	/** Undefined when the SSO module of the protocol is not active. */
	getRemover(protocol: SsoProtocol): SsoLoginRemover | undefined {
		return this.removers.get(protocol);
	}
}
