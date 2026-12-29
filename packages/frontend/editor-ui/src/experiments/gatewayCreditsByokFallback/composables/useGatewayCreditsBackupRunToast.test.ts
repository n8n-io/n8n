import { createTestingPinia } from '@pinia/testing';
import { render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { setActivePinia } from 'pinia';
import { defineComponent, type VNode } from 'vue';
import type { IRunData, ITaskData } from 'n8n-workflow';

import type { WorkflowDocumentId } from '@/app/stores/workflowDocument.store';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';
import {
	getGatewayCreditsBackupNodes,
	useGatewayCreditsBackupRunToast,
} from './useGatewayCreditsBackupRunToast';

const showMessage = vi.hoisted(() => vi.fn(() => ({ close: vi.fn() })));

vi.mock('@n8n/composables/useToast', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useToast: () => ({ showMessage }),
}));

const documentId = 'doc-1' as WorkflowDocumentId;

function task(backupNodes?: string[], startTime = 0): ITaskData {
	return {
		startTime,
		executionIndex: 0,
		executionTime: 1,
		source: [],
		...(backupNodes && { metadata: { gatewayCreditsFallback: { nodes: backupNodes } } }),
	};
}

describe('getGatewayCreditsBackupNodes', () => {
	it('returns each node that used the backup once', () => {
		const runData: IRunData = {
			Agent: [task(['OpenAI Chat Model']), task(['OpenAI Chat Model'])],
			Chain: [task(['Anthropic Chat Model'])],
			Trigger: [task()],
		};

		expect(getGatewayCreditsBackupNodes(runData)).toEqual([
			'OpenAI Chat Model',
			'Anthropic Chat Model',
		]);
	});

	it('skips the tasks that started before the given execution start', () => {
		const runData: IRunData = {
			Agent: [task(['OpenAI Chat Model'], 1_000)],
			Chain: [task(['Anthropic Chat Model'], 3_000)],
		};

		expect(getGatewayCreditsBackupNodes(runData, 2_000)).toEqual(['Anthropic Chat Model']);
	});

	it('returns nothing without run data', () => {
		expect(getGatewayCreditsBackupNodes(undefined)).toEqual([]);
	});
});

describe('useGatewayCreditsBackupRunToast', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createTestingPinia({ stubActions: false }));
	});

	it('shows nothing when no node used the backup', () => {
		const shown = useGatewayCreditsBackupRunToast().showForRun({ Trigger: [task()] }, documentId);

		expect(shown).toBe(false);
		expect(showMessage).not.toHaveBeenCalled();
	});

	it('tells why the backup did not help, and opens the node from the link', async () => {
		const failedTask: ITaskData = {
			...task(),
			metadata: {
				gatewayCreditsFallback: {
					nodes: [],
					failures: [{ node: 'OpenAI Chat Model', reason: 'noCredits' }],
				},
			},
		};

		expect(useGatewayCreditsBackupRunToast().showForRun({ Chain: [failedTask] }, documentId)).toBe(
			true,
		);
		const [[options]] = showMessage.mock.calls as unknown as Array<
			[{ title: string; message: VNode }]
		>;
		expect(options.title).toBe('Gateway credits backup not used');
		render(defineComponent({ render: () => options.message }));
		expect(
			screen.getByText(/"OpenAI Chat Model" failed. You don't have enough Gateway credits left/),
		).toBeInTheDocument();

		await userEvent.click(screen.getByTestId('gateway-credits-backup-toast-open-node'));

		expect(useNDVStore(documentId).activeNodeName).toBe('OpenAI Chat Model');
	});

	it('tells about the failure first when another node used the backup', async () => {
		const failedTask: ITaskData = {
			...task(),
			metadata: {
				gatewayCreditsFallback: { nodes: [], failures: [{ node: 'B', reason: 'customUrl' }] },
			},
		};

		useGatewayCreditsBackupRunToast().showForRun(
			{ First: [task(['A'])], Second: [failedTask] },
			documentId,
		);

		const [[options]] = showMessage.mock.calls as unknown as Array<
			[{ title: string; message: VNode }]
		>;
		expect(options.title).toBe('Ran on Gateway credits as a backup');
		const { container } = render(defineComponent({ render: () => options.message }));
		expect(container).toHaveTextContent(/"B" failed.*custom URL.*"A" failed, so this run used/);

		await userEvent.click(screen.getByTestId('gateway-credits-backup-toast-open-node'));

		expect(useNDVStore(documentId).activeNodeName).toBe('B');
	});

	it('names the node and opens it from the link', async () => {
		const shown = useGatewayCreditsBackupRunToast().showForRun(
			{ Chain: [task(['OpenAI Chat Model'])] },
			documentId,
		);

		expect(shown).toBe(true);
		const [[options]] = showMessage.mock.calls as unknown as Array<
			[{ type: string; message: VNode }]
		>;
		expect(options.type).toBe('warning');
		render(defineComponent({ render: () => options.message }));
		expect(screen.getByText(/"OpenAI Chat Model" failed/)).toBeInTheDocument();

		await userEvent.click(screen.getByTestId('gateway-credits-backup-toast-open-node'));

		expect(useNDVStore(documentId).activeNodeName).toBe('OpenAI Chat Model');
	});
});
