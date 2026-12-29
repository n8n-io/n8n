import { gitBlobSha } from '@/modules/n8n-packages/io/hashing-package-writer';

import {
	blobShaWithoutCredentialNames,
	isWorkflowFile,
} from '../workflow-blob-without-credential-names';

function workflowFile(credential: { id: string; name?: string }, format: 'tabs' | 'compact') {
	const inline = {
		nodes: [{ name: 'Inner', credentials: { httpHeaderAuth: { ...credential } } }],
	};
	const workflow = {
		id: 'wf-1',
		name: 'Charge',
		nodes: [
			{ name: 'Call', credentials: { httpHeaderAuth: { ...credential } } },
			{
				name: 'Run inline',
				type: 'n8n-nodes-base.executeWorkflow',
				parameters: { source: 'parameter', workflowJson: JSON.stringify(inline, null, 2) },
			},
		],
	};
	return format === 'tabs' ? JSON.stringify(workflow, null, '\t') : JSON.stringify(workflow);
}

describe('blobShaWithoutCredentialNames', () => {
	it('gives the same SHA when only the credential names differ', () => {
		const source = workflowFile({ id: 'c1', name: 'Billing header' }, 'tabs');
		const target = workflowFile({ id: 'c1', name: 'Billing header v2' }, 'tabs');

		expect(blobShaWithoutCredentialNames(source)).toBe(blobShaWithoutCredentialNames(target));
	});

	it('gives the same SHA for a file of an older branch that holds no names', () => {
		const older = workflowFile({ id: 'c1' }, 'compact');
		const current = workflowFile({ id: 'c1', name: 'Billing header' }, 'tabs');

		expect(blobShaWithoutCredentialNames(older)).toBe(blobShaWithoutCredentialNames(current));
	});

	it('gives another SHA when the credential id differs', () => {
		const source = workflowFile({ id: 'c1', name: 'Billing header' }, 'tabs');
		const target = workflowFile({ id: 'c2', name: 'Billing header' }, 'tabs');

		expect(blobShaWithoutCredentialNames(source)).not.toBe(blobShaWithoutCredentialNames(target));
	});

	it('keeps the Git blob SHA of a file that is not valid JSON', () => {
		expect(blobShaWithoutCredentialNames('{ not json')).toBe(gitBlobSha('{ not json'));
	});
});

describe('isWorkflowFile', () => {
	it.each([
		['n8n/projects/alpha-p1/workflows/charge-wf-1/workflow.json', true],
		['n8n/projects/alpha-p1/credentials/key-c1/credential.json', false],
		['n8n/workflow.json.bak', false],
	])('%s -> %s', (path, expected) => {
		expect(isWorkflowFile(path)).toBe(expected);
	});
});
