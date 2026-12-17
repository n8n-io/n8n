import type { SamlAcsDto, SamlPreferences } from '@n8n/api-types';
import { PasswordUtility } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import type { Person } from '@n8n/db';
import { AuthIdentity, AuthIdentityRepository, PersonRepository, UserRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { randomString } from 'n8n-workflow';
import type { FlowResult } from 'samlify/types/src/flow';

import { AuthError } from '@n8n/errors';
import {
	assertAuthenticationMethodCanBeEnabled,
	emitSsoLoginDisabled,
	getCurrentAuthenticationMethod,
	setCurrentAuthenticationMethod,
} from '@/sso.ee/sso-helpers';

import { getServiceProviderConfigTestReturnUrl } from './service-provider.ee';
import type { SamlAttributeMapping, SamlUserAttributes } from './types';

// can only toggle between email and saml, not directly to e.g. ldap
export async function setSamlLoginEnabled(enabled: boolean): Promise<void> {
	const currentAuthenticationMethod = getCurrentAuthenticationMethod();
	if (enabled) {
		assertAuthenticationMethodCanBeEnabled('saml');
	}

	const targetAuthenticationMethod =
		!enabled && currentAuthenticationMethod === 'saml' ? 'email' : currentAuthenticationMethod;

	Container.get(GlobalConfig).sso.saml.loginEnabled = enabled;
	await setCurrentAuthenticationMethod(enabled ? 'saml' : targetAuthenticationMethod);

	if (!enabled && currentAuthenticationMethod === 'saml') await emitSsoLoginDisabled('saml');
}

export function setSamlLoginLabel(label: string): void {
	Container.get(GlobalConfig).sso.saml.loginLabel = label;
}

export const isSamlPreferences = (candidate: unknown): candidate is SamlPreferences => {
	const o = candidate as SamlPreferences;
	return (
		typeof o === 'object' &&
		typeof o.metadata === 'string' &&
		typeof o.mapping === 'object' &&
		o.mapping !== null &&
		o.loginEnabled !== undefined
	);
};

export async function createUserFromSamlAttributes(
	attributes: SamlUserAttributes,
): Promise<Person> {
	const randomPassword = randomString(18);
	const userRepository = Container.get(UserRepository);
	return await userRepository.manager.transaction(async (trx) => {
		const { user } = await Container.get(PersonRepository).createPersonWithProject(
			{
				email: attributes.email.toLowerCase(),
				firstName: attributes.firstName,
				lastName: attributes.lastName,
				role: { slug: 'global:member' },
				// generates a password that is not used or known to the user
				password: await Container.get(PasswordUtility).hash(randomPassword),
			},
			trx,
		);

		await trx.save(
			trx.create(AuthIdentity, {
				providerId: attributes.userPrincipalName,
				providerType: 'saml',
				userId: user.id,
			}),
		);

		return user;
	});
}

export async function updateUserFromSamlAttributes(
	person: Person,
	attributes: SamlUserAttributes,
): Promise<Person> {
	if (!attributes.email) throw new AuthError('Email is required to update user');
	if (!person) throw new AuthError('User not found');
	let samlAuthIdentity = person?.authIdentities.find((e) => e.providerType === 'saml');
	if (!samlAuthIdentity) {
		samlAuthIdentity = new AuthIdentity();
		samlAuthIdentity.providerId = attributes.userPrincipalName;
		samlAuthIdentity.providerType = 'saml';
		samlAuthIdentity.user = person;
		person.authIdentities.push(samlAuthIdentity);
	} else {
		samlAuthIdentity.providerId = attributes.userPrincipalName;
	}
	await Container.get(AuthIdentityRepository).save(samlAuthIdentity, { transaction: false });
	person.firstName = attributes.firstName;
	person.lastName = attributes.lastName;
	const personRepository = Container.get(PersonRepository);
	const savedPerson = await personRepository.save(person);
	if (!savedPerson) throw new AuthError('Could not update User');
	const personWithRole = await personRepository.findByIdWithRole(savedPerson.id);
	if (!personWithRole) throw new AuthError('Failed to fetch user!');
	return personWithRole;
}

type GetMappedSamlReturn = {
	attributes: SamlUserAttributes | undefined;
	missingAttributes: string[];
	rawAttributes: Record<string, unknown>;
};

export function getMappedSamlAttributesFromFlowResult(
	flowResult: FlowResult,
	attributeMapping: SamlAttributeMapping,
	jitClaimNames: {
		instanceRole: string | null;
		projectRoles: string | null;
	},
): GetMappedSamlReturn {
	const result: GetMappedSamlReturn = {
		attributes: undefined,
		missingAttributes: [] as string[],
		rawAttributes: {},
	};

	if (flowResult?.extract?.attributes) {
		const attributes = flowResult.extract.attributes as { [key: string]: string | string[] };
		result.rawAttributes = attributes;
		// TODO:SAML: fetch mapped attributes from flowResult.extract.attributes and create or login user
		const email = attributes[attributeMapping.email] as string;
		const firstName = attributes[attributeMapping.firstName] as string;
		const lastName = attributes[attributeMapping.lastName] as string;
		const userPrincipalName = attributes[attributeMapping.userPrincipalName] as string;

		result.attributes = {
			email,
			firstName,
			lastName,
			userPrincipalName,
		};
		if (attributeMapping.emailVerified) {
			const emailVerified = attributes[attributeMapping.emailVerified];
			result.attributes.emailVerified = Array.isArray(emailVerified)
				? emailVerified[0]
				: emailVerified;
		}
		if (jitClaimNames.instanceRole && typeof attributes[jitClaimNames.instanceRole] === 'string') {
			result.attributes.n8nInstanceRole = attributes[jitClaimNames.instanceRole] as string;
		}
		if (jitClaimNames.projectRoles) {
			// Some IdPs omit the attribute when the user has no project roles left.
			const projectRolesFromFlowResult = attributes[jitClaimNames.projectRoles] ?? [];
			result.attributes.n8nProjectRoles = Array.isArray(projectRolesFromFlowResult)
				? projectRolesFromFlowResult
				: [projectRolesFromFlowResult];
		}
		if (!email) result.missingAttributes.push(attributeMapping.email);
		if (!userPrincipalName) result.missingAttributes.push(attributeMapping.userPrincipalName);
		if (!firstName) result.missingAttributes.push(attributeMapping.firstName);
		if (!lastName) result.missingAttributes.push(attributeMapping.lastName);
	}
	return result;
}

export function isConnectionTestRequest(payload: SamlAcsDto): boolean {
	if (!payload.RelayState) return false;
	return payload.RelayState.startsWith(getServiceProviderConfigTestReturnUrl());
}

export function extractTestIdFromRelayState(relayState: string | undefined): string | undefined {
	if (!relayState) return undefined;
	try {
		const url = new URL(relayState);
		return url.searchParams.get('t') ?? undefined;
	} catch {
		return undefined;
	}
}
