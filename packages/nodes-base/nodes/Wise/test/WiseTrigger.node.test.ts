import type { IDataObject, IHookFunctions, ILoadOptionsFunctions } from 'n8n-workflow';
import { mockDeep } from 'vitest-mock-extended';

import { WiseTrigger } from '../WiseTrigger.node';

describe('WiseTrigger', () => {
	const webhookUrl = 'https://n8n.example.com/webhook/wise';
	let context: ReturnType<typeof mockDeep<IHookFunctions>>;
	let webhookData: IDataObject;

	beforeEach(() => {
		context = mockDeep<IHookFunctions>();
		webhookData = { webhookId: 'a1b2c3d4-0000-4000-8000-000000000001' };
		context.getCredentials.mockResolvedValue({ apiToken: 'token', environment: 'live' });
		context.getWorkflowStaticData.mockReturnValue(webhookData);
		context.getNodeWebhookUrl.mockReturnValue(webhookUrl);
		context.getNodeParameter.mockImplementation((name: string) =>
			name === 'profileId' ? 1001 : 'tranferStateChange',
		);
		context.helpers.httpRequest.mockResolvedValue({ statusCode: 200, body: [] });
	});

	const requestedUrl = () => String(context.helpers.httpRequest.mock.calls[0][0].url);

	it('should request the subscriptions of the profile in checkExists', async () => {
		await new WiseTrigger().webhookMethods.default.checkExists.call(context);

		expect(requestedUrl()).toBe('https://api.wise.com/v3/profiles/1001/subscriptions');
	});

	it('should post to the subscriptions of the profile in create', async () => {
		context.helpers.httpRequest.mockResolvedValue({ statusCode: 200, body: { id: 'new-id' } });

		await new WiseTrigger().webhookMethods.default.create.call(context);

		expect(requestedUrl()).toBe('https://api.wise.com/v3/profiles/1001/subscriptions');
	});

	it('should delete the subscription of the profile in delete', async () => {
		const result = await new WiseTrigger().webhookMethods.default.delete.call(context);

		expect(result).toBe(true);
		expect(requestedUrl()).toBe(
			'https://api.wise.com/v3/profiles/1001/subscriptions/a1b2c3d4-0000-4000-8000-000000000001',
		);
	});

	it('should load v2 profiles with id suffixes and sort deactivated ones last', async () => {
		const loadContext = mockDeep<ILoadOptionsFunctions>();
		loadContext.getCredentials.mockResolvedValue({ apiToken: 'token', environment: 'live' });
		loadContext.helpers.httpRequest.mockResolvedValue({
			statusCode: 200,
			body: [
				{ id: 10, type: 'PERSONAL', fullName: 'Jane Doe' },
				{ id: 20, type: 'BUSINESS', fullName: 'Closed Co', currentState: 'DEACTIVATED' },
				{ id: 30, type: 'BUSINESS', businessName: 'Active Co', currentState: 'VISIBLE' },
			],
		});

		const options = await new WiseTrigger().methods.loadOptions.getProfiles.call(loadContext);

		expect(String(loadContext.helpers.httpRequest.mock.calls[0][0].url)).toBe(
			'https://api.wise.com/v2/profiles',
		);
		expect(options).toEqual([
			{ name: 'Personal - Jane Doe (10)', value: 10 },
			{ name: 'Business - Active Co (30)', value: 30 },
			{ name: 'Business - Closed Co (20) [Deactivated]', value: 20 },
		]);
	});
});
