import * as utils from '../../utils';
import { getWorkflows } from '../templates';

vi.mock('../../utils', () => ({
	get: vi.fn(),
}));

describe('templates API', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('getWorkflows', () => {
		it('maps limit to rows and forwards query parameters to /templates/search', async () => {
			vi.mocked(utils.get).mockResolvedValueOnce({
				totalWorkflows: 0,
				workflows: [],
				filters: [],
			});

			await getWorkflows(
				'https://api.n8n.io/api',
				{
					page: 1,
					limit: 20,
					categories: ['AI', 'Sales'],
					search: 'slack',
				},
				{ 'n8n-version': '1.0.0' },
			);

			expect(utils.get).toHaveBeenCalledTimes(1);
			expect(utils.get).toHaveBeenCalledWith(
				'https://api.n8n.io/api',
				'/templates/search',
				{
					page: 1,
					rows: 20,
					category: 'AI,Sales',
					search: 'slack',
				},
				{ 'n8n-version': '1.0.0' },
			);
		});

		it('includes optional apps, nodes, sort, and combineWith parameters when provided', async () => {
			vi.mocked(utils.get).mockResolvedValueOnce({
				totalWorkflows: 0,
				workflows: [],
				filters: [],
			});

			await getWorkflows('https://api.n8n.io/api', {
				page: 2,
				limit: 10,
				categories: ['AI'],
				search: '',
				apps: ['n8n-nodes-base.slack', 'n8n-nodes-base.gmail'],
				nodes: ['n8n-nodes-base.webhook'],
				sort: 'views:desc',
				combineWith: 'or',
			});

			expect(utils.get).toHaveBeenCalledTimes(1);
			expect(utils.get).toHaveBeenCalledWith(
				'https://api.n8n.io/api',
				'/templates/search',
				{
					page: 2,
					rows: 10,
					category: 'AI',
					search: '',
					apps: 'n8n-nodes-base.slack,n8n-nodes-base.gmail',
					nodes: 'n8n-nodes-base.webhook',
					sort: 'views:desc',
					combineWith: 'or',
				},
				undefined,
			);
		});
	});
});
