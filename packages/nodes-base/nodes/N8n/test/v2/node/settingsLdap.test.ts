import { setupN8nV2Harness, testData } from './helpers';

const configuration = {
	loginEnabled: true,
	loginLabel: 'LDAP username',
	connectionUrl: 'ldap.example.com',
	allowUnauthorizedCerts: false,
	connectionSecurity: 'none',
	connectionPort: 389,
	baseDn: 'dc=example,dc=com',
	bindingAdminDn: '',
	bindingAdminPassword: '',
	firstNameAttribute: 'givenName',
	lastNameAttribute: 'sn',
	emailAttribute: 'mail',
	loginIdAttribute: 'mail',
	ldapIdAttribute: 'uid',
	userFilter: '',
	synchronizationEnabled: false,
	synchronizationInterval: 60,
	searchPageSize: 0,
	searchTimeout: 60,
	enforceEmailUniqueness: true,
};

describe('N8nV2 LDAP settings operations', () => {
	const harness = setupN8nV2Harness();

	harness.setupTest(
		testData(
			'should send the full configuration with defaults for the fields that are not set',
			{
				resource: 'settingsLdap',
				operation: 'updateLdapConfiguration',
				loginLabel: 'LDAP username',
				connectionUrl: 'ldap.example.com',
				baseDn: 'dc=example,dc=com',
				firstNameAttribute: 'givenName',
				lastNameAttribute: 'sn',
				emailAttribute: 'mail',
				loginIdAttribute: 'mail',
				ldapIdAttribute: 'uid',
			},
			[
				{
					method: 'put',
					path: '/settings/ldap',
					requestBody: configuration,
					statusCode: 200,
					responseBody: configuration,
				},
			],
			[configuration],
		),
	);
});
