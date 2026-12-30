import { createComponentRenderer } from '@/__tests__/render';
import { getDropdownItems, type MockedStore, mockedStore } from '@/__tests__/utils';
import type {
	FrontendModuleSettings,
	KnowledgeCollectionAgentUsageDto,
	KnowledgeCollectionDto,
	KnowledgeCollectionFileDto,
} from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { ResponseError } from '@n8n/rest-api-client';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { fireEvent, screen, waitFor, within } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';

import { VIEWS } from '@n8n/frontend-constants/views';
import { MODAL_CANCEL, MODAL_CONFIRM } from '@/app/constants';
import {
	createProjectListItem,
	createTestProject,
} from '@/features/collaboration/projects/__tests__/utils';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useCollectionsStore } from '@/features/shared/knowledge/collections.store';
import { DEFAULT_KNOWLEDGE_UPLOAD_LIMITS } from '@/features/shared/knowledge/knowledgeUploadChecks';
import { useSettingsStore } from '@n8n/stores/settings.store';

import CollectionView from './CollectionView.vue';

const track = vi.fn();
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

const showErrorMock = vi.fn();
const showMessageMock = vi.fn();
const pushMock = vi.fn();
const replaceMock = vi.fn();

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: showErrorMock, showMessage: showMessageMock }),
}));

vi.mock('vue-router', () => ({
	useRouter: () => ({
		push: pushMock,
		replace: replaceMock,
		resolve: () => ({ href: '/somewhere' }),
	}),
	useRoute: () => ({ params: {}, query: {} }),
	// Shows the route params of a link in its `href`. It has no name, so the base `RouterLink`
	// stub of the renderer, which has no `href`, does not replace it.
	RouterLink: {
		props: ['to'],
		template: `<a :href="to?.params ? '/' + Object.values(to.params).join('/') : to"><slot /></a>`,
	},
}));

const { openAgentConfirmationModal } = vi.hoisted(() => ({
	openAgentConfirmationModal: vi.fn(),
}));
vi.mock('@/features/agents/composables/useAgentConfirmationModal', () => ({
	useAgentConfirmationModal: () => ({ openAgentConfirmationModal }),
}));

const MB = 1024 * 1024;

function file(id: string, fileName: string, fileSizeBytes = 1): KnowledgeCollectionFileDto {
	return {
		id,
		collectionId: 'c1',
		fileName,
		mimeType: 'application/pdf',
		fileSizeBytes,
		createdAt: '2026-10-14T09:00:00.000Z',
	};
}

/** A selected file that reports the given size without holding that many bytes. */
function selectedFile(name: string, sizeBytes = 1) {
	const selected = new File(['a'], name);
	Object.defineProperty(selected, 'size', { value: sizeBytes });
	return selected;
}

function collectionDto(overrides: Partial<KnowledgeCollectionDto> = {}): KnowledgeCollectionDto {
	return {
		id: 'c1',
		name: 'Customer support',
		description: 'Customer support: refunds and pricing',
		slug: 'customer-support',
		homeProject: { id: 'p1', name: 'Darwin', type: 'team' },
		fileCount: 0,
		totalFileSizeBytes: 0,
		agentCount: 0,
		createdAt: '2026-10-14T09:00:00.000Z',
		updatedAt: '2026-10-14T09:00:00.000Z',
		...overrides,
	};
}

const renderComponent = createComponentRenderer(CollectionView, {
	props: { projectId: 'p1', collectionId: 'c1' },
});

let collectionsStore: MockedStore<typeof useCollectionsStore>;

const setup = async ({
	files = [],
	agents = [],
	description = 'Customer support: refunds and pricing',
	canEdit = true,
	sandboxConfigured = true,
	homeProject,
}: {
	files?: KnowledgeCollectionFileDto[];
	agents?: KnowledgeCollectionAgentUsageDto[];
	description?: string;
	/** Whether the user holds `agent:update` in the project of the collection. */
	canEdit?: boolean;
	sandboxConfigured?: boolean;
	homeProject?: KnowledgeCollectionDto['homeProject'];
} = {}) => {
	const pinia = createTestingPinia();
	mockedStore(useSettingsStore).moduleSettings = {
		knowledge: { limits: DEFAULT_KNOWLEDGE_UPLOAD_LIMITS, sandboxConfigured },
	};
	collectionsStore = mockedStore(useCollectionsStore);
	collectionsStore.getCollection.mockResolvedValue(
		collectionDto({ description, agentCount: agents.length, ...(homeProject && { homeProject }) }),
	);
	collectionsStore.listCollectionFiles.mockResolvedValue({
		count: files.length,
		totalSizeBytes: 0,
		data: files,
	});
	collectionsStore.listCollectionAgents.mockResolvedValue(agents);
	mockedStore(useProjectsStore).personalProject = createTestProject({
		id: 'personal-1',
		type: 'personal',
	});
	mockedStore(useProjectsStore).myProjects = [
		{
			...createProjectListItem(),
			id: 'p1',
			name: 'Darwin',
			scopes: canEdit ? ['agent:read', 'agent:update'] : ['agent:read'],
		},
	];

	const rendered = renderComponent({ pinia });
	// The cards show after the first read.
	await screen.findByRole('heading', { level: 1 });
	return rendered;
};

