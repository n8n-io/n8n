import type { IDataObject, IHookFunctions, ILoadOptionsFunctions } from 'n8n-workflow';

import { LinearTrigger } from '../LinearTrigger.node';

const WEBHOOK_URL = 'https://n8n.example.com/webhook/abc';

function page(property: string, nodes: IDataObject[], hasNextPage: boolean, endCursor: string) {
	return { data: { [property]: { nodes, pageInfo: { hasNextPage, endCursor } } } };
}

function teams(from: number, count: number) {
	return Array.from({ length: count }, (_, i) => ({
		id: `team-${from + i}`,
		name: `Team ${from + i}`,
	}));
}

describe('LinearTrigger', () => {
	const node = new LinearTrigger();
	const httpRequestWithAuthentication = vi.fn();

	beforeEach(() => {
		httpRequestWithAuthentication.mockReset();
	});

	describe('getTeams', () => {
		it('should return teams from every page', async () => {
			// The pagination helper reuses one body object, so copy the variables of each request
			const requestVariables: IDataObject[] = [];
			const pages = [
				page('teams', teams(1, 50), true, 'cursor-1'),
				page('teams', teams(51, 5), false, 'cursor-2'),
			];
			httpRequestWithAuthentication.mockImplementation(
				async (_credential: string, options: { body: { variables: IDataObject } }) => {
					requestVariables.push({ ...options.body.variables });
					return pages.shift();
				},
			);

			const context = {
				getNodeParameter: vi.fn().mockReturnValue('apiToken'),
				getNode: vi.fn().mockReturnValue({}),
				helpers: { httpRequestWithAuthentication },
			} as unknown as ILoadOptionsFunctions;

			const result = await node.methods.loadOptions.getTeams.call(context);

			expect(result).toHaveLength(55);
			expect(result[54]).toEqual({ name: 'Team 55', value: 'team-55' });
			expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(2);
			expect(requestVariables).toEqual([
				{ first: 50, after: null },
				{ first: 50, after: 'cursor-1' },
			]);
		});
	});

	describe('checkExists', () => {
		const staticData: IDataObject = {};
		const context = {
			getNodeWebhookUrl: vi.fn().mockReturnValue(WEBHOOK_URL),
			getWorkflowStaticData: vi.fn().mockReturnValue(staticData),
			getNodeParameter: vi.fn((name: string) => (name === 'teamId' ? 'team-60' : 'apiToken')),
			getNode: vi.fn().mockReturnValue({}),
			helpers: { httpRequestWithAuthentication },
		} as unknown as IHookFunctions;

		beforeEach(() => {
			delete staticData.webhookId;
		});

		function teamWebhooksPage(nodes: IDataObject[], hasNextPage: boolean, endCursor: string) {
			return { data: { team: { webhooks: { nodes, pageInfo: { hasNextPage, endCursor } } } } };
		}

		it('should query only the webhooks of the selected team', async () => {
			httpRequestWithAuthentication.mockResolvedValueOnce(teamWebhooksPage([], false, ''));

			await node.webhookMethods.default.checkExists.call(context);

			const { body } = httpRequestWithAuthentication.mock.calls[0][1];
			expect(body.query).toContain('team (id: $teamId)');
			expect(body.variables.teamId).toBe('team-60');
		});

		it('should find a matching webhook after the first page', async () => {
			const firstPage = Array.from({ length: 50 }, (_, i) => ({
				id: `webhook-${i}`,
				url: 'https://other.example.com',
				enabled: true,
			}));
			httpRequestWithAuthentication
				.mockResolvedValueOnce(teamWebhooksPage(firstPage, true, 'cursor-1'))
				.mockResolvedValueOnce(
					teamWebhooksPage(
						[{ id: 'webhook-match', url: WEBHOOK_URL, enabled: true }],
						false,
						'cursor-2',
					),
				);

			const exists = await node.webhookMethods.default.checkExists.call(context);

			expect(exists).toBe(true);
			expect(staticData.webhookId).toBe('webhook-match');
		});

		it('should skip disabled webhooks', async () => {
			httpRequestWithAuthentication.mockResolvedValueOnce(
				teamWebhooksPage([{ id: 'webhook-disabled', url: WEBHOOK_URL, enabled: false }], false, ''),
			);

			const exists = await node.webhookMethods.default.checkExists.call(context);

			expect(exists).toBe(false);
			expect(staticData.webhookId).toBeUndefined();
		});
	});
});
