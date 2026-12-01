import type { WorkflowDocument } from '@n8n/frontend-module-sdk';
import { createTestingPinia } from '@pinia/testing';
import { mount } from '@vue/test-utils';
import type { INode } from 'n8n-workflow';
import { setActivePinia } from 'pinia';
import { computed, defineComponent, h } from 'vue';

import { useWorkflowDocument } from './useWorkflowDocument';

import { useUIStore } from '@/app/stores/ui.store';
import {
	createWorkflowDocumentId,
	injectWorkflowDocumentStore,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { injectNDVStore, useNDVStore } from '@/features/ndv/shared/ndv.store';

const WORKFLOW_ID = 'wf-settings';

function destinationNode(overrides: Partial<INode> = {}): INode {
	return {
		id: 'dest-1',
		name: 'dest-1',
		type: 'n8n-nodes-base.stickyNote',
		typeVersion: 1,
		position: [0, 0],
		parameters: { url: 'https://example.com' },
		credentials: {},
		...overrides,
	};
}

function mountHost(options?: { provide?: boolean }) {
	let host: WorkflowDocument | undefined;
	let childDocumentId: string | undefined;
	let childNdvStore: ReturnType<typeof useNDVStore> | undefined;

	const Child = defineComponent({
		setup() {
			childDocumentId = injectWorkflowDocumentStore().value.documentId;
			childNdvStore = injectNDVStore().value;
			return () => null;
		},
	});
	const Host = defineComponent({
		setup() {
			host = useWorkflowDocument(options);
			// The child injects the NDV store, which needs a provided document.
			return () => (options?.provide ? h(Child) : null);
		},
	});
	mount(Host);

	if (!host) throw new Error('The host component did not run its setup');
	return { host, childDocumentId, childNdvStore };
}

describe('useWorkflowDocument', () => {
	const documentId = createWorkflowDocumentId(WORKFLOW_ID);

	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
		useWorkflowsStore().setWorkflowId(WORKFLOW_ID);
	});

	it('provides the resolved document to the subtree with `provide: true`', () => {
		const { childDocumentId, childNdvStore } = mountHost({ provide: true });

		expect(childDocumentId).toBe(documentId);
		expect(childNdvStore).toBe(useNDVStore(documentId));
	});

	it('adds the node and makes it the active NDV node', () => {
		const { host } = mountHost({ provide: true });

		host.setActiveNode(destinationNode());

		expect(useWorkflowDocumentStore(documentId).getNodeByName('dest-1')?.parameters).toEqual({
			url: 'https://example.com',
		});
		expect(useNDVStore(documentId).activeNodeName).toBe('dest-1');
	});

	it('replaces a node with the same name', () => {
		const { host } = mountHost({ provide: true });

		host.setActiveNode(destinationNode());
		host.setActiveNode(destinationNode({ parameters: { url: 'https://example.org' } }));

		const document = useWorkflowDocumentStore(documentId);
		expect(document.allNodes.filter((node) => node.name === 'dest-1')).toHaveLength(1);
		expect(document.getNodeByName('dest-1')?.parameters).toEqual({ url: 'https://example.org' });
	});

	it('writes the parameters and position [0, 0] to the node', () => {
		const { host } = mountHost({ provide: true });
		host.setActiveNode(destinationNode({ position: [100, 200] }));

		host.updateNodeParameters('dest-1', { url: 'https://example.net' });

		const node = useWorkflowDocumentStore(documentId).getNodeByName('dest-1');
		expect(node?.parameters).toEqual({ url: 'https://example.net' });
		expect(node?.position).toEqual([0, 0]);
	});

	it('follows a credentials change on the node', () => {
		const { host } = mountHost({ provide: true });
		host.setActiveNode(destinationNode());
		const credentials = computed(() => host.nodeCredentials('dest-1'));
		expect(credentials.value).toEqual({});

		useWorkflowDocumentStore(documentId).updateNodeProperties({
			name: 'dest-1',
			properties: { credentials: { httpBasicAuth: { id: 'cred-1', name: 'Basic' } } },
		});

		expect(credentials.value).toEqual({ httpBasicAuth: { id: 'cred-1', name: 'Basic' } });
		expect(host.nodeCredentials('missing')).toBeUndefined();
	});

	it('removes the node, and does nothing for a node that does not exist', () => {
		const { host } = mountHost({ provide: true });
		host.setActiveNode(destinationNode());
		host.markStateClean();

		host.removeNode('missing');
		expect(useUIStore().stateIsDirty).toBe(false);

		host.removeNode('dest-1');
		expect(useWorkflowDocumentStore(documentId).getNodeByName('dest-1')).toBeNull();
	});

	it('removes all nodes from the injected document without `provide`', () => {
		const writer = mountHost({ provide: true }).host;
		writer.setActiveNode(destinationNode());
		writer.setActiveNode(destinationNode({ id: 'dest-2', name: 'dest-2' }));

		mountHost().host.removeAllNodes();

		expect(useWorkflowDocumentStore(documentId).allNodes).toEqual([]);
	});

	it('clears the active NDV node', () => {
		const { host } = mountHost({ provide: true });
		host.setActiveNode(destinationNode());

		host.clearActiveNode();

		expect(useNDVStore(documentId).activeNodeName).toBeNull();
	});

	it('loads the credential types and all credentials for the picker', async () => {
		const credentialsStore = useCredentialsStore();
		const fetchCredentialTypes = vi
			.spyOn(credentialsStore, 'fetchCredentialTypes')
			.mockResolvedValue(undefined);
		const fetchAllCredentials = vi
			.spyOn(credentialsStore, 'fetchAllCredentials')
			.mockResolvedValue([]);
		const uiStore = useUIStore();
		uiStore.nodeViewInitialized = true;
		const { host } = mountHost();

		await host.prepare();

		expect(fetchCredentialTypes).toHaveBeenCalledWith(false);
		expect(fetchAllCredentials).toHaveBeenCalledOnce();
		expect(uiStore.nodeViewInitialized).toBe(false);
	});

	it('marks the editor state as clean', () => {
		const { host } = mountHost({ provide: true });
		host.setActiveNode(destinationNode());
		expect(useUIStore().stateIsDirty).toBe(true);

		host.markStateClean();

		expect(useUIStore().stateIsDirty).toBe(false);
	});
});
