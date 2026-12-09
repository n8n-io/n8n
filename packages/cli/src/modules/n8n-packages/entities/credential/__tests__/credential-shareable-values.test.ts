import type { SerializedCredentialData } from '@n8n/api-types';
import {
	DOMAIN_RESTRICTION_DOMAINS_FIELD,
	DOMAIN_RESTRICTION_MODE_FIELD,
	type INodeProperties,
} from 'n8n-workflow';

import { mock } from 'vitest-mock-extended';

import type { CredentialTypes } from '@/credential-types';

import {
	dropUnshareableCredentialData,
	findOmittedFields,
	isSettingValue,
	isShareableCredentialData,
	isShareablePlainValue,
	keepShareableCredentialData,
	resolveCredentialProperties,
} from '../credential-shareable-values';
import { postgresLikeCredentialType } from './postgres-like-credential-type';

const postgresLike = postgresLikeCredentialType.properties;
const EXPRESSION = '={{ $secrets.ca }}';

const prop = (
	name: string,
	type: INodeProperties['type'],
	extra: Partial<INodeProperties> = {},
): INodeProperties => ({ displayName: name, name, type, default: '', ...extra });

describe('isSettingValue', () => {
	const choices = [
		{ name: 'A', value: 'a' },
		{ name: 'B', value: 'b' },
	];
	const properties = [
		prop('toggle', 'boolean', { default: false }),
		prop('port', 'number', { default: 1 }),
		prop('timeout', 'number', { typeOptions: { minValue: 1, maxValue: 60 }, default: 10 }),
		prop('mode', 'options', { options: choices, default: 'a' }),
		prop('scopes', 'multiOptions', { options: choices, default: [] }),
		prop('host', 'string'),
		prop('pin', 'number', { typeOptions: { password: true }, default: 0 }),
		prop('extra', 'json'),
	];

	it.each([
		['toggle', true],
		['mode', 'b'],
		['scopes', ['a', 'b']],
		['port', 0],
		['timeout', 1],
		['timeout', 60],
	])('accepts %s = %j', (name, value) => {
		expect(isSettingValue(properties, name, value)).toBe(true);
	});

	it.each([
		['toggle', 'false'],
		['port', Number.NaN],
		['timeout', 0],
		['timeout', 61],
		['pin', 1234],
		['extra', '{}'],
		['mode', 'not-listed'],
		['scopes', ['a', 'admin']],
		['host', 'db.internal'],
		['missing', true],
	])('rejects %s = %j', (name, value) => {
		expect(isSettingValue(properties, name, value)).toBe(false);
	});
});

// The merge of `extends` is tested with `CredentialTypes.getProperties`.
describe('resolveCredentialProperties', () => {
	const properties = [prop('host', 'string')];

	it('returns the properties of a known type', () => {
		const credentialTypes = mock<CredentialTypes>();
		credentialTypes.recognizes.mockReturnValue(true);
		credentialTypes.getProperties.mockReturnValue(properties);

		expect(resolveCredentialProperties(credentialTypes, 'known')).toBe(properties);
	});

	it('returns undefined for a type that this instance does not know', () => {
		const credentialTypes = mock<CredentialTypes>();
		credentialTypes.recognizes.mockReturnValue(false);

		expect(resolveCredentialProperties(credentialTypes, 'unknown')).toBeUndefined();
	});

	it('returns undefined when loading the type throws', () => {
		const credentialTypes = mock<CredentialTypes>();
		credentialTypes.recognizes.mockReturnValue(true);
		credentialTypes.getProperties.mockImplementation(() => {
			throw new Error('load failed');
		});

		expect(resolveCredentialProperties(credentialTypes, 'broken')).toBeUndefined();
	});
});

// Settings and the allowed domains list are also covered through `credential.exporter.test.ts`.
describe('keepShareableCredentialData', () => {
	const withPort = [...postgresLike, prop('port', 'number', { default: 5432 })];

	it('keeps expressions and settings, and drops text and secrets', () => {
		const { data, dropped } = keepShareableCredentialData(
			{
				host: 'db.internal',
				password: 'plain-secret',
				user: '={{ $vars.DB_USER }}',
				port: 6543,
				ssl: 'require',
				allowUnauthorizedCerts: false,
			},
			withPort,
		);

		expect(data).toEqual({
			user: '={{ $vars.DB_USER }}',
			port: 6543,
			ssl: 'require',
			allowUnauthorizedCerts: false,
		});
		expect(dropped.sort()).toEqual(['host', 'password']);
	});

	it('drops a never-exported key, also from inside a kept expression value', () => {
		const { data, dropped, cleaned } = keepShareableCredentialData(
			{
				caCertificate: EXPRESSION,
				oauthTokenData: EXPRESSION,
				nested: { token: EXPRESSION, oauthTokenData: { access_token: 'plain-token' } },
			},
			postgresLike,
		);

		expect(data).toEqual({ caCertificate: EXPRESSION, nested: { token: EXPRESSION } });
		expect(dropped).toEqual(['oauthTokenData']);
		expect(cleaned).toEqual(['nested']);
	});
});

