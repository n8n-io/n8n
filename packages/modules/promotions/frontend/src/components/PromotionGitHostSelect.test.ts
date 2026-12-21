import type {
	PromotionBranchListPublicDto,
	PromotionRepository,
	PromotionRepositoryListPublicDto,
} from '@n8n/api-types';
import { DEBOUNCE_TIME } from '@n8n/frontend-constants/durations';
import { createComponentRenderer, useUserEventTimers } from '@n8n/frontend-test-utils';
import { createTestingPinia } from '@pinia/testing';
import { flushPromises } from '@vue/test-utils';
import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';

import type * as PromotionsApi from '../promotionsSettings.api';
import PromotionGitHostSelect from './PromotionGitHostSelect.vue';

const api = vi.hoisted(() => ({
	fetchPromotionRepositories: vi.fn<typeof PromotionsApi.fetchPromotionRepositories>(),
	fetchPromotionBranches: vi.fn<typeof PromotionsApi.fetchPromotionBranches>(),
}));
vi.mock('../promotionsSettings.api', () => api);

const repository: PromotionRepository = {
	id: '42',
	name: 'Workflows',
	fullPath: 'team/workflows',
	remoteUrl: 'https://gitlab.example.com/team/workflows.git',
	defaultBranch: 'main',
};
const otherRepository: PromotionRepository = {
	...repository,
	id: '43',
	name: 'Other',
	fullPath: 'team/other',
	remoteUrl: 'https://gitlab.example.com/team/other.git',
};

const renderSelect = createComponentRenderer(PromotionGitHostSelect, {
	props: { modelValue: '', providerId: 'gitlab-1', kind: 'repository', inputId: 'repository' },
});

beforeEach(() => {
	vi.resetAllMocks();
	createTestingPinia();
	api.fetchPromotionRepositories.mockResolvedValue({ data: [repository], nextCursor: null });
	api.fetchPromotionBranches.mockResolvedValue({
		data: [{ name: 'main', isDefault: true }],
		nextCursor: null,
	});
});

it('ignores an old provider response while the current provider is still loading', async () => {
	let resolveOld!: (page: PromotionRepositoryListPublicDto) => void;
	let resolveCurrent!: (page: PromotionRepositoryListPublicDto) => void;
	api.fetchPromotionRepositories
		.mockReturnValueOnce(
			new Promise((resolve) => {
				resolveOld = resolve;
			}),
		)
		.mockReturnValueOnce(
			new Promise((resolve) => {
				resolveCurrent = resolve;
			}),
		);
	const { rerender } = renderSelect();
	await rerender({ providerId: 'gitlab-2' });
	await waitFor(() => expect(api.fetchPromotionRepositories).toHaveBeenCalledTimes(2));
	resolveOld({ data: [repository], nextCursor: 'stale-page' });
	await flushPromises();
	await userEvent.click(screen.getByRole('combobox'));
	expect(await screen.findByRole('status', { name: 'Loading' })).toBeVisible();
	expect(screen.queryByText('team/workflows')).not.toBeInTheDocument();
	resolveCurrent({ data: [otherRepository], nextCursor: null });
	expect(await screen.findByText('team/other')).toBeInTheDocument();
	expect(screen.queryByText('team/workflows')).not.toBeInTheDocument();
	expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
});

