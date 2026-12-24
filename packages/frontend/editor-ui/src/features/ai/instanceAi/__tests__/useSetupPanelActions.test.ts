import { nextTick, ref } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { createTestingPinia } from '@pinia/testing';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ResponseError } from '@n8n/rest-api-client';
import { instanceAiSetupCredentialSelectionKey } from '@n8n/api-types';

import type { INodeTypeDescription } from 'n8n-workflow';

import { createTestNode, createTestWorkflow, mockNodeTypeDescription } from '@/__tests__/mocks';
import { mockedStore } from '@/__tests__/utils';
import type { INodeUi, IWorkflowDb } from '@/Interface';
import { getWorkflow } from '@/app/api/workflows';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { fetchThread, updateThreadMetadata } from '../instanceAi.memory.api';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import {
	useSetupPanelActions,
	type SetupCredentialItem,
	type SetupCredentialRef,
	type SetupPanelApplyResult,
	type SetupPanelMetadataStore,
} from '../composables/useSetupPanelActions';

vi.mock('@/app/api/workflows', async (importOriginal) => ({
	...(await importOriginal<object>()),
	getWorkflow: vi.fn(),
}));

let threadMetadata = ref<Record<string, unknown>>({});
vi.mock('../instanceAi.store', () => ({
	useInstanceAiStore: () => ({
		getThreadMetadata: () => threadMetadata.value,
		setThreadMetadata: (_id: string, metadata: Record<string, unknown>) => {
			threadMetadata.value = metadata;
		},
	}),
}));
vi.mock('../instanceAi.memory.api', () => ({
	fetchThread: vi.fn(),
	updateThreadMetadata: vi.fn(),
}));

// useNodeHelpers injects the host's document store at init, which needs a
// component setup context — stub the one getter the mirror uses.
const { getNodeCredentialIssues, getNodeInputIssues } = vi.hoisted(() => ({
	getNodeCredentialIssues: vi.fn(),
	getNodeInputIssues: vi.fn(),
}));
vi.mock('@/app/composables/useNodeHelpers', () => ({
	useNodeHelpers: () => ({ getNodeCredentialIssues, getNodeInputIssues }),
}));

const WORKFLOW_ID = 'wf-1';

const credentialItem: SetupCredentialItem = {
	id: `${WORKFLOW_ID}:credential:slackApi`,
	kind: 'credential',
	credentialType: 'slackApi',
	nodeBindings: [{ nodeName: 'Slack' }],
};

const credential = { id: 'cred-1', name: 'My Slack' };

function makeWorkflow(overrides: Partial<IWorkflowDb> = {}): IWorkflowDb {
	return createTestWorkflow({
		id: WORKFLOW_ID,
		checksum: 'c1',
		nodes: [createTestNode({ name: 'Slack' })],
		...overrides,
	});
}

function conflictError() {
	return new ResponseError('conflict', { httpStatusCode: 409 });
}

function createHarness(
	options: {
		agentBuilding?: boolean;
		workflowId?: string | undefined;
		onFlushResult?: (result: SetupPanelApplyResult, workflowId: string) => void;
		metadataStore?: SetupPanelMetadataStore;
	} = {},
) {
	const building = ref(options.agentBuilding ?? false);
	const workflowId = ref('workflowId' in options ? options.workflowId : WORKFLOW_ID);
	const savedWorkflowChecksum = ref('c1');
	const workflowNodes = ref<INodeUi[]>();

	const updateWorkflow = vi
		.fn()
		.mockImplementation(async (_id: string, data: Partial<IWorkflowDb>) =>
			makeWorkflow({ versionId: 'v2', checksum: 'c2', nodes: data.nodes ?? [] }),
		);
	mockedStore(useWorkflowsStore).updateWorkflow = updateWorkflow;
	vi.mocked(getWorkflow).mockImplementation(async () => makeWorkflow());
	const onSaved = vi.fn<(workflow: IWorkflowDb) => void>();

	const actions = useSetupPanelActions({
		threadId: 'thread-1',
		metadataStore: options.metadataStore,
		workflowId: () => workflowId.value,
		workflowNodes,
		isAgentBuilding: () => building.value,
		savedWorkflowChecksum,
		onFlushResult: options.onFlushResult,
		onSaved,
	});
	return {
		actions,
		building,
		workflowId,
		workflowNodes,
		savedWorkflowChecksum,
		updateWorkflow,
		onSaved,
	};
}

