// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { buildUnpublishedWorkflowsReminderContextBlock } from '../unpublished-workflows-reminder-handoff';

describe('buildUnpublishedWorkflowsReminderContextBlock', () => {
	it('names the workflow, its status and carries the publish-helper instructions', () => {
		const block = buildUnpublishedWorkflowsReminderContextBlock({
			source: 'unpublished-workflows-reminder',
			workflowId: 'wf-1',
			status: 'manualOnly',
		});

		expect(block.startsWith('<unpublished-workflows-reminder-context>')).toBe(true);
		expect(block.endsWith('</unpublished-workflows-reminder-context>')).toBe(true);
		expect(block).toContain('`wf-1`');
		expect(block).toContain('Runs only on Execute');
		expect(block).toContain('counts as the user asking to publish');
		expect(block).toContain('<publish-helper-skill>\n# Publish helper');
		expect(block).toContain('publish_workflow');
	});
});
// EOF Experiment cleanup