describe('isShareableCredentialData', () => {
	it.each([
		['expressions and settings', { caCertificate: EXPRESSION, ssl: 'require' }, true],
		['a plain secret', { password: 'plain-secret' }, false],
		[
			'a never-exported key inside an expression',
			{ nested: { token: EXPRESSION, oauthTokenData: EXPRESSION } },
			false,
		],
	])('is %s: %j', (_label, data, expected) => {
		expect(isShareableCredentialData(data, postgresLike)).toBe(expected);
	});
});

describe('the allowed domains list', () => {
	const domainFields = [
		prop(DOMAIN_RESTRICTION_MODE_FIELD, 'options', {
			options: ['all', 'domains', 'none'].map((value) => ({ name: value, value })),
			default: 'all',
		}),
		prop(DOMAIN_RESTRICTION_DOMAINS_FIELD, 'string'),
	];
	const list = { [DOMAIN_RESTRICTION_DOMAINS_FIELD]: 'api.example.com' };

	it.each([
		['in the domains mode', domainFields, 'domains', true],
		['in another mode', domainFields, 'all', false],
		[
			'when the type declares a secret of that name',
			[
				domainFields[0],
				prop(DOMAIN_RESTRICTION_DOMAINS_FIELD, 'string', { typeOptions: { password: true } }),
			],
			'domains',
			false,
		],
		['when the type does not declare the list', [domainFields[0]], 'domains', false],
	])('travels only as n8n declares it: %s', (_label, properties, mode, travels) => {
		const data = { [DOMAIN_RESTRICTION_MODE_FIELD]: mode, ...list };

		expect(
			isShareablePlainValue(
				properties,
				data,
				DOMAIN_RESTRICTION_DOMAINS_FIELD,
				list.allowedDomains,
			),
		).toBe(travels);
	});
});

describe('findOmittedFields', () => {
	it('names the declared fields with a value that are not in the package, sorted', () => {
		expect(
			findOmittedFields(
				{
					password: 'secret',
					host: 'db.internal',
					ssl: 'require',
					caCertificate: '',
					leftover: 'from an old version',
					oauthTokenData: { access_token: 'token' },
				},
				{ ssl: 'require' },
				postgresLike,
			),
		).toEqual(['host', 'password']);
	});

	it('names a field whose value is only partly in the package', () => {
		expect(
			findOmittedFields(
				{ host: { a: '={{ $vars.A }}', b: 'plain' } },
				{ host: { a: '={{ $vars.A }}' } },
				postgresLike,
			),
		).toEqual(['host']);
	});
});

// Dropping plain values is also covered through `n8n-package-parser.credentials.test.ts`.
describe('dropUnshareableCredentialData', () => {
	const credentialTypes = mock<CredentialTypes>();
	credentialTypes.recognizes.mockReturnValue(true);
	credentialTypes.getProperties.mockReturnValue(postgresLikeCredentialType.properties);

	const file = (data?: SerializedCredentialData) => ({
		id: 'c1',
		name: 'Postgres',
		type: 'postgres',
		...(data ? { data } : {}),
	});

	it.each([
		['nothing is dropped', file({ caCertificate: EXPRESSION, ssl: 'require' })],
		['the credential has no data', file()],
	])('returns the credential as it is when %s', (_label, credential) => {
		expect(dropUnshareableCredentialData(credential, credentialTypes)).toEqual({
			credential,
			omitted: [],
		});
	});

	it('derives dataIsComplete from the omitted fields when nothing is dropped', () => {
		const credential = {
			...file({ caCertificate: EXPRESSION }),
			omittedFields: ['password'],
			dataIsComplete: true,
		};

		expect(dropUnshareableCredentialData(credential, credentialTypes).credential).toEqual({
			...credential,
			dataIsComplete: false,
		});
	});

	it('adds the dropped values to the omitted fields and marks the data as incomplete', () => {
		const result = dropUnshareableCredentialData(
			{
				...file({ caCertificate: EXPRESSION, password: 'plain-secret' }),
				omittedFields: ['host'],
			},
			credentialTypes,
		);

		expect(result).toEqual({
			credential: {
				...file({ caCertificate: EXPRESSION }),
				omittedFields: ['host', 'password'],
				dataIsComplete: false,
			},
			omitted: ['password'],
		});
	});

	it('omits data when every value is dropped', () => {
		const { credential } = dropUnshareableCredentialData(
			file({ password: 'plain-secret' }),
			credentialTypes,
		);

		expect(credential).not.toHaveProperty('data');
	});
});
