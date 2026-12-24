import { flushPromises, mount } from '@vue/test-utils';
import { DEBOUNCE_TIME } from '@/app/constants';
import { getDebounceTime } from '@n8n/composables/useDebounce';
import type { ChangeLocationSearchResult } from '../folders.types';
import MoveToFolderDropdown from './MoveToFolderDropdown.vue';

const { fetchFolders } = vi.hoisted(() => ({ fetchFolders: vi.fn() }));

vi.mock('../folders.store', () => ({
	useFoldersStore: () => ({ fetchFoldersAvailableForMove: fetchFolders }),
}));
vi.mock('@n8n/design-system', async () => {
	const { defineComponent, ref } = await import('vue');

	return {
		N8nText: { template: '<span><slot /></span>' },
		N8nIcon: { props: ['icon'], template: '<i :data-icon="icon" />' },
		N8nCombobox: defineComponent({
			name: 'N8nCombobox',
			props: ['modelValue', 'items', 'ignoreFilter', 'teleported', 'loading', 'autoFocus', 'icon'],
			emits: ['update:modelValue', 'update:searchTerm', 'update:open'],
			setup(_, { expose }) {
				const input = ref<HTMLInputElement>();
				expose({ focusOnInput: () => input.value?.focus() });

				return { input };
			},
			template:
				'<div><input ref="input" data-testid="folder-input" /><template v-for="item in items" :key="item.value"><slot name="item-label" :item="item">{{ item.label }}</slot></template></div>',
		}),
	};
});
vi.mock('@n8n/design-system/legacy', () => ({
	N8nLoading: { template: '<div data-testid="loading" />' },
}));

const folder = (id: string, name = id): ChangeLocationSearchResult => ({
	id,
	name,
	path: ['Support', name],
	resource: 'folder',
	createdAt: '',
	updatedAt: '',
	workflowCount: 0,
	subFolderCount: 0,
});

beforeEach(() => {
	vi.resetAllMocks();
	fetchFolders.mockImplementation(() => Promise.resolve([]));
});

