import type { IRestApiContext } from '@n8n/rest-api-client';

import { checkMcpServerSlug, getMcpServerPublicShare, getMcpServerShare } from '../mcp-servers.api';

const makeRestApiRequest = vi.hoisted(() => vi.fn());
vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal()),
	makeRestApiRequest,
}));

const context: IRestApiContext = { baseUrl: '/rest', pushRef: '' };

describe('share page requests', () => {
	it.each([
		[getMcpServerShare, '/mcp-servers/share/..%2F..%2Fsome-route'],
		[getMcpServerPublicShare, '/mcp-servers/share/..%2F..%2Fsome-route/public'],
	])('keeps the slug in one path segment', async (request, path) => {
		await request(context, '../../some-route');

		expect(makeRestApiRequest).toHaveBeenCalledWith(context, 'GET', path);
	});
});

describe('checkMcpServerSlug', () => {
	it('uses the create-scoped endpoint without a server ID and the update-scoped endpoint with one', async () => {
		await checkMcpServerSlug(context, 'project-1', 'sales-tools');
		expect(makeRestApiRequest).toHaveBeenLastCalledWith(
			context,
			'GET',
			'/projects/project-1/mcp-servers/slug-available',
			{ slug: 'sales-tools' },
		);

		await checkMcpServerSlug(context, 'project-1', 'sales-tools', 'server-1');
		expect(makeRestApiRequest).toHaveBeenLastCalledWith(
			context,
			'GET',
			'/projects/project-1/mcp-servers/server-1/slug-available',
			{ slug: 'sales-tools' },
		);
	});
});
