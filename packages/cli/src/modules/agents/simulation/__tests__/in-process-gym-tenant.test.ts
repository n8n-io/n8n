import type { Logger } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import type { GymRequest, GymResponse } from '../gym/agent-simulation-gym';
import {
	type GymCredential,
	type InProcessGymTenant,
	InProcessGymTenantAdapter,
} from '../gym/in-process-gym-tenant';

const request: GymRequest = {
	method: 'POST',
	url: 'https://slack.com/api/chat.postMessage',
	headers: { 'content-type': 'application/json', Authorization: 'Bearer <placeholder>' },
	body: { text: 'hi' },
};

const ok: GymResponse = { statusCode: 200, headers: {}, body: { ok: true } };

function setup(credential: GymCredential = { token: 'xoxb-minted' }) {
	const handler = vi.fn(async (_request: GymRequest): Promise<GymResponse | undefined> => ok);
	const tenant = {
		id: 'tenant-1',
		mintCredential: vi.fn(async (_service: string) => credential),
		requestHandler: vi.fn(() => handler),
		destroy: vi.fn(async () => {}),
	} satisfies InProcessGymTenant;
	const logger = mock<Logger>();
	const adapter = new InProcessGymTenantAdapter(
		tenant,
		(url) => new URL(url).pathname.startsWith('/_gym'),
		logger,
	);
	return { adapter, tenant, handler, logger };
}

describe('InProcessGymTenantAdapter', () => {
	it('signs the request with the minted token in place of the placeholder', async () => {
		const { adapter, handler } = setup();

		await expect(adapter.handle('slack', request)).resolves.toEqual(ok);

		expect(handler).toHaveBeenCalledWith({
			method: 'POST',
			url: 'https://slack.com/api/chat.postMessage',
			headers: { 'content-type': 'application/json', authorization: 'Bearer xoxb-minted' },
			body: { text: 'hi' },
		});
	});

	it('uses the header and prefix that the credential names', async () => {
		const { adapter, handler } = setup({ access_token: 'key-1', header: 'X-Api-Key', prefix: '' });

		await adapter.handle('linear', request);

		expect(handler.mock.calls[0][0].headers).toEqual({
			'content-type': 'application/json',
			Authorization: 'Bearer <placeholder>',
			'x-api-key': 'key-1',
		});
	});

	it('sends basic auth with the user name that the credential names', async () => {
		const { adapter, handler, logger } = setup({
			token: 'key-1',
			type: 'basic',
			username: 'me@example.com',
		});

		await adapter.handle('jira', request);

		const basic = Buffer.from('me@example.com:key-1').toString('base64');
		expect(logger.warn).not.toHaveBeenCalled();
		expect(handler.mock.calls[0][0].headers).toEqual({
			'content-type': 'application/json',
			authorization: `Basic ${basic}`,
		});
	});

	it('sends no basic auth for a user name with a colon, and warns once', async () => {
		const { adapter, handler, logger } = setup({ token: 'key-1', type: 'basic', username: 'a:b' });

		await adapter.handle('jira', request);
		await adapter.handle('jira', request);

		expect(handler.mock.calls[0][0].headers).toEqual(request.headers);
		expect(logger.warn).toHaveBeenCalledTimes(1);
		expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('colon'), {
			vendor: 'jira',
			tenant: 'tenant-1',
		});
	});

	it('puts the token in the query parameter that the credential names', async () => {
		const { adapter, handler } = setup({ token: 'key-1', type: 'query', param: 'key' });

		await adapter.handle('trello', {
			...request,
			url: 'https://api.trello.com/1/boards?key=x&a=1',
		});

		expect(handler.mock.calls[0][0].url).toBe('https://api.trello.com/1/boards?key=key-1&a=1');
		expect(handler.mock.calls[0][0].headers).toEqual(request.headers);
	});

	it('does not send a request that was stopped while the credential was minted', async () => {
		const { adapter, tenant, handler } = setup();
		const stop = new AbortController();
		tenant.mintCredential.mockImplementation(async () => {
			stop.abort();
			return { token: 'xoxb-minted' };
		});

		await expect(adapter.handle('slack', request, { signal: stop.signal })).rejects.toThrow(
			'The request to the AI Gym was stopped.',
		);
		expect(tenant.requestHandler).not.toHaveBeenCalled();
		expect(handler).not.toHaveBeenCalled();
	});

	it('does not send a request when the tenant closed while the credential was minted', async () => {
		const { adapter, tenant, handler } = setup();
		tenant.mintCredential.mockImplementation(async () => {
			await adapter.close();
			return { token: 'xoxb-minted' };
		});

		await expect(adapter.handle('slack', request)).rejects.toThrow('The AI Gym tenant is closed.');
		expect(tenant.requestHandler).not.toHaveBeenCalled();
		expect(handler).not.toHaveBeenCalled();
	});

	it('mints one credential for each vendor and mints again after a failure', async () => {
		const { adapter, tenant } = setup();
		tenant.mintCredential.mockRejectedValueOnce(new Error('engine busy'));

		await expect(adapter.handle('slack', request)).rejects.toThrow('engine busy');
		await adapter.handle('slack', request);
		await adapter.handle('slack', request);

		expect(tenant.mintCredential).toHaveBeenCalledTimes(2);
	});

	it('gives no reply for a refused URL or for a redirect to one', async () => {
		const { adapter, handler } = setup();

		await expect(
			adapter.handle('slack', { ...request, url: 'https://slack.com/_gym/admin' }),
		).resolves.toBeUndefined();
		expect(handler).not.toHaveBeenCalled();

		handler.mockResolvedValueOnce({
			statusCode: 302,
			headers: { Location: '/_gym/admin' },
			body: '',
		});
		await expect(adapter.handle('slack', request)).resolves.toBeUndefined();
	});

	it('gives the signing secret of the vendor', async () => {
		const { adapter } = setup({ token: 'xoxb-minted', signing_secret: 'secret-1' });

		await expect(adapter.signingSecret('slack')).resolves.toBe('secret-1');
	});

	it('destroys the tenant once when it closes more than once', async () => {
		const { adapter, tenant } = setup();

		await adapter.close();
		await adapter.close();

		expect(tenant.destroy).toHaveBeenCalledTimes(1);
	});
});
