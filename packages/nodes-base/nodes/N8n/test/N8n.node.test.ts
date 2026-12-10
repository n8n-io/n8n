import { N8n } from '../N8n.node';

describe('n8n versioned node', () => {
	const node = new N8n();

	it('has versions 1 and 2, with version 2 as the default', () => {
		expect(Object.keys(node.nodeVersions)).toEqual(['1', '2']);
		expect(node.description.defaultVersion).toBe(2);
		expect(node.getNodeType().description.version).toBe(2);
		expect(node.getNodeType(1).description.version).toBe(1);
	});

	it.each([1, 2])('keeps the name, icon and credential in version %i', (version) => {
		const { description } = node.getNodeType(version);

		expect(description).toMatchObject({
			displayName: 'n8n',
			name: 'n8n',
			icon: 'node:n8n',
			group: ['transform'],
			defaults: { name: 'n8n' },
			credentials: [{ name: 'n8nApi', required: true }],
		});
	});
});
