import type { IRestApiContext } from '@n8n/rest-api-client';
import { makeRestApiRequest } from '@n8n/rest-api-client';

import { rotateApiKey, updateMcpSettings } from './mcp.api';

it('sends an explicit key preset for rotation', async () => {
	const context = {} as IRestApiContext;
	await rotateApiKey(context, 'build');
	expect(makeRestApiRequest).toHaveBeenCalledWith(context, 'POST', '/mcp/api-key/rotate', {
		preset: 'build',
	});
});

vi.mock('@n8n/rest-api-client', () => ({
	makeRestApiRequest: vi.fn(),
}));

describe('updateMcpSettings', () => {
	const context = {} as IRestApiContext;

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('sends the given settings as the PATCH body', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValue({ mcpAccessEnabled: true });

		await updateMcpSettings(context, { mcpAccessEnabled: true });

		expect(makeRestApiRequest).toHaveBeenCalledWith(context, 'PATCH', '/mcp/settings', {
			mcpAccessEnabled: true,
		});
	});
});
