import { isEnvFeatureEnabled } from '@n8n/backend-common';
import { Container } from '@n8n/di';

import type { SsoProtocol } from '../trusted-source.store';
import { type SsoLoginRemover, SsoLoginRemovalProxy } from './sso-login-removal.proxy';

/** Called by the SSO module of the protocol, which owns the settings the remover clears. */
export function registerSsoLoginRemover(protocol: SsoProtocol, remover: SsoLoginRemover): void {
	if (!isEnvFeatureEnabled('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE')) return;
	Container.get(SsoLoginRemovalProxy).registerRemover(protocol, remover);
}
