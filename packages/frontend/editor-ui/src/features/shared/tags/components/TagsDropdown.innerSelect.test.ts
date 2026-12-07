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
	});
});
