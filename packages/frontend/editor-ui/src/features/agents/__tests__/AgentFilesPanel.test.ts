import { beforeEach, describe, it, expect, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import userEvent from '@testing-library/user-event';
import { screen } from '@testing-library/vue';
import { n8nHtml } from '@n8n/design-system';
import type { AgentFileDto, KnowledgeCollectionFileDto } from '@n8n/api-types';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { ComponentProps } from 'vue-component-type-helpers';

import AgentFilesPanel from '../components/AgentFilesPanel.vue';
import { AgentModalTestStub } from '@/features/agents/__tests__/utils/AgentModalTestStub';

const track = vi.fn();
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));
vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ pushRef: 'session-xyz' }),
}));
const loadFileContent = vi.fn();

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, string | number> }) => {
			if (key === 'agents.builder.files.size.bytes') {
				return `${options?.interpolate?.bytes} B`;
			}
			if (key === 'agents.builder.files.size.kilobytes') {
				return `${options?.interpolate?.kilobytes} KB`;
			}
			if (key === 'agents.builder.files.size.megabytes') {
				return `${options?.interpolate?.megabytes} MB`;
			}
			return key;
		},
	}),
}));

const actionDropdownStub = {
	name: 'ActionDropdown',
	template:
		'<button data-testid="agent-files-actions" @click="$emit(\'select\', \'delete\')"></button>',
	props: ['items', 'disabled', 'activatorIcon'],
	emits: ['select'],
};

function mountPanel(
	props: Partial<ComponentProps<typeof AgentFilesPanel>> = {},
	options: { attachTo?: HTMLElement } = {},
) {
	return mount(AgentFilesPanel, {
		props: {
			agentId: 'agent-1',
			files: [] as AgentFileDto[],
			loadFileContent,
			...props,
		},
		global: {
			directives: { n8nHtml },
			stubs: {
				N8nActionDropdown: actionDropdownStub,
				ActionDropdown: actionDropdownStub,
				AgentModal: AgentModalTestStub,
				I18nT: { template: '<span><slot name="time" /></span>' },
			},
		},
		...options,
	});
}

const file: AgentFileDto = {
	id: 'file-1',
	agentId: 'agent-1',
	fileName: 'runbook.pdf',
	mimeType: 'application/pdf',
	fileSizeBytes: 1024,
	createdAt: '2025-06-01T10:00:00.000Z',
};

