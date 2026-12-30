import { INSTANCE_AI_EVAL_SEED_KNOWLEDGE_FILE_MAX_BYTES } from '../instance-ai.schema';
import { findSeedKnowledgeCollectionIssues } from '../instance-ai-eval-seed-knowledge-collection-issues';

describe('findSeedKnowledgeCollectionIssues', () => {
	const rooms = {
		name: 'Rooms',
		description: 'Room types and prices',
		files: [{ name: 'rooms.md', content: 'Double room: 120 EUR.' }],
		agentIds: ['agentOne0001'],
	};
	const agents = [{ id: 'agentOne0001' }];

	it('accepts collections with unique names linked to seed agents', () => {
		expect(
			findSeedKnowledgeCollectionIssues({
				agents,
				knowledgeCollections: [rooms, { ...rooms, name: 'Restaurant', agentIds: [] }],
			}),
		).toEqual([]);
	});

	it('flags a duplicate name, an unknown agent and an agent linked twice', () => {
		const issues = findSeedKnowledgeCollectionIssues({
			agents,
			knowledgeCollections: [
				rooms,
				{ ...rooms, agentIds: ['agentOne0001', 'agentOne0001', 'missingAgent'] },
			],
		});

		expect(issues).toEqual([
			expect.stringContaining('Duplicate seed knowledge collection name "Rooms"'),
			expect.stringContaining('names agent "agentOne0001" more than once'),
			expect.stringContaining('names agent "missingAgent", which is not included'),
		]);
	});

	it('counts agent files and collection files in the total size', () => {
		const fullFile = (name: string) => ({
			name,
			content: 'x'.repeat(INSTANCE_AI_EVAL_SEED_KNOWLEDGE_FILE_MAX_BYTES),
		});
		// The agent files fit alone. The collection file takes the total above the limit.
		const issues = findSeedKnowledgeCollectionIssues({
			agents: [{ id: 'agentOne0001', knowledgeFiles: [fullFile('a.md'), fullFile('b.md')] }],
			knowledgeCollections: [{ ...rooms, files: [fullFile('c.md')] }],
		});

		expect(issues).toEqual([expect.stringContaining('across agents and collections')]);
	});
});
