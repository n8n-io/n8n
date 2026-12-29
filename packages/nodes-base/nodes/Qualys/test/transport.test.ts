import type { IDataObject, IExecuteFunctions, IHttpRequestOptions } from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';

import { qualysApiRequest } from '../transport';

const { sleep } = vi.hoisted(() => ({ sleep: vi.fn() }));
vi.mock('@n8n/utils/sleep', () => ({ sleep }));

const node = {
	id: '1',
	name: 'Qualys',
	type: 'n8n-nodes-base.qualys',
	typeVersion: 1,
	position: [0, 0] as [number, number],
	parameters: {},
};
const HOSTS = '/api/5.0/fo/asset/host/';
const ok = { statusCode: 200, headers: {}, body: '<R><A>1</A></R>' };

/** The error that `httpRequestWithAuthentication` throws for a failed response. */
const failure = (status: number, data = '', headers: IDataObject = {}) =>
	new NodeApiError(
		node,
		Object.assign(new Error('Request failed'), { response: { status, data, headers } }) as never,
	);

function setup(parameters: IDataObject, credentials: IDataObject = {}) {
	const request = vi.fn().mockResolvedValue(ok);
	const context = {
		getCredentials: vi.fn().mockResolvedValue(credentials),
		getNodeParameter: (name: string, _itemIndex: number, fallback: unknown) =>
			parameters[name] ?? fallback,
		getNode: () => node,
		helpers: { httpRequestWithAuthentication: request },
	} as unknown as IExecuteFunctions;

	return {
		request,
		send: async (endpoint = HOSTS, qs?: IDataObject) =>
			await qualysApiRequest.call(context, endpoint, qs, 3),
		sent: (call = 0) => {
			const [credentialType, options] = request.mock.calls[call] as [string, IHttpRequestOptions];
			return { ...options, credentialType, url: String(options.url) };
		},
	};
}

const basicAuth = { authentication: 'basicAuth' };

describe('qualysApiRequest', () => {
	beforeEach(() => sleep.mockReset());

	it('should use the platform of the node for username and password', async () => {
		const { send, sent } = setup({ ...basicAuth, pod: 'eu1' });

		const response = await send(HOSTS, { action: 'list' });

		expect(sent()).toMatchObject({
			credentialType: 'qualysApi',
			baseURL: 'https://qualysapi.qualys.eu',
			url: HOSTS,
			qs: { action: 'list' },
		});
		expect(response.body).toEqual({ R: { A: 1 } });
	});

	it('should use the platform of the credential for the API client', async () => {
		const { send, sent } = setup({}, { pod: 'eu2' });

		await send();

		expect(sent()).toMatchObject({
			credentialType: 'qualysApiClientApi',
			baseURL: 'https://qualysapi.qg2.apps.qualys.eu',
		});
	});

	it('should let n8n refresh the token on a 401', async () => {
		const { request, send, sent } = setup({}, { pod: 'us1' });
		request.mockRejectedValue(failure(401, '<TEXT>Bad Login/Password</TEXT>'));

		await expect(send()).rejects.toMatchObject({
			message: expect.stringContaining('Bad Login/Password. Authentication was rejected'),
			httpCode: '401',
			context: { itemIndex: 3 },
		});
		expect(request).toHaveBeenCalledTimes(1);
		expect(sent()).not.toHaveProperty('ignoreHttpStatusErrors');
	});

	it('should wait for a short rate limit and then send the request again', async () => {
		const { request, send } = setup(basicAuth);
		request.mockRejectedValueOnce(failure(409, '', { 'x-ratelimit-towait-sec': '5' }));

		await expect(send()).resolves.toMatchObject({ statusCode: 200 });

		expect(sleep).toHaveBeenCalledWith(5000);
		expect(request).toHaveBeenCalledTimes(2);
	});

	it('should fail at once when the rate limit wait is long', async () => {
		const { request, send } = setup(basicAuth);
		request.mockRejectedValue(failure(409, '', { 'x-ratelimit-towait-sec': '3600' }));

		await expect(send()).rejects.toThrow('rate limit');

		expect(sleep).not.toHaveBeenCalled();
		expect(request).toHaveBeenCalledTimes(1);
	});

	it('should set the item index on an error without a response', async () => {
		const { request, send } = setup(basicAuth);
		request.mockRejectedValue(new NodeApiError(node, new Error('socket hang up') as never));

		await expect(send()).rejects.toMatchObject({ context: { itemIndex: 3 } });
	});

	it('should mask credentials in the error message', async () => {
		const { request, send } = setup(basicAuth);
		request.mockRejectedValue(failure(400, 'Rejected Bearer abc.def'));

		await expect(send()).rejects.toThrow('Rejected Bearer [redacted]');
	});

	it('should follow a paging link only to the configured host', async () => {
		const { request, send, sent } = setup(basicAuth);

		await send(`https://qualysapi.qualys.com${HOSTS}?action=list&id_min=7`);

		expect(sent()).toMatchObject({ url: HOSTS, qs: { action: 'list', id_min: '7' } });

		await expect(send('https://other.example/api/')).rejects.toMatchObject({
			message: expect.stringContaining('Refusing to follow a paging link'),
			context: { itemIndex: 3 },
		});
		expect(request).toHaveBeenCalledTimes(1);
	});

	it('should not encode an encoded path segment twice', async () => {
		const { send, sent } = setup(basicAuth);

		await send('/api/2.0/fo/a%2Fb/');

		expect(sent().url).toBe('/api/2.0/fo/a%2Fb/');
	});
});