// The file list marks its elements with `data-testid`, not the `data-test-id` of this view.
const panelParts = (testId: string, root: ParentNode = document) =>
	Array.from(root.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`));
const fileRows = () => panelParts('agent-files-list-row');
const fileNames = () => panelParts('agent-file-name').map((name) => name.textContent?.trim());

const selectFiles = async (files: File[]) => {
	await fireEvent.change(panelParts('agent-files-upload-input')[0], {
		target: { files },
	});
};

/** Opens the "…" menu of the row of the file and picks Delete file. */
async function deleteFromRowMenu(fileName: string) {
	const row = fileRows().find((candidate) => candidate.textContent?.includes(fileName));
	const [menu] = panelParts('agent-files-actions', row);
	await userEvent.click(within(menu).getByRole('button'));
	await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete file' }));
}

const titleEdit = () => screen.getByTestId('collection-name-inline-edit');
const titleInput = () => within(titleEdit()).getByTestId('inline-edit-input');
const titlePreview = () => within(titleEdit()).getByTestId('inline-edit-preview');
/** The tab shows the saved name. The title can still show a typed name that the server refused. */
const savedName = () => document.title;

/** Clicks the title, replaces its text and presses the given key. */
async function typeTitle(name: string, key = '{Enter}') {
	await userEvent.click(titlePreview());
	await userEvent.clear(titleInput());
	await userEvent.type(titleInput(), `${name}${key}`);
}

function menuLabels() {
	return screen.getAllByRole('menuitem').map((item) => item.textContent?.trim());
}

const moreActionsButton = () => screen.getByRole('button', { name: 'More actions' });

async function openMenu() {
	await userEvent.click(moreActionsButton());
}

async function pickAction(name: 'Rename' | 'Move' | 'Delete') {
	await openMenu();
	await userEvent.click(await screen.findByRole('menuitem', { name }));
}

/** Tabs through the page and tells whether the focus lands in the title. */
async function tabsIntoTitle(maxSteps = 10) {
	const heading = screen.getByRole('heading', { level: 1 });
	for (let step = 0; step < maxSteps; step++) {
		await userEvent.tab();
		if (heading.contains(document.activeElement)) {
			return true;
		}
	}

	return false;
}

const descriptionInput = () => screen.getByRole('textbox', { name: 'Description' });

/** Cmd or Ctrl+Enter leaves the text box, and the page saves. */
const SAVE_KEYS = '{Control>}{Enter}{/Control}';

/** Replaces the text of the description and presses the given keys. */
async function typeDescription(text: string, keys = SAVE_KEYS) {
	await userEvent.click(descriptionInput());
	await userEvent.clear(descriptionInput());
	await userEvent.type(descriptionInput(), `${text}${keys}`);
}

describe('CollectionView', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		openAgentConfirmationModal.mockResolvedValue(MODAL_CONFIRM);
	});

	it('loads the files and the agents of the collection in the route', async () => {
		await setup();

		expect(collectionsStore.listCollectionFiles).toHaveBeenCalledWith('p1', 'c1');
		expect(collectionsStore.listCollectionAgents).toHaveBeenCalledWith('p1', 'c1');
	});

	it('shows the home project of the collection', async () => {
		await setup();

		expect(screen.getByTestId('collection-project')).toHaveTextContent('Darwin');
	});

	it('shows Personal when the collection is in the personal project of the user', async () => {
		await setup({
			homeProject: { id: 'personal-1', name: 'Nathan <nathan@n8n.io>', type: 'personal' },
		});

		expect(screen.getByTestId('collection-project')).toHaveTextContent('Personal');
	});

	it('goes back to the Collections list', async () => {
		await setup();

		await userEvent.click(screen.getByRole('button', { name: 'Back to Collections' }));

		expect(pushMock).toHaveBeenCalledWith({ name: VIEWS.SETTINGS_CONTEXT_COLLECTIONS });
	});

	it('shows the name and the description of the collection', async () => {
		await setup();

		expect(collectionsStore.getCollection).toHaveBeenCalledWith('p1', 'c1');
		const heading = screen.getByRole('heading', { level: 1 });
		expect(within(heading).getByTestId('inline-edit-preview')).toHaveTextContent(
			'Customer support',
		);
		expect(descriptionInput()).toHaveValue('Customer support: refunds and pricing');
		expect(document.title).toContain('Customer support');
	});

	it('shows no description to a user without the scope when the collection has none', async () => {
		await setup({ description: '', canEdit: false });

		expect(screen.queryByTestId('collection-description')).not.toBeInTheDocument();
	});

	it('offers the upload and the empty text when the collection is empty', async () => {
		await setup();

		expect(screen.getByText('No files yet')).toBeInTheDocument();
		expect(
			screen.getByText('Upload CSV, PDF, Markdown, or TXT files that agents can search and read'),
		).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Upload file' })).toBeEnabled();
		expect(screen.getByTestId('collection-used-by-empty')).toHaveTextContent(
			"No agents use this collection yet. Add it from an agent's Knowledge tab.",
		);
		expect(fileRows()).toHaveLength(0);
	});

	it('disables the upload of an empty collection, with the reason, while no sandbox is configured', async () => {
		await setup({ sandboxConfigured: false });

		const upload = screen.getByRole('button', { name: 'Upload file' });
		expect(upload).toHaveAttribute('aria-disabled', 'true');
		await userEvent.hover(upload);
		expect(await screen.findAllByText('Needs a code sandbox')).not.toHaveLength(0);
	});

	it('disables only the upload while no sandbox is configured', async () => {
		await setup({ files: [file('f1', 'Refund policy.pdf')], sandboxConfigured: false });

		expect(screen.getByRole('button', { name: 'Upload file' })).toHaveAttribute(
			'aria-disabled',
			'true',
		);
		expect(fileNames()).toEqual(['Refund policy.pdf']);
	});

	it('enables the upload while a sandbox is configured', async () => {
		await setup();

		expect(screen.getByRole('button', { name: 'Upload file' })).not.toHaveAttribute(
			'aria-disabled',
		);
	});

	it('shows one row for each file, in the order of the server', async () => {
		await setup({ files: [file('f1', 'Refund policy.pdf'), file('f2', 'Price list.pdf')] });

		expect(fileNames()).toEqual(['Refund policy.pdf', 'Price list.pdf']);
	});

	it('uploads the selected files and adds their rows after the existing rows', async () => {
		await setup({ files: [file('f1', 'Refund policy.pdf')] });
		collectionsStore.uploadCollectionFiles.mockResolvedValue([file('f2', 'Shipping policy.pdf')]);
		const selected = [new File(['a'], 'Shipping policy.pdf')];

		await selectFiles(selected);

		expect(collectionsStore.uploadCollectionFiles).toHaveBeenCalledWith('p1', 'c1', selected);
		await waitFor(() => expect(fileNames()).toEqual(['Refund policy.pdf', 'Shipping policy.pdf']));
	});

	it('does not add the files of an upload that ends after the page opens a different collection', async () => {
		const rendered = await setup({ files: [file('f1', 'Refund policy.pdf')] });
		const upload = Promise.withResolvers<KnowledgeCollectionFileDto[]>();
		collectionsStore.uploadCollectionFiles.mockReturnValue(upload.promise);
		await selectFiles([new File(['a'], 'Late upload.pdf')]);

		collectionsStore.getCollection.mockResolvedValue(
			collectionDto({ id: 'c2', name: 'Legal', description: '' }),
		);
		collectionsStore.listCollectionFiles.mockResolvedValue({
			count: 1,
			totalSizeBytes: 0,
			data: [file('f9', 'NDA template.pdf')],
		});
		await rendered.rerender({ collectionId: 'c2' });
		await waitFor(() => expect(fileNames()).toEqual(['NDA template.pdf']));
		upload.resolve([file('f2', 'Late upload.pdf')]);
		await flushPromises();

		expect(fileNames()).toEqual(['NDA template.pdf']);
		// The row is usable again when the old upload ends.
		expect(screen.getByRole('button', { name: 'Upload file' })).toBeEnabled();
	});

	it('shows the server error and adds no row when the upload fails', async () => {
		await setup();
		const error = new Error('A knowledge file named "a.pdf" already exists in this collection');
		collectionsStore.uploadCollectionFiles.mockRejectedValue(error);

		await selectFiles([new File(['a'], 'a.pdf')]);

		await waitFor(() =>
			expect(showErrorMock).toHaveBeenCalledWith(error, 'Could not upload a.pdf'),
		);
		expect(fileRows()).toHaveLength(0);
	});

	it('keeps the files that upload when another file of the selection fails', async () => {
		await setup();
		const error = new Error('A knowledge file named "a.pdf" already exists in this collection');
		collectionsStore.uploadCollectionFiles
			.mockRejectedValueOnce(error)
			.mockResolvedValueOnce([file('f2', 'Price list.pdf')]);
		const selected = [new File(['a'], 'a.pdf'), new File(['b'], 'Price list.pdf')];

		await selectFiles(selected);

		await waitFor(() => expect(fileNames()).toEqual(['Price list.pdf']));
		expect(collectionsStore.uploadCollectionFiles).toHaveBeenCalledWith('p1', 'c1', [selected[0]]);
		expect(collectionsStore.uploadCollectionFiles).toHaveBeenCalledWith('p1', 'c1', [selected[1]]);
		expect(showErrorMock).toHaveBeenCalledTimes(1);
		expect(showErrorMock).toHaveBeenCalledWith(error, 'Could not upload a.pdf');
	});

	describe('files with a name that is in the collection', () => {
		it('asks to replace a file uploaded on its own and swaps its row for the new file', async () => {
			await setup({ files: [file('f1', 'Refund policy.pdf'), file('f2', 'Price list.pdf')] });
			collectionsStore.replaceCollectionFile.mockResolvedValue(file('f3', 'Refund policy.txt'));
			// A PDF is stored as text, so the text file has the same name for the agents.
			const selected = selectedFile('Refund policy.txt');

			await selectFiles([selected]);

			expect(openAgentConfirmationModal).toHaveBeenCalledWith({
				title: 'Replace "Refund policy.pdf"?',
				description:
					'This collection already has a file named "Refund policy.pdf". After replacing it, every agent that uses the collection will find the new file.',
				confirmButtonText: 'Replace file',
				cancelButtonText: 'Cancel',
			});
			await waitFor(() => expect(fileNames()).toEqual(['Price list.pdf', 'Refund policy.txt']));
			expect(collectionsStore.replaceCollectionFile).toHaveBeenCalledWith(
				'p1',
				'c1',
				'f1',
				selected,
			);
			expect(collectionsStore.uploadCollectionFiles).not.toHaveBeenCalled();
			expect(track).not.toHaveBeenCalled();
		});

		it('sends nothing when the user cancels the replace', async () => {
			await setup({ files: [file('f1', 'Refund policy.pdf')] });
			openAgentConfirmationModal.mockResolvedValue(MODAL_CANCEL);

			await selectFiles([selectedFile('Refund policy.pdf')]);
			await flushPromises();

			expect(collectionsStore.replaceCollectionFile).not.toHaveBeenCalled();
			expect(collectionsStore.uploadCollectionFiles).not.toHaveBeenCalled();
			expect(fileNames()).toEqual(['Refund policy.pdf']);
		});

		const notFound = () => new ResponseError('Knowledge file not found', { httpStatusCode: 404 });

		it('uploads the file as a new file when another user deleted the replaced file', async () => {
			await setup({ files: [file('f1', 'Refund policy.pdf'), file('f2', 'Price list.pdf')] });
			collectionsStore.replaceCollectionFile.mockRejectedValue(notFound());
			collectionsStore.listCollectionFiles.mockResolvedValue({
				count: 1,
				totalSizeBytes: 1,
				data: [file('f2', 'Price list.pdf')],
			});
			collectionsStore.uploadCollectionFiles.mockResolvedValue([file('f3', 'Refund policy.pdf')]);
			const selected = selectedFile('Refund policy.pdf');

			await selectFiles([selected]);

			await waitFor(() => expect(fileNames()).toEqual(['Price list.pdf', 'Refund policy.pdf']));
			expect(collectionsStore.uploadCollectionFiles).toHaveBeenCalledWith('p1', 'c1', [selected]);
			expect(openAgentConfirmationModal).toHaveBeenCalledTimes(1);
			expect(showErrorMock).not.toHaveBeenCalled();
		});

		it('asks again and replaces the newer file when another user replaced the file first', async () => {
			await setup({ files: [file('f1', 'Refund policy.pdf'), file('f9', 'Price list.pdf')] });
			collectionsStore.replaceCollectionFile
				.mockRejectedValueOnce(notFound())
				.mockResolvedValueOnce(file('f3', 'Refund policy.pdf'));
			// The other user replaced the PDF with a text file, which is now at the end of the list.
			collectionsStore.listCollectionFiles.mockResolvedValue({
				count: 2,
				totalSizeBytes: 2,
				data: [file('f9', 'Price list.pdf'), file('f2', 'Refund policy.txt')],
			});
			const selected = selectedFile('Refund policy.pdf');

			await selectFiles([selected]);

			await waitFor(() =>
				expect(collectionsStore.replaceCollectionFile).toHaveBeenLastCalledWith(
					'p1',
					'c1',
					'f2',
					selected,
				),
			);
			expect(openAgentConfirmationModal).toHaveBeenCalledTimes(2);
			expect(openAgentConfirmationModal).toHaveBeenLastCalledWith(
				expect.objectContaining({
					description: expect.stringContaining('"Refund policy.txt"'),
				}),
			);
			expect(collectionsStore.uploadCollectionFiles).not.toHaveBeenCalled();
			await waitFor(() => expect(fileNames()).toEqual(['Price list.pdf', 'Refund policy.pdf']));
			expect(showErrorMock).not.toHaveBeenCalled();
		});

		it('shows the error and uploads nothing when the collection is gone', async () => {
			await setup({ files: [file('f1', 'Refund policy.pdf')] });
			collectionsStore.replaceCollectionFile.mockRejectedValue(notFound());
			const error = new ResponseError('Knowledge collection not found', { httpStatusCode: 404 });
			collectionsStore.listCollectionFiles.mockRejectedValue(error);

			await selectFiles([selectedFile('Refund policy.pdf')]);

			await waitFor(() =>
				expect(showErrorMock).toHaveBeenCalledWith(error, 'Could not replace Refund policy.pdf'),
			);
			expect(collectionsStore.uploadCollectionFiles).not.toHaveBeenCalled();
		});

		it('keeps the old row and shows the server error when the replace fails', async () => {
			await setup({ files: [file('f1', 'Refund policy.pdf')] });
			const error = new Error('Collection limit reached');
			collectionsStore.replaceCollectionFile.mockRejectedValue(error);

			await selectFiles([selectedFile('Refund policy.pdf')]);

			await waitFor(() =>
				expect(showErrorMock).toHaveBeenCalledWith(error, 'Could not replace Refund policy.pdf'),
			);
			expect(fileNames()).toEqual(['Refund policy.pdf']);
			expect(collectionsStore.uploadCollectionFiles).not.toHaveBeenCalled();
		});

		it('does not count the replaced file against the total size limit', async () => {
			await setup({ files: [file('f1', 'a.pdf', 6 * MB)] });
			useSettingsStore().moduleSettings = {
				knowledge: {
					limits: { maxFileSizeBytes: 25 * MB, maxFilesPerUpload: 10, maxTotalSizeBytes: 10 * MB },
				},
			} as FrontendModuleSettings;
			collectionsStore.replaceCollectionFile.mockResolvedValue(file('f2', 'a.pdf', 8 * MB));

			await selectFiles([selectedFile('a.pdf', 8 * MB)]);

			await waitFor(() => expect(collectionsStore.replaceCollectionFile).toHaveBeenCalled());
			expect(showErrorMock).not.toHaveBeenCalled();
		});

		it('shows the size error and does not ask to replace a file that is too large', async () => {
			await setup({ files: [file('f1', 'Refund policy.pdf')] });

			await selectFiles([selectedFile('Refund policy.pdf', 25 * MB + 1)]);

			await waitFor(() =>
				expect(showErrorMock).toHaveBeenCalledWith(
					expect.objectContaining({ message: 'Refund policy.pdf is larger than 25 MB.' }),
					'File too large',
				),
			);
			expect(openAgentConfirmationModal).not.toHaveBeenCalled();
			expect(collectionsStore.replaceCollectionFile).not.toHaveBeenCalled();
			expect(collectionsStore.uploadCollectionFiles).not.toHaveBeenCalled();
		});

		it('skips a duplicate in a larger selection, says how to replace it, and uploads the rest', async () => {
			await setup({ files: [file('f1', 'Refund policy.pdf')] });
			mockedStore(useRootStore).pushRef = 'push-ref-1';
			collectionsStore.uploadCollectionFiles.mockResolvedValue([file('f2', 'Price list.pdf')]);
			const priceList = selectedFile('Price list.pdf');

			await selectFiles([selectedFile('Refund policy.pdf'), priceList]);

			await waitFor(() => expect(fileNames()).toEqual(['Refund policy.pdf', 'Price list.pdf']));
			expect(openAgentConfirmationModal).not.toHaveBeenCalled();
			expect(collectionsStore.uploadCollectionFiles).toHaveBeenCalledTimes(1);
			expect(collectionsStore.uploadCollectionFiles).toHaveBeenCalledWith('p1', 'c1', [priceList]);
			expect(showErrorMock).toHaveBeenCalledTimes(1);
			expect(showErrorMock).toHaveBeenCalledWith(
				expect.objectContaining({
					message:
						'This collection already has a file named "Refund policy.pdf". To replace it, upload the file on its own.',
				}),
				'1 file not uploaded',
			);
			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_FAILED_KNOWLEDGE_COLLECTION_UPLOAD,
				{
					stage: 'client',
					collection_id: 'c1',
					file_count: 1,
					reason: 'duplicate_name',
					push_ref: 'push-ref-1',
				},
			);
		});

		it('uploads nothing and names the files of the collection when the whole selection is in it', async () => {
			await setup({ files: [file('f1', 'a.pdf'), file('f2', 'b.pdf')] });

			// `b.txt` has the stored name of `b.pdf`, so the message names `b.pdf`.
			await selectFiles([selectedFile('a.pdf'), selectedFile('b.txt')]);

			await waitFor(() =>
				expect(showErrorMock).toHaveBeenCalledWith(
					expect.objectContaining({
						message:
							'This collection already has files named "a.pdf", "b.pdf". To replace a file, upload it on its own.',
					}),
					'2 files not uploaded',
				),
			);
			expect(collectionsStore.uploadCollectionFiles).not.toHaveBeenCalled();
			expect(openAgentConfirmationModal).not.toHaveBeenCalled();
		});

		it('names a file of the collection once when two selected files match it', async () => {
			await setup({ files: [file('f1', 'a.pdf')] });

			await selectFiles([selectedFile('a.pdf'), selectedFile('a.txt')]);

			await waitFor(() =>
				expect(showErrorMock).toHaveBeenCalledWith(
					expect.objectContaining({
						message:
							'This collection already has a file named "a.pdf". To replace it, upload the file on its own.',
					}),
					'2 files not uploaded',
				),
			);
		});
	});

	describe('checks before the upload', () => {
		const setLimits = (maxTotalSizeBytes: number) => {
			useSettingsStore().moduleSettings = {
				knowledge: {
					limits: { maxFileSizeBytes: 25 * MB, maxFilesPerUpload: 10, maxTotalSizeBytes },
				},
			} as FrontendModuleSettings;
		};

		it('sends no request for a file over the size limit and uploads the other files', async () => {
			await setup();
			collectionsStore.uploadCollectionFiles.mockResolvedValue([file('f2', 'small.pdf')]);
			const small = selectedFile('small.pdf', 25 * MB);

			await selectFiles([selectedFile('big.pdf', 25 * MB + 1), small]);

			await waitFor(() => expect(fileNames()).toEqual(['small.pdf']));
			expect(showErrorMock).toHaveBeenCalledTimes(1);
			expect(showErrorMock).toHaveBeenCalledWith(
				expect.objectContaining({ message: 'big.pdf is larger than 25 MB.' }),
				'File too large',
			);
			expect(collectionsStore.uploadCollectionFiles).toHaveBeenCalledTimes(1);
			expect(collectionsStore.uploadCollectionFiles).toHaveBeenCalledWith('p1', 'c1', [small]);
		});

		it('sends no request for a file of a type that is not allowed and uploads the other files', async () => {
			await setup();
			collectionsStore.uploadCollectionFiles.mockResolvedValue([file('f2', 'Notes.md')]);
			const allowed = selectedFile('Notes.md');

			await selectFiles([selectedFile('setup.exe'), allowed]);

			await waitFor(() => expect(fileNames()).toEqual(['Notes.md']));
			expect(showErrorMock).toHaveBeenCalledTimes(1);
			expect(showErrorMock).toHaveBeenCalledWith(
				expect.objectContaining({
					message: 'setup.exe is not a CSV, PDF, Markdown, or TXT file.',
				}),
				'File type not supported',
			);
			expect(collectionsStore.uploadCollectionFiles).toHaveBeenCalledTimes(1);
			expect(collectionsStore.uploadCollectionFiles).toHaveBeenCalledWith('p1', 'c1', [allowed]);
		});

		it('uploads no file when the selection takes the collection over the total size limit', async () => {
			await setup({ files: [file('f1', 'a.pdf', 6 * MB)] });
			setLimits(10 * MB);

			await selectFiles([selectedFile('b.pdf', 3 * MB), selectedFile('c.pdf', 1 * MB + 1)]);

			await waitFor(() =>
				expect(showErrorMock).toHaveBeenCalledWith(
					expect.objectContaining({
						message:
							'These files would make the collection larger than 10 MB. Delete files from the collection or select fewer files.',
					}),
					'Collection limit reached',
				),
			);
			expect(collectionsStore.uploadCollectionFiles).not.toHaveBeenCalled();
		});
	});

	describe('upload telemetry', () => {
		const failed = (reason: string, fileCount: number) => [
			TELEMETRY_EVENT.AGENTS.USER_FAILED_KNOWLEDGE_COLLECTION_UPLOAD,
			{
				stage: 'client',
				collection_id: 'c1',
				file_count: fileCount,
				reason,
				push_ref: 'push-ref-1',
			},
		];

		beforeEach(() => {
			collectionsStore = mockedStore(useCollectionsStore);
		});

		it('tracks nothing for a selection that passes every check', async () => {
			await setup();
			mockedStore(useRootStore).pushRef = 'push-ref-1';
			collectionsStore.uploadCollectionFiles.mockResolvedValue([file('f2', 'a.pdf')]);

			await selectFiles([selectedFile('a.pdf')]);

			await waitFor(() => expect(fileNames()).toEqual(['a.pdf']));
			expect(track).not.toHaveBeenCalled();
		});

		it('tracks one event for each reason with its file count, and still uploads the other file', async () => {
			await setup();
			mockedStore(useRootStore).pushRef = 'push-ref-1';
			collectionsStore.uploadCollectionFiles.mockResolvedValue([file('f2', 'ok.pdf')]);

			await selectFiles([
				selectedFile('setup.exe'),
				selectedFile('run.exe'),
				selectedFile('big.pdf', 25 * MB + 1),
				selectedFile('ok.pdf'),
			]);

			await waitFor(() => expect(fileNames()).toEqual(['ok.pdf']));
			expect(track).toHaveBeenCalledTimes(2);
			expect(track).toHaveBeenCalledWith(...failed('file_type', 2));
			expect(track).toHaveBeenCalledWith(...failed('file_size', 1));
		});

		it('tracks the reason and uploads nothing when no file is left', async () => {
			await setup();
			mockedStore(useRootStore).pushRef = 'push-ref-1';

			await selectFiles([selectedFile('setup.exe')]);

			await waitFor(() => expect(track).toHaveBeenCalledTimes(1));
			expect(track).toHaveBeenCalledWith(...failed('file_type', 1));
			expect(collectionsStore.uploadCollectionFiles).not.toHaveBeenCalled();
		});

		it('tracks only the reason of a selection over the total limit', async () => {
			await setup({ files: [file('f1', 'a.pdf', 6 * MB)] });
			mockedStore(useRootStore).pushRef = 'push-ref-1';
			useSettingsStore().moduleSettings = {
				knowledge: {
					limits: { maxFileSizeBytes: 25 * MB, maxFilesPerUpload: 10, maxTotalSizeBytes: 10 * MB },
				},
			} as FrontendModuleSettings;

			await selectFiles([selectedFile('b.pdf', 3 * MB), selectedFile('c.pdf', 1 * MB + 1)]);

			await waitFor(() => expect(track).toHaveBeenCalledTimes(1));
			expect(track).toHaveBeenCalledWith(...failed('total_limit', 2));
		});

		it('tracks only the reason of a selection over the file count limit', async () => {
			await setup();
			mockedStore(useRootStore).pushRef = 'push-ref-1';
			useSettingsStore().moduleSettings = {
				knowledge: {
					limits: { maxFileSizeBytes: 100, maxFilesPerUpload: 1, maxTotalSizeBytes: 100 },
				},
			} as FrontendModuleSettings;

			await selectFiles([selectedFile('a.pdf'), selectedFile('b.pdf')]);

			await waitFor(() => expect(track).toHaveBeenCalledTimes(1));
			expect(track).toHaveBeenCalledWith(...failed('too_many_files', 2));
		});
	});

	it('uploads no file when the selection has more files than the upload limit', async () => {
		await setup();
		useSettingsStore().moduleSettings = {
			knowledge: {
				limits: { maxFileSizeBytes: 100, maxFilesPerUpload: 1, maxTotalSizeBytes: 100 },
			},
		} as FrontendModuleSettings;

		await selectFiles([new File(['a'], 'a.pdf'), new File(['b'], 'b.pdf')]);

		await waitFor(() =>
			expect(showErrorMock).toHaveBeenCalledWith(expect.any(Error), 'Too many files'),
		);
		expect(collectionsStore.uploadCollectionFiles).not.toHaveBeenCalled();
	});

	it('deletes a file from the menu of its row after the confirmation', async () => {
		await setup({ files: [file('f1', 'Refund policy.pdf'), file('f2', 'Price list.pdf')] });
		collectionsStore.deleteCollectionFile.mockResolvedValue();

		await deleteFromRowMenu('Refund policy.pdf');

		expect(openAgentConfirmationModal).toHaveBeenCalledWith({
			title: 'Delete Refund policy.pdf?',
			description:
				'Every agent that uses this collection stops finding Refund policy.pdf. This can’t be undone.',
			confirmButtonText: 'Delete file',
			cancelButtonText: 'Cancel',
		});
		expect(collectionsStore.deleteCollectionFile).toHaveBeenCalledWith('p1', 'c1', 'f1');
		await waitFor(() => expect(fileNames()).toEqual(['Price list.pdf']));
	});

	it('keeps the file when the user cancels the confirmation', async () => {
		await setup({ files: [file('f1', 'Refund policy.pdf')] });
		openAgentConfirmationModal.mockResolvedValue(MODAL_CANCEL);

		await deleteFromRowMenu('Refund policy.pdf');
		await flushPromises();

		expect(collectionsStore.deleteCollectionFile).not.toHaveBeenCalled();
		expect(fileNames()).toEqual(['Refund policy.pdf']);
	});

	it('keeps the row and shows the error when the delete fails', async () => {
		await setup({ files: [file('f1', 'Refund policy.pdf')] });
		const error = new Error('You do not have permission to change this knowledge collection.');
		collectionsStore.deleteCollectionFile.mockRejectedValue(error);

		await deleteFromRowMenu('Refund policy.pdf');

		await waitFor(() => expect(showErrorMock).toHaveBeenCalledWith(error, expect.any(String)));
		expect(fileNames()).toEqual(['Refund policy.pdf']);
	});

	it('offers no upload and no delete to a user without the scope', async () => {
		await setup({ canEdit: false, files: [file('f1', 'Refund policy.pdf')] });

		expect(fileNames()).toEqual(['Refund policy.pdf']);
		expect(screen.queryByRole('button', { name: 'Upload file' })).toBeNull();
		expect(panelParts('agent-files-actions')).toEqual([]);
	});

	describe('file viewer', () => {
		it('deletes the viewed file with the same confirmation as the menu and closes the viewer', async () => {
			await setup({ files: [file('f1', 'Refund policy.pdf')] });
			collectionsStore.getCollectionFileContent.mockResolvedValue({
				content: 'Refunds within 30 days',
				truncated: false,
			});
			collectionsStore.deleteCollectionFile.mockResolvedValue();
			await userEvent.click(screen.getByRole('row', { name: /Refund policy\.pdf/ }));
			await screen.findByText('Refunds within 30 days');
			expect(collectionsStore.getCollectionFileContent).toHaveBeenCalledWith('p1', 'c1', 'f1');

			await userEvent.click(screen.getByRole('button', { name: 'Delete file' }));

			expect(openAgentConfirmationModal).toHaveBeenCalledTimes(1);
			expect(openAgentConfirmationModal).toHaveBeenCalledWith(
				expect.objectContaining({ title: 'Delete Refund policy.pdf?' }),
			);
			expect(collectionsStore.deleteCollectionFile).toHaveBeenCalledWith('p1', 'c1', 'f1');
			await waitFor(() =>
				expect(screen.queryByText('Refunds within 30 days')).not.toBeInTheDocument(),
			);
			expect(fileNames()).toEqual([]);
		});

		it('lets a user without the scope read a file, without Delete file', async () => {
			await setup({ canEdit: false, files: [file('f1', 'Refund policy.pdf')] });
			collectionsStore.getCollectionFileContent.mockResolvedValue({
				content: 'Refunds within 30 days',
				truncated: false,
			});

			await userEvent.click(screen.getByRole('button', { name: 'Refund policy.pdf' }));

			expect(await screen.findByText('Refunds within 30 days')).toBeInTheDocument();
			expect(screen.queryByRole('button', { name: 'Delete file' })).toBeNull();
		});
	});

	it('tells a user without the scope that the collection has no files', async () => {
		await setup({ canEdit: false });

		expect(screen.getByText('No files yet')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Upload file' })).toBeNull();
		expect(
			screen.queryByText('Upload CSV, PDF, Markdown, or TXT files that agents can search and read'),
		).toBeNull();
	});

	it('shows each agent with the name of its project, as a link to the agent', async () => {
		await setup({
			agents: [
				{ id: 'a1', name: 'Support agent', projectId: 'p1', usedBytes: 0 },
				{ id: 'a2', name: 'Other agent', projectId: 'unknown', usedBytes: 0 },
			],
		});

		const [known, unknown] = screen.getAllByTestId('collection-agent-pill');
		expect(known).toHaveTextContent('Support agent');
		expect(known).toHaveTextContent('Darwin');
		expect(unknown.textContent?.trim()).toBe('Other agent');
		expect(known).toHaveAttribute('href', '/p1/a1');
		expect(unknown).toHaveAttribute('href', '/unknown/a2');
		expect(screen.queryByTestId('collection-used-by-empty')).not.toBeInTheDocument();
	});

	it('shows the error when the collection does not load', async () => {
		const error = new Error('Knowledge collection not found');
		const pinia = createTestingPinia();
		collectionsStore = mockedStore(useCollectionsStore);
		collectionsStore.getCollection.mockRejectedValue(error);

		renderComponent({ pinia });

		await waitFor(() => expect(showErrorMock).toHaveBeenCalledWith(error, expect.any(String)));
	});

	describe('actions menu', () => {
		it('offers Rename, Move and Delete to a user who can change the collection', async () => {
			await setup();

			await openMenu();

			await screen.findByRole('menuitem', { name: 'Rename' });
			expect(menuLabels()).toEqual(['Rename', 'Move', 'Delete']);
		});

		it('starts the rename in the title from Rename in the menu', async () => {
			await setup();

			await pickAction('Rename');

			await waitFor(() => expect(titleInput()).toHaveFocus());
		});

		it('shows no menu and a plain title to a user without the scope', async () => {
			await setup({ canEdit: false });
			const heading = screen.getByRole('heading', { level: 1 });

			expect(screen.queryByTestId('collection-actions')).toBeNull();
			expect(heading).toHaveTextContent('Customer support');
			expect(within(heading).queryByTestId('inline-edit-input')).toBeNull();
			expect(await tabsIntoTitle()).toBe(false);
			expect(collectionsStore.updateCollection).not.toHaveBeenCalled();
		});

		it('lets a user who can change the collection start the rename with the keyboard', async () => {
			await setup();

			expect(await tabsIntoTitle()).toBe(true);

			await waitFor(() => expect(titleInput()).toHaveFocus());
		});
	});

	describe('rename', () => {
		it('saves the new name and shows it in the title and the document title', async () => {
			await setup();
			collectionsStore.updateCollection.mockResolvedValue(
				collectionDto({ name: 'Support handbook' }),
			);

			await typeTitle('Support handbook');

			expect(collectionsStore.updateCollection).toHaveBeenCalledWith('p1', 'c1', {
				name: 'Support handbook',
			});
			await waitFor(() => expect(savedName()).toContain('Support handbook'));
			expect(titlePreview()).toHaveTextContent('Support handbook');
			expect(showMessageMock).not.toHaveBeenCalled();
		});

		it('keeps the saved name and sends nothing when the user empties the title', async () => {
			await setup();

			await typeTitle('');

			expect(collectionsStore.updateCollection).not.toHaveBeenCalled();
			expect(titlePreview()).toHaveTextContent('Customer support');
		});

		it('keeps the saved name and sends nothing when the user cancels with Esc', async () => {
			await setup();

			await typeTitle('Support handbook', '{Escape}');

			expect(collectionsStore.updateCollection).not.toHaveBeenCalled();
			expect(titlePreview()).toHaveTextContent('Customer support');
		});

		it('shows a taken name under the title and keeps the typed name in the title only', async () => {
			await setup();
			collectionsStore.updateCollection.mockRejectedValue(
				new ResponseError('A collection with this name already exists in this project.', {
					httpStatusCode: 409,
				}),
			);

			await typeTitle('Product docs');

			await waitFor(() =>
				expect(screen.getByRole('alert')).toHaveTextContent(
					'A collection with this name already exists. The name is not saved.',
				),
			);
			expect(titlePreview()).toHaveTextContent('Product docs');
			expect(savedName()).toContain('Customer support');
			expect(showErrorMock).not.toHaveBeenCalled();

			// The saved name typed back needs no request and clears the error.
			await typeTitle('Customer support');

			expect(collectionsStore.updateCollection).toHaveBeenCalledTimes(1);
			expect(screen.queryByRole('alert')).toBeNull();
			expect(titlePreview()).toHaveTextContent('Customer support');
		});

		it('saves a refused name when the user sends it again after the name is free', async () => {
			await setup();
			collectionsStore.updateCollection
				.mockRejectedValueOnce(
					new ResponseError('A collection with this name already exists in this project.', {
						httpStatusCode: 409,
					}),
				)
				.mockResolvedValueOnce(collectionDto({ name: 'Product docs' }));
			await typeTitle('Product docs');
			await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());

			await typeTitle('Product docs');

			expect(collectionsStore.updateCollection).toHaveBeenCalledTimes(2);
			await waitFor(() => expect(savedName()).toContain('Product docs'));
			expect(titlePreview()).toHaveTextContent('Product docs');
			expect(screen.queryByRole('alert')).toBeNull();
		});

		it('shows any other failure in a toast and puts the saved name back in the title', async () => {
			await setup();
			const failure = new Error('offline');
			collectionsStore.updateCollection.mockRejectedValue(failure);

			await typeTitle('Support handbook');

			await waitFor(() =>
				expect(showErrorMock).toHaveBeenCalledWith(failure, 'Could not save collection'),
			);
			expect(titlePreview()).toHaveTextContent('Customer support');
			expect(screen.queryByRole('alert')).toBeNull();
		});

		it('disables the title and the menu, but not the description, until the rename request ends', async () => {
			await setup();
			const rename = Promise.withResolvers<KnowledgeCollectionDto>();
			collectionsStore.updateCollection.mockReturnValue(rename.promise);

			await typeTitle('Support handbook');

			expect(titleInput()).toBeDisabled();
			expect(descriptionInput()).toBeEnabled();
			expect(moreActionsButton()).toBeDisabled();

			rename.resolve(collectionDto({ name: 'Support handbook' }));
			await flushPromises();

			expect(titleInput()).toBeEnabled();
			expect(moreActionsButton()).toBeEnabled();
		});

		it('saves and closes an open name edit when the user starts the description edit', async () => {
			await setup();
			collectionsStore.updateCollection.mockResolvedValue(
				collectionDto({ name: 'Support handbook' }),
			);

			await typeTitle('Support handbook', '');
			await userEvent.click(descriptionInput());

			expect(collectionsStore.updateCollection).toHaveBeenCalledExactlyOnceWith('p1', 'c1', {
				name: 'Support handbook',
			});
			expect(descriptionInput()).toHaveFocus();
			expect(titleInput()).not.toBeVisible();
		});

		it('does not change the document title when a rename ends after the page closes', async () => {
			const { unmount } = await setup();
			const rename = Promise.withResolvers<KnowledgeCollectionDto>();
			collectionsStore.updateCollection.mockReturnValue(rename.promise);
			await typeTitle('Support handbook');

			unmount();
			const titleAfterClose = document.title;
			rename.resolve(collectionDto({ name: 'Support handbook' }));
			await flushPromises();

			expect(document.title).toBe(titleAfterClose);
			expect(document.title).not.toContain('Support handbook');
		});

		it('reports a taken name in a toast when the rename ends after the page closes', async () => {
			const { unmount } = await setup();
			const rename = Promise.withResolvers<KnowledgeCollectionDto>();
			collectionsStore.updateCollection.mockReturnValue(rename.promise);
			await typeTitle('Product docs');

			unmount();
			const failure = new ResponseError(
				'A collection with this name already exists in this project.',
				{ httpStatusCode: 409 },
			);
			rename.reject(failure);
			await flushPromises();

			expect(showErrorMock).toHaveBeenCalledWith(
				failure,
				'A collection with this name already exists. The name is not saved.',
			);
		});
	});

	describe('edit description', () => {
		it('saves the new description with Cmd or Ctrl+Enter and shows it on the page', async () => {
			await setup();
			collectionsStore.updateCollection.mockResolvedValue(
				collectionDto({ description: 'Refunds, pricing and shipping' }),
			);

			await typeDescription('Refunds, pricing and shipping');

			expect(collectionsStore.updateCollection).toHaveBeenCalledExactlyOnceWith('p1', 'c1', {
				description: 'Refunds, pricing and shipping',
			});
			await waitFor(() => expect(descriptionInput()).toHaveValue('Refunds, pricing and shipping'));
			expect(showMessageMock).not.toHaveBeenCalled();
		});

		it('counts the typed characters against the limit, and a user without the scope sees no counter', async () => {
			const rendered = await setup();

			expect(screen.getByTestId('collection-description-counter')).toHaveTextContent('37 / 512');

			await typeDescription('Refunds', '');

			expect(screen.getByTestId('collection-description-counter')).toHaveTextContent('7 / 512');

			rendered.unmount();
			await setup({ canEdit: false });

			expect(screen.queryByTestId('collection-description-counter')).toBeNull();
		});

		it('adds a line break with Enter and sends nothing until the user leaves the text box', async () => {
			await setup();

			await typeDescription('Refunds{Enter}Pricing', '');

			expect(descriptionInput()).toHaveValue('Refunds\nPricing');
			expect(collectionsStore.updateCollection).not.toHaveBeenCalled();
		});

		it('ignores Esc and Cmd or Ctrl+Enter while an IME keyboard composes a word', async () => {
			await setup();
			await typeDescription('Refunds', '');

			await fireEvent.keyDown(descriptionInput(), { key: 'Escape', isComposing: true });
			await fireEvent.keyDown(descriptionInput(), { key: 'Escape', keyCode: 229 });
			await fireEvent.keyDown(descriptionInput(), {
				key: 'Enter',
				ctrlKey: true,
				isComposing: true,
			});

			expect(descriptionInput()).toHaveValue('Refunds');
			expect(descriptionInput()).toHaveFocus();
			expect(collectionsStore.updateCollection).not.toHaveBeenCalled();
		});

		it.each([
			['empties the text', ''],
			['types the saved text again', 'Customer support: refunds and pricing'],
			['adds only spaces around the saved text', '  Customer support: refunds and pricing  '],
		])(
			'sends nothing and shows the saved text when the user %s and leaves the text box',
			async (_case, text) => {
				await setup();

				await typeDescription(text);

				expect(collectionsStore.updateCollection).not.toHaveBeenCalled();
				expect(descriptionInput()).toHaveValue('Customer support: refunds and pricing');
			},
		);

		it('drops the changes and sends nothing when the user presses Esc', async () => {
			await setup();

			await typeDescription('Refunds only', '{Escape}');

			expect(descriptionInput()).toHaveValue('Customer support: refunds and pricing');
			expect(collectionsStore.updateCollection).not.toHaveBeenCalled();
		});

		it('saves the new description when the user clicks outside it', async () => {
			await setup();
			collectionsStore.updateCollection.mockResolvedValue(
				collectionDto({ description: 'Refunds only' }),
			);

			await typeDescription('Refunds only', '');
			await userEvent.click(screen.getByTestId('collection-used-by-empty'));

			expect(collectionsStore.updateCollection).toHaveBeenCalledExactlyOnceWith('p1', 'c1', {
				description: 'Refunds only',
			});
		});

		it('limits the description to the length that the API accepts', async () => {
			await setup();

			expect(descriptionInput()).toHaveAttribute('maxlength', '512');
		});

		it('shows a failure in a toast and puts the saved description back', async () => {
			await setup();
			const failure = new Error('offline');
			collectionsStore.updateCollection.mockRejectedValue(failure);

			await typeDescription('Refunds only');

			await waitFor(() =>
				expect(showErrorMock).toHaveBeenCalledWith(failure, 'Could not save collection'),
			);
			expect(descriptionInput()).toHaveValue('Customer support: refunds and pricing');
		});

		it('disables the description and the menu, but not the title, until the description save ends', async () => {
			await setup();
			const save = Promise.withResolvers<KnowledgeCollectionDto>();
			collectionsStore.updateCollection.mockReturnValue(save.promise);

			await typeDescription('Refunds only');

			expect(descriptionInput()).toBeDisabled();
			expect(titleInput()).toBeEnabled();
			expect(moreActionsButton()).toBeDisabled();

			save.resolve(collectionDto({ description: 'Refunds only' }));
			await flushPromises();

			expect(descriptionInput()).toBeEnabled();
			expect(moreActionsButton()).toBeEnabled();
		});

		it('offers a placeholder when the collection has no description', async () => {
			await setup({ description: '' });
			collectionsStore.updateCollection.mockResolvedValue(
				collectionDto({ description: 'Refunds only' }),
			);

			expect(descriptionInput()).toHaveAttribute('placeholder', 'Add a description');

			await typeDescription('Refunds only');

			expect(collectionsStore.updateCollection).toHaveBeenCalledWith('p1', 'c1', {
				description: 'Refunds only',
			});
		});

		it('shows the description as plain text to a user without the scope', async () => {
			await setup({ canEdit: false });

			expect(screen.getByTestId('collection-description-text')).toHaveTextContent(
				'Customer support: refunds and pricing',
			);
			expect(screen.queryByRole('textbox', { name: 'Description' })).toBeNull();
		});

		it('keeps a refused name and its error when a description save ends after it', async () => {
			await setup();
			collectionsStore.updateCollection.mockRejectedValueOnce(
				new ResponseError('A collection with this name already exists in this project.', {
					httpStatusCode: 409,
				}),
			);
			await typeTitle('Product docs');
			await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());

			// The description request read the collection before the rename, so it has the old name.
			collectionsStore.updateCollection.mockResolvedValueOnce(
				collectionDto({ description: 'Refunds only' }),
			);
			await typeDescription('Refunds only');
			await flushPromises();

			expect(titlePreview()).toHaveTextContent('Product docs');
			expect(screen.getByRole('alert')).toHaveTextContent(
				'A collection with this name already exists. The name is not saved.',
			);
			expect(descriptionInput()).toHaveValue('Refunds only');
		});

		it('keeps the saved name when a description save returns an older name', async () => {
			await setup();
			collectionsStore.updateCollection.mockResolvedValueOnce(
				collectionDto({ name: 'Support handbook' }),
			);
			await typeTitle('Support handbook');
			await waitFor(() => expect(savedName()).toContain('Support handbook'));

			collectionsStore.updateCollection.mockResolvedValueOnce(
				collectionDto({ description: 'Refunds only' }),
			);
			await typeDescription('Refunds only');
			await flushPromises();

			expect(titlePreview()).toHaveTextContent('Support handbook');
			expect(descriptionInput()).toHaveValue('Refunds only');
		});
	});

	describe('delete', () => {
		it('opens the dialog and goes to the Collections list after the delete', async () => {
			await setup();
			collectionsStore.deleteCollection.mockResolvedValue();

			await pickAction('Delete');

			const dialog = await screen.findByTestId('collection-delete-dialog');
			expect(dialog).toHaveTextContent('Delete Customer support?');

			await userEvent.click(screen.getByTestId('collection-delete-confirm'));

			expect(collectionsStore.deleteCollection).toHaveBeenCalledWith('p1', 'c1');
			await waitFor(() =>
				expect(replaceMock).toHaveBeenCalledWith({ name: VIEWS.SETTINGS_CONTEXT_COLLECTIONS }),
			);
			expect(pushMock).not.toHaveBeenCalled();
		});

		it('names the agents of the page in the dialog without loading them again', async () => {
			await setup({
				agents: [{ id: 'agent-1', name: 'Support agent', projectId: 'p1', usedBytes: 0 }],
			});

			await pickAction('Delete');

			expect(await screen.findByTestId('collection-delete-agents-warning')).toHaveTextContent(
				'1 agent uses this collection and will stop answering from it: Support agent.',
			);
			expect(collectionsStore.listCollectionAgents).toHaveBeenCalledTimes(1);
		});
	});

	describe('move', () => {
		it('opens the page again under the new project after the move', async () => {
			await setup();
			mockedStore(useProjectsStore).myProjects = [
				{ ...createProjectListItem('team'), id: 'p1', name: 'Darwin', scopes: ['agent:update'] },
				{ ...createProjectListItem('team'), id: 'p2', name: 'Ops', scopes: ['agent:update'] },
			];
			collectionsStore.getMovePreview.mockResolvedValue({ agents: [], nameInUse: false });
			collectionsStore.moveCollection.mockResolvedValue(
				collectionDto({ homeProject: { id: 'p2', name: 'Ops', type: 'team' } }),
			);

			await pickAction('Move');
			await screen.findByTestId('collection-move-dialog');
			const options = await waitFor(async () => {
				const items = await getDropdownItems(screen.getByTestId('project-sharing-select'));
				expect(items).toHaveLength(1);
				return items;
			});
			await userEvent.click(options[0]);
			await waitFor(() => expect(screen.getByTestId('collection-move-confirm')).toBeEnabled());
			await userEvent.click(screen.getByTestId('collection-move-confirm'));

			expect(collectionsStore.moveCollection).toHaveBeenCalledWith('p1', 'c1', 'p2');
			await waitFor(() =>
				expect(replaceMock).toHaveBeenCalledWith({
					name: VIEWS.KNOWLEDGE_COLLECTION,
					params: { collectionProjectId: 'p2', collectionId: 'c1' },
				}),
			);
			expect(screen.queryByTestId('collection-move-dialog')).toBeNull();
		});
	});

	it('does not load the page data again after a rename or a description save', async () => {
		await setup();
		collectionsStore.updateCollection.mockResolvedValueOnce(
			collectionDto({ name: 'Support handbook' }),
		);
		await typeTitle('Support handbook');
		await waitFor(() => expect(savedName()).toContain('Support handbook'));

		collectionsStore.updateCollection.mockResolvedValueOnce(
			collectionDto({ name: 'Support handbook', description: 'Refunds only' }),
		);
		await typeDescription('Refunds only');
		await waitFor(() => expect(descriptionInput()).toHaveValue('Refunds only'));

		expect(collectionsStore.getCollection).toHaveBeenCalledTimes(1);
		expect(collectionsStore.listCollectionFiles).toHaveBeenCalledTimes(1);
		expect(collectionsStore.listCollectionAgents).toHaveBeenCalledTimes(1);
	});

	describe('when the page opens a different collection', () => {
		const openLegal = async (rendered: Awaited<ReturnType<typeof setup>>) => {
			collectionsStore.getCollection.mockResolvedValue(
				collectionDto({ id: 'c2', name: 'Legal', description: 'Contracts' }),
			);
			await rendered.rerender({ collectionId: 'c2' });
			await waitFor(() => expect(savedName()).toContain('Legal'));
		};

		it('does not lock the edits of the new collection while a save of the old one runs', async () => {
			const rendered = await setup();
			collectionsStore.updateCollection.mockReturnValue(
				Promise.withResolvers<KnowledgeCollectionDto>().promise,
			);
			await typeDescription('Late description');

			await openLegal(rendered);

			expect(titleInput()).toBeEnabled();
			expect(descriptionInput()).toBeEnabled();
			expect(moreActionsButton()).toBeEnabled();
		});

		it('ignores a late description save of the old collection', async () => {
			const rendered = await setup();
			const save = Promise.withResolvers<KnowledgeCollectionDto>();
			collectionsStore.updateCollection.mockReturnValue(save.promise);
			await typeDescription('Late description');

			await openLegal(rendered);
			save.resolve(collectionDto({ description: 'Late description' }));
			await flushPromises();

			expect(titlePreview()).toHaveTextContent('Legal');
			expect(descriptionInput()).toHaveValue('Contracts');
		});

		it('reports a failed description save of the old collection in a toast', async () => {
			const rendered = await setup();
			const save = Promise.withResolvers<KnowledgeCollectionDto>();
			collectionsStore.updateCollection.mockReturnValue(save.promise);
			await typeDescription('Late description');

			await openLegal(rendered);
			const failure = new Error('offline');
			save.reject(failure);
			await flushPromises();

			expect(showErrorMock).toHaveBeenCalledWith(failure, 'Could not save collection');
			expect(descriptionInput()).toHaveValue('Contracts');
		});

		it('removes the delete dialog and does not navigate', async () => {
			const rendered = await setup();
			await pickAction('Delete');
			await screen.findByTestId('collection-delete-dialog');

			await openLegal(rendered);

			await waitFor(() => expect(screen.queryByTestId('collection-delete-dialog')).toBeNull());
			expect(replaceMock).not.toHaveBeenCalled();
			expect(pushMock).not.toHaveBeenCalled();
		});

		it('deletes the confirmed file from the old collection and keeps the rows of the new one', async () => {
			const rendered = await setup({ files: [file('f1', 'Refund policy.pdf')] });
			const confirmation = Promise.withResolvers<typeof MODAL_CONFIRM>();
			openAgentConfirmationModal.mockReturnValue(confirmation.promise);
			collectionsStore.deleteCollectionFile.mockResolvedValue();
			await deleteFromRowMenu('Refund policy.pdf');

			collectionsStore.listCollectionFiles.mockResolvedValue({
				count: 1,
				totalSizeBytes: 0,
				data: [file('f1', 'Refund policy.pdf')],
			});
			await openLegal(rendered);
			confirmation.resolve(MODAL_CONFIRM);
			await flushPromises();

			expect(collectionsStore.deleteCollectionFile).toHaveBeenCalledWith('p1', 'c1', 'f1');
			expect(fileNames()).toEqual(['Refund policy.pdf']);
		});

		it('closes the file viewer and loads no file of the new collection', async () => {
			const rendered = await setup({ files: [file('f1', 'Refund policy.pdf')] });
			collectionsStore.getCollectionFileContent.mockResolvedValue({
				content: 'Refunds within 30 days',
				truncated: false,
			});
			await userEvent.click(screen.getByRole('button', { name: 'Refund policy.pdf' }));
			await screen.findByText('Refunds within 30 days');

			await openLegal(rendered);
			await flushPromises();

			expect(screen.queryByText('Refunds within 30 days')).toBeNull();
			expect(collectionsStore.getCollectionFileContent).toHaveBeenCalledExactlyOnceWith(
				'p1',
				'c1',
				'f1',
			);
		});

		it('does not change the new collection when a rename of the old one ends', async () => {
			const rendered = await setup();
			const rename = Promise.withResolvers<KnowledgeCollectionDto>();
			collectionsStore.updateCollection.mockReturnValue(rename.promise);
			await typeTitle('Support handbook');

			await openLegal(rendered);
			rename.resolve(collectionDto({ name: 'Support handbook' }));
			await flushPromises();

			expect(titlePreview()).toHaveTextContent('Legal');
			expect(savedName()).toContain('Legal');
			expect(document.title).not.toContain('Support handbook');
		});

		it.each([
			[
				'a taken name',
				new ResponseError('A collection with this name already exists in this project.', {
					httpStatusCode: 409,
				}),
				'A collection with this name already exists. The name is not saved.',
			],
			['any other failure', new Error('offline'), 'Could not save collection'],
		])(
			'reports %s of a rename of the old collection in a toast and leaves the new page as it is',
			async (_case, failure, toastTitle) => {
				const rendered = await setup();
				const rename = Promise.withResolvers<KnowledgeCollectionDto>();
				collectionsStore.updateCollection.mockReturnValue(rename.promise);
				await typeTitle('Support handbook');

				await openLegal(rendered);
				rename.reject(failure);
				await flushPromises();

				expect(showErrorMock).toHaveBeenCalledWith(failure, toastTitle);
				expect(titlePreview()).toHaveTextContent('Legal');
				expect(screen.queryByRole('alert')).toBeNull();
			},
		);
	});
	describe('agent storage limits', () => {
		// The default limit is 1.5 GB.
		const limit = DEFAULT_KNOWLEDGE_UPLOAD_LIMITS.maxTotalSizeBytes;
		const agent = (id: string, name: string, usedBytes: number) => ({
			id,
			name,
			projectId: 'p1',
			usedBytes,
		});
		const warningIcons = (root: ParentNode = document) =>
			panelParts('agent-chip-warning-icon', root);

		it('shows an error on agents over their limit and a warning on agents near or at it', async () => {
			await setup({
				agents: [
					agent('a1', 'Support agent', limit + 1),
					agent('a2', 'Sales agent', limit),
					agent('a3', 'Docs agent', Math.ceil(limit * 0.9)),
					agent('a4', 'Ops agent', Math.floor(limit * 0.9) - 1),
				],
			});

			const [over, atLimit, near, ok] = screen.getAllByTestId('collection-agent-pill');
			expect(panelParts('agent-chip-invalid-icon', over)).toHaveLength(1);
			expect(warningIcons(atLimit)).toHaveLength(1);
			expect(warningIcons(near)).toHaveLength(1);
			expect(warningIcons(ok)).toHaveLength(0);
			expect(panelParts('agent-chip-invalid-icon', ok)).toHaveLength(0);
		});

		it('shows the storage notice above the files', async () => {
			await setup({ agents: [agent('a1', 'Support agent', limit + 1)] });

			expect(screen.getByTestId('collection-storage-over')).toHaveTextContent(
				'Support agent went over its 1.5 GB storage limit.',
			);
		});

		it('says on the chip of an agent near its limit how much it uses', async () => {
			await setup({ agents: [agent('a1', 'Support agent', limit)] });

			await userEvent.hover(warningIcons()[0]);
			expect(
				await screen.findAllByText('This agent uses 1.5 GB of its 1.5 GB storage limit.'),
			).not.toHaveLength(0);
		});

		it('disables Upload and names the agents at or over their limit', async () => {
			await setup({
				agents: [
					agent('a1', 'Support agent', limit + 1),
					agent('a2', 'Sales agent', limit),
					agent('a3', 'Docs agent', limit - 1),
				],
			});

			const upload = screen.getByRole('button', { name: 'Upload file' });
			expect(upload).toHaveAttribute('aria-disabled', 'true');
			await userEvent.hover(upload);
			expect(
				await screen.findAllByText(
					'These agents have no storage left of their 1.5 GB limit: Support agent, Sales agent. Remove files or collections from them to upload.',
				),
			).not.toHaveLength(0);
		});

		it('disables Upload when the collection reached its own limit', async () => {
			await setup({ files: [file('f1', 'Refund policy.pdf', limit)] });

			const upload = screen.getByRole('button', { name: 'Upload file' });
			expect(upload).toHaveAttribute('aria-disabled', 'true');
			await userEvent.hover(upload);
			expect(
				await screen.findAllByText(
					'This collection reached its 1.5 GB storage limit. Remove files to upload more.',
				),
			).not.toHaveLength(0);
		});

		it('keeps Upload enabled while the collection and every agent have room left', async () => {
			await setup({
				files: [file('f1', 'Refund policy.pdf', limit - 1)],
				agents: [agent('a1', 'Support agent', limit - 1)],
			});

			expect(screen.getByRole('button', { name: 'Upload file' })).not.toHaveAttribute(
				'aria-disabled',
			);
		});

		it('keeps Delete enabled for an agent over its limit', async () => {
			await setup({
				files: [file('f1', 'Refund policy.pdf')],
				agents: [agent('a1', 'Support agent', limit + 1)],
			});
			openAgentConfirmationModal.mockResolvedValue(MODAL_CONFIRM);

			await deleteFromRowMenu('Refund policy.pdf');

			await waitFor(() => expect(collectionsStore.deleteCollectionFile).toHaveBeenCalled());
		});

		it('refuses a selection that does not fit the space left of an agent, before the upload', async () => {
			await setup({ agents: [agent('a1', 'Support agent', limit - 10 * MB)] });

			await selectFiles([selectedFile('big.pdf', 10 * MB + 1)]);

			await waitFor(() =>
				expect(showErrorMock).toHaveBeenCalledWith(
					new Error('This upload puts Support agent over its 1.5 GB storage limit.'),
					'Not enough storage',
				),
			);
			expect(collectionsStore.uploadCollectionFiles).not.toHaveBeenCalled();
			expect(warningIcons()).toHaveLength(1);
		});

		it('uploads a selection that fills the space left of an agent exactly', async () => {
			await setup({ agents: [agent('a1', 'Support agent', limit - 10 * MB)] });
			collectionsStore.uploadCollectionFiles.mockResolvedValue([file('f1', 'big.pdf')]);

			await selectFiles([selectedFile('big.pdf', 10 * MB)]);

			await waitFor(() => expect(collectionsStore.uploadCollectionFiles).toHaveBeenCalled());
			expect(showErrorMock).not.toHaveBeenCalled();
		});

		it('marks the agents of a server refusal and shows the toast', async () => {
			await setup({
				agents: [agent('a1', 'Support agent', 1 * MB), agent('a2', 'Sales agent', 1)],
			});
			collectionsStore.uploadCollectionFiles.mockRejectedValue(
				Object.assign(new Error('refused'), {
					meta: {
						limit: 'storage',
						scope: 'agents',
						limitBytes: limit,
						agents: [agent('a2', 'Sales agent', limit - 1)],
					},
				}),
			);

			await selectFiles([selectedFile('a.pdf', 5), selectedFile('b.pdf', 5)]);

			await waitFor(() =>
				expect(showErrorMock).toHaveBeenCalledWith(
					new Error('This upload puts Sales agent over its 1.5 GB storage limit.'),
					'Not enough storage',
				),
			);
			// The second file is not sent: the refusal holds for it too.
			expect(collectionsStore.uploadCollectionFiles).toHaveBeenCalledTimes(1);
			const [, sales] = screen.getAllByTestId('collection-agent-pill');
			expect(warningIcons(sales)).toHaveLength(1);
		});

		const refusal = (agents: ReturnType<typeof agent>[]) =>
			Object.assign(new Error('refused'), {
				meta: { limit: 'storage', scope: 'agents', limitBytes: limit, agents },
			});

		it('blocks a replace while Upload is disabled, because the replace goes through Upload', async () => {
			await setup({
				files: [file('f1', 'a.pdf', 5 * MB)],
				agents: [agent('a1', 'Support agent', limit)],
			});

			expect(screen.getByRole('button', { name: 'Upload file' })).toHaveAttribute(
				'aria-disabled',
				'true',
			);
		});

		it('replaces with a file of the same size when the agent has less room than the file, and checks only growth', async () => {
			await setup({
				files: [file('f1', 'a.pdf', 5 * MB)],
				agents: [agent('a1', 'Support agent', limit - 1 * MB)],
			});
			openAgentConfirmationModal.mockResolvedValue(MODAL_CONFIRM);
			collectionsStore.replaceCollectionFile.mockResolvedValue(file('f2', 'a.pdf', 5 * MB));
			expect(screen.getByRole('button', { name: 'Upload file' })).not.toHaveAttribute(
				'aria-disabled',
			);

			await selectFiles([selectedFile('a.pdf', 5 * MB)]);
			await waitFor(() => expect(collectionsStore.replaceCollectionFile).toHaveBeenCalledTimes(1));

			await selectFiles([selectedFile('a.pdf', 6 * MB + 1)]);
			await waitFor(() => expect(showErrorMock).toHaveBeenCalled());
			expect(collectionsStore.replaceCollectionFile).toHaveBeenCalledTimes(1);
		});

		it('tracks a selection that does not fit an agent with the agent_total_limit reason', async () => {
			await setup({ agents: [agent('a1', 'Support agent', limit - 10 * MB)] });
			mockedStore(useRootStore).pushRef = 'push-ref-1';

			await selectFiles([selectedFile('a.pdf', 6 * MB), selectedFile('b.pdf', 6 * MB)]);

			await waitFor(() =>
				expect(track).toHaveBeenCalledWith(
					TELEMETRY_EVENT.AGENTS.USER_FAILED_KNOWLEDGE_COLLECTION_UPLOAD,
					expect.objectContaining({ stage: 'client', reason: 'agent_total_limit', file_count: 2 }),
				),
			);
		});

		it('reads the agents again after a server refusal and keeps the warning on the refused agent', async () => {
			await setup({ agents: [agent('a1', 'Support agent', 1 * MB)] });
			collectionsStore.uploadCollectionFiles.mockRejectedValue(
				refusal([agent('a1', 'Support agent', limit - 1)]),
			);
			collectionsStore.listCollectionAgents.mockResolvedValue([
				agent('a1', 'Support agent', 1 * MB),
			]);

			await selectFiles([selectedFile('a.pdf', 5)]);

			await waitFor(() => expect(collectionsStore.listCollectionAgents).toHaveBeenCalledTimes(2));
			await flushPromises();
			expect(warningIcons()).toHaveLength(1);
		});

		it('reads the agents again when a later file of a selection is refused, and keeps the uploaded rows', async () => {
			await setup({ agents: [agent('a1', 'Support agent', 1 * MB)] });
			collectionsStore.uploadCollectionFiles
				.mockResolvedValueOnce([file('f1', 'a.pdf', 5)])
				.mockRejectedValueOnce(refusal([agent('a1', 'Support agent', limit - 1)]));

			await selectFiles([selectedFile('a.pdf', 5), selectedFile('b.pdf', 5)]);

			await waitFor(() => expect(collectionsStore.listCollectionAgents).toHaveBeenCalledTimes(2));
			await flushPromises();
			expect(fileNames()).toEqual(['a.pdf']);
			expect(warningIcons()).toHaveLength(1);
		});

		it('neither marks the agents nor shows the message of a refusal that ends after the page opens a different collection', async () => {
			const rendered = await setup({ agents: [agent('a1', 'Support agent', 1 * MB)] });
			const upload = Promise.withResolvers<KnowledgeCollectionFileDto[]>();
			collectionsStore.uploadCollectionFiles.mockReturnValue(upload.promise);
			await selectFiles([selectedFile('a.pdf', 5)]);

			collectionsStore.getCollection.mockResolvedValue(
				collectionDto({ id: 'c2', name: 'Legal', description: '' }),
			);
			await rendered.rerender({ collectionId: 'c2' });
			await flushPromises();
			upload.reject(refusal([agent('a1', 'Support agent', limit - 1)]));
			await flushPromises();

			expect(warningIcons()).toHaveLength(0);
			expect(showErrorMock).not.toHaveBeenCalled();
		});

		it('reads the agents again after a replace falls back to a new upload', async () => {
			await setup({
				files: [file('f1', 'Refund policy.pdf')],
				agents: [agent('a1', 'Support agent', 1 * MB)],
			});
			openAgentConfirmationModal.mockResolvedValue(MODAL_CONFIRM);
			collectionsStore.replaceCollectionFile.mockRejectedValue(
				new ResponseError('Knowledge file not found', { httpStatusCode: 404 }),
			);
			collectionsStore.listCollectionFiles.mockResolvedValue({
				count: 0,
				totalSizeBytes: 0,
				data: [],
			});
			collectionsStore.uploadCollectionFiles.mockResolvedValue([file('f3', 'Refund policy.pdf')]);

			await selectFiles([selectedFile('Refund policy.pdf')]);

			await waitFor(() => expect(collectionsStore.uploadCollectionFiles).toHaveBeenCalled());
			await waitFor(() => expect(collectionsStore.listCollectionAgents).toHaveBeenCalledTimes(2));
		});
	});
});
