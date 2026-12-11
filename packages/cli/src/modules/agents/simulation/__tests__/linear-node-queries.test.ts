import { LINEAR_NODE_QUERIES } from '@n8n/ai-gym-ts/dist/providers/linear/node-queries';
import { query } from 'n8n-nodes-base/nodes/Linear/Queries';

const words = (document: string) => document.replace(/\s+/g, ' ').trim();

describe('the GraphQL documents of the Linear conformance cases', () => {
	it('are the documents of the n8n Linear node', () => {
		const node = Object.fromEntries(
			Object.entries(query).map(([name, document]) => [name, words(document())]),
		);
		const copy = Object.fromEntries(
			Object.entries(LINEAR_NODE_QUERIES).map(([name, document]) => [name, words(document)]),
		);
		expect(copy).toEqual(node);
	});
});
