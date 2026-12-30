import { getMcpClientBrand, getMcpClientType } from '../mcp.schema';

describe('getMcpClientBrand and getMcpClientType', () => {
	it.each(['n8n Werk', 'n8n-werk', 'n8nwerk', 'N8N WERK'])(
		'classifies %s as brand werk and type assistant',
		(clientName) => {
			expect(getMcpClientBrand(clientName)).toBe('werk');
			expect(getMcpClientType(clientName)).toBe('assistant');
		},
	);

	it.each(['Werk', 'n8n_werk', 'Node.js MCP client', ''])(
		'returns null for unmatched client name %s',
		(clientName) => {
			expect(getMcpClientBrand(clientName)).toBeNull();
			expect(getMcpClientType(clientName)).toBeNull();
		},
	);
});
