import { LicenseState, Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import {
	isAuthProviderType,
	SettingsRepository,
	type AuthProviderType,
	type OperationContext,
} from '@n8n/db';
import { Container } from '@n8n/di';

import config from '@/config';
import { BadRequestError } from '@n8n/errors';

import { ScimSwitchReader } from './scim-switch-reader';

/**
 * Only one authentication method can be active at a time. This function sets
 * the current authentication method and saves it to the database.
 * SSO methods should only switch to email and then to another method. Email
 * can switch to any method.
 */
export async function setCurrentAuthenticationMethod(
	authenticationMethod: AuthProviderType,
): Promise<void> {
	config.set('userManagement.authenticationMethod', authenticationMethod);
	await Container.get(SettingsRepository).save(
		{
			key: 'userManagement.authenticationMethod',
			value: authenticationMethod,
			loadOnStartup: true,
		},
		{ transaction: false },
	);
}

/**
 * Writes the authentication method in the caller's transaction, without changing the running
 * process. Call `applyAuthenticationMethod` after the commit.
 */
export async function saveAuthenticationMethod(
	authenticationMethod: AuthProviderType,
	ctx: OperationContext,
): Promise<void> {
	await Container.get(SettingsRepository).upsertByKey(
		'userManagement.authenticationMethod',
		authenticationMethod,
		true,
		ctx,
	);
}

export function applyAuthenticationMethod(authenticationMethod: AuthProviderType): void {
	config.set('userManagement.authenticationMethod', authenticationMethod);
}

export async function reloadAuthenticationMethod(): Promise<void> {
	const settings = await Container.get(SettingsRepository).findByKey(
		'userManagement.authenticationMethod',
	);
	if (settings) {
		if (isAuthProviderType(settings.value)) {
			const authenticationMethod = settings.value;
			config.set('userManagement.authenticationMethod', authenticationMethod);
			Container.get(Logger).debug('Reloaded authentication method from the database', {
				authenticationMethod,
			});
		} else {
			Container.get(Logger).warn('Invalid authentication method read from the database', {
				value: settings.value,
			});
		}
	}
}

export function getCurrentAuthenticationMethod(): AuthProviderType {
	return config.getEnv('userManagement.authenticationMethod');
}

export function isSamlCurrentAuthenticationMethod(): boolean {
	return getCurrentAuthenticationMethod() === 'saml';
}

/**
 *  Check whether the SAML feature is licensed and enabled in the instance
 */
export function isSamlLoginEnabled(): boolean {
	return Container.get(GlobalConfig).sso.saml.loginEnabled;
}

export function getSamlLoginLabel(): string {
	return Container.get(GlobalConfig).sso.saml.loginLabel;
}

export function isSamlLicensed(): boolean {
	return Container.get(LicenseState).isSamlLicensed();
}

export function isSamlLicensedAndEnabled(): boolean {
	return isSamlLoginEnabled() && isSamlLicensed() && isSamlCurrentAuthenticationMethod();
}

export function isOidcLicensedAndEnabled(): boolean {
	return (
		Container.get(GlobalConfig).sso.oidc.loginEnabled &&
		Container.get(LicenseState).isOidcLicensed() &&
		isOidcCurrentAuthenticationMethod()
	);
}

/**
 * Tells if SAML or OIDC single sign-on is on. LDAP does not count, because
 * features such as SCIM provisioning need an identity provider that signs
 * users in.
 */
export function isSamlOrOidcLoginEnabled(): boolean {
	return isSamlLicensedAndEnabled() || isOidcLicensedAndEnabled();
}

export type SamlOrOidc = Extract<AuthProviderType, 'saml' | 'oidc'>;

/**
 * Emits `sso-login-disabled` and then turns SCIM provisioning off. This is
 * the contract for every path that turns SAML or OIDC sign-in off. Call it
 * only when the authentication method changes from `protocol` to email. A
 * switch from one protocol to the other keeps single sign-on on, so it must
 * not call this.
 *
 * A SCIM failure reaches the caller, so that the change does not leave SCIM
 * on without notice.
 */
export async function emitSsoLoginDisabled(protocol: SamlOrOidc): Promise<void> {
	Container.get(EventService).emit('sso-login-disabled', {
		protocol,
		scimWasEnabled: await isScimProvisioningEnabled(),
	});

	await Container.get(ScimSwitchReader).turnOff(protocol);
}

/**
 * Reads the switch before SCIM turns off. The SSO change is already saved,
 * so a read failure must not fail it.
 */
async function isScimProvisioningEnabled(): Promise<boolean> {
	try {
		return await Container.get(ScimSwitchReader).isEnabled();
	} catch (error) {
		Container.get(Logger).warn('Failed to read the SCIM provisioning state', { error });
		return false;
	}
}

export function isLdapCurrentAuthenticationMethod(): boolean {
	return getCurrentAuthenticationMethod() === 'ldap';
}

export function isOidcCurrentAuthenticationMethod(): boolean {
	return getCurrentAuthenticationMethod() === 'oidc';
}

export function isSsoCurrentAuthenticationMethod(): boolean {
	return (
		isSamlCurrentAuthenticationMethod() ||
		isLdapCurrentAuthenticationMethod() ||
		isOidcCurrentAuthenticationMethod()
	);
}

export function isEmailCurrentAuthenticationMethod(): boolean {
	return getCurrentAuthenticationMethod() === 'email';
}

/** Only one authentication method (`email` or a single SSO method) can be active at a time. */
export function assertAuthenticationMethodCanBeEnabled(
	method: Extract<AuthProviderType, 'ldap' | 'saml' | 'oidc'>,
): void {
	const currentAuthenticationMethod = getCurrentAuthenticationMethod();
	if (currentAuthenticationMethod !== 'email' && currentAuthenticationMethod !== method) {
		throw new BadRequestError(
			`Cannot switch ${method} login enabled state when an authentication method other than email or ${method} is active (current: ${currentAuthenticationMethod})`,
		);
	}
}

export function isSsoJustInTimeProvisioningEnabled(): boolean {
	return Container.get(GlobalConfig).sso.justInTimeProvisioning;
}

export function doRedirectUsersFromLoginToSsoFlow(): boolean {
	return Container.get(GlobalConfig).sso.redirectLoginToSso;
}
