import { toMcpRegistryServerResponse } from '../mcp-registry-response';
import {
	braveSearchAiGatewayMockServer,
	readWebPageAiGatewayActionMockServer,
} from '../registry/mock-servers';

describe('toMcpRegistryServerResponse', () => {
	it('marks an AI Gateway action, so the editor can show it apart from other servers', () => {
		expect(toMcpRegistryServerResponse(readWebPageAiGatewayActionMockServer)).toMatchObject({
			slug: 'n8n-connect-read-web-page',
			aiGatewayKind: 'action',
		});
	});

	it('names the service that serves an AI Gateway action', () => {
		expect(toMcpRegistryServerResponse(readWebPageAiGatewayActionMockServer)).toMatchObject({
			provider: { name: 'Firecrawl', websiteUrl: 'https://firecrawl.dev' },
		});
	});

	it('does not mark a vendor AI Gateway server', () => {
		const response = toMcpRegistryServerResponse(braveSearchAiGatewayMockServer);

		expect(response).not.toBeNull();
		expect(response).not.toHaveProperty('aiGatewayKind');
		expect(response).not.toHaveProperty('provider');
	});
});