it('shows a saved selection outside discovery results by its label and clears empty-search feedback on reselection', async () => {
	const user = userEvent.setup(useUserEventTimers());
	api.fetchPromotionRepositories.mockResolvedValue({ data: [otherRepository], nextCursor: 'next' });
	const { emitted } = renderSelect({
		props: { modelValue: repository.remoteUrl, selectedLabel: repository.fullPath },
	});
	await flushPromises();
	expect(screen.getByRole('combobox')).toHaveValue(repository.fullPath);
	expect(api.fetchPromotionRepositories).toHaveBeenCalledExactlyOnceWith(
		expect.anything(),
		'gitlab-1',
		{ search: undefined, limit: 25 },
	);
	expect(emitted('selected')).toBeUndefined();
	expect(emitted('update:modelValue')).toBeUndefined();
	expect(screen.queryByRole('alert')).not.toBeInTheDocument();
	api.fetchPromotionRepositories.mockResolvedValue({ data: [], nextCursor: null });
	await user.type(screen.getByRole('combobox'), 'team');
	await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH);
	expect(screen.getByRole('status')).toHaveTextContent('No repositories found');
	await user.click(screen.getByRole('option', { name: repository.fullPath }));
	await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH);
	expect(api.fetchPromotionRepositories).toHaveBeenCalledTimes(3);
	expect(screen.getByRole('combobox')).toHaveValue(repository.fullPath);
	expect(screen.queryByText('Results for “team”')).not.toBeInTheDocument();
	expect(screen.queryByText(/No repositories found/)).not.toBeInTheDocument();
});

describe.each(['repository', 'branch'] as const)('filtered %s discovery', (kind) => {
	const requests = () =>
		(kind === 'repository'
			? api.fetchPromotionRepositories.mock.calls
			: api.fetchPromotionBranches.mock.calls
		).map((args) => args.at(-1));

	const renderPicker = (onClick: () => void) =>
		renderSelect({
			props: { kind, repositoryId: kind === 'branch' ? 'team/workflows' : undefined },
			attrs: { onClick },
		});

	it('loads up to 25 matches and keeps search and selection through a retry', async () => {
		const user = userEvent.setup(useUserEventTimers());
		api.fetchPromotionRepositories
			.mockResolvedValueOnce({ data: [repository], nextCursor: 'unfiltered-next' })
			.mockRejectedValueOnce(new Error('GitLab is unavailable.'))
			.mockResolvedValueOnce({
				data: [repository, otherRepository],
				nextCursor: 'filtered-next',
			});
		api.fetchPromotionBranches
			.mockResolvedValueOnce({
				data: [{ name: 'main', isDefault: true }],
				nextCursor: 'unfiltered-next',
			})
			.mockRejectedValueOnce(new Error('GitLab is unavailable.'))
			.mockResolvedValueOnce({
				data: [
					{ name: 'team/main', isDefault: false },
					{ name: 'team/other', isDefault: false },
				],
				nextCursor: 'filtered-next',
			});
		const onClick = vi.fn();
		const { emitted } = renderPicker(onClick);
		await flushPromises();
		expect(requests()).toHaveLength(1);
		const input = screen.getByRole('combobox');
		expect(input).toHaveAttribute(
			'placeholder',
			kind === 'repository' ? 'Search or select a repository' : 'Search or select a branch',
		);
		expect(requests()[0]).toEqual({ search: undefined, limit: 25 });
		await user.type(input, 'team');
		await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH);
		expect(requests()).toHaveLength(2);
		expect(requests()[1]).toEqual({ search: 'team', limit: 25 });
		onClick.mockClear();
		await user.click(screen.getByRole('button', { name: 'Retry' }));
		await flushPromises();
		expect(requests()).toHaveLength(3);
		expect(requests()[2]).toEqual({ search: 'team', limit: 25 });
		expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
		expect(onClick).not.toHaveBeenCalled();
		expect(screen.getByRole('combobox')).toHaveValue('');
		expect(screen.getByRole('status')).toHaveTextContent('Results for “team”');
		await user.click(screen.getByRole('combobox'));
		expect(requests()).toHaveLength(3);
		expect(
			screen.getAllByRole('option', {
				name: kind === 'repository' ? 'team/workflows' : 'team/main',
			}),
		).toHaveLength(1);
		await user.click(screen.getByRole('option', { name: 'team/other' }));
		expect(emitted('update:modelValue')).toEqual([
			[kind === 'repository' ? otherRepository.remoteUrl : 'team/other'],
		]);
		expect(emitted('selected')).toEqual(kind === 'repository' ? [[otherRepository]] : undefined);
		expect(screen.queryByText('Results for “team”')).not.toBeInTheDocument();
	});
});