describe('MoveToFolderDropdown', () => {
	it.each([false, true])('applies autofocus %s after the folders load', async (autofocus) => {
		let finishLoading!: (folders: ChangeLocationSearchResult[]) => void;
		fetchFolders.mockReturnValueOnce(
			new Promise((resolve) => {
				finishLoading = resolve;
			}),
		);
		const wrapper = mount(MoveToFolderDropdown, {
			attachTo: document.body,
			props: { selectedProjectId: 'project', selectedLocation: null, autofocus },
		});

		expect(wrapper.find('[data-testid="folder-input"]').exists()).toBe(false);

		finishLoading([folder('target')]);
		await flushPromises();
		const input = wrapper.get('[data-testid="folder-input"]').element;

		expect(document.activeElement === input).toBe(autofocus);
		wrapper.unmount();
	});

	it('keeps workflow defaults and offers project root', async () => {
		const wrapper = mount(MoveToFolderDropdown, {
			props: { selectedProjectId: 'project', selectedLocation: null },
		});
		await flushPromises();

		expect(fetchFolders).toHaveBeenCalledWith(
			'project',
			undefined,
			{ name: undefined },
			'workflow',
		);
		expect(wrapper.text()).toContain('No folder (project root)');
		expect(wrapper.emitted('location:selected')?.[0]).toEqual([
			expect.objectContaining({ id: 'project', resource: 'project' }),
		]);
		expect(wrapper.findComponent({ name: 'N8nCombobox' }).props()).toMatchObject({
			ignoreFilter: true,
			teleported: true,
		});
	});

	it('uses the Agent tree, excludes the parent, and shows nested destination paths', async () => {
		fetchFolders.mockResolvedValue([folder('parent', 'Existing'), folder('target', 'Triage')]);
		const wrapper = mount(MoveToFolderDropdown, {
			props: {
				selectedProjectId: 'project',
				selectedLocation: null,
				currentFolderId: 'source',
				parentFolderId: 'parent',
				resourceType: 'agent',
				teleported: false,
			},
		});
		await flushPromises();
		const select = wrapper.findComponent({ name: 'N8nCombobox' });

		expect(fetchFolders).toHaveBeenCalledWith('project', 'source', { name: undefined }, 'agent');
		expect(wrapper.text()).not.toContain('Existing');
		expect(wrapper.text()).toContain('Support');
		expect(wrapper.text()).toContain('Triage');
		expect(select.props()).toMatchObject({
			teleported: false,
			ignoreFilter: true,
		});

		select.vm.$emit('update:modelValue', 'target');

		expect(wrapper.emitted('location:selected')?.at(-1)).toEqual([folder('target', 'Triage')]);
	});

	it('searches the same Agent tree and filters the root choice by its workflow label', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			const wrapper = mount(MoveToFolderDropdown, {
				props: { selectedProjectId: 'project', selectedLocation: null, resourceType: 'agent' },
			});
			await flushPromises();
			const select = wrapper.findComponent({ name: 'N8nCombobox' });

			await select.vm.$emit('update:searchTerm', 'Triage');
			await vi.advanceTimersByTimeAsync(getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));
			await flushPromises();

			expect(fetchFolders).toHaveBeenLastCalledWith(
				'project',
				undefined,
				{ name: 'Triage' },
				'agent',
			);
			expect(wrapper.text()).not.toContain('No folder (project root)');

			await select.vm.$emit('update:searchTerm', 'project root');
			await vi.advanceTimersByTimeAsync(getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));
			await flushPromises();

			expect(wrapper.text()).toContain('No folder (project root)');
		} finally {
			vi.useRealTimers();
		}
	});

	it('keeps the full folder list when a search debounce finishes after the menu closes', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			const selected = folder('archive', 'Archive');
			const billing = folder('billing', 'Billing');
			fetchFolders.mockImplementation(
				(_project: string, _current: string | undefined, filter?: { name?: string }) =>
					Promise.resolve(filter?.name ? [] : [billing, selected]),
			);
			const wrapper = mount(MoveToFolderDropdown, {
				props: { selectedProjectId: 'project', selectedLocation: selected },
			});
			await flushPromises();
			const select = wrapper.findComponent({ name: 'N8nCombobox' });

			await select.vm.$emit('update:open', true);
			await select.vm.$emit('update:searchTerm', 'missing');
			await select.vm.$emit('update:open', false);
			await flushPromises();
			await vi.advanceTimersByTimeAsync(getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));
			await flushPromises();

			expect(select.props('items')).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ value: 'project', label: 'No folder (project root)' }),
					expect.objectContaining({ value: 'billing', label: 'Billing' }),
					expect.objectContaining({ value: 'archive', label: 'Archive' }),
				]),
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it('keeps the selected folder label when a search with no match closes', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			const selected = folder('archive', 'Archive');
			const wrapper = mount(MoveToFolderDropdown, {
				props: { selectedProjectId: 'project', selectedLocation: selected },
			});
			await flushPromises();
			const select = wrapper.findComponent({ name: 'N8nCombobox' });

			await select.vm.$emit('update:open', true);
			await select.vm.$emit('update:searchTerm', 'missing');
			await vi.advanceTimersByTimeAsync(getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));
			await flushPromises();

			expect(select.props('items')).toEqual([]);

			await select.vm.$emit('update:open', false);
			await flushPromises();

			expect(select.props('items')).toEqual(
				expect.arrayContaining([expect.objectContaining({ value: 'archive', label: 'Archive' })]),
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it('shows no folder choices when the search matches nothing', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			const selected = folder('archive', 'Archive');
			const wrapper = mount(MoveToFolderDropdown, {
				props: { selectedProjectId: 'project', selectedLocation: selected },
			});
			await flushPromises();
			const select = wrapper.findComponent({ name: 'N8nCombobox' });

			await select.vm.$emit('update:open', true);
			await select.vm.$emit('update:searchTerm', 'missing');
			await vi.advanceTimersByTimeAsync(getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));
			await flushPromises();

			expect(select.props('items')).toEqual([]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('keeps the selected folder when the search does not return it', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			const selected = folder('archive', 'Archive');
			const wrapper = mount(MoveToFolderDropdown, {
				props: { selectedProjectId: 'project', selectedLocation: selected },
			});
			await flushPromises();
			const select = wrapper.findComponent({ name: 'N8nCombobox' });

			expect(select.props('items')).toEqual(
				expect.arrayContaining([expect.objectContaining({ value: 'archive', label: 'Archive' })]),
			);

			const callsBefore = fetchFolders.mock.calls.length;
			await select.vm.$emit('update:searchTerm', 'Archive');
			await vi.advanceTimersByTimeAsync(getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));
			await flushPromises();

			expect(fetchFolders.mock.calls.length).toBe(callsBefore);
		} finally {
			vi.useRealTimers();
		}
	});

	it('does not select the project root again after a folder choice and an empty search', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			fetchFolders.mockResolvedValue([folder('archive', 'Archive')]);
			const wrapper = mount(MoveToFolderDropdown, {
				props: { selectedProjectId: 'project', selectedLocation: null },
			});
			await flushPromises();
			const select = wrapper.findComponent({ name: 'N8nCombobox' });

			await select.vm.$emit('update:modelValue', 'archive');
			expect(wrapper.emitted('location:selected')?.at(-1)).toEqual([
				expect.objectContaining({ id: 'archive', resource: 'folder' }),
			]);

			await select.vm.$emit('update:searchTerm', '');
			await vi.advanceTimersByTimeAsync(getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));
			await flushPromises();

			const selected = wrapper.emitted('location:selected') ?? [];
			expect(selected.at(-1)).toEqual([expect.objectContaining({ id: 'archive' })]);
			const roots = selected.filter((event) => {
				const location = event[0];
				return (
					typeof location === 'object' &&
					location !== null &&
					'resource' in location &&
					location.resource === 'project'
				);
			});
			expect(roots).toHaveLength(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('discards responses from a previous project', async () => {
		let finishPrevious!: (folders: ChangeLocationSearchResult[]) => void;
		fetchFolders.mockReturnValueOnce(
			new Promise((resolve) => {
				finishPrevious = resolve;
			}),
		);
		const wrapper = mount(MoveToFolderDropdown, {
			props: { selectedProjectId: 'previous', selectedLocation: null, resourceType: 'agent' },
		});

		await wrapper.setProps({ selectedProjectId: 'current' });
		await flushPromises();
		finishPrevious([folder('old', 'Old destination')]);
		await flushPromises();

		expect(wrapper.text()).not.toContain('Old destination');
		expect(wrapper.emitted('location:selected')).toEqual([
			[expect.objectContaining({ id: 'current', resource: 'project' })],
		]);
	});

	it('reports a load failure without selecting a destination', async () => {
		const failure = new Error('Could not load folders');
		fetchFolders.mockRejectedValue(failure);
		const wrapper = mount(MoveToFolderDropdown, {
			props: { selectedProjectId: 'project', selectedLocation: null, resourceType: 'agent' },
		});
		await flushPromises();

		expect(wrapper.emitted('load:error')).toEqual([[failure]]);
		expect(wrapper.emitted('location:selected')).toBeUndefined();
		expect(wrapper.find('[data-testid="loading"]').exists()).toBe(false);
	});
});
