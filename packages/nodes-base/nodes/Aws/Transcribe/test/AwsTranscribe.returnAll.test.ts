import type { IExecuteFunctions } from 'n8n-workflow';
import { mockDeep } from 'vitest-mock-extended';

import { AwsTranscribe } from '../AwsTranscribe.node';

describe('AwsTranscribe: transcriptionJob getAll', () => {
	it('returns the jobs from every page', async () => {
		const context = mockDeep<IExecuteFunctions>();
		context.getInputData.mockReturnValue([{ json: {} }]);
		context.getCredentials.mockResolvedValue({
			region: 'us-east-1',
			accessKeyId: 'key',
			secretAccessKey: 'secret',
		});
		const parameters: Record<string, unknown> = {
			resource: 'transcriptionJob',
			operation: 'getAll',
			returnAll: true,
			filters: { status: 'COMPLETED' },
		};
		context.getNodeParameter.mockImplementation((name: string) => parameters[name] as never);
		context.helpers.returnJsonArray.mockImplementation((data) =>
			[data].flat().map((json) => ({ json })),
		);
		context.helpers.request
			.mockResolvedValueOnce(
				JSON.stringify({
					TranscriptionJobSummaries: [{ TranscriptionJobName: 'one' }],
					NextToken: 'page-2',
				}),
			)
			.mockResolvedValueOnce(
				JSON.stringify({ TranscriptionJobSummaries: [{ TranscriptionJobName: 'two' }] }),
			);

		const [items] = await new AwsTranscribe().execute.call(context);

		expect(items.map((item) => item.json.TranscriptionJobName)).toEqual(['one', 'two']);
		const bodies = context.helpers.request.mock.calls.map((call) =>
			JSON.parse((call[0] as { body: string }).body),
		);
		expect(bodies).toEqual([
			{ Status: 'COMPLETED', MaxResults: 100 },
			{ Status: 'COMPLETED', MaxResults: 100, NextToken: 'page-2' },
		]);
	});
});