it('uses native Tab order to leave the picker without a pagination action', async () => {
	api.fetchPromotionRepositories.mockResolvedValue({ data: [repository], nextCursor: 'next' });
	const { container } = renderSelect();
	container.insertAdjacentHTML('beforeend', '<button type="button">After picker</button>');
	await flushPromises();
	await userEvent.click(screen.getByRole('combobox'));
	await userEvent.tab();
	expect(screen.getByRole('button', { name: 'After picker' })).toHaveFocus();
	expect(api.fetchPromotionRepositories).toHaveBeenCalledTimes(1);
});

it('shows one retry action for an initial failure and then an empty result', async () => {
	api.fetchPromotionRepositories
		.mockRejectedValueOnce(new Error('GitLab is unavailable.'))
		.mockResolvedValueOnce({ data: [], nextCursor: null });
	renderSelect();
	await screen.findByRole('alert');
	const input = screen.getByRole('combobox');
	await userEvent.click(input);
	expect(input).toHaveAttribute('aria-expanded', 'false');
	expect(screen.queryByText(/No repositories found/)).not.toBeInTheDocument();
	expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
	await userEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' }));
	await waitFor(() => expect(api.fetchPromotionRepositories).toHaveBeenCalledTimes(2));
	await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
	await waitFor(() =>
		expect(screen.getByRole('status')).toHaveTextContent('No repositories found'),
	);
});

it('keeps the previous results in the list while a new search loads', async () => {
	const user = userEvent.setup(useUserEventTimers());
	let finishSearch: (page: PromotionRepositoryListPublicDto) => void = () => {};
	api.fetchPromotionRepositories
		.mockResolvedValueOnce({ data: [repository], nextCursor: null })
		.mockReturnValueOnce(
			new Promise<PromotionRepositoryListPublicDto>((resolve) => {
				finishSearch = resolve;
			}),
		);
	renderSelect();
	await flushPromises();

	await user.type(screen.getByRole('combobox'), 'team');
	await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH);

	expect(api.fetchPromotionRepositories).toHaveBeenCalledTimes(2);
	expect(screen.getByRole('option', { name: 'team/workflows' })).toBeInTheDocument();
	expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();

	finishSearch({ data: [otherRepository], nextCursor: null });
	await flushPromises();

	expect(screen.getByRole('option', { name: 'team/other' })).toBeInTheDocument();
	expect(screen.queryByRole('option', { name: 'team/workflows' })).not.toBeInTheDocument();
});

it('keeps loaded results visible while a search for a term outside them loads', async () => {
	const user = userEvent.setup(useUserEventTimers());
	let finishSearch: (page: PromotionRepositoryListPublicDto) => void = () => {};
	api.fetchPromotionRepositories
		.mockResolvedValueOnce({ data: [repository], nextCursor: null })
		.mockReturnValueOnce(
			new Promise<PromotionRepositoryListPublicDto>((resolve) => {
				finishSearch = resolve;
			}),
		);
	renderSelect();
	await flushPromises();

	// The term matches none of the loaded labels, so a local filter would hide them.
	await user.type(screen.getByRole('combobox'), 'sprint');
	await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH);

	expect(screen.getByRole('option', { name: 'team/workflows' })).toBeInTheDocument();
	expect(screen.queryByText('No repositories found')).not.toBeInTheDocument();

	finishSearch({ data: [otherRepository], nextCursor: null });
	await flushPromises();

	expect(screen.getByRole('option', { name: 'team/other' })).toBeInTheDocument();
});

