import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { mockDeep } from 'vitest-mock-extended';

import { Mailchimp } from '../Mailchimp.node';

describe('Mailchimp campaign getAll', () => {
	const getQuery = async (options: IDataObject) => {
		const context = mockDeep<IExecuteFunctions>();
		context.getInputData.mockReturnValue([{ json: {} }]);
		context.getNode.mockReturnValue({ typeVersion: 1.1 } as ReturnType<
			IExecuteFunctions['getNode']
		>);
		context.continueOnFail.mockReturnValue(false);
		context.getNodeParameter.mockImplementation((name: string) => {
			const values: IDataObject = {
				authentication: 'apiKey',
				resource: 'campaign',
				operation: 'getAll',
				returnAll: false,
				limit: 10,
				options,
			};
			return values[name];
		});
		context.getCredentials.mockResolvedValue({ apiKey: 'test0123456789abcdef-us19' });
		context.helpers.requestWithAuthentication.mockResolvedValue({ campaigns: [] });
		context.helpers.returnJsonArray.mockReturnValue([]);
		context.helpers.constructExecutionMetaData.mockReturnValue([]);

		await new Mailchimp().execute.call(context);

		const [, requestOptions] = context.helpers.requestWithAuthentication.mock.calls[0];
		return requestOptions.qs as IDataObject;
	};

	it('should send the excluded fields as a comma-separated list', async () => {
		const qs = await getQuery({
			excludeFields: ['campaigns.settings.title', 'campaigns.tracking'],
		});

		expect(qs.exclude_fields).toBe('campaigns.settings.title,campaigns.tracking');
	});

	it('should not send exclude_fields when no field is excluded', async () => {
		const qs = await getQuery({ excludeFields: [] });

		expect(qs).not.toHaveProperty('exclude_fields');
	});
});
