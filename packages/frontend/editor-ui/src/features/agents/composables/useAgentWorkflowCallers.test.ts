import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { render } from '@testing-library/vue';
import { defineComponent, h, ref } from 'vue';
import type { AgentCallerWorkflow, AgentCallerWorkflowsResponse } from '@n8n/api-types';

import { useAgentWorkflowCallers } from './useAgentWorkflowCallers';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: 'http://localhost:5678' } }),
}));

const { resolveMock } = vi.hoisted(() => ({
	resolveMock: vi.fn((to: { params: { workflowId: string } }) => ({
		href: `/workflow/${to.params.workflowId}`,
	})),
}));
vi.mock('vue-router', () => ({
	useRouter: () => ({ resolve: resolveMock }),
}));

const { getAgentWorkflowCallersMock } = vi.hoisted(() => ({
	getAgentWorkflowCallersMock: vi.fn(),
}));
vi.mock('./useAgentApi', () => ({
	getAgentWorkflowCallers: getAgentWorkflowCallersMock,
}));

const callers: AgentCallerWorkflow[] = [
	{ workflowId: 'wf-1', workflowName: 'Lead enrichment', published: true },
	{ workflowId: 'wf-2', workflowName: 'Weekly digest', published: false },
];

function response(
	workflows: AgentCallerWorkflow[],
	inaccessibleCount = 0,
): AgentCallerWorkflowsResponse {
	return { workflows, inaccessibleCount };
}

function mountComposable(options: Parameters<typeof useAgentWorkflowCallers>[0]) {
	let result: ReturnType<typeof useAgentWorkflowCallers> | undefined;
	const view = render(
		defineComponent({
			setup() {
				result = useAgentWorkflowCallers(options);
				return () => h('div');
			},
		}),
	);
	if (!result) throw new Error('Composable did not run');
	return { ...result, unmount: view.unmount };
}