describe('AgentFilesPanel', () => {
	beforeEach(() => vi.clearAllMocks());

	it('enables the upload button with the normal upload tooltip when files exist', () => {
		const wrapper = mountPanel({ files: [file] });

		const uploadButton = wrapper.find('[data-testid="agent-files-upload"]');
		expect(uploadButton.attributes('disabled')).toBeUndefined();
		expect(uploadButton.attributes('aria-label')).toBe('agents.builder.files.addFile');
		expect(wrapper.findComponent({ name: 'N8nEmptyState' }).exists()).toBe(false);
	});

	it('shows the normal empty-state message', () => {
		const wrapper = mountPanel({ files: [] });

		expect(wrapper.text()).toContain('agents.builder.files.empty');
	});

	it.each([
		{ state: 'empty', files: [], selection: [] },
		{ state: 'populated', files: [file], selection: [new File(['Notes'], 'notes.txt')] },
	])(
		'tracks the $state picker click with the agent id by default, not file selection or cancellation',
		async ({ files, selection }) => {
			const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click');
			try {
				const wrapper = mountPanel({ files });
				expect(track).not.toHaveBeenCalled();
				if (files.length > 0) {
					await wrapper.get('[data-testid="agent-files-upload"]').trigger('click');
				} else {
					await wrapper.get('[data-testid="agent-files-empty-upload"]').trigger('click');
				}
				expect(track).toHaveBeenCalledExactlyOnceWith(
					TELEMETRY_EVENT.AGENTS.USER_CLICKED_KNOWLEDGE_UPLOAD,
					{ agent_id: 'agent-1', push_ref: 'session-xyz' },
				);
				const input = wrapper.get('input[type="file"]');
				Object.defineProperty(input.element, 'files', { value: selection });
				await input.trigger('change');

				expect(clickSpy).toHaveBeenCalledOnce();
				expect(track).toHaveBeenCalledExactlyOnceWith(
					TELEMETRY_EVENT.AGENTS.USER_CLICKED_KNOWLEDGE_UPLOAD,
					{ agent_id: 'agent-1', push_ref: 'session-xyz' },
				);
				if (selection.length > 0) {
					expect(wrapper.emitted('upload-files')).toEqual([[selection]]);
				} else {
					expect(wrapper.emitted('upload-files')).toBeUndefined();
				}
			} finally {
				clickSpy.mockRestore();
			}
		},
	);

	it.each([
		{ disabled: true },
		{ loading: true },
		{ uploading: true },
		{ deletingFileId: 'file-1' },
	])('does not track disabled upload controls with %j', async (overrides) => {
		const empty = mountPanel(overrides);
		const populated = mountPanel({ files: [file], ...overrides });
		if ('loading' in overrides) {
			expect(empty.findComponent({ name: 'N8nEmptyState' }).exists()).toBe(false);
			expect(populated.find('[data-testid="agent-files-upload"]').exists()).toBe(false);
			expect(track).not.toHaveBeenCalled();
			return;
		}
		const emptyUpload = empty.get('[data-testid="agent-files-empty-upload"]');
		expect(emptyUpload.attributes('disabled')).toBeDefined();
		await emptyUpload.trigger('click');

		expect(
			populated.get('[data-testid="agent-files-upload"]').attributes('disabled'),
		).toBeDefined();
		populated.findComponent({ name: 'N8nButton' }).vm.$emit('click');
		expect(track).not.toHaveBeenCalled();
	});

	it('shows the add action when files exist', () => {
		const wrapper = mountPanel({ files: [file] });

		const uploadButton = wrapper.findComponent({ name: 'N8nButton' });
		expect(uploadButton.props('variant')).toBe('ghost');
		expect(uploadButton.props('icon')).toBe('plus');
	});

	it('renders uploaded files as table rows with owner, type, size, and date metadata', () => {
		const wrapper = mountPanel({ files: [file] });

		expect(wrapper.find('[data-testid="agent-files-list-row"]').exists()).toBe(true);
		expect(wrapper.find('[data-testid="agent-file-name"]').text()).toBe('runbook.pdf');
		expect(wrapper.find('[data-testid="agent-file-origin-pill"]').text()).toContain(
			'agents.builder.files.origin.user',
		);
		expect(wrapper.find('[data-testid="agent-file-type"]').text()).toBe(
			'agents.builder.files.type.pdf',
		);
		expect(wrapper.find('[data-testid="agent-file-size"]').text()).toBe('1.0 KB');
		expect(wrapper.find('[data-testid="agent-file-created-at"]').text()).toContain('2025');
	});

	it('emits delete-file from the row action menu, without opening the file', async () => {
		const wrapper = mountPanel({ files: [file] });

		await wrapper.find('[data-testid="agent-files-actions"]').trigger('click');
		await flushPromises();

		expect(wrapper.emitted('delete-file')).toEqual([[file]]);
		expect(loadFileContent).not.toHaveBeenCalled();
		expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
	});

	describe('file viewer', () => {
		const viewedText = (wrapper: ReturnType<typeof mountPanel>) =>
			wrapper.get('[data-testid="agent-knowledge-file-content"]').text();

		beforeEach(() => {
			loadFileContent.mockResolvedValue({ content: 'Step 1: restart', truncated: false });
		});

		it('shows the text of a file when its row is clicked', async () => {
			const wrapper = mountPanel({ files: [file] });

			await wrapper.get('[data-testid="agent-files-list-row"]').trigger('click');
			await flushPromises();

			expect(loadFileContent).toHaveBeenCalledExactlyOnceWith(file);
			expect(viewedText(wrapper)).toBe('Step 1: restart');
		});

		it('opens a file once from its name', async () => {
			const wrapper = mountPanel({ files: [file] });

			await wrapper.get('[data-testid="agent-file-name"]').trigger('click');
			await flushPromises();

			expect(loadFileContent).toHaveBeenCalledTimes(1);
			expect(viewedText(wrapper)).toBe('Step 1: restart');
		});

		it('opens a file with Tab and Enter', async () => {
			const wrapper = mountPanel({ files: [file] }, { attachTo: document.body });

			await userEvent.tab();
			await userEvent.keyboard('{Enter}');
			await flushPromises();

			expect(viewedText(wrapper)).toBe('Step 1: restart');
			wrapper.unmount();
		});

		it('asks the host to delete the viewed file, and closes when the file leaves the list', async () => {
			const wrapper = mountPanel({ files: [file] });
			await wrapper.get('[data-testid="agent-files-list-row"]').trigger('click');
			await flushPromises();

			await wrapper.get('[data-testid="agent-knowledge-file-delete"]').trigger('click');

			expect(wrapper.emitted('delete-file')).toEqual([[file]]);
			expect(wrapper.find('[role="dialog"]').exists()).toBe(true);

			await wrapper.setProps({ files: [] });

			expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
		});

		it('lets a user who cannot change the agent read a file, without Delete file', async () => {
			const wrapper = mountPanel({ files: [file], disabled: true });

			await wrapper.get('[data-testid="agent-files-list-row"]').trigger('click');
			await flushPromises();

			expect(viewedText(wrapper)).toBe('Step 1: restart');
			expect(wrapper.find('[data-testid="agent-knowledge-file-delete"]').exists()).toBe(false);
		});
	});

	describe('collection source', () => {
		const { agentId: _agentId, ...fileFields } = file;
		const collectionFile: KnowledgeCollectionFileDto = { ...fileFields, collectionId: 'c1' };

		it('shows no origin badge and does not track the upload click', async () => {
			const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
			const wrapper = mountPanel({
				source: 'collection',
				agentId: undefined,
				files: [collectionFile],
			});

			await wrapper.get('[data-testid="agent-files-upload"]').trigger('click');

			expect(wrapper.find('[data-testid="agent-file-origin"]').exists()).toBe(false);
			expect(clickSpy).toHaveBeenCalledOnce();
			expect(track).not.toHaveBeenCalled();
			clickSpy.mockRestore();
		});

		it('does not track the upload click of an agent without an id', async () => {
			const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
			const wrapper = mountPanel({ agentId: undefined, files: [file] });

			await wrapper.get('[data-testid="agent-files-upload"]').trigger('click');

			expect(clickSpy).toHaveBeenCalledOnce();
			expect(track).not.toHaveBeenCalled();
			clickSpy.mockRestore();
		});

		it('shows the collection empty text', () => {
			const wrapper = mountPanel({ source: 'collection', agentId: undefined });

			expect(wrapper.text()).toContain('settings.context.collections.files.empty');
			expect(wrapper.text()).toContain('settings.context.collections.files.emptyDescription');
		});
	});

	describe('read-only', () => {
		beforeEach(() => {
			loadFileContent.mockResolvedValue({ content: 'Step 1: restart', truncated: false });
		});

		it('opens a file from its row, with no upload and no delete', async () => {
			const wrapper = mountPanel({ files: [file], readOnly: true });

			await wrapper.get('[data-testid="agent-files-list-row"]').trigger('click');
			await flushPromises();

			expect(wrapper.get('[data-testid="agent-knowledge-file-content"]').text()).toBe(
				'Step 1: restart',
			);
			expect(wrapper.find('[data-testid="agent-knowledge-file-delete"]').exists()).toBe(false);
			expect(wrapper.find('[data-testid="agent-files-actions"]').exists()).toBe(false);
			expect(wrapper.find('[data-testid="agent-files-upload"]').exists()).toBe(false);
			expect(wrapper.find('input[type="file"]').exists()).toBe(false);
		});

		it('shows an empty state with no button and no description', () => {
			const wrapper = mountPanel({ readOnly: true });

			expect(wrapper.text()).toContain('agents.builder.files.empty');
			expect(wrapper.text()).not.toContain('agents.builder.files.emptyDescription');
			expect(wrapper.find('button').exists()).toBe(false);
		});
	});

	it('offers no Delete file in the viewer while an upload runs', async () => {
		loadFileContent.mockResolvedValue({ content: 'Step 1: restart', truncated: false });
		const wrapper = mountPanel({ files: [file], uploading: true });

		await wrapper.get('[data-testid="agent-files-list-row"]').trigger('click');
		await flushPromises();

		expect(wrapper.get('[data-testid="agent-knowledge-file-content"]').text()).toBe(
			'Step 1: restart',
		);
		expect(wrapper.find('[data-testid="agent-knowledge-file-delete"]').exists()).toBe(false);
	});

	describe('upload disabled reason', () => {
		it.each([
			{ state: 'empty', files: [], testId: 'agent-files-empty-upload' },
			{ state: 'populated', files: [file], testId: 'agent-files-upload' },
		])(
			'disables the $state upload, keeps it focusable and shows the reason',
			async ({ files, testId }) => {
				const wrapper = mountPanel(
					{ files, uploadDisabledReason: 'Needs a code sandbox' },
					{ attachTo: document.body },
				);

				const upload = wrapper.get(`[data-testid="${testId}"]`);
				expect(upload.attributes('aria-disabled')).toBe('true');
				expect(upload.attributes('disabled')).toBeUndefined();
				expect(wrapper.get(`[id="${upload.attributes('aria-describedby')}"]`).text()).toBe(
					'Needs a code sandbox',
				);
				await userEvent.hover(upload.element);
				expect(await screen.findAllByText('Needs a code sandbox')).not.toHaveLength(0);
				wrapper.unmount();
			},
		);
	});
});
