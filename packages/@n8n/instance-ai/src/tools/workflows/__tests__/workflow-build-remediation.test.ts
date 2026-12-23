import { POLICY_VIOLATION_KIND } from '@n8n/api-types';

import { OutsideThreadProjectError } from '../../../errors/outside-thread-project.error';
import { WorkflowEditorLockedError } from '../../../errors/workflow-editor-locked.error';
import { WorkflowNotFoundError } from '../../../errors/workflow-not-found.error';
import { WorkflowSaveConflictError } from '../../../errors/workflow-save-conflict.error';
import { createSaveFailureRemediation, describeSaveFailure } from '../workflow-build-remediation';

describe('createSaveFailureRemediation', () => {
	it.each([
		['node type', POLICY_VIOLATION_KIND.nodeTypeUnavailable, 'n8n-nodes-base.slack'],
		['credential type', POLICY_VIOLATION_KIND.credentialTypeUnavailable, 'slackOAuth2Api'],
	])('asks the user instead of editing when a policy refuses a %s', (_, kind, subject) => {
		const error = Object.assign(new Error('Blocked by policy'), {
			isPolicyRefusal: true,
			violations: [{ kind, checkId: 'type-availability', message: 'Blocked', subject }],
		});

		const remediation = createSaveFailureRemediation(error, false);

		expect(remediation).toMatchObject({
			category: 'code_fixable',
			shouldEdit: false,
			reason: 'policy_refusal',
		});
		expect(remediation.guidance).toContain(subject);
		expect(remediation.guidance).toContain('ask_user');
	});

	it('stops edits for a policy refusal whose violations cannot be read', () => {
		const error = Object.assign(new Error('Blocked by policy'), {
			isPolicyRefusal: true,
			violations: [{ kind: POLICY_VIOLATION_KIND.credentialTypeUnavailable }],
		});

		const remediation = createSaveFailureRemediation(error, false);

		expect(remediation).toMatchObject({
			category: 'code_fixable',
			shouldEdit: false,
			reason: 'policy_refusal',
		});
		expect(remediation.guidance).toContain('Do not work around the policy.');
	});

	it('keeps the generic save failure for a policy-like message without the refusal marker', () => {
		const remediation = createSaveFailureRemediation(
			new Error('Credential type "slackOAuth2Api" is blocked by an instance policy'),
			false,
		);

		expect(remediation.reason).toBe('workflow_save_failed');
	});

	it('returns workflow_modified_externally remediation for save conflicts', () => {
		const remediation = createSaveFailureRemediation(new WorkflowSaveConflictError('wf-1'), true);

		expect(remediation).toMatchObject({
			category: 'code_fixable',
			shouldEdit: true,
			reason: 'workflow_modified_externally',
		});
		expect(remediation.guidance).not.toContain('get-as-code');
		expect(remediation.guidance).toContain('get_workflow_as_code');
		expect(remediation.guidance).toContain('status "conflict"');
	});

	it('blocks source edits when a user holds the editor write lock', () => {
		const remediation = createSaveFailureRemediation(new WorkflowEditorLockedError('wf-1'), true);

		expect(remediation).toMatchObject({
			category: 'blocked',
			shouldEdit: false,
			reason: 'workflow_locked_by_editor',
		});
		expect(remediation.guidance).toContain('editing');
	});

	it('blocks source edits when the editor lock error is nested as cause', () => {
		const remediation = createSaveFailureRemediation(
			new Error('Failed to save workflow', { cause: new WorkflowEditorLockedError('wf-1') }),
			true,
		);

		expect(remediation).toMatchObject({
			category: 'blocked',
			shouldEdit: false,
			reason: 'workflow_locked_by_editor',
		});
	});

	it('classifies the outside-project error by type, not by message text', () => {
		const error = new OutsideThreadProjectError();
		error.message = 'Workflow save failed';

		expect(createSaveFailureRemediation(error, true)).toMatchObject({
			reason: 'workflow_outside_thread_project',
		});
		expect(
			createSaveFailureRemediation(new Error('Workflow save failed', { cause: error }), true),
		).toMatchObject({ reason: 'workflow_outside_thread_project' });
	});

	it('returns bound_workflow_not_found for WorkflowNotFoundError', () => {
		const remediation = createSaveFailureRemediation(
			new WorkflowNotFoundError('invoice-processing'),
			true,
		);

		expect(remediation).toMatchObject({
			category: 'blocked',
			shouldEdit: false,
			reason: 'bound_workflow_not_found',
		});
	});

	it('returns bound_workflow_not_found when WorkflowNotFoundError is nested as cause', () => {
		const remediation = createSaveFailureRemediation(
			new Error('Failed to load existing workflow invoice-processing to preserve setup values', {
				cause: new WorkflowNotFoundError('invoice-processing'),
			}),
			true,
		);

		expect(remediation).toMatchObject({
			category: 'blocked',
			shouldEdit: false,
			reason: 'bound_workflow_not_found',
		});
	});

	it('returns workflow_id_not_found when no workflow id was bound', () => {
		const remediation = createSaveFailureRemediation(
			new WorkflowNotFoundError('invoice-processing'),
			false,
		);

		expect(remediation).toMatchObject({
			category: 'blocked',
			shouldEdit: false,
			reason: 'workflow_id_not_found',
		});
		expect(remediation.guidance).toContain('omit workflowId');
		expect(remediation.guidance).toContain('list_workflows');
	});
});

describe('describeSaveFailure', () => {
	const violation = {
		kind: POLICY_VIOLATION_KIND.nodeTypeUnavailable,
		checkId: 'node-type-availability',
		message: 'Blocked',
		subject: 'n8n-nodes-base.gmailTrigger',
		subjectType: 'nodeType',
		scope: 'project',
		projectId: 'project-1',
	};

	it('returns the violations of a policy refusal with the policy remediation', () => {
		const error = Object.assign(new Error('Blocked by policy'), {
			isPolicyRefusal: true,
			violations: [violation, { kind: 'no-check-id' }],
		});

		const { remediation, violations } = describeSaveFailure(error, false);

		expect(violations).toEqual([violation]);
		expect(remediation.reason).toBe('policy_refusal');
	});

	it('returns an empty list for a policy refusal whose violations cannot be read', () => {
		const error = Object.assign(new Error('Blocked by policy'), { isPolicyRefusal: true });

		expect(describeSaveFailure(error, false).violations).toEqual([]);
	});

	it('returns no violations for another save failure', () => {
		const { remediation, violations } = describeSaveFailure(
			new WorkflowSaveConflictError('wf-1'),
			true,
		);

		expect(violations).toBeNull();
		expect(remediation).toEqual(
			createSaveFailureRemediation(new WorkflowSaveConflictError('wf-1'), true),
		);
	});
});
