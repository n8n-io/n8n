import { createTestingPinia } from '@pinia/testing';
import { ResponseError } from '@n8n/rest-api-client';

import { createTestNode, createTestWorkflow } from '@/__tests__/mocks';
import { mockedStore } from '@/__tests__/utils';
import { getWorkflow } from '@/app/api/workflows';
import { useWorkflowsStore } from '@/app/stores/workflows.store';

import { useWorkflowCredentialBinding } from './useWorkflowCredentialBinding';

vi.mock('@/app/api/workflows', async (importOriginal) => ({
	...(await importOriginal<object>()),
	getWorkflow: vi.fn(),
}));

const credential = { id: 'c1', name: 'My Slack', type: 'slackOAuth2Api' };
const conflict = () => new ResponseError('Changed by another user', { httpStatusCode: 409 });

const savedWorkflow = (checksum: string, nodeNames: string[]) =>
	({
		...createTestWorkflow({
			id: 'wf-1',
			versionId: checksum,
			nodes: nodeNames.map((name) => createTestNode({ name })),
		}),
		checksum,
	}) as never;

describe('useWorkflowCredentialBinding', () => {
	let updateWorkflow: ReturnType<typeof mockedStore<typeof useWorkflowsStore>>['updateWorkflow'];

	beforeEach(() => {
		createTestingPinia();
		updateWorkflow = mockedStore(useWorkflowsStore).updateWorkflow;
		vi.mocked(getWorkflow)
			.mockReset()
			.mockResolvedValueOnce(savedWorkflow('first', ['Slack']))
			.mockResolvedValue(savedWorkflow('second', ['Slack', 'Added meanwhile']));
	});

	it('keeps a change that was saved at the same time', async () => {
		updateWorkflow.mockRejectedValueOnce(conflict());

		await useWorkflowCredentialBinding().bindCredential('wf-1', ['Slack'], credential);

		expect(updateWorkflow).toHaveBeenLastCalledWith('wf-1', {
			nodes: [
				expect.objectContaining({
					name: 'Slack',
					credentials: { slackOAuth2Api: { id: 'c1', name: 'My Slack' } },
				}),
				expect.objectContaining({ name: 'Added meanwhile' }),
			],
			versionId: 'second',
			expectedChecksum: 'second',
		});
	});

	it.each([
		['a second conflict', conflict(), 2],
		['another error', new Error('offline'), 1],
	])('reports %s', async (_label, error, attempts) => {
		updateWorkflow.mockRejectedValue(error);

		await expect(
			useWorkflowCredentialBinding().bindCredential('wf-1', ['Slack'], credential),
		).rejects.toBe(error);
		expect(updateWorkflow).toHaveBeenCalledTimes(attempts);
	});
});
