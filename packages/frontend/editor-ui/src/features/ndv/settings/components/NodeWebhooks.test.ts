import { createTestingPinia } from '@pinia/testing';
import { flushPromises } from '@vue/test-utils';
import { waitFor } from '@testing-library/vue';
import type { INodeTypeDescription } from 'n8n-workflow';
import { setActivePinia } from 'pinia';
import { shallowRef } from 'vue';
import {
	createTestNode,
	createTestWorkflow,
	mockNode,
	mockNodeTypeDescription,
} from '@/__tests__/mocks';
import { renderComponent } from '@/__tests__/render';
import * as workflowHelpers from '@/app/composables/useWorkflowHelpers';
import { WEBHOOK_NODE_TYPE } from '@/app/constants';
import { WorkflowDocumentStoreKey } from '@/app/constants/injectionKeys';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import NodeWebhooks from './NodeWebhooks.vue';

const useWorkflowHelpers = workflowHelpers.useWorkflowHelpers;
const longUrl = `https://example.com/webhook/${'a'.repeat(200)}`;

describe('NodeWebhooks', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it.each([
		{ httpMethod: 'GET', url: 'https://example.com/webhook/test', hideMethod: false },
		{ httpMethod: 'DELETE', url: longUrl, hideMethod: false },
		{ httpMethod: 'GET', url: longUrl, hideMethod: true },
	])(
		'should keep the complete URL in the shared row with hideMethod=$hideMethod and $httpMethod',
		async ({ httpMethod, url, hideMethod }) => {
			const pinia = createTestingPinia();
			const getWebhookUrl = vi.fn(async () => url);
			const helperSpy = vi.spyOn(workflowHelpers, 'useWorkflowHelpers').mockImplementation(() => ({
				...useWorkflowHelpers(),
				getWebhookUrl,
				getWebhookExpressionValue: async () => httpMethod,
			}));

			const { findByText, container } = renderComponent(NodeWebhooks, {
				pinia,
				props: {
					node: mockNode({ name: 'Webhook', type: WEBHOOK_NODE_TYPE }),
					nodeTypeDescription: mockNodeTypeDescription({
						name: WEBHOOK_NODE_TYPE,
						webhooks: [
							{
								name: 'default',
								httpMethod,
								responseMode: 'onReceived',
								path: 'test',
								ndvHideUrl: false,
								restartWebhook: false,
								ndvHideMethod: hideMethod,
							},
						],
					}),
				},
			});

			await flushPromises();
			expect(helperSpy).toHaveBeenCalled();
			expect(getWebhookUrl).toHaveBeenCalled();
			const urlElement = await findByText(url);
			const row = urlElement.closest('.webhook-wrapper');

			expect(row).not.toBeNull();
			expect(urlElement.parentElement).toHaveClass('url-field');
			expect(row?.querySelectorAll('br')).toHaveLength(0);
			expect(container.querySelectorAll('.webhook-wrapper')).toHaveLength(1);

			if (hideMethod) {
				expect(row?.querySelector('.http-field')).toBeNull();
				expect(row?.children).toHaveLength(1);
			} else {
				expect(row?.querySelector('.http-method')).toHaveTextContent(httpMethod);
				expect(row?.children).toHaveLength(2);
			}
		},
	);

	it.each([
		{ path: '', end: 'webhook-id-1' },
		{ path: 'test-path', end: 'test-path' },
	])('should end the URL with $end when the path is "$path"', async ({ path, end }) => {
		const pinia = createTestingPinia({ stubActions: false });
		setActivePinia(pinia);
		const node = createTestNode({
			name: 'Webhook',
			type: WEBHOOK_NODE_TYPE,
			parameters: { path },
			webhookId: 'webhook-id-1',
		});
		const workflow = createTestWorkflow({ nodes: [node] });
		useWorkflowsStore().setWorkflowId(workflow.id);
		const documentStore = useWorkflowDocumentStore(createWorkflowDocumentId(workflow.id));
		documentStore.hydrate(workflow);

		const { container } = renderComponent(NodeWebhooks, {
			pinia,
			props: {
				node,
				nodeTypeDescription: {
					name: WEBHOOK_NODE_TYPE,
					webhooks: [
						{
							name: 'default',
							httpMethod: 'GET',
							responseMode: 'onReceived',
							isFullPath: true,
							path: '={{$parameter["path"]}}',
						},
					],
				} as INodeTypeDescription,
			},
			global: {
				provide: { [WorkflowDocumentStoreKey as symbol]: shallowRef(documentStore) },
			},
		});

		await waitFor(() =>
			expect(container.querySelector('.url-field')?.textContent?.trim()).toMatch(
				new RegExp(`/webhook-test/${end}$`),
			),
		);
	});
});
