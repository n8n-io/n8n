import type { McpServerFileDto } from '@n8n/api-types';
import {
	capabilities,
	capabilityRegistry,
	type KnowledgeFileViewerOptions,
} from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { fireEvent, screen, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';

import McpServerFilesSection from './McpServerFilesSection.vue';

const api = vi.hoisted(() => ({
	listMcpServerFiles: vi.fn(),
	uploadMcpServerFiles: vi.fn(),
	getMcpServerFileContent: vi.fn(),
	deleteMcpServerFile: vi.fn(),
}));
vi.mock('../mcp-servers.api', () => api);

const settings = vi.hoisted(() => ({
	moduleSettings: {
		knowledge: {
			limits: { maxFileSizeBytes: 1024, maxFilesPerUpload: 2, maxTotalSizeBytes: 4096 },
		},
	},
}));
vi.mock('@n8n/stores/settings.store', () => ({ useSettingsStore: () => settings }));
vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => ({ restApiContext: {} }) }));

const toast = vi.hoisted(() => ({ showError: vi.fn(), showMessage: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

const viewer = vi.hoisted(() => ({
	open: vi.fn<(options: KnowledgeFileViewerOptions) => Promise<void>>(async () => {}),
}));

const policy: McpServerFileDto = {
	id: 'f1',
	fileName: 'policy.md',
	mimeType: 'text/markdown',
	fileSizeBytes: 20,
	createdAt: '2026-12-11T10:00:00.000Z',
};

const renderPanel = createComponentRenderer(McpServerFilesSection, {
	props: { projectId: 'p1', serverId: 's1', canUpdate: true },
});

async function pick(files: File[]) {
	const input = screen.getByTestId('mcp-server-files-input') as HTMLInputElement;
	Object.defineProperty(input, 'files', { value: files, configurable: true });
	await fireEvent.change(input);
}

describe('McpServerFilesSection', () => {
	afterEach(() => {
		capabilityRegistry.clear();
	});

	beforeEach(() => {
		vi.clearAllMocks();
		capabilityRegistry.provide(capabilities.knowledgeFileViewer, viewer);
		api.listMcpServerFiles.mockResolvedValue([policy]);
	});

	it('lists the files of the server', async () => {
		renderPanel();

		await waitFor(() => expect(screen.getByText('policy.md')).toBeInTheDocument());
		expect(api.listMcpServerFiles).toHaveBeenCalledWith({}, 'p1', 's1');
	});

	it('uploads the picked files and adds them to the row', async () => {
		api.uploadMcpServerFiles.mockResolvedValue([{ ...policy, id: 'f2', fileName: 'prices.csv' }]);
		renderPanel();
		await waitFor(() => expect(screen.getByText('policy.md')).toBeInTheDocument());

		const file = new File(['a,b'], 'prices.csv', { type: 'text/csv' });
		await pick([file]);

		await waitFor(() => expect(screen.getByText('prices.csv')).toBeInTheDocument());
		expect(api.uploadMcpServerFiles).toHaveBeenCalledWith({}, 'p1', 's1', [file]);
	});

	it.each([
		{
			case: 'too many files',
			files: () => [new File(['a'], 'a.md'), new File(['b'], 'b.md'), new File(['c'], 'c.md')],
			message: 'You can upload up to 2 files at a time.',
		},
		{
			case: 'a file above the size limit',
			files: () => [new File(['x'.repeat(2048)], 'big.md')],
			message: '"big.md" is larger than 0 MB.',
		},
		{
			case: 'a total above the server limit',
			files: () => [new File(['x'.repeat(1000)], 'one.md')],
			message:
				"The files of a server can't be larger than 0 MB in total. Delete files or upload fewer.",
			existing: [{ ...policy, fileSizeBytes: 3500 }],
		},
	])('refuses $case before the request', async ({ files, message, existing }) => {
		if (existing) api.listMcpServerFiles.mockResolvedValue(existing);
		renderPanel();
		await waitFor(() => expect(screen.getByText('policy.md')).toBeInTheDocument());

		await pick(files());

		expect(toast.showMessage).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ type: 'error', message }),
		);
		expect(api.uploadMcpServerFiles).not.toHaveBeenCalled();
	});

	it('keeps a file that was uploaded while the first list was loading', async () => {
		let finishList: (files: McpServerFileDto[]) => void = () => {};
		api.listMcpServerFiles.mockReturnValueOnce(
			new Promise<McpServerFileDto[]>((resolve) => (finishList = resolve)),
		);
		api.uploadMcpServerFiles.mockResolvedValue([{ ...policy, id: 'f2', fileName: 'prices.csv' }]);
		renderPanel();

		await pick([new File(['a,b'], 'prices.csv')]);
		await waitFor(() => expect(screen.getByText('prices.csv')).toBeInTheDocument());
		finishList([policy]);

		await waitFor(() => expect(api.uploadMcpServerFiles).toHaveBeenCalled());
		expect(screen.getByText('prices.csv')).toBeInTheDocument();
	});

	it('shows the error of a failed upload and lets the builder try again', async () => {
		const error = new Error('Storage is full');
		api.uploadMcpServerFiles.mockRejectedValueOnce(error);
		renderPanel();
		await waitFor(() => expect(screen.getByText('policy.md')).toBeInTheDocument());

		await pick([new File(['a,b'], 'prices.csv')]);

		await waitFor(() =>
			expect(toast.showError).toHaveBeenCalledWith(error, 'Could not upload the files'),
		);
		expect(screen.getByTestId('mcp-server-upload-file')).toBeEnabled();
		expect(screen.queryByText('prices.csv')).not.toBeInTheDocument();
	});

	it('opens a file in the shared file viewer, which loads its text and deletes it', async () => {
		api.getMcpServerFileContent.mockResolvedValue({
			content: 'Refunds',
			truncated: false,
			file: policy,
		});
		api.deleteMcpServerFile.mockResolvedValue(undefined);
		renderPanel();
		await waitFor(() => expect(screen.getByText('policy.md')).toBeInTheDocument());

		await userEvent.click(screen.getByTestId('mcp-server-file-chip'));

		expect(viewer.open).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ source: 'mcp_server', file: policy }),
		);
		const options = viewer.open.mock.calls[0][0];
		await expect(options.loadContent()).resolves.toMatchObject({ content: 'Refunds' });
		expect(api.getMcpServerFileContent).toHaveBeenCalledWith({}, 'p1', 's1', 'f1');

		await expect(options.onDelete?.()).resolves.toBe(true);
		expect(api.deleteMcpServerFile).toHaveBeenCalledWith({}, 'p1', 's1', 'f1');
		await waitFor(() =>
			expect(screen.queryByTestId('mcp-server-file-chip')).not.toBeInTheDocument(),
		);
	});

	it('keeps the file and shows the error when the delete fails', async () => {
		const error = new Error('Storage is down');
		api.deleteMcpServerFile.mockRejectedValue(error);
		renderPanel();
		await waitFor(() => expect(screen.getByText('policy.md')).toBeInTheDocument());

		await userEvent.click(screen.getByTestId('mcp-server-file-chip'));
		await expect(viewer.open.mock.calls[0][0].onDelete?.()).resolves.toBe(false);

		expect(toast.showError).toHaveBeenCalledWith(error, 'Could not delete the file');
		expect(screen.getByText('policy.md')).toBeInTheDocument();
	});

	it('opens the viewer without delete for a viewer of the server', async () => {
		renderPanel({ props: { canUpdate: false } });
		await waitFor(() => expect(screen.getByText('policy.md')).toBeInTheDocument());

		await userEvent.click(screen.getByTestId('mcp-server-file-chip'));

		expect(viewer.open.mock.calls[0][0].onDelete).toBeUndefined();
	});

	it('hides the upload for a viewer', async () => {
		renderPanel({ props: { canUpdate: false } });

		await waitFor(() => expect(screen.getByText('policy.md')).toBeInTheDocument());
		expect(screen.queryByTestId('mcp-server-upload-file')).not.toBeInTheDocument();
		expect(screen.queryByTestId('mcp-server-files-input')).not.toBeInTheDocument();
	});
});
