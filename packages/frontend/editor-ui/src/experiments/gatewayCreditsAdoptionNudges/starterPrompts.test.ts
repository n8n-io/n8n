import { getPreviewWorkflow } from '@/experiments/instanceAiWorkflowPreviewSuggestions/workflows';
import { GATEWAY_CREDITS_STARTER_PROMPTS } from './starterPrompts';

describe('Gateway credits starter prompts', () => {
	it('returns no preview for an unknown prompt', () => {
		expect(getPreviewWorkflow('unknown-prompt')).toBeUndefined();
	});

	it.each(GATEWAY_CREDITS_STARTER_PROMPTS)(
		'connects each step of $id in order',
		({ workflowFile }) => {
			const preview = getPreviewWorkflow(workflowFile);
			assert.isDefined(preview);
			const { nodes, connections } = preview;
			expect(nodes.length).toBeGreaterThan(1);
			expect(connections).toHaveLength(nodes.length - 1);
			for (const [index, connection] of connections.entries()) {
				expect(connection).toEqual({ source: nodes[index].id, target: nodes[index + 1].id });
			}
		},
	);
});
