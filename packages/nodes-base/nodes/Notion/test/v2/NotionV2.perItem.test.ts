import { constructExecutionMetaData, returnJsonArray } from 'n8n-core';
import type { IExecuteFunctions, INode, INodeExecutionData } from 'n8n-workflow';
import { mock, mockDeep } from 'vitest-mock-extended';

import { downloadFiles, notionApiRequestAllItems } from '../../shared/GenericFunctions';
import { NotionV2 } from '../../v2/NotionV2.node';

vi.mock('../../shared/GenericFunctions', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../shared/GenericFunctions')>();
	return { ...actual, downloadFiles: vi.fn(), notionApiRequestAllItems: vi.fn() };
});

type Params = Record<string, unknown>;

const node = new NotionV2({
	name: 'notion',
	displayName: 'Notion',
	icon: 'file:notion.svg',
	group: ['output'],
	defaultVersion: 2.2,
	description: 'Consume Notion API',
});

// Mock IExecuteFunctions directly so each input item resolves its own
// parameter values, the way per-item expressions do at runtime.
const getAllPages = async (perItem: Params[]) => {
	const items: INodeExecutionData[] = perItem.map(() => ({ json: {} }));
	const ctx = mockDeep<IExecuteFunctions>();
	ctx.getInputData.mockReturnValue(items);
	ctx.getNode.mockReturnValue(mock<INode>({ typeVersion: 2.2 }));
	ctx.getTimezone.mockReturnValue('UTC');
	ctx.continueOnFail.mockReturnValue(false);
	ctx.helpers.returnJsonArray.mockImplementation(returnJsonArray);
	ctx.helpers.constructExecutionMetaData.mockImplementation(constructExecutionMetaData);
	ctx.getNodeParameter.mockImplementation(((name: string, i: number, fallback?: unknown) => {
		if (name === 'resource') return 'databasePage';
		if (name === 'operation') return 'getAll';
		if (name === 'databaseId') return 'db-1';
		const params = { returnAll: true, simple: false, filterType: 'none', ...perItem[i] };
		return name in params ? params[name as keyof typeof params] : fallback;
	}) as IExecuteFunctions['getNodeParameter']);

	return await node.execute.call(ctx);
};

const requestBodies = () => vi.mocked(notionApiRequestAllItems).mock.calls.map((call) => call[3]);

describe('NotionV2 database page getAll: per-item parameters', () => {
	beforeEach(() => {
		vi.mocked(notionApiRequestAllItems).mockReset().mockResolvedValue([]);
		vi.mocked(downloadFiles).mockReset().mockResolvedValue([]);
	});

	it('uses each item’s filter type', async () => {
		await getAllPages([
			{ filterType: 'json', filterJson: '{"property":"Done","checkbox":{"equals":true}}' },
			{ filterType: 'none' },
		]);

		expect(requestBodies()).toEqual([
			{ filter: { property: 'Done', checkbox: { equals: true } }, sorts: [] },
			{ sorts: [] },
		]);
	});

	it('uses each item’s match type', async () => {
		await getAllPages([
			{ filterType: 'manual', matchType: 'anyFilter', 'filters.conditions': [] },
			{ filterType: 'manual', matchType: 'allFilters', 'filters.conditions': [] },
		]);

		expect(requestBodies()).toEqual([
			{ filter: { or: [] }, sorts: [] },
			{ filter: { and: [] }, sorts: [] },
		]);
	});

	it('uses each item’s simplify setting', async () => {
		const page = {
			object: 'page',
			id: 'p1',
			url: 'https://notion.so/p1',
			parent: { type: 'database_id' },
			properties: { Name: { type: 'title', title: [{ plain_text: 'Page' }] } },
		};
		vi.mocked(notionApiRequestAllItems).mockResolvedValue([page]);

		const result = await getAllPages([{ simple: true }, { simple: false }]);

		expect(result[0][0].json).toMatchObject({ id: 'p1', name: 'Page' });
		expect(result[0][0].json).not.toHaveProperty('properties');
		expect(result[0][1].json).toEqual(page);
	});

	it('uses each item’s download files setting', async () => {
		await getAllPages([{ 'options.downloadFiles': true }, { 'options.downloadFiles': false }]);

		expect(downloadFiles).toHaveBeenCalledTimes(1);
		expect(vi.mocked(downloadFiles).mock.calls[0][1]).toEqual([{ item: 0 }]);
	});
});
