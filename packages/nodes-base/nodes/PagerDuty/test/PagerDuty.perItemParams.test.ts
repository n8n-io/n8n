import { constructExecutionMetaData, returnJsonArray } from 'n8n-core';
import type { IDataObject, IExecuteFunctions, INode } from 'n8n-workflow';
import { mock, mockDeep } from 'vitest-mock-extended';

import { PagerDuty } from '../PagerDuty.node';

const queries: IDataObject[] = [];

const run = async (resource: string, perItem: Array<Record<string, unknown>>) => {
	const ctx = mockDeep<IExecuteFunctions>();
	ctx.getInputData.mockReturnValue(perItem.map(() => ({ json: {} })));
	ctx.getNode.mockReturnValue(mock<INode>({ typeVersion: 1 }));
	ctx.getCredentials.mockResolvedValue({ apiToken: 'fake-token' });
	ctx.continueOnFail.mockReturnValue(false);
	ctx.helpers.returnJsonArray.mockImplementation(returnJsonArray);
	ctx.helpers.constructExecutionMetaData.mockImplementation(constructExecutionMetaData);
	// Copy the query when the request is made: the node builds it by mutation.
	ctx.helpers.request.mockImplementation(async (options) => {
		queries.push({ ...(options as { qs?: IDataObject }).qs });
		return { incidents: [], notes: [], log_entries: [], more: false };
	});
	ctx.getNodeParameter.mockImplementation(((name: string, i: number, fallback?: unknown) => {
		if (name === 'resource') return resource;
		if (name === 'operation') return 'getAll';
		if (name === 'authentication') return 'apiToken';
		return name in perItem[i] ? perItem[i][name] : fallback;
	}) as IExecuteFunctions['getNodeParameter']);

	return await new PagerDuty().execute.call(ctx);
};

describe('PagerDuty Node: getAll parameters per item', () => {
	beforeEach(() => {
		queries.length = 0;
	});

	it('incident getAll uses the filters and limit of each item', async () => {
		await run('incident', [
			{ returnAll: false, limit: 5, options: { teamIds: 'PTEAM1', urgencies: ['high'] } },
			{ returnAll: false, limit: 10, options: { teamIds: 'PTEAM2' } },
		]);

		expect(queries).toEqual([
			{ limit: 5, team_ids: ['PTEAM1'], urgencies: ['high'] },
			{ limit: 10, team_ids: ['PTEAM2'] },
		]);
	});

	it('incidentNote getAll does not carry the offset of one item over to the next', async () => {
		await run('incidentNote', [
			{ incidentId: 'P1', returnAll: true },
			{ incidentId: 'P2', returnAll: false, limit: 10 },
		]);

		expect(queries).toEqual([{ limit: 100, offset: 0 }, { limit: 10 }]);
	});

	it('logEntry getAll uses only the options of its own item', async () => {
		await run('logEntry', [
			{ returnAll: false, limit: 5, options: { isOverview: true } },
			{ returnAll: false, limit: 10, options: {} },
		]);

		expect(queries).toEqual([{ limit: 5, is_overview: true }, { limit: 10 }]);
	});
});