it('clears the previous results when a search fails', async () => {
	const user = userEvent.setup(useUserEventTimers());
	let failSearch: (error: Error) => void = () => {};
	api.fetchPromotionRepositories
		.mockResolvedValueOnce({ data: [repository], nextCursor: null })
		.mockReturnValueOnce(
			new Promise<PromotionRepositoryListPublicDto>((_resolve, reject) => {
				failSearch = reject;
			}),
		);
	renderSelect();
	await flushPromises();

	await user.type(screen.getByRole('combobox'), 'sprint');
	await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH);

	expect(screen.getByRole('option', { name: 'team/workflows' })).toBeInTheDocument();

	failSearch(new Error('GitLab is unavailable.'));
	await flushPromises();

	expect(screen.getByRole('alert')).toHaveTextContent('GitLab is unavailable.');
	expect(screen.queryByRole('option', { name: 'team/workflows' })).not.toBeInTheDocument();
	expect(screen.queryByText(/No repositories found/)).not.toBeInTheDocument();
});

// Regression tests for LIGO-1660: handle Branch search errors and empty state inline.
describe('branch search inline errors and empty state (LIGO-1660)', () => {
	function renderBranchSelect(modelValue = 'main') {
		return renderSelect({
			props: {
				modelValue,
				kind: 'branch',
				repositoryId: 'team/workflows',
				inputId: 'branch',
			},
		});
	}

	function getDropdown(input: HTMLElement): HTMLElement {
		const controlsId = input.getAttribute('aria-controls');
		const listbox = controlsId ? document.getElementById(controlsId) : null;
		const dropdown = listbox?.closest<HTMLElement>('.el-select-dropdown') ?? listbox;
		if (!dropdown) throw new Error('Expected branch dropdown to be rendered');
		return dropdown;
	}

	it('blocks branch searches over 255 characters inline, keeps the query, and resumes searching once shortened', async () => {
		const user = userEvent.setup(useUserEventTimers());
		const validQuery = 'a'.repeat(255);
		const longQuery = `${validQuery}b`;
		api.fetchPromotionBranches
			.mockResolvedValueOnce({
				data: [{ name: 'main', isDefault: true }],
				nextCursor: null,
			})
			.mockResolvedValueOnce({
				data: [{ name: validQuery, isDefault: false }],
				nextCursor: null,
			});

		renderBranchSelect();
		await flushPromises();
		expect(api.fetchPromotionBranches).toHaveBeenCalledTimes(1);

		const input = screen.getByRole('combobox');
		await user.click(input);
		await user.clear(input);
		await user.paste(longQuery);
		await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH);
		await flushPromises();

		const dropdown = getDropdown(input);
		const validationMessage = within(dropdown).getByText('Search must be 255 characters or fewer.');
		expect(api.fetchPromotionBranches).toHaveBeenCalledTimes(1);
		expect(input).toHaveValue(longQuery);
		expect(validationMessage).toBeVisible();
		expect(input).toHaveAttribute('aria-invalid', 'true');
		const describedBy = input.getAttribute('aria-describedby');
		expect(describedBy).toBe('branch-validation-error');
		expect(document.getElementById(describedBy!)).toHaveTextContent(
			'Search must be 255 characters or fewer.',
		);
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
		expect(within(dropdown).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();

		await user.keyboard('{Backspace}');
		await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH);
		await flushPromises();

		expect(api.fetchPromotionBranches).toHaveBeenCalledTimes(2);
		expect(api.fetchPromotionBranches).toHaveBeenLastCalledWith(
			expect.anything(),
			'gitlab-1',
			'team/workflows',
			{ search: validQuery, limit: 25 },
		);
		expect(
			within(dropdown).queryByText('Search must be 255 characters or fewer.'),
		).not.toBeInTheDocument();
		expect(input).not.toHaveAttribute('aria-invalid');
		expect(input).not.toHaveAttribute('aria-describedby');
		expect(within(dropdown).getByRole('option', { name: validQuery })).toBeInTheDocument();
	});

	it('shows branch search request errors inline inside the dropdown with retry', async () => {
		const user = userEvent.setup(useUserEventTimers());
		api.fetchPromotionBranches
			.mockResolvedValueOnce({
				data: [{ name: 'main', isDefault: true }],
				nextCursor: null,
			})
			.mockRejectedValueOnce(new Error('GitLab is not available. Try again later.'))
			.mockResolvedValueOnce({
				data: [{ name: 'broken-fix', isDefault: false }],
				nextCursor: null,
			});

		renderBranchSelect();
		await flushPromises();

		const input = screen.getByRole('combobox');
		await user.click(input);
		await user.clear(input);
		await user.type(input, 'broken');
		await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH);
		await flushPromises();

		const dropdown = getDropdown(input);
		expect(within(dropdown).getByText("Couldn't load branches. Try again.")).toBeVisible();
		expect(screen.queryByText('GitLab is not available. Try again later.')).not.toBeInTheDocument();
		expect(
			screen.queryAllByRole('alert').filter((alert) => !dropdown.contains(alert)),
		).toHaveLength(0);

		await user.click(within(dropdown).getByRole('button', { name: 'Retry' }));
		await flushPromises();
		expect(api.fetchPromotionBranches).toHaveBeenCalledTimes(3);
		expect(within(dropdown).getByRole('option', { name: 'broken-fix' })).toBeInTheDocument();
	});

	it('truncates long queries in the search results hint with an ellipsis', async () => {
		const user = userEvent.setup(useUserEventTimers());
		const longQuery = `feature/${'a'.repeat(192)}`;
		api.fetchPromotionBranches
			.mockResolvedValueOnce({
				data: [{ name: 'main', isDefault: true }],
				nextCursor: null,
			})
			.mockResolvedValueOnce({
				data: [{ name: longQuery, isDefault: false }],
				nextCursor: null,
			});

		renderBranchSelect();
		await flushPromises();

		const input = screen.getByRole('combobox');
		await user.click(input);
		await user.clear(input);
		await user.paste(longQuery);
		await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH);
		await flushPromises();

		const hints = screen.getAllByText(/Results for “/);
		expect(hints.length).toBeGreaterThan(0);
		for (const hint of hints) {
			expect(hint.textContent).not.toContain(longQuery);
			expect(hint.textContent).toMatch(/…|\.\.\./);
		}
	});

	it('shows a one-line empty state inside the dropdown when a branch search returns no results', async () => {
		const user = userEvent.setup(useUserEventTimers());
		api.fetchPromotionBranches
			.mockResolvedValueOnce({
				data: [{ name: 'main', isDefault: true }],
				nextCursor: null,
			})
			.mockResolvedValueOnce({
				data: [],
				nextCursor: null,
			});

		renderBranchSelect();
		await flushPromises();

		const input = screen.getByRole('combobox');
		await user.click(input);
		await user.clear(input);
		await user.type(input, 'dev');
		await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH);
		await flushPromises();

		const dropdown = getDropdown(input);
		expect(
			within(dropdown).getByText(
				"Couldn't find branches “dev”. Try another search or create a branch in GitLab.",
			),
		).toBeVisible();
		expect(screen.queryByText(/Results for/)).not.toBeInTheDocument();
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
	});

	it('opens the branch dropdown to show an inline error and retry when the initial load fails', async () => {
		api.fetchPromotionBranches
			.mockRejectedValueOnce(new Error('GitLab 503'))
			.mockResolvedValueOnce({
				data: [{ name: 'main', isDefault: true }],
				nextCursor: null,
			});

		renderBranchSelect('');
		await flushPromises();

		const input = screen.getByRole('combobox');
		await userEvent.click(input);
		const dropdown = getDropdown(input);
		expect(within(dropdown).getByRole('alert')).toHaveTextContent(
			"Couldn't load branches. Try again.",
		);
		expect(input).not.toHaveAttribute('aria-invalid');
		expect(screen.queryByText('GitLab 503')).not.toBeInTheDocument();

		await userEvent.click(within(dropdown).getByRole('button', { name: 'Retry' }));
		await flushPromises();
		expect(api.fetchPromotionBranches).toHaveBeenCalledTimes(2);
		expect(within(dropdown).getByRole('option', { name: 'main' })).toBeInTheDocument();
	});

	it('clears a stale zero-result branch search when the dropdown closes and shows options on reopen', async () => {
		const user = userEvent.setup(useUserEventTimers());
		api.fetchPromotionBranches
			.mockResolvedValueOnce({
				data: [
					{ name: 'main', isDefault: true },
					{ name: 'release', isDefault: false },
				],
				nextCursor: null,
			})
			.mockResolvedValueOnce({ data: [], nextCursor: null })
			.mockResolvedValueOnce({
				data: [
					{ name: 'main', isDefault: true },
					{ name: 'release', isDefault: false },
				],
				nextCursor: null,
			});

		const { container } = renderBranchSelect();
		container.insertAdjacentHTML('beforeend', '<button type="button">Outside</button>');
		await flushPromises();

		const input = screen.getByRole('combobox');
		await user.click(input);
		await user.clear(input);
		await user.type(input, 'dev');
		await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH);
		await flushPromises();

		const dropdown = getDropdown(input);
		expect(
			within(dropdown).getByText(
				"Couldn't find branches “dev”. Try another search or create a branch in GitLab.",
			),
		).toBeVisible();

		await user.click(screen.getByRole('button', { name: 'Outside' }));
		await flushPromises();

		await user.click(input);
		await flushPromises();

		expect(within(dropdown).queryByText(/Couldn't find branches/)).not.toBeInTheDocument();
		expect(within(dropdown).getByRole('option', { name: 'main' })).toBeInTheDocument();
		expect(within(dropdown).getByRole('option', { name: 'release' })).toBeInTheDocument();
	});

	it('clears a stale 255-character branch validation error when the dropdown closes', async () => {
		const user = userEvent.setup(useUserEventTimers());
		const { container } = renderBranchSelect();
		container.insertAdjacentHTML('beforeend', '<button type="button">Outside</button>');
		await flushPromises();

		const input = screen.getByRole('combobox');
		await user.click(input);
		await user.clear(input);
		await user.paste('a'.repeat(256));
		await flushPromises();

		const dropdown = getDropdown(input);
		expect(within(dropdown).getByText('Search must be 255 characters or fewer.')).toBeVisible();
		expect(input).toHaveAttribute('aria-invalid', 'true');

		await user.click(screen.getByRole('button', { name: 'Outside' }));
		await flushPromises();

		await user.click(input);
		await flushPromises();

		expect(api.fetchPromotionBranches).toHaveBeenCalledTimes(1);
		expect(input).not.toHaveAttribute('aria-invalid');
		expect(input).not.toHaveAttribute('aria-describedby');
		expect(
			within(dropdown).queryByText('Search must be 255 characters or fewer.'),
		).not.toBeInTheDocument();
		expect(within(dropdown).getByRole('option', { name: 'main' })).toBeInTheDocument();
	});

	it('resets a pending branch search when the dropdown closes so reopening shows unfiltered options', async () => {
		const user = userEvent.setup(useUserEventTimers());
		let resolvePendingSearch!: (page: PromotionBranchListPublicDto) => void;
		api.fetchPromotionBranches
			.mockResolvedValueOnce({
				data: [
					{ name: 'main', isDefault: true },
					{ name: 'release', isDefault: false },
				],
				nextCursor: null,
			})
			.mockReturnValueOnce(
				new Promise<PromotionBranchListPublicDto>((resolve) => {
					resolvePendingSearch = resolve;
				}),
			);

		const { container } = renderBranchSelect();
		container.insertAdjacentHTML('beforeend', '<button type="button">Outside</button>');
		await flushPromises();

		const input = screen.getByRole('combobox');
		await user.click(input);
		await user.clear(input);
		await user.type(input, 'dev');
		await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH);
		expect(api.fetchPromotionBranches).toHaveBeenCalledTimes(2);

		await user.click(screen.getByRole('button', { name: 'Outside' }));
		await flushPromises();

		resolvePendingSearch({
			data: [{ name: 'dev-only', isDefault: false }],
			nextCursor: null,
		});
		await flushPromises();

		await user.click(input);
		await flushPromises();

		const dropdown = getDropdown(input);
		expect(within(dropdown).queryByRole('option', { name: 'dev-only' })).not.toBeInTheDocument();
		expect(within(dropdown).getByRole('option', { name: 'main' })).toBeInTheDocument();
		expect(within(dropdown).getByRole('option', { name: 'release' })).toBeInTheDocument();
		expect(screen.queryByText(/Results for/)).not.toBeInTheDocument();
	});

	it('keeps existing repository error and Retry behavior for searches over 255 characters', async () => {
		const user = userEvent.setup(useUserEventTimers());
		const longQuery = 'a'.repeat(256);
		api.fetchPromotionRepositories
			.mockResolvedValueOnce({ data: [repository], nextCursor: null })
			.mockRejectedValueOnce(new Error('Search exceeds limit.'))
			.mockResolvedValueOnce({ data: [otherRepository], nextCursor: null });

		renderSelect();
		await flushPromises();

		const input = screen.getByRole('combobox');
		await user.click(input);
		await user.paste(longQuery);
		await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.INPUT.SEARCH);
		await flushPromises();

		expect(api.fetchPromotionRepositories).toHaveBeenCalledTimes(2);
		expect(api.fetchPromotionRepositories).toHaveBeenLastCalledWith(expect.anything(), 'gitlab-1', {
			search: longQuery,
			limit: 25,
		});
		expect(input).not.toHaveAttribute('aria-invalid');
		expect(input).not.toHaveAttribute('aria-describedby');
		expect(screen.getByRole('alert')).toHaveTextContent('Search exceeds limit.');

		await user.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' }));
		await flushPromises();

		expect(api.fetchPromotionRepositories).toHaveBeenCalledTimes(3);
		expect(api.fetchPromotionRepositories).toHaveBeenLastCalledWith(expect.anything(), 'gitlab-1', {
			search: longQuery,
			limit: 25,
		});
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
	});

	it('returns focus to the branch input when inline Retry starts without stealing focus after a slow response', async () => {
		let resolveRetry!: (page: PromotionBranchListPublicDto) => void;
		api.fetchPromotionBranches.mockRejectedValueOnce(new Error('GitLab 503')).mockReturnValueOnce(
			new Promise<PromotionBranchListPublicDto>((resolve) => {
				resolveRetry = resolve;
			}),
		);

		const { container } = renderBranchSelect('');
		container.insertAdjacentHTML('beforeend', '<button type="button">After picker</button>');
		await flushPromises();

		const input = screen.getByRole('combobox');
		await userEvent.tab();
		const dropdown = getDropdown(input);
		const retryButton = within(dropdown).getByRole('button', { name: 'Retry' });

		await userEvent.keyboard('{ArrowDown}');
		expect(retryButton).toHaveFocus();

		await userEvent.keyboard('{Enter}');
		expect(input).toHaveFocus();

		const afterPicker = screen.getByRole('button', { name: 'After picker' });
		await userEvent.click(afterPicker);
		expect(afterPicker).toHaveFocus();

		resolveRetry({
			data: [{ name: 'main', isDefault: true }],
			nextCursor: null,
		});
		await flushPromises();

		expect(afterPicker).toHaveFocus();
	});

	it('lets keyboard users reach and activate the inline Retry button with arrow keys and Escape', async () => {
		api.fetchPromotionBranches
			.mockRejectedValueOnce(new Error('GitLab 503'))
			.mockResolvedValueOnce({
				data: [{ name: 'main', isDefault: true }],
				nextCursor: null,
			});

		renderBranchSelect('');
		await flushPromises();

		const input = screen.getByRole('combobox');
		await userEvent.tab();
		expect(input).toHaveFocus();
		expect(input).toHaveAttribute('aria-expanded', 'true');

		const dropdown = getDropdown(input);
		const retryButton = within(dropdown).getByRole('button', { name: 'Retry' });

		await userEvent.keyboard('{ArrowDown}');
		expect(retryButton).toHaveFocus();
		expect(input).toHaveAttribute('aria-expanded', 'true');

		await userEvent.keyboard('{ArrowUp}');
		expect(input).toHaveFocus();

		await userEvent.keyboard('{ArrowDown}{Escape}');
		expect(input).toHaveFocus();
		expect(input).toHaveAttribute('aria-expanded', 'false');

		await userEvent.keyboard('{ArrowDown}');
		expect(input).toHaveAttribute('aria-expanded', 'true');
		await userEvent.keyboard('{ArrowDown}');
		expect(retryButton).toHaveFocus();
		await userEvent.keyboard('{Enter}');
		await flushPromises();

		expect(api.fetchPromotionBranches).toHaveBeenCalledTimes(2);
		expect(input).toHaveFocus();
		expect(within(dropdown).getByRole('option', { name: 'main' })).toBeInTheDocument();
	});

	it('retries on Enter from the branch input and leaves the picker cleanly on Tab from Retry', async () => {
		const user = userEvent.setup(useUserEventTimers());
		api.fetchPromotionBranches
			.mockRejectedValueOnce(new Error('GitLab 503'))
			.mockRejectedValueOnce(new Error('GitLab 503'))
			.mockResolvedValueOnce({
				data: [{ name: 'main', isDefault: true }],
				nextCursor: null,
			});

		const { container } = renderBranchSelect('');
		container.insertAdjacentHTML('beforeend', '<button type="button">After picker</button>');
		await flushPromises();

		const input = screen.getByRole('combobox');
		await user.click(input);
		const dropdown = getDropdown(input);

		await user.keyboard('{ArrowDown}');
		expect(within(dropdown).getByRole('button', { name: 'Retry' })).toHaveFocus();
		await user.tab();
		expect(input).toHaveAttribute('aria-expanded', 'false');
		expect(input).toHaveFocus();
		await user.tab();
		expect(screen.getByRole('button', { name: 'After picker' })).toHaveFocus();

		// Let the previous dropdown finish closing before the next interaction.
		await vi.runOnlyPendingTimersAsync();
		await user.click(input);
		await user.keyboard('{Enter}');
		await flushPromises();
		expect(api.fetchPromotionBranches).toHaveBeenCalledTimes(2);
		expect(within(dropdown).getByRole('alert')).toHaveTextContent(
			"Couldn't load branches. Try again.",
		);

		await user.keyboard('{Enter}');
		await flushPromises();
		expect(api.fetchPromotionBranches).toHaveBeenCalledTimes(3);
		expect(within(dropdown).getByRole('option', { name: 'main' })).toBeInTheDocument();
	});

	it('closes the dropdown on the first arrow click after keyboard focus and an input click', async () => {
		const { container } = renderBranchSelect();
		await flushPromises();

		const input = screen.getByRole('combobox');
		await userEvent.tab();
		expect(input).toHaveFocus();
		expect(input).toHaveAttribute('aria-expanded', 'true');

		await userEvent.click(input);
		expect(input).toHaveAttribute('aria-expanded', 'true');

		const caret = container.querySelector<HTMLElement>('.el-select__caret');
		if (!caret) throw new Error('Expected select arrow icon');
		await userEvent.click(caret);
		expect(input).toHaveAttribute('aria-expanded', 'false');
	});
});
