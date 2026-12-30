import { CredentialOptionsRequestDto } from '@n8n/api-types';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import type { IRestApiContext } from '@n8n/rest-api-client';
import axios from 'axios';
import type { CredentialInformation, ICredentialDataDecryptedObject } from 'n8n-workflow';

import {
	oAuth1CredentialAuthorize,
	oAuth2CredentialAuthorize,
	searchCredentials,
	getAllCredentials,
	getCredentialOptions,
	getCredentialTypes,
	type CredentialOptionsDestination,
} from './credentials.api';
import type { ICredentialsResponse } from './credentials.types';

vi.mock('@n8n/rest-api-client', () => ({
	makeRestApiRequest: vi.fn(),
}));

vi.mock('axios');

const makeRestApiRequestMock = vi.mocked(makeRestApiRequest);

const context: IRestApiContext = { baseUrl: '/rest', pushRef: 'push-ref' };

describe('credentials.api getCredentialTypes', () => {
	beforeEach(() => {
		vi.mocked(axios.get).mockResolvedValue({ data: [] });
	});

	it.each([
		['the English file without a locale', undefined, 'http://localhost/types/credentials.json'],
		['the file of a locale', 'pt-BR', 'http://localhost/types/credentials.pt-BR.json'],
	])('requests %s', async (_case, locale, url) => {
		await getCredentialTypes('http://localhost/', locale);

		expect(axios.get).toHaveBeenCalledWith(url, { withCredentials: true });
	});
});

describe('credentials.api resource locator', () => {
	it.each<{
		destination: CredentialOptionsDestination;
		path: string;
		tokenData?: ICredentialDataDecryptedObject;
		expectedTokenData?: ICredentialDataDecryptedObject;
	}>([
		{
			destination: { kind: 'project', projectId: 'project-id' },
			path: '/credentials/options/projects/project-id',
			tokenData: { oauthTokenData: null as unknown as CredentialInformation },
		},
		{ destination: { kind: 'instance' }, path: '/credentials/options/instance' },
		{
			destination: { kind: 'stored', credentialId: 'credential-id' },
			path: '/credentials/credential-id/options',
			tokenData: { oauthTokenData: { access_token: 'access-token' } },
			expectedTokenData: { oauthTokenData: { access_token: 'access-token' } },
		},
	])(
		'sends a valid draft in a POST body to $path',
		async ({ destination, path, tokenData, expectedTokenData }) => {
			const credentialData = { email: 'service@example.com', privateKey: 'draft-key' };
			const data = {
				type: 'googleVertexAiApi',
				propertyName: 'project',
				data: { ...credentialData, ...tokenData },
				paginationToken: 'next-page',
			};
			const originalData = structuredClone(data);
			await getCredentialOptions(context, destination, data);
			expect(makeRestApiRequestMock).toHaveBeenLastCalledWith(context, 'POST', path, {
				...data,
				data: { ...credentialData, ...expectedTokenData },
			});
			expect(
				CredentialOptionsRequestDto.safeParse(makeRestApiRequestMock.mock.lastCall?.[3]).success,
			).toBe(true);
			expect(data).toEqual(originalData);
		},
	);
});

// A credential as returned by the list/edit endpoints, carrying the large fields
// (homeProject, scopes, sharedWithProjects) that previously bloated the auth GET URL.
const credential = {
	id: 'cred-1',
	name: 'My OAuth credential',
	type: 'oAuth2Api',
	homeProject: {
		id: 'project-1',
		name: 'Big team project',
		type: 'team',
		scopes: Array.from({ length: 120 }, (_, i) => `scope:${i}`),
	},
	scopes: Array.from({ length: 120 }, (_, i) => `scope:${i}`),
	sharedWithProjects: [{ id: 'project-2', name: 'Another project' }],
	data: { clientId: 'abc', clientSecret: 'secret' },
} as unknown as ICredentialsResponse;

describe('credentials.api OAuth authorization', () => {
	beforeEach(() => {
		makeRestApiRequestMock.mockReset();
		makeRestApiRequestMock.mockResolvedValue('https://example.com/auth');
	});

	it('oAuth2CredentialAuthorize sends only the credential id', async () => {
		await oAuth2CredentialAuthorize(context, credential);

		expect(makeRestApiRequestMock).toHaveBeenCalledWith(context, 'GET', '/oauth2-credential/auth', {
			id: 'cred-1',
		});
	});

	it('oAuth1CredentialAuthorize sends only the credential id', async () => {
		await oAuth1CredentialAuthorize(context, credential);

		expect(makeRestApiRequestMock).toHaveBeenCalledWith(context, 'GET', '/oauth1-credential/auth', {
			id: 'cred-1',
		});
	});
});

describe('credentials.api searchCredentials', () => {
	beforeEach(() => {
		makeRestApiRequestMock.mockReset();
		makeRestApiRequestMock.mockResolvedValue([]);
	});

	it('sends the name filter, pagination, and includeGlobal', async () => {
		await searchCredentials(context, { name: 'slack', skip: 20, take: 21 });

		expect(makeRestApiRequestMock).toHaveBeenCalledWith(context, 'GET', '/credentials', {
			filter: { name: 'slack' },
			skip: 20,
			take: 21,
			includeGlobal: true,
		});
	});

	it('omits the filter when the name is empty', async () => {
		await searchCredentials(context, { name: '', skip: 0, take: 21 });

		expect(makeRestApiRequestMock).toHaveBeenCalledWith(context, 'GET', '/credentials', {
			skip: 0,
			take: 21,
			includeGlobal: true,
		});
	});
});

describe('credentials.api getAllCredentials', () => {
	beforeEach(() => {
		makeRestApiRequestMock.mockReset();
		makeRestApiRequestMock.mockResolvedValue([]);
	});

	it('asks for restrictions only when the caller wants them', async () => {
		await getAllCredentials(context, { includeRestrictions: true });
		expect(makeRestApiRequestMock).toHaveBeenLastCalledWith(
			context,
			'GET',
			'/credentials',
			expect.objectContaining({ includeRestrictions: true }),
		);

		await getAllCredentials(context, { includeRestrictions: false });
		expect(makeRestApiRequestMock.mock.lastCall?.[3]).not.toHaveProperty('includeRestrictions');
	});
});
