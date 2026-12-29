import { z } from 'zod';

import {
	ldapConfigurationFieldDocs,
	ldapConfigurationUpdateFieldDocs,
} from './ldap-configuration-public.openapi';
import { Z } from '../../zod-class';

const connectionSecuritySchema = z.enum(['none', 'tls', 'startTls']);

export const ldapConfigurationPublicSchema = z
	.object({
		loginEnabled: z.boolean().meta(ldapConfigurationFieldDocs.loginEnabled),
		loginLabel: z.string().meta(ldapConfigurationFieldDocs.loginLabel),
		connectionUrl: z.string().meta(ldapConfigurationFieldDocs.connectionUrl),
		allowUnauthorizedCerts: z.boolean().meta(ldapConfigurationFieldDocs.allowUnauthorizedCerts),
		connectionSecurity: connectionSecuritySchema.meta(
			ldapConfigurationFieldDocs.connectionSecurity,
		),
		connectionPort: z.number().meta(ldapConfigurationFieldDocs.connectionPort),
		baseDn: z.string().meta(ldapConfigurationFieldDocs.baseDn),
		bindingAdminDn: z.string().meta(ldapConfigurationFieldDocs.bindingAdminDn),
		bindingAdminPassword: z.string().meta(ldapConfigurationFieldDocs.bindingAdminPassword),
		firstNameAttribute: z.string().meta(ldapConfigurationFieldDocs.firstNameAttribute),
		lastNameAttribute: z.string().meta(ldapConfigurationFieldDocs.lastNameAttribute),
		emailAttribute: z.string().meta(ldapConfigurationFieldDocs.emailAttribute),
		loginIdAttribute: z.string().meta(ldapConfigurationFieldDocs.loginIdAttribute),
		ldapIdAttribute: z.string().meta(ldapConfigurationFieldDocs.ldapIdAttribute),
		userFilter: z.string().meta(ldapConfigurationFieldDocs.userFilter),
		synchronizationEnabled: z.boolean().meta(ldapConfigurationFieldDocs.synchronizationEnabled),
		synchronizationInterval: z.number().meta(ldapConfigurationFieldDocs.synchronizationInterval),
		searchPageSize: z.number().meta(ldapConfigurationFieldDocs.searchPageSize),
		searchTimeout: z.number().meta(ldapConfigurationFieldDocs.searchTimeout),
		enforceEmailUniqueness: z.boolean().meta(ldapConfigurationFieldDocs.enforceEmailUniqueness),
		linkExistingAccountsByEmail: z
			.boolean()
			.meta(ldapConfigurationFieldDocs.linkExistingAccountsByEmail),
	})
	.meta({
		description:
			'Full LDAP configuration. Every field is returned by GET; send the full object back as PUT body.',
		additionalProperties: false,
	});

export class LdapConfigurationPublicDto extends Z.class(ldapConfigurationPublicSchema.shape) {
	static schema = ldapConfigurationPublicSchema;
}

const updateLdapConfigurationSchema = z
	.object({
		loginEnabled: z.boolean().meta(ldapConfigurationUpdateFieldDocs.loginEnabled),
		loginLabel: z.string().meta(ldapConfigurationFieldDocs.loginLabel),
		connectionUrl: z.string().meta(ldapConfigurationFieldDocs.connectionUrl),
		allowUnauthorizedCerts: z.boolean().meta(ldapConfigurationFieldDocs.allowUnauthorizedCerts),
		connectionSecurity: connectionSecuritySchema.meta(
			ldapConfigurationFieldDocs.connectionSecurity,
		),
		connectionPort: z.number().int().meta(ldapConfigurationFieldDocs.connectionPort),
		baseDn: z.string().meta(ldapConfigurationFieldDocs.baseDn),
		bindingAdminDn: z.string().meta(ldapConfigurationFieldDocs.bindingAdminDn),
		bindingAdminPassword: z.string().meta(ldapConfigurationUpdateFieldDocs.bindingAdminPassword),
		firstNameAttribute: z.string().meta(ldapConfigurationFieldDocs.firstNameAttribute),
		lastNameAttribute: z.string().meta(ldapConfigurationFieldDocs.lastNameAttribute),
		emailAttribute: z.string().meta(ldapConfigurationFieldDocs.emailAttribute),
		loginIdAttribute: z.string().meta(ldapConfigurationFieldDocs.loginIdAttribute),
		ldapIdAttribute: z.string().meta(ldapConfigurationFieldDocs.ldapIdAttribute),
		userFilter: z.string().meta(ldapConfigurationFieldDocs.userFilter),
		synchronizationEnabled: z.boolean().meta(ldapConfigurationFieldDocs.synchronizationEnabled),
		synchronizationInterval: z
			.number()
			.int()
			.meta(ldapConfigurationFieldDocs.synchronizationInterval),
		searchPageSize: z.number().int().meta(ldapConfigurationFieldDocs.searchPageSize),
		searchTimeout: z.number().int().meta(ldapConfigurationFieldDocs.searchTimeout),
		enforceEmailUniqueness: z.boolean().meta(ldapConfigurationFieldDocs.enforceEmailUniqueness),
		linkExistingAccountsByEmail: z
			.boolean()
			.optional()
			.meta(ldapConfigurationFieldDocs.linkExistingAccountsByEmail),
	})
	.strict()
	.meta({
		description: 'Full LDAP configuration. Use empty strings for unset fields.',
	});

export class UpdateLdapConfigurationPublicDto extends Z.class(updateLdapConfigurationSchema.shape, {
	strict: true,
}) {
	static schema = updateLdapConfigurationSchema;
}
