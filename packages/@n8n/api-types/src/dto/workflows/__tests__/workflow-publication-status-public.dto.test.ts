import { WorkflowPublicationStatusPublicDto } from '../workflow-publication-status-public.dto';

const failedTrigger = {
	nodeId: 'trigger-1',
	status: 'failed',
	errorMessage: 'Could not register the schedule',
};

describe('WorkflowPublicationStatusPublicDto', () => {
	test('accepts a failed publication with a per-trigger error and a top-level error', () => {
		const result = WorkflowPublicationStatusPublicDto.safeParse({
			status: 'failed',
			versionId: 'version-2',
			liveVersionId: null,
			pendingVersionId: null,
			errorMessage: 'Could not register the schedule',
			triggers: [failedTrigger],
		});

		expect(result.success).toBe(true);
	});

	test('accepts null for the version and error fields of a workflow that was never published', () => {
		const result = WorkflowPublicationStatusPublicDto.safeParse({
			status: 'not_published',
			versionId: null,
			liveVersionId: null,
			pendingVersionId: null,
			errorMessage: null,
			triggers: [],
		});

		expect(result.success).toBe(true);
	});

	test('rejects an unknown publication status', () => {
		const result = WorkflowPublicationStatusPublicDto.safeParse({
			status: 'activating',
			versionId: null,
			liveVersionId: null,
			pendingVersionId: null,
			errorMessage: null,
			triggers: [],
		});

		expect(result.success).toBe(false);
	});

	test('rejects an unknown trigger status', () => {
		const result = WorkflowPublicationStatusPublicDto.safeParse({
			status: 'failed',
			versionId: 'version-2',
			liveVersionId: null,
			pendingVersionId: null,
			errorMessage: null,
			triggers: [{ ...failedTrigger, status: 'pending' }],
		});

		expect(result.success).toBe(false);
	});
});
