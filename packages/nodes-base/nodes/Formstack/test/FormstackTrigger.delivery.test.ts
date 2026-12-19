import type { IDataObject, IHookFunctions, IRequestOptions, IWebhookFunctions } from 'n8n-workflow';
import { mockDeep } from 'vitest-mock-extended';

import { FormstackTrigger } from '../FormstackTrigger.node';

// Body fields documented for the v2 `POST /form/:id/webhook.json` endpoint.
// Formstack sends `handshake_key` back as `HandshakeKey` in each delivery.
const documentedV2WebhookFields = [
	'url',
	'name',
	'handshake_key',
	'content_type',
	'use_field_ids',
	'no_subfield_names',
	'include_field_type',
	'standardize_field_values',
	'logic',
];

const webhookUrl = 'https://n8n.example.com/webhook/formstack';
const formstackApi = 'https://www.formstack.com/api/v2';

describe('FormstackTrigger > deliveries from Formstack', () => {
	const trigger = new FormstackTrigger();
	const hookContext = mockDeep<IHookFunctions>();
	const webhookContext = mockDeep<IWebhookFunctions>();
	const response = {
		status: vi.fn().mockReturnThis(),
		send: vi.fn().mockReturnThis(),
		end: vi.fn(),
	};
	let staticData: IDataObject;
	let formstackWebhooks: IDataObject[];

	beforeEach(() => {
		vi.clearAllMocks();
		staticData = {};
		formstackWebhooks = [];

		hookContext.getNodeParameter.mockImplementation(
			(name: string) => ({ authentication: 'accessToken', formId: '5512345' })[name] as never,
		);
		hookContext.getCredentials.mockResolvedValue({ accessToken: 'fake-token' });
		hookContext.getNodeWebhookUrl.mockReturnValue(webhookUrl);
		hookContext.getWorkflowStaticData.mockReturnValue(staticData);
		hookContext.helpers.request.mockImplementation(async (requestOptions) => {
			const options = requestOptions as IRequestOptions;
			const uri = String(options.uri);
			if (options.method === 'GET' && uri === `${formstackApi}/form/5512345/webhook.json`) {
				return { webhooks: formstackWebhooks };
			}
			if (options.method === 'POST' && uri === `${formstackApi}/form/5512345/webhook.json`) {
				const body = (options.body ?? {}) as IDataObject;
				const saved: IDataObject = { id: String(formstackWebhooks.length + 100) };
				for (const field of documentedV2WebhookFields) {
					if (body[field] !== undefined) saved[field] = body[field];
				}
				formstackWebhooks.push(saved);
				return { id: saved.id };
			}
			if (options.method === 'DELETE') {
				formstackWebhooks = formstackWebhooks.filter(
					(webhook) => uri !== `${formstackApi}/webhook/${webhook.id as string}.json`,
				);
				return { success: '1' };
			}
			throw new Error(`Unexpected request: ${options.method} ${uri}`);
		});

		webhookContext.getNodeParameter.mockReturnValue(true as never);
		webhookContext.getWorkflowStaticData.mockReturnValue(staticData);
		webhookContext.getResponseObject.mockReturnValue(response as never);
		webhookContext.helpers.returnJsonArray.mockImplementation(
			(data) => (data as IDataObject[]).map((json) => ({ json })) as never,
		);
	});

	const deliver = async (payload: IDataObject) => {
		const rawBody = Buffer.from(JSON.stringify(payload));
		webhookContext.getRequestObject.mockReturnValue({
			rawBody,
			body: payload,
			header: () => undefined,
		} as never);
		webhookContext.getBodyData.mockReturnValue(structuredClone(payload));
		return await trigger.webhook.call(webhookContext);
	};

	const formstackDelivery = (): IDataObject => {
		const handshakeKey = formstackWebhooks.find(
			(webhook) => webhook.url === webhookUrl,
		)?.handshake_key;
		return {
			FormID: '5512345',
			UniqueID: '1122334455',
			name: { value: 'Jane' },
			...(handshakeKey ? { HandshakeKey: handshakeKey } : {}),
		};
	};

	const publish = async () => {
		if (!(await trigger.webhookMethods.default.checkExists.call(hookContext))) {
			await trigger.webhookMethods.default.create.call(hookContext);
		}
	};

	it('should accept a delivery that Formstack sends for the webhook that create() registered', async () => {
		await publish();

		const result = await deliver(formstackDelivery());

		expect(response.status).not.toHaveBeenCalledWith(401);
		expect(result.workflowData).toEqual([
			[{ json: { FormID: '5512345', UniqueID: '1122334455', name: 'Jane' } }],
		]);
	});

	it('should return 401 when the handshake key does not match', async () => {
		await publish();

		const result = await deliver({ FormID: '5512345', UniqueID: '1', HandshakeKey: 'guess' });

		expect(response.status).toHaveBeenCalledWith(401);
		expect(result).toEqual({ noWebhookResponse: true });
	});

	it('should remove the handshake key from the output when simplify is off', async () => {
		await publish();
		webhookContext.getNodeParameter.mockReturnValue(false as never);

		const result = await deliver(formstackDelivery());

		expect(result.workflowData).toEqual([
			[{ json: { FormID: '5512345', UniqueID: '1122334455', name: { value: 'Jane' } } }],
		]);
	});

	it('should register the webhook again when no handshake key is stored', async () => {
		formstackWebhooks.push({ id: '7', url: webhookUrl }, { id: '8', url: webhookUrl });
		staticData.webhookId = '7';
		staticData.webhookSecret = 'secret-that-formstack-never-saved';

		await publish();

		expect(formstackWebhooks).toEqual([
			expect.objectContaining({ url: webhookUrl, handshake_key: expect.any(String) }),
		]);
		expect(staticData.webhookSecret).toBeUndefined();

		const result = await deliver(formstackDelivery());
		expect(response.status).not.toHaveBeenCalledWith(401);
		expect(result.workflowData).toBeDefined();
	});

	it('should accept deliveries for a webhook registered without a handshake key', async () => {
		formstackWebhooks.push({ id: '7', url: webhookUrl });
		staticData.webhookId = '7';
		staticData.webhookSecret = 'secret-that-formstack-never-saved';

		const result = await deliver(formstackDelivery());

		expect(response.status).not.toHaveBeenCalledWith(401);
		expect(result.workflowData).toEqual([
			[{ json: { FormID: '5512345', UniqueID: '1122334455', name: 'Jane' } }],
		]);
	});

	it('should register the webhook again when the stored webhook is not at Formstack', async () => {
		formstackWebhooks.push({ id: '8', url: webhookUrl, handshake_key: 'other-key' });
		staticData.webhookId = '7';
		staticData.webhookHandshakeKey = 'stored-key';

		await publish();

		expect(formstackWebhooks).toEqual([
			expect.objectContaining({ url: webhookUrl, handshake_key: staticData.webhookHandshakeKey }),
		]);
		expect(staticData.webhookHandshakeKey).not.toBe('stored-key');
	});

	it('should keep the webhook when a handshake key is stored', async () => {
		await publish();
		const registered = [...formstackWebhooks];
		hookContext.helpers.request.mockClear();

		await publish();

		expect(formstackWebhooks).toEqual(registered);
		expect(hookContext.helpers.request).toHaveBeenCalledTimes(1);
	});
});
