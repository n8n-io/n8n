import { mock, mockDeep } from 'vitest-mock-extended';
import type { IExecuteFunctions, INode, INodeTypeBaseDescription } from 'n8n-workflow';
import { requestPath } from 'n8n-workflow';

import { getId, splunkApiRequest, toUnixEpoch } from '../../v1/GenericFunctions';
import { SplunkV1 } from '../../v1/SplunkV1.node';

describe('Splunk v1 splunkApiRequest', () => {
	it('should encode a path value that contains a slash', async () => {
		const context = mockDeep<IExecuteFunctions>();
		context.getCredentials.mockResolvedValue({
			baseUrl: 'https://splunk.example.com:8089',
			allowUnauthorizedCerts: false,
		});
		context.helpers.requestWithAuthentication.mockResolvedValue('<response/>');

		const userId = 'nathan/admin';
		await splunkApiRequest.call(
			context,
			'GET',
			requestPath`/services/authentication/users/${userId}`,
		);

		expect(String(context.helpers.requestWithAuthentication.mock.calls[0][1].uri)).toBe(
			'https://splunk.example.com:8089/services/authentication/users/nathan%2Fadmin',
		);
	});
});

describe('Splunk v1 getId', () => {
	it.each([
		['https://splunk.example.com:8089/services/authentication/users/nathan', 'nathan'],
		['Errors%20in%20the%20last%20hour', 'Errors in the last hour'],
		['Disk above 90%', 'Disk above 90%'],
	])('should return the id for %s', (value, expected) => {
		const context = mockDeep<IExecuteFunctions>();
		context.getNodeParameter.mockReturnValue(value);

		expect(getId.call(context, 0, 'userId', '/services/authentication/users/')).toBe(expected);
	});
});

describe('Splunk v1, toUnixEpoch', () => {
	test('converts an absolute timestamp', () => {
		expect(toUnixEpoch('2020-01-01T00:00:00.000Z')).toBe(1577836800);
	});

	test('still reads a four-digit number as a year', () => {
		expect(toUnixEpoch('2024')).toBe(1704067200);
	});

	test.each(['-15m', '-1d@d', 'now', '0', '1', '-1', '1577836800'])(
		'passes %s through for Splunk to read',
		(timestamp) => {
			expect(toUnixEpoch(timestamp)).toBe(timestamp);
		},
	);
});

describe('Splunk v1 searchJob:create', () => {
	function setupContext(additionalFields: Record<string, unknown> = { exec_mode: 'oneshot' }) {
		const context = mockDeep<IExecuteFunctions>();
		context.getNode.mockReturnValue(mock<INode>());
		context.getInputData.mockReturnValue([{ json: {} }]);
		context.getCredentials.mockResolvedValue({
			baseUrl: 'https://splunk.example.com:8089',
			allowUnauthorizedCerts: false,
		});
		context.getNodeParameter.calledWith('resource', 0).mockReturnValue('searchJob');
		context.getNodeParameter.calledWith('operation', 0).mockReturnValue('create');
		context.getNodeParameter
			.calledWith('search', 0)
			.mockReturnValue('search index=_internal | head 3');
		context.getNodeParameter.calledWith('additionalFields', 0).mockReturnValue(additionalFields);
		return context;
	}

	test.each([
		[
			'multi-field result',
			'<results preview="0"><result offset="0"><field k="host"><value><text>web-01</text></value></field><field k="count"><value><text>3</text></value></field></result></results>',
			[{ json: { host: 'web-01', count: '3' }, pairedItem: { item: 0 } }],
		],
		[
			'single-field result',
			'<results preview="0"><result offset="0"><field k="count"><value><text>42</text></value></field></result></results>',
			[{ json: { count: '42' }, pairedItem: { item: 0 } }],
		],
		[
			'fieldless result',
			'<results preview="0"><result offset="0"/></results>',
			[{ json: {}, pairedItem: { item: 0 } }],
		],
		['empty results', '<results preview="0"/>', []],
	])(
		'formats inline oneshot %s with count=0 and without a follow-up GET',
		async (_label, xml, expected) => {
			const context = setupContext();
			context.helpers.requestWithAuthentication.mockResolvedValue(xml);
			const node = new SplunkV1(mock<INodeTypeBaseDescription>());

			await expect(node.execute.call(context)).resolves.toEqual([expected]);
			expect(context.helpers.requestWithAuthentication).toHaveBeenCalledTimes(1);
			expect(context.helpers.requestWithAuthentication.mock.calls[0][1]).toMatchObject({
				method: 'POST',
				form: {
					search: 'search index=_internal | head 3',
					exec_mode: 'oneshot',
					count: 0,
				},
			});
		},
	);

	test('fetches created search job by sid when exec_mode is not oneshot', async () => {
		const context = setupContext({ exec_mode: 'normal' });
		context.helpers.requestWithAuthentication
			.mockResolvedValueOnce('<response><sid>12345</sid></response>')
			.mockResolvedValueOnce(
				'<entry><title>Job</title><id>https://splunk.example.com:8089/services/search/jobs/12345</id><content type="text/xml"><s:dict><s:key name="dispatchState">DONE</s:key><s:key name="owner">admin</s:key></s:dict></content></entry>',
			);
		const node = new SplunkV1(mock<INodeTypeBaseDescription>());

		await expect(node.execute.call(context)).resolves.toEqual([
			[
				{
					json: {
						title: 'Job',
						id: '12345',
						entryUrl: 'https://splunk.example.com:8089/services/search/jobs/12345',
						dispatchState: 'DONE',
						owner: 'admin',
					},
					pairedItem: { item: 0 },
				},
			],
		]);
		expect(context.helpers.requestWithAuthentication).toHaveBeenCalledTimes(2);
		const postOptions = context.helpers.requestWithAuthentication.mock.calls[0][1];
		expect(postOptions).toMatchObject({
			method: 'POST',
			form: {
				search: 'search index=_internal | head 3',
				exec_mode: 'normal',
			},
		});
		expect(postOptions.form).not.toHaveProperty('count');
		expect(context.helpers.requestWithAuthentication.mock.calls[1][1]).toMatchObject({
			method: 'GET',
		});
		expect(String(context.helpers.requestWithAuthentication.mock.calls[1][1].uri)).toBe(
			'https://splunk.example.com:8089/services/search/jobs/12345',
		);
	});
});
