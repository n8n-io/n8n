import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { waitFor } from '@testing-library/vue';

import { renderComponent } from '@/__tests__/render';
import TagsDropdown from './TagsDropdown.vue';
import { MAX_TAG_NAME_LENGTH } from '../tags.constants';

/**
 * Covers the tag-name cap and the Escape/Enter handling on the combobox input.
 * WorkflowTagsDropdown.test.ts and ExecutionsFilter.test.ts both mock TagsDropdown
 * away, so neither exercises it.
 */
const ALL_TAGS = [
	{ id: '1', name: 'alpha', createdAt: '', updatedAt: '' },
	{ id: '2', name: 'beta', createdAt: '', updatedAt: '' },
];

const renderDropdown = () =>
	renderComponent(TagsDropdown, {
		pinia: createTestingPinia(),
		props: {
			placeholder: 'pick tags',
			modelValue: [],
			eventBus: null,
			allTags: ALL_TAGS,
			isLoading: false,
			tagsById: { '1': ALL_TAGS[0], '2': ALL_TAGS[1] },
		},
	});

const flush = async () => await new Promise((resolve) => setTimeout(resolve, 0));

describe('TagsDropdown - combobox input', () => {
	it('caps the tag name length on the combobox input', async () => {
		const { container } = renderDropdown();
		await flush();

		const input = container.querySelector('input');

		expect(input).not.toBeNull();
		expect(input?.getAttribute('maxlength')).toBe(String(MAX_TAG_NAME_LENGTH));
	});

	it('emits esc from the keydown listener bound to that same input', async () => {
		const { container, emitted } = renderDropdown();
		await flush();

		const input = container.querySelector('input');
		input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		await flush();

		expect(emitted().esc).toBeTruthy();
	});

	it('creates a tag on Enter instead of opening manage tags when no tags exist', async () => {
		const createTag = vi.fn().mockResolvedValue({
			id: 'tag-1',
			name: 'new-tag',
			createdAt: '',
			updatedAt: '',
		});
		const { container, emitted } = renderComponent(TagsDropdown, {
			pinia: createTestingPinia(),
			props: {
				placeholder: 'pick tags',
				modelValue: [],
				eventBus: null,
				allTags: [],
				isLoading: false,
				tagsById: {},
				createEnabled: true,
				manageEnabled: true,
				createTag,
			},
		});
		await flush();

		const input = container.querySelector<HTMLInputElement>('input')!;
		await userEvent.click(input);
		await userEvent.type(input, 'new-tag');
		await waitFor(() => {
			expect(document.querySelector('[role="listbox"]')?.textContent).toContain('new-tag');
		});

		await userEvent.keyboard('{Enter}');

		await waitFor(() => {
			expect(createTag).toHaveBeenCalledWith('new-tag');
		});
		expect(emitted()['manage-tags']).toBeUndefined();
		await waitFor(() => {
			expect(input).toHaveValue('');
		});
	});

	it('emits the selected tag id', async () => {
		const { container, emitted } = renderDropdown();
		await flush();

		const input = container.querySelector('input');
		expect(input).toBeInstanceOf(HTMLInputElement);
		if (!(input instanceof HTMLInputElement)) return;

		await userEvent.click(input);
		const option = await waitFor(() => {
			const node = [...document.querySelectorAll('[role="option"]')].find((item) =>
				item.textContent?.includes('alpha'),
			);
			expect(node).toBeInstanceOf(HTMLElement);
			return node;
		});
		if (!(option instanceof HTMLElement)) return;
		await userEvent.click(option);

		await waitFor(() => {
			expect(emitted()['update:modelValue']).toEqual([[['1']]]);
		});
	});

	it('emits the remaining ids when a tag is removed', async () => {
		const { container, emitted } = renderComponent(TagsDropdown, {
			pinia: createTestingPinia(),
			props: {
				placeholder: 'pick tags',
				modelValue: ['1', '2'],
				eventBus: null,
				allTags: ALL_TAGS,
				isLoading: false,
				tagsById: { '1': ALL_TAGS[0], '2': ALL_TAGS[1] },
			},
		});
		await flush();

		const removeButton = container.querySelector('[data-test-id="tags-input-tag"] button');
		expect(removeButton).toBeInstanceOf(HTMLButtonElement);
		if (!(removeButton instanceof HTMLButtonElement)) return;
		await userEvent.click(removeButton);

		await waitFor(() => {
			expect(emitted()['update:modelValue']?.[0]).toEqual([['2']]);
		});
	});

	it('does not emit free text when a comma ends the search', async () => {
		const { container, emitted } = renderComponent(TagsDropdown, {
			pinia: createTestingPinia(),
			props: {
				placeholder: 'pick tags',
				modelValue: [],
				eventBus: null,
				allTags: ALL_TAGS,
				isLoading: false,
				tagsById: { '1': ALL_TAGS[0], '2': ALL_TAGS[1] },
				createEnabled: false,
				manageEnabled: false,
			},
		});
		await flush();

		const input = container.querySelector('input');
		expect(input).toBeInstanceOf(HTMLInputElement);
		if (!(input instanceof HTMLInputElement)) return;
		await userEvent.click(input);
		await userEvent.type(input, 'foo,');
		await flush();

		expect(emitted()['update:modelValue'] ?? []).not.toEqual(
			expect.arrayContaining([expect.arrayContaining(['foo'])]),
		);
		expect(container.querySelector('[data-test-id="tags-input-tag"]')).toBeNull();
	});

	it('opens manage tags on Enter when that option is highlighted', async () => {
		const createTag = vi.fn();
		const { container, emitted } = renderComponent(TagsDropdown, {
			pinia: createTestingPinia(),
			props: {
				placeholder: 'pick tags',
				modelValue: [],
				eventBus: null,
				allTags: [],
				isLoading: false,
				tagsById: {},
				createEnabled: true,
				manageEnabled: true,
				createTag,
			},
		});
		await flush();

		const input = container.querySelector<HTMLInputElement>('input')!;
		await userEvent.click(input);
		await userEvent.type(input, 'new-tag');
		await waitFor(() => {
			expect(document.querySelector('[role="listbox"]')?.textContent).toContain('new-tag');
		});

		await userEvent.keyboard('{ArrowDown}');
		await waitFor(() => {
			const highlighted = document.querySelector('[role="option"][data-highlighted]');
			expect(highlighted?.textContent).toContain('Manage tags');
		});

		await userEvent.keyboard('{Enter}');

		await waitFor(() => {
			expect(emitted()['manage-tags']).toBeTruthy();
		});
		expect(createTag).not.toHaveBeenCalled();
	});

	it('closes the menu when Manage tags is chosen', async () => {
		const { container, emitted } = renderComponent(TagsDropdown, {
			pinia: createTestingPinia(),
			props: {
				placeholder: 'pick tags',
				modelValue: [],
				eventBus: null,
				allTags: ALL_TAGS,
				isLoading: false,
				tagsById: { '1': ALL_TAGS[0], '2': ALL_TAGS[1] },
				manageEnabled: true,
			},
		});
		await flush();

		const input = container.querySelector<HTMLInputElement>('input')!;
		await userEvent.click(input);
		await waitFor(() => {
			expect(document.querySelector('[role="listbox"]')?.textContent).toContain('Manage tags');
		});

		const manageOption = [...document.querySelectorAll('[role="option"]')].find((option) =>
			option.textContent?.includes('Manage tags'),
		);
		expect(manageOption).toBeInstanceOf(HTMLElement);
		await userEvent.click(manageOption as HTMLElement);

		await waitFor(() => {
			expect(emitted()['manage-tags']).toBeTruthy();
			expect(document.querySelector('[role="listbox"][data-state="open"]')).toBeNull();
		});
	});

	it('keeps the applied tag name on the chip while searching', async () => {
		const { container, getByTestId } = renderComponent(TagsDropdown, {
			pinia: createTestingPinia(),
			props: {
				placeholder: 'pick tags',
				modelValue: ['1'],
				eventBus: null,
				allTags: ALL_TAGS,
				isLoading: false,
				tagsById: { '1': ALL_TAGS[0], '2': ALL_TAGS[1] },
			},
		});
		await flush();

		const input = container.querySelector('input');
		expect(input).toBeInstanceOf(HTMLInputElement);
		if (!(input instanceof HTMLInputElement)) return;
		await userEvent.type(input, 'be');

		expect(getByTestId('tags-input-tag')).toHaveTextContent('alpha');
	});

	it('does not reopen the dropdown when a slow create finishes after close', async () => {
		let finishCreate!: (tag: {
			id: string;
			name: string;
			createdAt: string;
			updatedAt: string;
		}) => void;
		const createTag = vi.fn().mockReturnValue(
			new Promise((resolve) => {
				finishCreate = resolve;
			}),
		);
		const { container, emitted } = renderComponent(TagsDropdown, {
			pinia: createTestingPinia(),
			props: {
				placeholder: 'pick tags',
				modelValue: [],
				eventBus: null,
				allTags: [],
				isLoading: false,
				tagsById: {},
				createEnabled: true,
				manageEnabled: true,
				createTag,
			},
		});
		await flush();

		const input = container.querySelector<HTMLInputElement>('input')!;
		await userEvent.click(input);
		await userEvent.type(input, 'new-tag');
		await waitFor(() => {
			expect(document.querySelector('[role="listbox"]')?.textContent).toContain('new-tag');
		});

		await userEvent.keyboard('{Enter}');
		await waitFor(() => {
			expect(createTag).toHaveBeenCalledWith('new-tag');
		});

		const otherField = document.createElement('input');
		otherField.setAttribute('aria-label', 'workflow name');
		document.body.appendChild(otherField);
		await userEvent.click(otherField);
		await waitFor(() => {
			expect(document.querySelector('[role="listbox"]')).not.toBeInTheDocument();
		});

		finishCreate({
			id: 'tag-1',
			name: 'new-tag',
			createdAt: '',
			updatedAt: '',
		});
		await flush();
		await waitFor(() => {
			expect(emitted()['update:modelValue']).toEqual([[['tag-1']]]);
		});

		expect(document.querySelector('[role="listbox"]')).not.toBeInTheDocument();
		expect(document.activeElement).toBe(otherField);
		otherField.remove();
	});

	it('shows chosen tags only and no create action while tags are loading', async () => {
		const { container, getByTestId } = renderComponent(TagsDropdown, {
			pinia: createTestingPinia(),
			props: {
				placeholder: 'pick tags',
				modelValue: ['1'],
				eventBus: null,
				allTags: [],
				isLoading: true,
				tagsById: { '1': ALL_TAGS[0] },
				createEnabled: true,
				manageEnabled: true,
			},
		});
		await flush();

		expect(getByTestId('tags-input-tag')).toHaveTextContent('alpha');

		const input = container.querySelector('input');
		expect(input).toBeInstanceOf(HTMLInputElement);
		if (!(input instanceof HTMLInputElement)) return;
		await userEvent.click(input);

		await waitFor(() => {
			expect(document.querySelector('[role="listbox"]')).toBeInTheDocument();
		});
		expect(document.querySelector('[data-icon="circle-plus"]')).toBeNull();
		expect(document.querySelector('[data-icon="cog"]')).toBeNull();
		expect(document.querySelector('[data-test-id="tags-dropdown-message"]')).toBeNull();
	});
});
