import { EMBEDDING_NODES_GUIDE } from './embedding-nodes';

describe('EMBEDDING_NODES_GUIDE', () => {
	it('recommends active OpenAI embedding models and excludes retired chat model IDs', () => {
		expect(EMBEDDING_NODES_GUIDE.content).toContain('text-embedding-3-small');
		expect(EMBEDDING_NODES_GUIDE.content).toContain('gpt-6.1-terra');
		expect(EMBEDDING_NODES_GUIDE.content).not.toMatch(/\bgpt-3\.5-turbo\b/);
		expect(EMBEDDING_NODES_GUIDE.content).not.toMatch(/\bgpt-4(?!\.\d|-o|-mini)\b/);
		expect(EMBEDDING_NODES_GUIDE.content).not.toMatch(/\bgpt-4o-mini\b/);
		expect(EMBEDDING_NODES_GUIDE.content).not.toMatch(/\bgpt-4\.1-mini\b/);
	});
});
