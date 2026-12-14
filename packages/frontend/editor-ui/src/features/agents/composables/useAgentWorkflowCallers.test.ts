import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { render } from '@testing-library/vue';
import { defineComponent, h, ref } from 'vue';
import type { AgentCallerWorkflow } from '@n8n/api-types';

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
		getAgentWorkflowCallersMock.mockResolvedValue(callers);

		const { workflowCallers } = mountComposable({ projectId: 'p1', agentId: 'a1' });
		await flushPromises();

		expect(getAgentWorkflowCallersMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1');
		expect(workflowCallers.value).toEqual(callers);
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
		getAgentWorkflowCallersMock.mockResolvedValue([]);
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
		let resolveFirst: (value: AgentCallerWorkflow[]) => void = () => {};
		getAgentWorkflowCallersMock
			.mockImplementationOnce(
				async () => await new Promise<AgentCallerWorkflow[]>((resolve) => (resolveFirst = resolve)),
			)
			.mockResolvedValueOnce([]);
		const agentId = ref('a1');

		const { workflowCallers } = mountComposable({ projectId: 'p1', agentId });
		agentId.value = 'a2';
		await flushPromises();
		resolveFirst(callers);
		await flushPromises();

		expect(workflowCallers.value).toEqual([]);
	});

	it('opens the workflow in a new tab', async () => {
		getAgentWorkflowCallersMock.mockResolvedValue([]);
		const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);

		const { openWorkflowCaller } = mountComposable({ projectId: 'p1', agentId: 'a1' });
		openWorkflowCaller(callers[0]);

		expect(openSpy).toHaveBeenCalledWith('/workflow/wf-1', '_blank', 'noopener');
		openSpy.mockRestore();
	});
});