describe('useSetupPanelActions', () => {
	it('keeps a per-node selection visible while a shared and per-node bind drain together', async () => {
		const { actions, building, updateWorkflow } = createHarness({ agentBuilding: true });
		const shared = {
			...credentialItem,
			nodeBindings: [{ nodeName: 'Slack' }, { nodeName: 'Second' }],
		};
		const second = {
			...credentialItem,
			id: `${credentialItem.id}:Second`,
			nodeBindings: [{ nodeName: 'Second' }],
		};
		const secondCredential = { id: 'cred-2', name: 'Second account' };
		await actions.bindCredential(shared, credential);
		await actions.bindCredential(second, secondCredential);
		expect(actions.getPendingCredential(shared.id, 'Second')).toEqual(secondCredential);
		vi.mocked(getWorkflow).mockImplementation(async () => {
			expect(actions.getPendingCredential(shared.id, 'Slack')).toEqual(credential);
			expect(actions.getPendingCredential(shared.id, 'Second')).toEqual(secondCredential);
			return makeWorkflow({
				nodes: [createTestNode({ name: 'Slack' }), createTestNode({ name: 'Second' })],
			});
		});
		building.value = false;
		await expect(actions.flushPendingApplies()).resolves.toBe('applied');
		expect(updateWorkflow).toHaveBeenCalledTimes(1);
		expect(
			updateWorkflow.mock.calls[0][1].nodes.map((node: INodeUi) => node.credentials?.slackApi),
		).toEqual([credential, secondCredential]);
	});

	it.each([false, true])('tracks a draining write until it settles, failed: %s', async (failed) => {
		const { actions, building } = createHarness({ agentBuilding: true });
		await actions.bindCredential(credentialItem, credential);
		vi.mocked(getWorkflow).mockImplementation(async () => {
			expect(actions.pendingApplyCount.value).toBe(1);
			expect(actions.isApplying.value).toBe(true);
			expect(actions.getPendingCredential(credentialItem.id)).toEqual(credential);
			if (failed) throw new Error('Unavailable');
			return makeWorkflow();
		});
		building.value = false;
		await expect(actions.flushPendingApplies()).resolves.toBe(failed ? 'error' : 'applied');
		expect(actions.isApplying.value).toBe(false);
		expect(actions.pendingApplyCount.value).toBe(0);
		expect(actions.failedApplyCount.value).toBe(failed ? 1 : 0);
		expect(actions.getPendingCredential(credentialItem.id)).toEqual(
			failed ? credential : undefined,
		);
	});

	it('does not write a failed choice again when the user picks another credential', async () => {
		const onFlushResult = vi.fn();
		const { actions, updateWorkflow } = createHarness({ onFlushResult });
		vi.mocked(getWorkflow).mockImplementation(async () =>
			makeWorkflow({
				nodes: [createTestNode({ name: 'Slack' }), createTestNode({ name: 'Second' })],
			}),
		);
		updateWorkflow.mockRejectedValueOnce(new Error('boom'));
		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('error');
		await flushPromises();

		const second = {
			...credentialItem,
			id: `${credentialItem.id}:Second`,
			nodeBindings: [{ nodeName: 'Second' }],
		};
		const secondCredential = { id: 'cred-2', name: 'Second account' };
		await expect(actions.bindCredential(second, secondCredential)).resolves.toBe('applied');
		await flushPromises();

		expect(updateWorkflow).toHaveBeenCalledTimes(2);
		expect(
			updateWorkflow.mock.calls[1][1].nodes.map((node: INodeUi) => node.credentials?.slackApi),
		).toEqual([undefined, secondCredential]);
		expect(onFlushResult).not.toHaveBeenCalled();
		expect(actions.failedApplyCount.value).toBe(1);
	});

	it('does not count a failed choice that the nodes already have', async () => {
		const { actions, updateWorkflow, workflowNodes } = createHarness();
		workflowNodes.value = [createTestNode({ name: 'Slack' })];
		updateWorkflow.mockRejectedValueOnce(new Error('boom'));
		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('error');
		expect(actions.failedApplyCount.value).toBe(1);

		workflowNodes.value = [
			createTestNode({ name: 'Slack', credentials: { slackApi: credential } }),
		];
		expect(actions.failedApplyCount.value).toBe(0);
	});

	it('writes a failed choice again when an agent build ends', async () => {
		const { actions, building, updateWorkflow } = createHarness();
		updateWorkflow.mockRejectedValueOnce(new Error('boom'));
		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('error');
		await flushPromises();
		expect(updateWorkflow).toHaveBeenCalledTimes(1);

		building.value = true;
		await nextTick();
		building.value = false;

		await vi.waitFor(() => expect(actions.failedApplyCount.value).toBe(0));
		expect(updateWorkflow).toHaveBeenCalledTimes(2);
		expect(actions.pendingApplyCount.value).toBe(0);
	});

	it('applies a saved choice that loads after the panel opens', async () => {
		const cached = ref<Record<string, unknown>>();
		const metadataStore: SetupPanelMetadataStore = {
			getThreadMetadata: () => cached.value,
			setThreadMetadata: (metadata) => (cached.value = metadata),
			updateThreadMetadata: vi.fn(async () => {}),
			fetchThreadMetadata: async () => cached.value,
		};
		mockedStore(useCredentialsStore).getCredentialById = vi.fn().mockReturnValue(credential);
		const { actions, updateWorkflow } = createHarness({ metadataStore });
		await nextTick();

		cached.value = {
			[instanceAiSetupCredentialSelectionKey(credentialItem.id)]: {
				selectionId: 'selection-1',
				credentialType: 'slackApi',
				credentialId: 'cred-1',
				nodeNames: ['Slack'],
			},
		};
		expect(actions.pendingApplyCount.value).toBe(1);

		await vi.waitFor(() => expect(actions.pendingApplyCount.value).toBe(0));
		expect(updateWorkflow).toHaveBeenCalledTimes(1);
		expect(updateWorkflow.mock.calls[0][1].nodes[0].credentials.slackApi).toEqual(credential);
	});

	it('applies values queued during a running write after that write ends', async () => {
		const { actions, building, updateWorkflow } = createHarness({ agentBuilding: true });
		await actions.bindCredential(credentialItem, credential);
		const saved = Promise.withResolvers<IWorkflowDb>();
		updateWorkflow.mockReturnValueOnce(saved.promise);
		building.value = false;
		await vi.waitFor(() => expect(updateWorkflow).toHaveBeenCalledTimes(1));

		building.value = true;
		await nextTick();
		await expect(actions.applyParameterValues('Slack', { channel: '#general' })).resolves.toBe(
			'queued',
		);
		building.value = false;
		await nextTick();
		saved.resolve(makeWorkflow({ versionId: 'v2', checksum: 'c2' }));

		await vi.waitFor(() => expect(actions.pendingApplyCount.value).toBe(0));
		expect(updateWorkflow).toHaveBeenCalledTimes(2);
		expect(updateWorkflow.mock.calls[1][1].nodes[0].parameters).toEqual({ channel: '#general' });
	});

	beforeEach(() => {
		threadMetadata = ref({});
		setActivePinia(createTestingPinia({ stubActions: false }));
		vi.mocked(updateThreadMetadata).mockReset();
		vi.mocked(updateThreadMetadata).mockResolvedValue({
			thread: { id: 'thread-1', resourceId: 'user-1', createdAt: '', updatedAt: '' },
		});
		vi.mocked(fetchThread).mockImplementation(async () => ({
			thread: {
				id: 'thread-1',
				resourceId: 'user-1',
				createdAt: '',
				updatedAt: '',
				metadata: threadMetadata.value,
			},
		}));
		vi.mocked(getWorkflow).mockReset();
		getNodeCredentialIssues.mockReset();
		getNodeCredentialIssues.mockReturnValue(null);
		getNodeInputIssues.mockReset();
		getNodeInputIssues.mockReturnValue(null);
		const nodeTypes = mockedStore(useNodeTypesStore);
		nodeTypes.loadNodeTypesIfNotLoaded.mockResolvedValue(undefined);
		nodeTypes.getNodeType = vi
			.fn()
			.mockReturnValue(
				mockNodeTypeDescription({ credentials: [{ name: 'slackApi', required: true }] }),
			);
	});

	it.each<SetupCredentialRef>([
		{ id: null, name: '', __aiGatewayManaged: true },
		{ id: 'own-key', name: 'Own key' },
	])(
		'persists a deliberate switch between Gateway and own credentials: $id',
		async (nextCredential) => {
			const { actions, updateWorkflow } = createHarness();
			vi.mocked(getWorkflow).mockResolvedValue(
				makeWorkflow({
					nodes: [
						createTestNode({
							name: 'Slack',
							credentials: {
								slackApi: nextCredential.id
									? { id: null, name: '', __aiGatewayManaged: true }
									: credential,
							},
						}),
					],
				}),
			);
			expect(await actions.bindCredential(credentialItem, nextCredential)).toBe('applied');
			expect(updateWorkflow.mock.calls[0][1].nodes[0].credentials.slackApi).toEqual(nextCredential);
		},
	);

	it('does not rewrite an existing managed binding', async () => {
		const { actions, updateWorkflow } = createHarness();
		const managed = { id: null, name: '', __aiGatewayManaged: true };
		vi.mocked(getWorkflow).mockResolvedValue(
			makeWorkflow({
				nodes: [createTestNode({ name: 'Slack', credentials: { slackApi: managed } })],
			}),
		);
		expect(await actions.bindCredential(credentialItem, managed)).toBe('noop');
		expect(updateWorkflow).not.toHaveBeenCalled();
	});

	it('resolves an early announcement again after a version conflict changes its nodes', async () => {
		const { actions, updateWorkflow, building } = createHarness({ agentBuilding: true });
		const nodeTypes = mockedStore(useNodeTypesStore);
		nodeTypes.loadNodeTypesIfNotLoaded = vi.fn().mockResolvedValue(undefined);
		nodeTypes.getNodeType = vi
			.fn()
			.mockReturnValue({ credentials: [{ name: 'slackApi', required: true }], properties: [] });
		vi.mocked(getWorkflow)
			.mockResolvedValueOnce(makeWorkflow({ nodes: [createTestNode({ name: 'First' })] }))
			.mockResolvedValueOnce(
				makeWorkflow({
					nodes: [
						createTestNode({ name: 'Second' }),
						createTestNode({ name: 'Third' }),
						createTestNode({ name: 'Disabled', disabled: true }),
					],
				}),
			);
		updateWorkflow.mockRejectedValueOnce(conflictError());
		expect(
			await actions.bindCredential({ ...credentialItem, nodeBindings: undefined }, credential),
		).toBe('queued');
		expect(getWorkflow).not.toHaveBeenCalled();
		building.value = false;
		await vi.waitFor(() => expect(updateWorkflow).toHaveBeenCalledTimes(2));
		expect(updateWorkflow.mock.calls[1][1].nodes).toEqual([
			expect.objectContaining({ name: 'Second', credentials: { slackApi: credential } }),
			expect.objectContaining({ name: 'Third', credentials: { slackApi: credential } }),
			expect.objectContaining({ name: 'Disabled' }),
		]);
		expect(updateWorkflow.mock.calls[1][1].nodes[2].credentials).toBeUndefined();
	});

	it('binds a credential through the version-guarded workflow PATCH', async () => {
		const { actions, updateWorkflow, onSaved } = createHarness();

		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('applied');

		expect(updateWorkflow).toHaveBeenCalledExactlyOnceWith(
			WORKFLOW_ID,
			expect.objectContaining({
				versionId: 'v1',
				expectedChecksum: 'c1',
				nodes: [
					expect.objectContaining({
						name: 'Slack',
						credentials: { slackApi: { id: 'cred-1', name: 'My Slack' } },
					}),
				],
			}),
		);
		expect(onSaved).toHaveBeenCalledExactlyOnceWith(await updateWorkflow.mock.results[0].value);
	});

	it('saves the credential choice in the given metadata store', async () => {
		const cached = ref<Record<string, unknown>>();
		const metadataStore: SetupPanelMetadataStore = {
			getThreadMetadata: () => cached.value,
			setThreadMetadata: (metadata) => (cached.value = metadata),
			updateThreadMetadata: vi.fn(async () => {}),
			fetchThreadMetadata: async () => cached.value,
		};
		const { actions } = createHarness({ metadataStore });

		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('applied');

		expect(metadataStore.updateThreadMetadata).toHaveBeenCalledWith(
			expect.objectContaining({
				[instanceAiSetupCredentialSelectionKey(credentialItem.id)]: expect.anything(),
			}),
		);
		expect(updateThreadMetadata).not.toHaveBeenCalled();
	});

	it('survives a version conflict: refetches, re-applies the delta, retries once', async () => {
		const { actions, updateWorkflow, onSaved } = createHarness();
		vi.mocked(getWorkflow)
			.mockResolvedValueOnce(makeWorkflow())
			.mockResolvedValueOnce(makeWorkflow({ versionId: 'v1b', checksum: 'c1b' }));
		updateWorkflow
			.mockRejectedValueOnce(conflictError())
			.mockResolvedValueOnce(makeWorkflow({ versionId: 'v2', checksum: 'c2' }));

		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('applied');

		expect(updateWorkflow).toHaveBeenCalledTimes(2);
		expect(updateWorkflow).toHaveBeenLastCalledWith(
			WORKFLOW_ID,
			expect.objectContaining({
				versionId: 'v1b',
				expectedChecksum: 'c1b',
				nodes: [
					expect.objectContaining({
						credentials: { slackApi: { id: 'cred-1', name: 'My Slack' } },
					}),
				],
			}),
		);
		expect(onSaved).toHaveBeenCalledExactlyOnceWith(await updateWorkflow.mock.results[1].value);
	});

	it('gives up after a second consecutive version conflict', async () => {
		const { actions, updateWorkflow, onSaved } = createHarness();
		updateWorkflow.mockRejectedValue(conflictError());

		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('conflict');
		expect(updateWorkflow).toHaveBeenCalledTimes(2);
		expect(onSaved).not.toHaveBeenCalled();
		expect(actions.pendingApplyCount.value).toBe(0);
		expect(actions.getPendingCredential(credentialItem.id)).toEqual(credential);
	});

	it('returns error when the workflow fetch fails', async () => {
		const { actions, updateWorkflow, onSaved } = createHarness();
		vi.mocked(getWorkflow).mockRejectedValue(new Error('network'));

		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('error');
		expect(updateWorkflow).not.toHaveBeenCalled();
		expect(onSaved).not.toHaveBeenCalled();
	});

	it('refuses to write when the fetched workflow carries no checksum', async () => {
		const { actions, updateWorkflow, onSaved } = createHarness();
		vi.mocked(getWorkflow).mockResolvedValue(makeWorkflow({ checksum: undefined }));

		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('error');
		expect(updateWorkflow).not.toHaveBeenCalled();
		expect(onSaved).not.toHaveBeenCalled();
	});

	it('returns error without retrying on a non-conflict PATCH failure', async () => {
		const { actions, updateWorkflow, onSaved } = createHarness();
		updateWorkflow.mockRejectedValue(new Error('boom'));

		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('error');
		expect(updateWorkflow).toHaveBeenCalledTimes(1);
		expect(onSaved).not.toHaveBeenCalled();
	});

	it.each([false, true])(
		'retains unmatched choices when another bind is saved, node-specific: %s',
		async (nodeSpecific) => {
			const { actions, building, workflowNodes, savedWorkflowChecksum, updateWorkflow } =
				createHarness({ agentBuilding: true });
			const nodeTypes = mockedStore(useNodeTypesStore);
			nodeTypes.loadNodeTypesIfNotLoaded.mockResolvedValue(undefined);
			nodeTypes.getNodeType = vi.fn((type) =>
				mockNodeTypeDescription({
					credentials: [{ name: type === 'other' ? 'httpBasicAuth' : 'slackApi', required: true }],
					properties: [],
				}),
			);
			const otherNode = createTestNode({ name: 'Other', type: 'other' });
			const firstNodes = [otherNode, createTestNode({ name: 'Slack', type: 'other' })];
			workflowNodes.value = firstNodes;
			vi.mocked(getWorkflow).mockResolvedValue(makeWorkflow({ nodes: firstNodes }));
			await actions.bindCredential(
				{ ...credentialItem, nodeBindings: nodeSpecific ? credentialItem.nodeBindings : undefined },
				credential,
			);
			await actions.bindCredential(
				{
					id: `${WORKFLOW_ID}:credential:httpBasicAuth:Other`,
					kind: 'credential',
					credentialType: 'httpBasicAuth',
					nodeBindings: [{ nodeName: 'Other' }],
				},
				{ id: 'other-account', name: 'Other account' },
			);
			building.value = false;
			await vi.waitFor(() => expect(actions.pendingApplyCount.value).toBe(0));
			expect(updateWorkflow).toHaveBeenCalledTimes(1);
			expect(actions.getPendingCredential(credentialItem.id)).toEqual(credential);

			const nodes = [otherNode, createTestNode({ name: 'Slack' })];
			vi.mocked(getWorkflow).mockResolvedValue(makeWorkflow({ nodes, checksum: 'c3' }));
			workflowNodes.value = nodes;
			expect(actions.pendingApplyCount.value).toBe(1);
			savedWorkflowChecksum.value = 'c3';
			await vi.waitFor(() =>
				expect(actions.getPendingCredential(credentialItem.id)).toBeUndefined(),
			);
			expect(updateWorkflow).toHaveBeenCalledTimes(2);
			expect(updateWorkflow.mock.calls[1][1].nodes[1].credentials.slackApi).toEqual(credential);
		},
	);

	it('skips the write when every target node already carries the credential', async () => {
		const { actions, updateWorkflow, onSaved } = createHarness();
		vi.mocked(getWorkflow).mockResolvedValue(
			makeWorkflow({
				nodes: [
					createTestNode({
						name: 'Slack',
						credentials: { slackApi: { id: 'cred-1', name: 'Old' } },
					}),
				],
			}),
		);

		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('noop');
		expect(updateWorkflow).not.toHaveBeenCalled();
		expect(onSaved).toHaveBeenCalledExactlyOnceWith(
			await vi.mocked(getWorkflow).mock.results[0].value,
		);
	});

	it('queues a mid-build bind and flushes it once the agent lock releases', async () => {
		const { actions, building, updateWorkflow, onSaved } = createHarness({ agentBuilding: true });

		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('queued');
		expect(actions.pendingApplyCount.value).toBe(1);
		expect(updateWorkflow).not.toHaveBeenCalled();
		expect(onSaved).not.toHaveBeenCalled();

		building.value = false;
		await vi.waitFor(() => expect(onSaved).toHaveBeenCalledOnce());

		expect(actions.pendingApplyCount.value).toBe(0);
		expect(updateWorkflow).toHaveBeenCalledWith(
			WORKFLOW_ID,
			expect.objectContaining({
				nodes: [
					expect.objectContaining({
						credentials: { slackApi: { id: 'cred-1', name: 'My Slack' } },
					}),
				],
			}),
		);
		expect(updateWorkflow).toHaveBeenCalledOnce();
		expect(onSaved).toHaveBeenCalledExactlyOnceWith(await updateWorkflow.mock.results[0].value);
	});

	it('keeps only the latest queued bind per item and holds the lock on manual flushes', async () => {
		const { actions, building, updateWorkflow } = createHarness({ agentBuilding: true });

		await actions.bindCredential(credentialItem, { id: 'cred-old', name: 'Old' });
		await actions.bindCredential(credentialItem, credential);
		expect(actions.pendingApplyCount.value).toBe(1);
		expect(actions.getPendingCredential(credentialItem.id)).toEqual(credential);

		await actions.flushPendingApplies();
		expect(updateWorkflow).not.toHaveBeenCalled();
		expect(actions.pendingApplyCount.value).toBe(1);

		building.value = false;
		await actions.flushPendingApplies();

		expect(updateWorkflow).toHaveBeenCalledExactlyOnceWith(
			WORKFLOW_ID,
			expect.objectContaining({
				nodes: [
					expect.objectContaining({
						credentials: { slackApi: { id: 'cred-1', name: 'My Slack' } },
					}),
				],
			}),
		);
	});

	it('queues mid-build parameter values and flushes the merged result on release', async () => {
		const { actions, building, updateWorkflow } = createHarness({ agentBuilding: true });

		await expect(
			actions.applyParameterValues('Slack', { channel: '#a', text: 'hi' }),
		).resolves.toBe('queued');
		await expect(actions.applyParameterValues('Slack', { channel: '#b' })).resolves.toBe('queued');
		expect(actions.pendingApplyCount.value).toBe(1);
		expect(actions.getPendingParameterChanges('Slack')).toEqual([
			{ path: ['text'], value: 'hi' },
			{ path: ['channel'], value: '#b' },
		]);

		building.value = false;
		await vi.waitFor(() => expect(updateWorkflow).toHaveBeenCalledTimes(1));

		expect(updateWorkflow).toHaveBeenCalledWith(
			WORKFLOW_ID,
			expect.objectContaining({
				nodes: [expect.objectContaining({ parameters: { channel: '#b', text: 'hi' } })],
			}),
		);
	});

	it('requeues instead of writing when a build starts during the fetch', async () => {
		const { actions, building, updateWorkflow } = createHarness();
		vi.mocked(getWorkflow).mockImplementationOnce(async () => {
			building.value = true;
			return makeWorkflow();
		});

		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('queued');
		expect(updateWorkflow).not.toHaveBeenCalled();
		expect(actions.pendingApplyCount.value).toBe(1);

		building.value = false;
		await vi.waitFor(() => expect(updateWorkflow).toHaveBeenCalledTimes(1));
		expect(actions.pendingApplyCount.value).toBe(0);
	});

	it('drops the write when the panel re-anchors during the fetch', async () => {
		const { actions, workflowId, updateWorkflow } = createHarness();
		vi.mocked(getWorkflow).mockImplementationOnce(async () => {
			workflowId.value = 'wf-2';
			return makeWorkflow();
		});

		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('dropped');
		expect(updateWorkflow).not.toHaveBeenCalled();
	});

	it('drops the queue when the artifact re-anchors in the same flush as the build settling', async () => {
		const { actions, building, workflowId, updateWorkflow } = createHarness({
			agentBuilding: true,
		});

		await actions.bindCredential(credentialItem, credential);

		workflowId.value = 'wf-2';
		building.value = false;
		expect(actions.getPendingCredential(credentialItem.id)).toBeUndefined();
		await vi.waitFor(() => expect(actions.pendingApplyCount.value).toBe(0));

		expect(getWorkflow).not.toHaveBeenCalled();
		expect(updateWorkflow).not.toHaveBeenCalled();
	});

	it('drops queued writes when the panel re-anchors to another workflow', async () => {
		const { actions, building, workflowId, updateWorkflow } = createHarness({
			agentBuilding: true,
		});

		await actions.bindCredential(credentialItem, credential);
		workflowId.value = 'wf-2';
		await vi.waitFor(() => expect(actions.pendingApplyCount.value).toBe(0));

		building.value = false;
		await actions.flushPendingApplies();
		expect(updateWorkflow).not.toHaveBeenCalled();
	});

	it('restores an early selection after a remount and applies it when the empty artifact is saved with nodes', async () => {
		const { actions, workflowId } = createHarness({ agentBuilding: true });
		await actions.bindCredential({ ...credentialItem, nodeBindings: undefined }, credential);
		workflowId.value = 'wf-2';
		await nextTick();
		expect(actions.pendingApplyCount.value).toBe(0);
		mockedStore(useCredentialsStore).getCredentialById = vi.fn().mockReturnValue(credential);
		const restored = createHarness({ agentBuilding: true });
		expect(restored.actions.getPendingCredential(credentialItem.id)).toEqual(credential);
		vi.mocked(getWorkflow).mockResolvedValue(makeWorkflow({ nodes: [] }));
		restored.building.value = false;
		await expect(restored.actions.flushPendingApplies()).resolves.toBe('queued');
		expect(restored.actions.pendingApplyCount.value).toBe(1);

		const nodeTypes = mockedStore(useNodeTypesStore);
		nodeTypes.loadNodeTypesIfNotLoaded.mockResolvedValue(undefined);
		nodeTypes.getNodeType = vi.fn().mockReturnValue({
			credentials: [{ name: 'slackApi', required: true }],
			properties: [],
		});
		vi.mocked(getWorkflow).mockResolvedValue(makeWorkflow({ checksum: 'c2' }));
		restored.savedWorkflowChecksum.value = 'c2';
		await vi.waitFor(() => expect(restored.actions.pendingApplyCount.value).toBe(0));
		expect(restored.updateWorkflow).toHaveBeenCalledTimes(1);
		expect(restored.updateWorkflow.mock.calls[0][1].nodes[0].credentials.slackApi).toEqual(
			credential,
		);
	});

	it('does not queue a selection when its metadata save fails', async () => {
		const { actions, updateWorkflow } = createHarness({ agentBuilding: true });
		vi.mocked(updateThreadMetadata).mockRejectedValueOnce(new Error('Unavailable'));
		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('error');
		expect(actions.getPendingCredential(credentialItem.id)).toBeUndefined();
		expect(updateWorkflow).not.toHaveBeenCalled();
	});

	it('waits for durable selection writes and preserves their order', async () => {
		const { actions } = createHarness({ agentBuilding: true });
		const firstSave = Promise.withResolvers<Awaited<ReturnType<typeof updateThreadMetadata>>>();
		vi.mocked(updateThreadMetadata).mockReturnValueOnce(firstSave.promise);
		const first = actions.bindCredential(credentialItem, credential);
		const newer = { id: 'cred-2', name: 'Second account' };
		const second = actions.bindCredential(credentialItem, newer);
		await vi.waitFor(() => expect(updateThreadMetadata).toHaveBeenCalledTimes(1));
		expect(actions.getPendingCredential(credentialItem.id)).toBeUndefined();
		firstSave.resolve({
			thread: { id: 'thread-1', resourceId: 'user-1', createdAt: '', updatedAt: '' },
		});
		await Promise.all([first, second]);
		expect(actions.getPendingCredential(credentialItem.id)).toEqual(newer);
	});

	it('keeps a newer account choice when an earlier binding finishes', async () => {
		const { actions, building, updateWorkflow } = createHarness({ agentBuilding: true });
		await actions.bindCredential(credentialItem, credential);
		const saved = Promise.withResolvers<IWorkflowDb>();
		updateWorkflow.mockReturnValueOnce(saved.promise);
		building.value = false;
		const flush = actions.flushPendingApplies();
		await vi.waitFor(() => expect(updateWorkflow).toHaveBeenCalledTimes(1));
		building.value = true;
		const newer = { id: 'cred-2', name: 'Second account' };
		await actions.bindCredential(credentialItem, newer);
		saved.resolve(makeWorkflow());
		await flush;
		expect(actions.getPendingCredential(credentialItem.id)).toEqual(newer);
		expect(
			threadMetadata.value[instanceAiSetupCredentialSelectionKey(credentialItem.id)],
		).toMatchObject({
			credentialId: newer.id,
		});
	});

	it('reports a conflicted settle flush through onFlushResult', async () => {
		const onFlushResult = vi.fn();
		const { actions, building, updateWorkflow, onSaved } = createHarness({
			agentBuilding: true,
			onFlushResult,
		});
		await actions.bindCredential(credentialItem, credential);
		updateWorkflow.mockRejectedValue(conflictError());

		building.value = false;
		await vi.waitFor(() =>
			expect(onFlushResult).toHaveBeenCalledExactlyOnceWith('conflict', WORKFLOW_ID),
		);
		expect(onSaved).not.toHaveBeenCalled();
	});

	it('does not report a settle flush when nothing is queued', async () => {
		const onFlushResult = vi.fn();
		const { building } = createHarness({ agentBuilding: true, onFlushResult });

		building.value = false;
		await nextTick();
		await Promise.resolve();

		expect(onFlushResult).not.toHaveBeenCalled();
	});

	it('returns the apply outcome from a manual flush', async () => {
		const { actions, building } = createHarness({ agentBuilding: true });
		await actions.bindCredential(credentialItem, credential);

		building.value = false;
		await expect(actions.flushPendingApplies()).resolves.toBe('applied');
	});

	it('applies parameter values through the same guarded PATCH', async () => {
		const { actions, updateWorkflow, onSaved } = createHarness();

		await expect(actions.applyParameterValues('Slack', { channel: '#general' })).resolves.toBe(
			'applied',
		);

		expect(updateWorkflow).toHaveBeenCalledExactlyOnceWith(
			WORKFLOW_ID,
			expect.objectContaining({
				nodes: [expect.objectContaining({ parameters: { channel: '#general' } })],
			}),
		);
		expect(onSaved).toHaveBeenCalledExactlyOnceWith(await updateWorkflow.mock.results[0].value);
	});

	it('mirrors an applied bind into a hydrated workflow document', async () => {
		const { actions } = createHarness();
		const documentStore = useWorkflowDocumentStore(createWorkflowDocumentId(WORKFLOW_ID));
		documentStore.hydrate(makeWorkflow());

		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('applied');

		expect(documentStore.allNodes[0].credentials).toEqual({
			slackApi: { id: 'cred-1', name: 'My Slack' },
		});
		expect(documentStore.versionId).toBe('v2');
		expect(documentStore.checksum).toBe('c2');
	});

	it('merges the mirror into the document node, keeping unsaved local edits', async () => {
		const { actions } = createHarness();
		const documentStore = useWorkflowDocumentStore(createWorkflowDocumentId(WORKFLOW_ID));
		documentStore.hydrate(makeWorkflow());
		documentStore.updateNodeProperties({
			name: 'Slack',
			properties: {
				parameters: { text: 'unsaved edit' },
				credentials: { httpBasicAuth: { id: 'cred-basic', name: 'Basic' } },
			},
		});

		await expect(actions.applyParameterValues('Slack', { channel: '#general' })).resolves.toBe(
			'applied',
		);
		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('applied');

		expect(documentStore.allNodes[0].parameters).toEqual({
			text: 'unsaved edit',
			channel: '#general',
		});
		expect(documentStore.allNodes[0].credentials).toEqual({
			httpBasicAuth: { id: 'cred-basic', name: 'Basic' },
			slackApi: { id: 'cred-1', name: 'My Slack' },
		});
	});

	it('keeps a newer local edit on the same field the delta wrote', async () => {
		const { actions } = createHarness();
		const documentStore = useWorkflowDocumentStore(createWorkflowDocumentId(WORKFLOW_ID));
		documentStore.hydrate(makeWorkflow());
		// Unsaved edits on the very fields the applies target, made mid-flight.
		documentStore.updateNodeProperties({
			name: 'Slack',
			properties: {
				parameters: { channel: '#local' },
				credentials: { slackApi: { id: 'cred-local', name: 'Local' } },
			},
		});

		await expect(
			actions.applyParameterValues('Slack', { channel: '#general', text: 'hi' }),
		).resolves.toBe('applied');
		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('applied');

		// The locally edited fields win; the untouched delta key still mirrors.
		expect(documentStore.allNodes[0].parameters).toEqual({ channel: '#local', text: 'hi' });
		expect(documentStore.allNodes[0].credentials).toEqual({
			slackApi: { id: 'cred-local', name: 'Local' },
		});
		// The version still advances so the document's next save carries the edits.
		expect(documentStore.versionId).toBe('v2');
		expect(documentStore.checksum).toBe('c2');
	});

	it('does not mark the editor dirty when mirroring saved state', async () => {
		const { actions } = createHarness();
		const uiStore = useUIStore();
		const documentStore = useWorkflowDocumentStore(createWorkflowDocumentId(WORKFLOW_ID));
		documentStore.hydrate(makeWorkflow());
		expect(uiStore.stateIsDirty).toBe(false);

		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('applied');
		await expect(actions.applyParameterValues('Slack', { channel: '#general' })).resolves.toBe(
			'applied',
		);

		expect(documentStore.allNodes[0].credentials).toEqual({
			slackApi: { id: 'cred-1', name: 'My Slack' },
		});
		expect(uiStore.stateIsDirty).toBe(false);
	});

	it('recomputes issues for mirrored nodes so stale warnings clear', async () => {
		const { actions } = createHarness();
		const documentStore = useWorkflowDocumentStore(createWorkflowDocumentId(WORKFLOW_ID));
		documentStore.hydrate(makeWorkflow());
		const slackNodeType = {
			displayName: 'Slack',
			credentials: [{ name: 'slackApi', required: true }],
			name: 'n8n-nodes-base.set',
			version: 1,
			group: [],
			description: '',
			defaults: { name: 'Slack' },
			inputs: [],
			outputs: [],
			properties: [
				{ displayName: 'Channel', name: 'channel', type: 'string', default: '', required: true },
			],
		} as unknown as INodeTypeDescription;
		mockedStore(useNodeTypesStore).getNodeType = vi.fn().mockReturnValue(slackNodeType);
		documentStore.setNodeIssue({
			node: 'Slack',
			type: 'credentials',
			value: { slackApi: ['Credentials not set'] },
		});
		documentStore.setNodeIssue({
			node: 'Slack',
			type: 'input',
			value: { main: ['Missing input'] },
		});

		await expect(actions.bindCredential(credentialItem, credential)).resolves.toBe('applied');

		// The stale credential and input warnings clear; the missing required
		// parameter still reports until it is applied.
		expect(getNodeCredentialIssues).toHaveBeenCalledWith(
			expect.objectContaining({
				name: 'Slack',
				credentials: { slackApi: { id: 'cred-1', name: 'My Slack' } },
			}),
		);
		expect(getNodeInputIssues).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ name: 'Slack' }),
			slackNodeType,
		);
		expect(documentStore.allNodes[0].issues?.credentials).toBeUndefined();
		expect(documentStore.allNodes[0].issues?.input).toBeUndefined();
		expect(documentStore.allNodes[0].issues?.parameters).toEqual({
			channel: ['Parameter "Channel" is required.'],
		});

		// Applied parameters can change dynamic inputs: a newly derived input
		// issue must land on the document too.
		getNodeInputIssues.mockReturnValue({ input: { main: ['Input "main" is missing'] } });

		await expect(actions.applyParameterValues('Slack', { channel: '#general' })).resolves.toBe(
			'applied',
		);

		expect(documentStore.allNodes[0].issues).toEqual({
			input: { main: ['Input "main" is missing'] },
		});
	});
});