describe('useAgentWorkflowCallers', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('loads the callers of the agent on mount', async () => {
		getAgentWorkflowCallersMock.mockResolvedValue(response(callers));

		const { workflowCallers } = mountComposable({ projectId: 'p1', agentId: 'a1' });
		await flushPromises();

		expect(getAgentWorkflowCallersMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1');
		expect(workflowCallers.value).toEqual(callers);
	});

	it('loads the callers again when the browser tab becomes visible', async () => {
		getAgentWorkflowCallersMock.mockResolvedValue(response([callers[0]]));
		const { workflowCallers } = mountComposable({ projectId: 'p1', agentId: 'a1' });
		await flushPromises();

		getAgentWorkflowCallersMock.mockResolvedValue(response(callers));
		const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
		document.dispatchEvent(new Event('visibilitychange'));
		await flushPromises();

		expect(getAgentWorkflowCallersMock).toHaveBeenCalledTimes(2);
		expect(workflowCallers.value).toEqual(callers);
		hidden.mockRestore();
	});

	it('clears the callers of the previous agent when the load for a new agent fails', async () => {
		getAgentWorkflowCallersMock.mockResolvedValue(response(callers, 4));
		const agentId = ref('a1');
		const { workflowCallers, inaccessibleWorkflowCallersCount, workflowCallersErrorMessage } =
			mountComposable({ projectId: 'p1', agentId });
		await flushPromises();

		getAgentWorkflowCallersMock.mockRejectedValue(new Error('Could not load'));
		agentId.value = 'a2';
		await flushPromises();

		expect(workflowCallersErrorMessage.value).toBe('Could not load');
		expect(workflowCallers.value).toEqual([]);
		expect(inaccessibleWorkflowCallersCount.value).toBe(0);
	});

	it('keeps the callers when a refresh of the same agent fails', async () => {
		getAgentWorkflowCallersMock.mockResolvedValue(response(callers, 4));
		const { workflowCallers, inaccessibleWorkflowCallersCount, reloadWorkflowCallers } =
			mountComposable({ projectId: 'p1', agentId: 'a1' });
		await flushPromises();

		getAgentWorkflowCallersMock.mockRejectedValue(new Error('Could not load'));
		await reloadWorkflowCallers();

		expect(workflowCallers.value).toEqual(callers);
		expect(inaccessibleWorkflowCallersCount.value).toBe(4);
	});

	it('ignores an older load of the same agent that finishes after a newer one', async () => {
		let resolveOlder: (value: AgentCallerWorkflowsResponse) => void = () => {};
		getAgentWorkflowCallersMock.mockReturnValueOnce(
			new Promise<AgentCallerWorkflowsResponse>((resolve) => {
				resolveOlder = resolve;
			}),
		);
		const { workflowCallers, inaccessibleWorkflowCallersCount, reloadWorkflowCallers } =
			mountComposable({ projectId: 'p1', agentId: 'a1' });

		getAgentWorkflowCallersMock.mockResolvedValueOnce(response(callers, 2));
		await reloadWorkflowCallers();
		resolveOlder(response([callers[0]], 7));
		await flushPromises();

		expect(workflowCallers.value).toEqual(callers);
		expect(inaccessibleWorkflowCallersCount.value).toBe(2);
	});

	it('keeps the count of callers the user cannot access', async () => {
		getAgentWorkflowCallersMock.mockResolvedValue(response([callers[0]], 4));

		const { workflowCallers, inaccessibleWorkflowCallersCount } = mountComposable({
			projectId: 'p1',
			agentId: 'a1',
		});
		await flushPromises();

		expect(workflowCallers.value).toEqual([callers[0]]);
		expect(inaccessibleWorkflowCallersCount.value).toBe(4);
	});

	it('does not load callers for an unsaved agent', async () => {
		const { workflowCallers } = mountComposable({
			projectId: 'p1',
			agentId: 'a1',
			agentUnsaved: true,
		});
		await flushPromises();

		expect(getAgentWorkflowCallersMock).not.toHaveBeenCalled();
		expect(workflowCallers.value).toEqual([]);
	});

	it('shows the error message when the request fails', async () => {
		getAgentWorkflowCallersMock.mockRejectedValue(new Error('Forbidden'));

		const { workflowCallersErrorMessage } = mountComposable({ projectId: 'p1', agentId: 'a1' });
		await flushPromises();

		expect(workflowCallersErrorMessage.value).toBe('Forbidden');
	});

	it('shows the default error message when the error has no message', async () => {
		getAgentWorkflowCallersMock.mockRejectedValue('failed');

		const { workflowCallersErrorMessage } = mountComposable({ projectId: 'p1', agentId: 'a1' });
		await flushPromises();

		expect(workflowCallersErrorMessage.value).toBe('agents.builder.triggers.workflow.loadError');
	});

	it('reloads when the agent or the reload key changes', async () => {
		getAgentWorkflowCallersMock.mockResolvedValue(response([]));
		const agentId = ref('a1');
		const reloadKey = ref(0);

		mountComposable({ projectId: 'p1', agentId, reloadKey });
		await flushPromises();
		agentId.value = 'a2';
		await flushPromises();
		reloadKey.value = 1;
		await flushPromises();

		expect(getAgentWorkflowCallersMock.mock.calls.map((call) => call[2])).toEqual([
			'a1',
			'a2',
			'a2',
		]);
	});

	it('ignores a response for an agent that is no longer shown', async () => {
		let resolveFirst: (value: AgentCallerWorkflowsResponse) => void = () => {};
		getAgentWorkflowCallersMock
			.mockImplementationOnce(
				async () =>
					await new Promise<AgentCallerWorkflowsResponse>((resolve) => (resolveFirst = resolve)),
			)
			.mockResolvedValueOnce(response([]));
		const agentId = ref('a1');

		const { workflowCallers } = mountComposable({ projectId: 'p1', agentId });
		agentId.value = 'a2';
		await flushPromises();
		resolveFirst(response(callers, 2));
		await flushPromises();

		expect(workflowCallers.value).toEqual([]);
	});

	it('gives the link to the workflow', async () => {
		getAgentWorkflowCallersMock.mockResolvedValue(response([]));

		const { workflowCallerHref } = mountComposable({ projectId: 'p1', agentId: 'a1' });

		expect(workflowCallerHref(callers[0])).toBe('/workflow/wf-1');
	});
});
