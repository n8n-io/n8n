import type { KnowledgeFileContentDto } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { createTestingPinia } from '@pinia/testing';
import { configure, screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';

import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { AgentModalTestStub } from '@/features/agents/__tests__/utils/AgentModalTestStub';
import AgentKnowledgeFileModal from '@/features/agents/components/AgentKnowledgeFileModal.vue';
import type { KnowledgeFileSummary } from '@/features/agents/utils/knowledgeFile';

configure({ testIdAttribute: 'data-testid' });

const track = vi.fn();
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

const readme: KnowledgeFileSummary = {
	id: 'file-1',
	fileName: 'README.md',
	mimeType: 'text/markdown',
	fileSizeBytes: 1331,
};

const handbook: KnowledgeFileSummary = {
	id: 'file-2',
	fileName: 'Handbook.pdf',
	mimeType: 'application/pdf',
	fileSizeBytes: 2_621_440,
};

const renderComponent = createComponentRenderer(AgentKnowledgeFileModal, {
	global: { stubs: { AgentModal: AgentModalTestStub } },
});

function renderViewer({
	file = readme,
	loadContent = vi.fn().mockResolvedValue({ content: '# fractal\n\nOne app.', truncated: false }),
	canDelete = false,
	source = 'agent',
}: {
	file?: KnowledgeFileSummary;
	loadContent?: (file: KnowledgeFileSummary) => Promise<KnowledgeFileContentDto>;
	canDelete?: boolean;
	source?: 'agent' | 'collection' | 'mcp_server';
} = {}) {
	const pinia = createTestingPinia();
	mockedStore(useRootStore).pushRef = 'push-ref-1';
	const rendered = renderComponent({
		pinia,
		props: { open: true, file, loadContent, canDelete, source },
	});
	return { ...rendered, loadContent };
}

const contentText = async () =>
	(await screen.findByTestId('agent-knowledge-file-content')).textContent;

describe('AgentKnowledgeFileModal', () => {
	beforeEach(() => {
		track.mockClear();
	});

	it('shows the text of the file under its name and size', async () => {
		const { loadContent } = renderViewer();

		expect(await contentText()).toBe('# fractal\n\nOne app.');
		expect(loadContent).toHaveBeenCalledExactlyOnceWith(readme);
		expect(screen.getByRole('heading', { name: 'README.md' })).toBeInTheDocument();
		expect(screen.getByTestId('agent-knowledge-file-size')).toHaveTextContent('1.3 KB');
		expect(screen.queryByText(/Layout and images/)).not.toBeInTheDocument();
		expect(screen.queryByText(/Showing the first/)).not.toBeInTheDocument();
	});

	it.each([
		{
			case: 'a PDF',
			file: handbook,
			truncated: false,
			notes: [
				'This is the text that agents search. Layout and images from the PDF aren’t included.',
			],
		},
		{
			case: 'a long file',
			file: readme,
			truncated: true,
			notes: ['Showing the first 1 MB. Agents search the whole file.'],
		},
		{
			case: 'a long PDF',
			file: handbook,
			truncated: true,
			notes: [
				'This is the text that agents search. Layout and images from the PDF aren’t included.',
				'Showing the first 1 MB. Agents search the whole file.',
			],
		},
	])('explains $case in notes over the scrolling text', async ({ file, truncated, notes }) => {
		renderViewer({
			file,
			loadContent: vi.fn().mockResolvedValue({ content: 'Refunds', truncated }),
		});

		expect(await contentText()).toBe('Refunds');
		// Notes, so a screen reader does not announce them as errors.
		const headerNotes = within(screen.getByTestId('agent-modal-header-notice')).getAllByRole(
			'note',
		);
		expect(headerNotes.map((note) => note.textContent?.trim())).toEqual(notes);
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
	});

	it('says that an empty file has nothing for agents to find', async () => {
		renderViewer({ loadContent: vi.fn().mockResolvedValue({ content: ' \n', truncated: false }) });

		expect(
			await screen.findByText('This file is empty. Agents can’t find anything in it.'),
		).toBeInTheDocument();
		expect(screen.queryByTestId('agent-knowledge-file-content')).not.toBeInTheDocument();
	});

	it('tells about AI clients, not agents, for a file of a custom MCP server', async () => {
		const pdf = { ...readme, fileName: 'guide.pdf', mimeType: 'application/pdf' };
		renderViewer({
			file: pdf,
			source: 'mcp_server',
			loadContent: vi.fn().mockResolvedValue({ content: 'Refunds', truncated: true }),
		});

		expect(await screen.findByTestId('agent-knowledge-file-pdf-note')).toHaveTextContent(
			'This is the text that AI clients read.',
		);
		expect(screen.getByTestId('agent-knowledge-file-truncated-note')).toHaveTextContent(
			'AI clients also read only this part.',
		);
	});

	it('says that an empty file of a custom MCP server gives AI clients no text', async () => {
		renderViewer({
			source: 'mcp_server',
			loadContent: vi.fn().mockResolvedValue({ content: '', truncated: false }),
		});

		expect(
			await screen.findByText('This file is empty. AI clients get no text from it.'),
		).toBeInTheDocument();
	});

	it('does not call a long file empty when its first part has only spaces', async () => {
		renderViewer({ loadContent: vi.fn().mockResolvedValue({ content: ' \n', truncated: true }) });

		expect(await contentText()).toBe(' \n');
		expect(
			screen.getByText('Showing the first 1 MB. Agents search the whole file.'),
		).toBeInTheDocument();
		expect(
			screen.queryByText('This file is empty. Agents can’t find anything in it.'),
		).not.toBeInTheDocument();
	});

	it('shows a loading state until the text arrives', async () => {
		const request = Promise.withResolvers<KnowledgeFileContentDto>();
		renderViewer({ loadContent: vi.fn().mockReturnValue(request.promise) });

		expect(await screen.findByRole('status')).toHaveTextContent('Loading README.md…');

		request.resolve({ content: 'Loaded', truncated: false });

		expect(await contentText()).toBe('Loaded');
		expect(screen.queryByRole('status')).not.toBeInTheDocument();
	});

	it('loads the text again on Retry after a failure, and reports the open once', async () => {
		const loadContent = vi
			.fn()
			.mockRejectedValueOnce(new Error('offline'))
			.mockResolvedValueOnce({ content: 'Refunds', truncated: true });
		renderViewer({ file: handbook, loadContent, source: 'collection' });

		expect(await screen.findByRole('alert')).toHaveTextContent(
			'Couldn’t load Handbook.pdf. Try again.',
		);
		expect(track).not.toHaveBeenCalled();

		await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

		expect(await contentText()).toBe('Refunds');
		expect(loadContent).toHaveBeenCalledTimes(2);
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
		expect(track).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.AGENTS.USER_OPENED_KNOWLEDGE_FILE,
			{ source: 'collection', file_type: 'pdf', truncated: true, push_ref: 'push-ref-1' },
		);
	});

	it('shows the text of the newest file when an older load ends later', async () => {
		const older = Promise.withResolvers<KnowledgeFileContentDto>();
		const loadContent = vi
			.fn()
			.mockReturnValueOnce(older.promise)
			.mockResolvedValueOnce({ content: 'Handbook text', truncated: false });
		const { rerender } = renderViewer({ loadContent });

		await rerender({ file: handbook });
		expect(await contentText()).toBe('Handbook text');

		older.resolve({ content: 'README text', truncated: false });
		await waitFor(() => expect(loadContent).toHaveBeenCalledTimes(2));

		expect(await contentText()).toBe('Handbook text');
	});

	it('offers Delete file only when the user can delete', async () => {
		const { rerender } = renderViewer();
		await contentText();

		expect(screen.queryByRole('button', { name: 'Delete file' })).not.toBeInTheDocument();

		await rerender({ canDelete: true });

		expect(screen.getByRole('button', { name: 'Delete file' })).toBeInTheDocument();
	});

	it.each([
		{ source: 'agent' as const, description: 'The agent stops finding README.md.' },
		{
			source: 'collection' as const,
			description: 'Every agent that uses this collection stops finding README.md.',
		},
		{
			source: 'mcp_server' as const,
			description: 'AI clients connected to this server stop getting README.md.',
		},
	])(
		'asks the host to delete only after the user confirms ($source file)',
		async ({ source, description }) => {
			const { emitted } = renderViewer({ canDelete: true, source });
			await contentText();

			await userEvent.click(screen.getByRole('button', { name: 'Delete file' }));
			const cancelled = await screen.findByRole('dialog', { name: 'Delete README.md?' });
			expect(cancelled).toHaveAccessibleDescription(`${description} This can’t be undone.`);
			await userEvent.click(within(cancelled).getByRole('button', { name: 'Cancel' }));

			await waitFor(() =>
				expect(screen.queryByTestId('agent-knowledge-file-delete-confirm')).not.toBeInTheDocument(),
			);
			expect(emitted().delete).toBeUndefined();

			await userEvent.click(screen.getByRole('button', { name: 'Delete file' }));
			const confirmed = await screen.findByRole('dialog', { name: 'Delete README.md?' });
			await userEvent.click(within(confirmed).getByRole('button', { name: 'Yes, delete' }));

			await waitFor(() =>
				expect(screen.queryByTestId('agent-knowledge-file-delete-confirm')).not.toBeInTheDocument(),
			);
			expect(emitted().delete).toEqual([[]]);
		},
	);
});
