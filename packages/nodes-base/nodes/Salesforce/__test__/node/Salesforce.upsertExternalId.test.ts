import { constructExecutionMetaData, returnJsonArray } from 'n8n-core';
import type { IExecuteFunctions, INode, INodeExecutionData } from 'n8n-workflow';
import { mock, mockDeep } from 'vitest-mock-extended';

import { salesforceApiRequest } from '../../GenericFunctions';
import { Salesforce } from '../../Salesforce.node';

vi.mock('../../GenericFunctions', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../GenericFunctions')>();
	return { ...actual, salesforceApiRequest: vi.fn() };
});

type Params = Record<string, unknown>;

// Mock IExecuteFunctions directly so each input item resolves its own
// parameter values, the way per-item expressions do at runtime.
const runUpsert = async (resource: string, perItem: Params[]) => {
	const items: INodeExecutionData[] = perItem.map(() => ({ json: {} }));
	const ctx = mockDeep<IExecuteFunctions>();
	ctx.getInputData.mockReturnValue(items);
	ctx.getNode.mockReturnValue(mock<INode>({ typeVersion: 1 }));
	ctx.continueOnFail.mockReturnValue(false);
	ctx.helpers.returnJsonArray.mockImplementation(returnJsonArray);
	ctx.helpers.constructExecutionMetaData.mockImplementation(constructExecutionMetaData);
	ctx.getNodeParameter.mockImplementation(((name: string, i: number, fallback?: unknown) => {
		if (name === 'resource') return resource;
		if (name === 'operation') return 'upsert';
		return name in perItem[i] ? perItem[i][name] : fallback;
	}) as IExecuteFunctions['getNodeParameter']);

	return await new Salesforce().execute.call(ctx);
};

const endpoints = () =>
	vi.mocked(salesforceApiRequest).mock.calls.map((call) => (call[1] as { value: string }).value);

describe('Salesforce Node: upsert external ID per item', () => {
	beforeEach(() => {
		vi.mocked(salesforceApiRequest).mockReset().mockResolvedValue({ id: '1', success: true });
	});

	it('lead upsert uses each item’s external ID field', async () => {
		await runUpsert('lead', [
			{
				company: 'Acme',
				lastname: 'One',
				additionalFields: {},
				externalId: 'Email__c',
				externalIdValue: 'a@example.com',
			},
			{
				company: 'Acme',
				lastname: 'Two',
				additionalFields: {},
				externalId: 'Legacy_Id__c',
				externalIdValue: '42',
			},
		]);

		expect(endpoints()).toEqual([
			'/sobjects/lead/Email__c/a@example.com',
			'/sobjects/lead/Legacy_Id__c/42',
		]);
	});

	it('account upsert uses each item’s external ID field', async () => {
		await runUpsert('account', [
			{ name: 'One', additionalFields: {}, externalId: 'Ext_A__c', externalIdValue: '1' },
			{ name: 'Two', additionalFields: {}, externalId: 'Ext_B__c', externalIdValue: '2' },
		]);

		expect(endpoints()).toEqual(['/sobjects/account/Ext_A__c/1', '/sobjects/account/Ext_B__c/2']);
	});
});
