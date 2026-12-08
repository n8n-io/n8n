import type { OAuth2FlowProxy } from '@n8n/backend-services/auth';
import type { Response } from 'express';
import { mock } from 'vitest-mock-extended';

import type { AuthlessRequest } from '@/requests';

import { OAuthTriggerCallbackController } from '../oauth-trigger-callback.controller';

const state = 'a'.repeat(64);

describe('OAuthTriggerCallbackController', () => {
	const oauth2Flow = mock<OAuth2FlowProxy>();
	const controller = new OAuthTriggerCallbackController(oauth2Flow);

	const responseMock = () => {
		const res = mock<Response>();
		res.status.mockReturnValue(res);
		res.type.mockReturnValue(res);
		return res;
	};
	const requestWith = (query: Record<string, string>) => mock<AuthlessRequest>({ query });

	beforeEach(() => vi.clearAllMocks());

	it('sends the browser on to the pending flow with the provider parameters', async () => {
		oauth2Flow.pendingFlowResourceUrl.mockResolvedValue('https://n8n.example.com/form/abc?x=1');
		const res = responseMock();

		await controller.triggerCallback(
			requestWith({ code: 'c1', state, error: 'e', error_description: 'd', other: 'drop' }),
			res,
		);

		expect(oauth2Flow.pendingFlowResourceUrl).toHaveBeenCalledWith(state);
		const target = new URL(res.redirect.mock.calls[0][1] as string);
		expect(res.redirect.mock.calls[0][0]).toBe(302);
		expect(target.origin + target.pathname).toBe('https://n8n.example.com/form/abc');
		expect(Object.fromEntries(target.searchParams)).toEqual({
			x: '1',
			code: 'c1',
			state,
			error: 'e',
			error_description: 'd',
		});
	});

	it('answers 400 for an unknown state', async () => {
		oauth2Flow.pendingFlowResourceUrl.mockResolvedValue(undefined);
		const res = responseMock();

		await controller.triggerCallback(requestWith({ code: 'c1', state }), res);

		expect(res.status).toHaveBeenCalledWith(400);
		expect(res.redirect).not.toHaveBeenCalled();
	});

	it('answers 400 without a state', async () => {
		const res = responseMock();

		await controller.triggerCallback(requestWith({ code: 'c1' }), res);

		expect(oauth2Flow.pendingFlowResourceUrl).not.toHaveBeenCalled();
		expect(res.status).toHaveBeenCalledWith(400);
	});

	it('takes the target only from the pending flow', async () => {
		oauth2Flow.pendingFlowResourceUrl.mockResolvedValue('https://n8n.example.com/form/abc');
		const res = responseMock();

		await controller.triggerCallback(
			requestWith({
				state,
				redirect_uri: 'https://evil.example.com',
				resource: 'https://evil.example.com',
			}),
			res,
		);

		const target = new URL(res.redirect.mock.calls[0][1] as string);
		expect(target.host).toBe('n8n.example.com');
		expect(target.searchParams.has('redirect_uri')).toBe(false);
	});
});
