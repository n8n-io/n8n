import { CREDENTIAL_DESCRIPTION_MAX_LENGTH } from '../../../schemas/credential-description.schema';
import { serializedCredentialSchema } from '../credential.schema';

describe('serializedCredentialSchema', () => {
	it('accepts an empty description or one at the limit and rejects an extra character', () => {
		const credential = {
			id: 'cred-1',
			name: 'GitHub',
			type: 'githubApi',
			description: 'x'.repeat(CREDENTIAL_DESCRIPTION_MAX_LENGTH + 1),
		};

		const noDescription = { ...credential, description: null };
		expect(serializedCredentialSchema.parse(noDescription)).toEqual(noDescription);
		const atLimit = { ...credential, description: 'x'.repeat(CREDENTIAL_DESCRIPTION_MAX_LENGTH) };
		expect(serializedCredentialSchema.parse(atLimit)).toEqual(atLimit);
		expect(() => serializedCredentialSchema.parse(credential)).toThrow();
	});

	it('rejects a description that is not a string', () => {
		const credential = { id: 'cred-1', name: 'GitHub', type: 'githubApi', description: 5 };

		expect(() => serializedCredentialSchema.parse(credential)).toThrow();
	});

	it('accepts nested expressions, plain values of each kind and the omitted field names', () => {
		// The package reader decides which plain values stay. The schema checks the shape only.
		const credential = {
			id: 'cred-1',
			name: 'Postgres',
			type: 'postgres',
			data: {
				caCertificate: '={{ $secrets.ca }}',
				nested: { deep: '={{ $vars.x }}' },
				list: ['={{ $vars.y }}', 'read'],
				ssl: 'require',
				allowUnauthorizedCerts: false,
				port: 5432,
			},
			omittedFields: ['host', 'password'],
		};

		expect(serializedCredentialSchema.parse(credential)).toEqual(credential);
	});

	it.each([Number.NaN, Number.POSITIVE_INFINITY])('rejects the number %s in data', (port) => {
		const credential = { id: 'cred-1', name: 'Postgres', type: 'postgres', data: { port } };

		expect(() => serializedCredentialSchema.parse(credential)).toThrow();
	});

	it('rejects a null value in data', () => {
		const credential = {
			id: 'cred-1',
			name: 'GitHub',
			type: 'githubApi',
			data: { token: null },
		};

		expect(() => serializedCredentialSchema.parse(credential)).toThrow();
	});

	it('rejects unknown keys such as encrypted DB data', () => {
		const credential = { id: 'cred-1', name: 'GitHub', type: 'githubApi', shared: [] };

		expect(() => serializedCredentialSchema.parse(credential)).toThrow();
	});

	it('rejects an empty id', () => {
		const credential = { id: '', name: 'GitHub', type: 'githubApi' };

		expect(() => serializedCredentialSchema.parse(credential)).toThrow();
	});
});
