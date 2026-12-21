import type { IHookFunctions, IHttpRequestOptions, INode, WithRequestTarget } from 'n8n-workflow';
import { requestPath } from 'n8n-workflow';
import { mock, mockDeep } from 'vitest-mock-extended';

import type { SendAndWaitConfig } from '../../../utils/sendAndWait/utils';
import { appWebhookSubscriptionList, createMessage, WHATSAPP_BASE_URL } from '../GenericFunctions';
import { sanitizePhoneNumber } from '../MessageFunctions';

describe('sanitizePhoneNumber', () => {
	const testNumber = '+99-(000)-111-2222';

	it('should remove hyphens, parentheses, and plus signs from the phone number', () => {
		expect(sanitizePhoneNumber(testNumber)).toBe('990001112222');
	});

	it('should return an empty string if input is empty', () => {
		expect(sanitizePhoneNumber('')).toBe('');
	});

	it('should return the same number if no special characters are present', () => {
		expect(sanitizePhoneNumber('990001112222')).toBe('990001112222');
	});

	it('should handle numbers with spaces correctly (not removing them)', () => {
		expect(sanitizePhoneNumber('+99 000 111 2222')).toBe('99 000 111 2222');
	});
});

describe('createMessage', () => {
	const mockSendAndWaitConfig: SendAndWaitConfig = {
		title: '',
		message: 'Please approve an option:',
		options: [
			{
				label: 'Yes',
				style: 'primary',
				url: 'http://localhost/waiting-webhook/nodeID?approved=true&signature=abc',
				approved: true,
			},
			{
				label: 'No',
				style: 'secondary',
				url: 'http://localhost/waiting-webhook/nodeID?approved=false&signature=abc',
				approved: false,
			},
		],
	};

	const phoneID = '123456789';
	const recipientPhone = '990001112222';

	it('should return a valid HTTP request object', () => {
		const request: WithRequestTarget<IHttpRequestOptions> = createMessage(
			mockSendAndWaitConfig,
			phoneID,
			recipientPhone,
			'',
		);

		expect(request).toEqual({
			baseURL: WHATSAPP_BASE_URL,
			method: 'POST',
			url: requestPath`${phoneID}/messages`,
			body: {
				messaging_product: 'whatsapp',
				text: {
					body:
						'Please approve an option:\n\n' +
						'*Yes:*\n_http://localhost/waiting-webhook/nodeID?approved=true&signature=abc_\n\n' +
						'*No:*\n_http://localhost/waiting-webhook/nodeID?approved=false&signature=abc_\n\n',
				},
				type: 'text',
				to: recipientPhone,
			},
		});
	});

	it('should encode the phone number ID so that it cannot change the host', () => {
		const request = createMessage(
			mockSendAndWaitConfig,
			'https://attack.example/x',
			recipientPhone,
			'',
		);

		expect(request.url.toString()).toBe('https%3A%2F%2Fattack.example%2Fx/messages');
	});

	it('should handle a single option correctly', () => {
		const singleOptionConfig: SendAndWaitConfig = {
			title: '',
			message: 'Choose an option:',
			options: [
				{
					label: 'Confirm',
					style: '',
					url: 'http://localhost/waiting-webhook/nodeID?approved=true&signature=abc',
					approved: true,
				},
			],
		};

		const request: WithRequestTarget<IHttpRequestOptions> = createMessage(
			singleOptionConfig,
			phoneID,
			recipientPhone,
			'',
		);

		expect(request).toEqual({
			baseURL: WHATSAPP_BASE_URL,
			method: 'POST',
			url: requestPath`${phoneID}/messages`,
			body: {
				messaging_product: 'whatsapp',
				text: {
					body: 'Choose an option:\n\n*Confirm:*\n_http://localhost/waiting-webhook/nodeID?approved=true&signature=abc_\n\n',
				},
				type: 'text',
				to: recipientPhone,
			},
		});
	});
});

describe('appWebhookSubscriptionList', () => {
	const metaError = (status: number, message: string) => ({
		message: `Request failed with status code ${status}`,
		response: {
			status,
			data: { error: { message, type: 'OAuthException', code: 1 } },
		},
	});

	const hookFunctions = () => {
		const functions = mockDeep<IHookFunctions>();
		functions.getNode.mockReturnValue(mock<INode>({ name: 'WhatsApp Trigger' }));
		functions.getCredentials.mockResolvedValue({ clientId: 'app-id', clientSecret: 'wrong' });
		return functions;
	};

	it('should explain the Client Secret when Meta rejects the app token request', async () => {
		const functions = hookFunctions();
		functions.helpers.httpRequest.mockRejectedValue(
			metaError(400, 'Error validating client secret.'),
		);

		await expect(appWebhookSubscriptionList.call(functions, 'app-id')).rejects.toMatchObject({
			message: "Meta didn't accept the Client ID and Client Secret",
			description:
				'Check that the Client Secret is the App Secret of the Meta app with this Client ID. Both are in the Meta App Dashboard, under App settings > Basic.',
			httpCode: '400',
		});
	});

	it('should keep the original error when the app token request fails for another reason', async () => {
		const functions = hookFunctions();
		functions.helpers.httpRequest.mockRejectedValue(metaError(500, 'Unexpected error'));

		await expect(appWebhookSubscriptionList.call(functions, 'app-id')).rejects.not.toMatchObject({
			message: "Meta didn't accept the Client ID and Client Secret",
		});
		await expect(appWebhookSubscriptionList.call(functions, 'app-id')).rejects.toMatchObject({
			httpCode: '500',
		});
	});
});
