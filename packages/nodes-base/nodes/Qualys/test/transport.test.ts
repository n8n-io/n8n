import type {
	IAdditionalCredentialOptions,
	IDataObject,
	IExecuteFunctions,
	IHttpRequestOptions,
} from 'n8n-workflow';

import { qualysApiRequest } from '../transport';
import type { QualysApiRequestOptions, QualysCredential } from '../transport';

type Sent = IHttpRequestOptions & { url: unknown };

function createContext(
	credentials: QualysCredential,
	authentication: 'apiClient' | 'basicAuth',
	nodeParameters: IDataObject = {},
) {
	const requestedCredentials: string[] = [];
	const sent: Array<{
		credentialType: string;
		options: Sent;
		additional?: IAdditionalCredentialOptions;
	}> = [];
	const apiStatus = { code: 200 };

	const httpRequestWithAuthentication = vi.fn(
		async (credentialType: string, options: Sent, additional?: IAdditionalCredentialOptions) => {
			sent.push({ credentialType, options, additional });
			const headers = options.headers as IDataObject;
			return {
				statusCode: apiStatus.code,
				headers: {},
				body: headers.Accept === 'application/xml' ? '<R><A>1</A></R>' : '{"ok":true}',
			};
		},
	);

	const context = {
		getCredentials: async (name: string) => {
			requestedCredentials.push(name);
			return credentials;
		},
		getNodeParameter: (name: string, _itemIndex: number, fallback: unknown) =>
			({ authentication, ...nodeParameters })[name] ?? fallback,
		getNode: () => ({
			id: '1',
			name: 'Qualys',
			type: 'n8n-nodes-base.qualys',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
			credentials: { qualysApiClientApi: { id: 'cred-1', name: 'Qualys client' } },
		}),
		helpers: { httpRequest: vi.fn(), httpRequestWithAuthentication },
	} as unknown as IExecuteFunctions;

	const call = async (options: QualysApiRequestOptions) =>
		await qualysApiRequest.call(context, options);

	return { sent, apiStatus, call, requestedCredentials, context };
}

// The `qualysApi` credential has no platform; the node supplies it.
const userCredentials: QualysCredential = {
	username: 'user',
	password: 'pa:ss',
	requestedWith: 'n8n application',
};

const clientCredentials: QualysCredential = {
	pod: 'us1',
	clientId: 'id',
	clientSecret: 'secret',
};

describe('qualysApiRequest', () => {
	it('should let the username and password credential authenticate the request', async () => {
		const { sent, call, requestedCredentials } = createContext(userCredentials, 'basicAuth', {
			pod: 'eu1',
		});

		const response = await call({ plane: 'fo', endpoint: '/api/5.0/fo/asset/host/', xml: true });

		expect(requestedCredentials).toEqual(['qualysApi']);
		expect(sent).toHaveLength(1);
		expect(sent[0].credentialType).toBe('qualysApi');
		expect(sent[0].options.baseURL).toBe('https://qualysapi.qualys.eu');
		expect(String(sent[0].options.url)).toBe('/api/5.0/fo/asset/host/');
		expect(sent[0].options.headers).not.toHaveProperty('Authorization');
		expect(response.body).toEqual({ R: { A: 1 } });
	});

	it('should use the platform URL from the node for a custom platform', async () => {
		const { sent, call } = createContext(userCredentials, 'basicAuth', {
			pod: 'custom',
			platformUrl: 'qualysapi.example.com',
		});

		await call({ plane: 'fo', endpoint: '/api/5.0/fo/asset/host/', xml: true });

		expect(sent[0].options.baseURL).toBe('https://qualysapi.example.com');
	});

	it('should let the API client credential authenticate the request', async () => {
		const { sent, call, requestedCredentials } = createContext(clientCredentials, 'apiClient');

		await call({ plane: 'fo', endpoint: '/api/5.0/fo/asset/host/', xml: true });

		expect(requestedCredentials).toEqual(['qualysApiClientApi']);
		expect(sent).toHaveLength(1);
		expect(sent[0].credentialType).toBe('qualysApiClientApi');
		expect(sent[0].options.baseURL).toBe('https://qualysapi.qualys.com');
		expect(sent[0].options.headers).not.toHaveProperty('Authorization');
	});

	it('should resend a 401 with an empty token so that n8n gets a new one', async () => {
		const { sent, apiStatus, call } = createContext(
			{ ...clientCredentials, accessToken: 'expired' } as QualysCredential,
			'apiClient',
		);
		apiStatus.code = 401;

		await expect(call({ plane: 'fo', endpoint: '/api/5.0/fo/asset/host/' })).rejects.toThrow(
			'check the credential',
		);

		expect(sent).toHaveLength(2);
		expect(sent[0].additional).toBeUndefined();
		expect(sent[1].options.ignoreHttpStatusErrors).toBe(true);
		expect(sent[1].additional?.credentialsDecrypted).toMatchObject({
			id: 'cred-1',
			type: 'qualysApiClientApi',
			data: { clientId: 'id', clientSecret: 'secret', accessToken: '' },
		});
		expect(sent[1].additional?.credentialsDecrypted?.data).not.toHaveProperty('authType');
	});

	it('should not resend a 401 for username and password', async () => {
		const { sent, apiStatus, call } = createContext(userCredentials, 'basicAuth');
		apiStatus.code = 401;

		await expect(call({ plane: 'fo', endpoint: '/api/5.0/fo/asset/host/' })).rejects.toThrow();

		expect(sent).toHaveLength(1);
	});

	it('should fail before any request when the selected method has no secret', async () => {
		const { sent, call } = createContext({ pod: 'us1' }, 'apiClient');

		await expect(call({ plane: 'fo', endpoint: '/api/5.0/fo/asset/host/' })).rejects.toThrow(
			'no API client ID or secret',
		);
		expect(sent).toHaveLength(0);
	});

	it('should not encode an already encoded path segment twice', async () => {
		const { sent, call } = createContext(clientCredentials, 'apiClient');

		await call({ plane: 'fo', endpoint: '/api/2.0/fo/a%2Fb/' });

		expect(String(sent[0].options.url)).toBe('/api/2.0/fo/a%2Fb/');
	});

	it('should follow a paging link only to the configured host', async () => {
		const { sent, call } = createContext(userCredentials, 'basicAuth');

		await call({
			plane: 'fo',
			endpoint: 'https://qualysapi.qualys.com/api/5.0/fo/asset/host/?action=list&id_min=7',
			xml: true,
		});

		expect(String(sent[0].options.url)).toBe('/api/5.0/fo/asset/host/');
		expect(sent[0].options.qs).toEqual({ action: 'list', id_min: '7' });

		await expect(
			call({ plane: 'fo', endpoint: 'https://attacker.example/api/', xml: true }),
		).rejects.toThrow('Refusing to follow a paging link');
	});
});
