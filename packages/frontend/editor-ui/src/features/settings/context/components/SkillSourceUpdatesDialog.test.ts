import { createTestingPinia } from '@pinia/testing';
import { fireEvent, waitFor, within } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';
import userEvent from '@testing-library/user-event';
import { ResponseError } from '@n8n/rest-api-client';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { SkillPendingUpdate, SkillSourceListItem } from '@n8n/api-types';
import { createComponentRenderer } from '@/__tests__/render';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { Project } from '@/features/collaboration/projects/projects.types';
import { useSkillsStore } from '../skills.store';
import SkillSourceUpdatesDialog from './SkillSourceUpdatesDialog.vue';

const { showMessage } = vi.hoisted(() => ({ showMessage: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showMessage }) }));
vi.mock('@n8n/design-system', async () => {
	const actual = await vi.importActual<typeof import('@n8n/design-system')>('@n8n/design-system');
	return {
		...actual,
		N8nDialog: {
			props: ['open'],
			emits: ['update:open'],
			template: '<div v-if="open" role="dialog"><slot /></div>',
		},
		N8nDialogTitle: { template: '<h2><slot /></h2>' },
	};
});

const source: SkillSourceListItem = {
	id: 'source-1',
	type: 'github',
	label: 'acme/skills',
	webUrl: 'https://github.com/acme/skills',
	ref: 'main',
	projectId: null,
	projectName: null,
	projectType: null,
	projectIcon: null,
	canReview: true,
	canImport: true,
	canMove: true,
	canDelete: true,
	canReplaceCredential: false,
	missingSkills: [],
	health: 'connected',
	lastCheckedAt: null,
	path: '',
	skillCount: 2,
	updatesAvailable: 2,
	updatesBlocked: 0,
	newSkillsAvailable: 0,
};
const update = (
	skillId: string,
	verdict: SkillPendingUpdate['check']['verdict'] = 'pass',
): SkillPendingUpdate => ({
	skillId,
	name: skillId,
	location: `skills/${skillId}`,
	webUrl: `https://github.com/acme/skills/tree/abc/skills/${skillId}`,
	revision: 'abc',
	revisionUrl: 'https://github.com/acme/skills/commit/abc',
	contentHash: 'a'.repeat(64),
	baseVersionId: 'v1',
	check: {
		verdict,
		findings:
			verdict === 'needs_review'
				? [
						{
							rule: 'new_url',
							severity: 'needs_review',
							file: 'SKILL.md',
							location: { line: 2, start: 0, end: 3 },
							detail: '',
							domain: 'example.com',
						},
					]
				: [],
	},
	nameClash: null,
	changes: { added: 1, removed: 1 },
	nextVersion: 2,
});
const renderDialog = createComponentRenderer(SkillSourceUpdatesDialog);
let store: ReturnType<typeof useSkillsStore>;
let pinia: ReturnType<typeof createTestingPinia>;
beforeEach(() => {
	showMessage.mockClear();
	pinia = createTestingPinia();
	store = useSkillsStore(pinia);
	vi.mocked(store.fetchSourceUpdates).mockResolvedValue({
		updates: [update('docx')],
		commit: null,
	});
	vi.mocked(store.fetchSourceUpdate).mockResolvedValue({
		files: [{ path: 'SKILL.md', before: 'Old\nline', after: 'New\nurl' }],
		agents: [],
		hiddenAgentCount: 0,
	});
	vi.mocked(store.fetchSourceCommit).mockResolvedValue({
		revision: 'abc',
		webUrl: 'https://github.com/acme/skills/commit/abc',
		message: 'Update skills',
		author: 'Alex',
		date: null,
	});
	vi.mocked(store.acceptSourceUpdates).mockResolvedValue({
		updatedCount: 1,
		agents: [],
		hiddenAgentCount: 0,
	});
});
const render = () => renderDialog({ props: { source }, pinia });

it('shows the full review frame with placeholders while the updates load', async () => {
	const pending = createDeferredPromise<Awaited<ReturnType<typeof store.fetchSourceUpdates>>>();
	vi.mocked(store.fetchSourceUpdates).mockReturnValue(pending.promise);
	const view = render();

	const review = view.getByTestId('skill-source-review');
	expect(review).toHaveAttribute('aria-busy', 'true');
	expect(view.getByTestId('skill-source-tabs')).toBeVisible();
	expect(view.getByRole('complementary', { name: 'Skills' })).toBeVisible();
	expect(view.getByTestId('skill-source-list-loading')).toBeVisible();
	expect(view.getByTestId('skill-source-preview-loading')).toBeVisible();
	expect(view.getByTestId('skill-update-commit-loading')).toBeVisible();
	expect(view.queryByText('Loading', { exact: true })).not.toBeInTheDocument();

	pending.resolve({ updates: [update('docx')], commit: null });

	expect(await view.findByRole('checkbox', { name: 'docx' })).toBeChecked();
	expect(view.getByTestId('skill-source-review')).toBe(review);
	expect(review).not.toHaveAttribute('aria-busy');
	expect(view.queryByTestId('skill-source-list-loading')).toBeNull();
	expect(view.queryByTestId('skill-source-preview-loading')).toBeNull();
	expect(view.queryByTestId('skill-update-commit-loading')).toBeNull();
});

it('keeps the current preview while another skill loads and delays its spinner', async () => {
	const pending = createDeferredPromise<Awaited<ReturnType<typeof store.fetchSourceUpdate>>>();
	vi.mocked(store.fetchSourceUpdates).mockResolvedValue({
		updates: [update('first'), update('second')],
		commit: null,
	});
	vi.mocked(store.fetchSourceUpdate)
		.mockResolvedValueOnce({
			files: [{ path: 'FIRST.md', before: 'Old', after: 'New' }],
			agents: [],
			hiddenAgentCount: 0,
		})
		.mockReturnValueOnce(pending.promise);
	const view = render();
	const toggle = await view.findByTestId('skill-source-file-toggle');
	await userEvent.click(toggle);
	expect(toggle).toHaveAttribute('aria-expanded', 'true');
	const sidebar = view.getByRole('complementary', { name: 'Skills' });
	const content = view.getByTestId('skill-source-file-content');

	vi.useFakeTimers();
	try {
		await fireEvent.click(view.getByText('second', { exact: true }));

		expect(view.getByRole('complementary', { name: 'Skills' })).toBe(sidebar);
		expect(view.getByTestId('skill-source-file-content')).toBe(content);
		expect(view.getByTestId('skill-source-file-path')).toHaveTextContent('FIRST.md');
		expect(toggle).toHaveAttribute('aria-expanded', 'true');
		expect(view.getByTestId('skill-source-preview')).toHaveAttribute('aria-busy', 'true');
		expect(view.queryByTestId('skill-source-detail-loading')).toBeNull();

		await vi.advanceTimersByTimeAsync(199);
		expect(view.queryByTestId('skill-source-detail-loading')).toBeNull();
		await vi.advanceTimersByTimeAsync(1);
		expect(view.getByTestId('skill-source-detail-loading')).toBeVisible();
		expect(view.getByRole('status')).toHaveAccessibleName('Loading…');

		pending.resolve({
			files: [{ path: 'SECOND.md', before: 'Before', after: 'After' }],
			agents: [],
			hiddenAgentCount: 0,
		});
		await flushPromises();

		expect(view.queryByTestId('skill-source-detail-loading')).toBeNull();
		expect(view.getByTestId('skill-source-preview')).not.toHaveAttribute('aria-busy');
		expect(view.getByTestId('skill-source-file-path')).toHaveTextContent('SECOND.md');
		expect(view.getByTestId('skill-source-file-toggle')).toHaveAttribute('aria-expanded', 'false');
	} finally {
		vi.useRealTimers();
	}
});

it('shows the title, then the repository, with the commit on the line below', async () => {
	const view = render();
	await view.findByRole('checkbox', { name: 'docx' });
	expect(view.getByRole('heading', { name: 'Review updates' })).toBeVisible();
	const summary = view.getByTestId('skill-source-summary');
	expect(summary).toHaveTextContent('acme/skills · main');
	const commit = await view.findByTestId('skill-update-commit');
	await waitFor(() => expect(commit).toHaveTextContent('Update skills · Alex'));
	expect(summary.compareDocumentPosition(commit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	expect(summary).not.toContainElement(commit);
});

it('keeps update previews available on a protected instance without applying changes', async () => {
	useSourceControlStore(pinia).preferences.branchReadOnly = true;
	const view = render();

	expect(await view.findByRole('checkbox', { name: 'docx' })).toBeDisabled();
	expect(view.getByTestId('skill-source-select-all')).toBeDisabled();
	expect(view.getByTestId('skill-updates-accept')).toBeDisabled();
	expect(view.getByTestId('skill-updates-protected')).toHaveTextContent(
		'Skills are read-only on this protected instance. You can review changes here.',
	);
	await waitFor(() => expect(store.fetchSourceUpdate).toHaveBeenCalled());
	expect(await view.findByTestId('skill-source-file')).toHaveTextContent('SKILL.md');
	await userEvent.click(view.getByTestId('skill-updates-accept'));
	expect(store.acceptSourceUpdates).not.toHaveBeenCalled();
});

it('leaves the new skills of the source to the import dialog', async () => {
	vi.mocked(store.fetchSourceUpdates).mockResolvedValue({
		updates: [update('docx')],
		newSkills: [
			{
				key: JSON.stringify({ path: 'skills/pdf' }),
				name: 'pdf',
				description: 'Read PDF files',
				location: 'skills/pdf',
				webUrl: 'https://github.com/acme/skills/tree/abc/skills/pdf',
				check: { verdict: 'pass', findings: [] },
				contentHash: 'b'.repeat(64),
				revision: 'abc',
				skipped: false,
				skippedFiles: [],
				previewFiles: [{ path: 'SKILL.md', text: 'Read PDF files.' }],
				previewTruncated: false,
				nameTaken: false,
				error: null,
			},
		],
		newSkillsError: { reason: 'unreachable' },
		commit: null,
	});
	const view = render();
	expect(await view.findByRole('checkbox', { name: 'docx' })).toBeChecked();
	expect(view.queryByRole('checkbox', { name: 'pdf' })).toBeNull();
	expect(view.getByRole('tab', { name: 'Passed (1)' })).toBeVisible();
	const row = view.getByTestId('skill-source-skill');
	const counts = within(row).getByTestId('skill-update-counts');
	expect(counts).toHaveTextContent('−1+1');
	expect(counts).toHaveAttribute('title', '+1 / −1 lines');
	// The counts are at the end of the row, after the name.
	expect(
		within(row).getByText('docx').compareDocumentPosition(counts) &
			Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
	expect(view.queryByTestId('skill-updates-error')).toBeNull();
	expect(view.getByTestId('skill-updates-accept')).toHaveTextContent('Update 1 skill');
	await userEvent.click(view.getByTestId('skill-updates-accept'));
	expect(store.acceptSourceUpdates).toHaveBeenCalledWith(source.id, {
		updates: [{ skillId: 'docx', contentHash: 'a'.repeat(64), baseVersionId: 'v1' }],
		newSkills: [],
		skippedNewSkills: [],
		reviewedWarnings: false,
	});
	expect(showMessage).toHaveBeenCalledWith({
		type: 'success',
		dangerouslyUseHTMLString: false,
		title: 'Updated 1 skill',
		message:
			'No agents follow these skills yet. Published agents keep their pinned versions until you publish again.',
	});
});

it('puts Retry in the notice when the updates do not load, and loads them again', async () => {
	vi.mocked(store.fetchSourceUpdates)
		.mockRejectedValueOnce(new ResponseError('Server error', { httpStatusCode: 500 }))
		.mockResolvedValue({ updates: [update('docx')], commit: null });
	const view = render();
	const notice = await view.findByTestId('skill-updates-error');
	expect(notice).toHaveTextContent('Could not load or save these updates. Try again.');
	const retry = within(notice).getByRole('button', { name: 'Retry' });

	await userEvent.click(retry);

	expect(await view.findByRole('checkbox', { name: 'docx' })).toBeChecked();
	expect(view.queryByTestId('skill-updates-error')).toBeNull();
	expect(store.fetchSourceUpdates).toHaveBeenCalledTimes(2);
});

it('requires acknowledgment of selected warnings and marks their changed lines', async () => {
	const warningUpdate = update('docx', 'needs_review');
	warningUpdate.check.findings.push(
		{ rule: 'hidden_unicode', severity: 'needs_review', file: 'SKILL.md', detail: '' },
		{ rule: 'file_skipped', severity: 'info', file: 'scripts/run.sh', detail: '' },
	);
	vi.mocked(store.fetchSourceUpdates).mockResolvedValue({
		updates: [warningUpdate],
		commit: null,
	});
	const view = render();
	await view.findByTestId('skill-source-finding-mark');
	const warnings = view.getByRole('button', { name: '2 warnings' });
	expect(warnings).toHaveTextContent('2');
	expect(view.getByTestId('skill-source-skills')).not.toHaveTextContent('Links to a new domain');
	await userEvent.hover(warnings);
	const tooltip = await view.findByTestId('tooltip-content');
	expect(tooltip).toHaveTextContent('Links to a new domain in SKILL.md');
	expect(tooltip).toHaveTextContent('Hidden Unicode characters in SKILL.md');
	expect(tooltip).toHaveTextContent('Links to example.com');
	expect(view.getByTestId('skill-updates-accept')).toBeDisabled();
	await userEvent.click(view.getByTestId('skill-update-reviewed-warnings'));
	expect(view.getByTestId('skill-updates-accept')).toBeEnabled();
	await userEvent.click(view.getByTestId('skill-updates-accept'));
	expect(store.acceptSourceUpdates).toHaveBeenCalledWith(
		'source-1',
		expect.objectContaining({ reviewedWarnings: true }),
	);
});

it('shows empty added and removed files and only links files in the new revision', async () => {
	vi.mocked(store.fetchSourceUpdate).mockResolvedValue({
		files: [
			{ path: 'references/added.md', before: '', after: '', status: 'added' },
			{ path: 'references/removed.md', before: '', after: '', status: 'removed' },
		],
		agents: [],
		hiddenAgentCount: 0,
	});
	const view = render();
	await view.findByText('Added');
	expect(view.getByText('Removed')).toBeVisible();
	expect(view.getAllByRole('link', { name: 'Open in GitHub' })).toHaveLength(1);
	expect(view.getByRole('link', { name: 'Open in GitHub' })).toHaveAttribute(
		'href',
		'https://github.com/acme/skills/blob/abc/skills/docx/references/added.md',
	);
});

it('accepts only checked updates and disables acceptance when none are selected', async () => {
	vi.mocked(store.fetchSourceUpdates).mockResolvedValue({
		updates: [update('first'), update('later')],
		commit: null,
	});
	const view = render();
	await view.findByText('Update skills');
	const first = await view.findByRole('checkbox', { name: 'first' });
	expect(store.fetchSourceUpdate).toHaveBeenCalledWith('source-1', 'first', {
		contentHash: 'a'.repeat(64),
		baseVersionId: 'v1',
	});
	const later = view.getByRole('checkbox', { name: 'later' });
	const accept = view.getByTestId('skill-updates-accept');
	expect(view.queryByRole('button', { name: 'Skip this update' })).not.toBeInTheDocument();
	await userEvent.click(first);
	await userEvent.click(later);
	expect(accept).toBeDisabled();
	expect(store.acceptSourceUpdates).not.toHaveBeenCalled();
	await userEvent.click(first);
	expect(accept).toHaveTextContent('Update 1 skill');
	await userEvent.click(accept);
	expect(store.acceptSourceUpdates).toHaveBeenCalledWith('source-1', {
		updates: [{ skillId: 'first', contentHash: 'a'.repeat(64), baseVersionId: 'v1' }],
		newSkills: [],
		skippedNewSkills: [],
		reviewedWarnings: false,
	});
	await waitFor(() => expect(view.emitted().close).toHaveLength(1));
});

it('keeps review usable when commit metadata fails', async () => {
	vi.mocked(store.fetchSourceCommit).mockRejectedValue(new Error('Unavailable'));
	const view = render();
	await view.findByTestId('skill-source-file');
	expect(view.getByTestId('skill-updates-accept')).toBeEnabled();
	expect(view.getByRole('link', { name: 'abc' })).toHaveAttribute(
		'href',
		'https://github.com/acme/skills/commit/abc',
	);
});

it('does not select blocked updates or name clashes', async () => {
	vi.mocked(store.fetchSourceUpdates).mockResolvedValue({
		updates: [
			update('blocked', 'blocked'),
			{ ...update('taken'), nameClash: { name: 'taken', where: 'scope' } },
			{
				...update('agent-clash', 'needs_review'),
				nameClash: { name: 'agent-clash', where: 'agent' },
			},
		],
		commit: null,
	});
	const view = render();
	await view.findByTestId('skill-update-blocked');
	await flushPromises();
	expect(view.getByTestId('skill-source-file-diff')).toBeInTheDocument();
	expect(view.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
	expect(view.getByTestId('skill-updates-accept')).toBeDisabled();
	for (const checkbox of view.getAllByRole('checkbox')) expect(checkbox).toBeDisabled();
	expect(view.getByTestId('skill-source-skills')).toHaveTextContent(
		'An agent that follows this skill already uses another skill with a name like "agent-clash"',
	);
	expect(view.getByTestId('skill-source-skills')).not.toHaveTextContent('Links to a new domain');
});

describe('the reason of a taken name', () => {
	const renderIn = (project: Partial<SkillSourceListItem>) => {
		vi.mocked(store.fetchSourceUpdates).mockResolvedValue({
			updates: [{ ...update('i-have-adhd'), nameClash: { name: 'i-have-adhd', where: 'scope' } }],
			commit: null,
		});
		return renderDialog({ props: { source: { ...source, ...project } }, pinia });
	};

	beforeEach(() => {
		useProjectsStore(pinia).personalProject = {
			id: 'personal-1',
			type: 'personal',
			name: 'First Last <first@example.com>',
		} as Project;
	});

	it('names the personal project of the user as "your personal project"', async () => {
		const view = renderIn({
			projectId: 'personal-1',
			projectName: 'First Last <first@example.com>',
			projectType: 'personal',
		});

		expect(await view.findByTestId('skill-source-skill-reason')).toHaveTextContent(
			'A skill named i-have-adhd already exists in your personal project.',
		);
		expect(view.getByTestId('skill-source-skills')).not.toHaveTextContent('first@example.com');
	});

	it('names the team project', async () => {
		const view = renderIn({ projectId: 'team-1', projectName: 'Marketing', projectType: 'team' });

		expect(await view.findByTestId('skill-source-skill-reason')).toHaveTextContent(
			'A skill named i-have-adhd already exists in Marketing.',
		);
	});
});

it('keeps the findings of a blocked update above the error when its files do not load', async () => {
	const blocked = update('docx', 'blocked');
	blocked.check.findings = [
		{
			rule: 'over_limit',
			severity: 'blocked',
			file: 'SKILL.md',
			detail: '',
			limit: { field: 'instructions', max: 65536, current: 70000 },
		},
	];
	vi.mocked(store.fetchSourceUpdates).mockResolvedValue({ updates: [blocked], commit: null });
	vi.mocked(store.fetchSourceUpdate)
		.mockRejectedValueOnce(new ResponseError('Server error', { httpStatusCode: 500 }))
		.mockResolvedValue({
			files: [{ path: 'SKILL.md', before: 'Old', after: 'New' }],
			agents: [],
			hiddenAgentCount: 0,
		});
	const view = render();

	const error = await view.findByTestId('skill-update-detail-error');

	expect(error).toHaveTextContent('Could not load or save these updates. Try again.');
	const notice = view.getByTestId('skill-source-findings');
	expect(notice).toHaveTextContent('Over the size limits in SKILL.md');
	expect(notice).toHaveTextContent(
		'The instructions can have at most 65536 characters. They have 70000.',
	);
	expect(notice.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	expect(view.queryByTestId('skill-source-file')).not.toBeInTheDocument();

	await userEvent.click(view.getByRole('button', { name: 'Retry' }));

	expect(await view.findByTestId('skill-source-file-diff')).toBeInTheDocument();
	expect(view.queryByTestId('skill-update-detail-error')).not.toBeInTheDocument();
	expect(view.getByTestId('skill-source-findings')).toBeVisible();
});

it('does not write when the dialog closes', async () => {
	const view = render();
	await view.findByTestId('skill-source-file');
	await userEvent.click(view.getByRole('button', { name: 'Cancel' }));
	expect(view.emitted().close).toHaveLength(1);
	expect(store.acceptSourceUpdates).not.toHaveBeenCalled();
});

it('preserves the selection after a stale accept and clears the warning acknowledgment', async () => {
	vi.mocked(store.fetchSourceUpdates).mockResolvedValueOnce({
		updates: [update('docx', 'needs_review'), update('later')],
		commit: null,
	});
	const latest = { ...update('docx', 'needs_review'), contentHash: 'b'.repeat(64) };
	vi.mocked(store.fetchSourceUpdates).mockResolvedValue({
		updates: [latest, update('later'), update('new')],
		commit: null,
	});
	vi.mocked(store.acceptSourceUpdates).mockRejectedValueOnce(
		new ResponseError('Changed', { httpStatusCode: 409, meta: { reason: 'stale' } }),
	);
	const view = render();
	await view.findByTestId('skill-update-reviewed-warnings');
	await userEvent.click(view.getByRole('tab', { name: 'Passed (1)' }));
	await userEvent.click(view.getByRole('checkbox', { name: 'later' }));
	await userEvent.click(view.getByTestId('skill-update-reviewed-warnings'));
	expect(view.getByTestId('skill-updates-accept')).toHaveTextContent('Update 1 skill');
	await userEvent.click(view.getByTestId('skill-updates-accept'));
	await waitFor(() => expect(store.fetchSourceUpdates).toHaveBeenCalledTimes(2));
	await flushPromises();
	expect(view.getByRole('checkbox', { name: 'docx' })).toBeChecked();
	expect(view.getByTestId('skill-update-reviewed-warnings')).not.toBeChecked();
	expect(view.getByTestId('skill-update-reviewed-warnings')).toBeEnabled();
	expect(view.getByTestId('skill-updates-accept')).toHaveTextContent('Update 1 skill');
	expect(view.getByTestId('skill-updates-accept')).toBeDisabled();
	expect(view.getByTestId('skill-updates-error')).toHaveTextContent(
		'No selected updates were applied',
	);
	expect(view.emitted().close).toBeUndefined();
	await userEvent.click(view.getByRole('tab', { name: 'Passed (2)' }));
	expect(view.getByRole('checkbox', { name: 'later' })).not.toBeChecked();
	expect(view.getByRole('checkbox', { name: 'new' })).not.toBeChecked();
	await userEvent.click(view.getByTestId('skill-update-reviewed-warnings'));
	await userEvent.click(view.getByTestId('skill-updates-accept'));
	expect(store.acceptSourceUpdates).toHaveBeenLastCalledWith('source-1', {
		updates: [{ skillId: 'docx', contentHash: latest.contentHash, baseVersionId: 'v1' }],
		newSkills: [],
		skippedNewSkills: [],
		reviewedWarnings: true,
	});
});

it('ignores a late diff after the reviewer selects another skill', async () => {
	const pending = createDeferredPromise<Awaited<ReturnType<typeof store.fetchSourceUpdate>>>();
	const metadata = createDeferredPromise<Awaited<ReturnType<typeof store.fetchSourceCommit>>>();
	vi.mocked(store.fetchSourceCommit).mockReturnValue(metadata.promise);
	vi.mocked(store.fetchSourceUpdates).mockResolvedValue({
		updates: [update('first'), update('second')],
		commit: null,
	});
	vi.mocked(store.fetchSourceUpdate).mockImplementationOnce(async () => await pending.promise);
	const view = render();
	await view.findByText('first');
	await userEvent.click(view.getByText('second'));
	await view.findByTestId('skill-source-file');
	pending.resolve({
		files: [{ path: 'late.md', before: '', after: 'Late content' }],
		agents: [],
		hiddenAgentCount: 0,
	});
	await pending.promise;
	await flushPromises();
	expect(view.getByTestId('skill-source-file')).toHaveTextContent('SKILL.md');
	expect(view.queryByText('Late content')).not.toBeInTheDocument();
	metadata.resolve({
		revision: 'abc',
		webUrl: null,
		message: 'Shared commit',
		author: 'Alex',
		date: null,
	});
	await view.findByText('Shared commit');
	expect(store.fetchSourceCommit).toHaveBeenCalledTimes(1);
});

it.each([
	{ agents: [], hiddenAgentCount: 0, message: 'No agents follow these skills yet.' },
	{
		agents: [{ id: 'a', name: '<b>Support</b>' }],
		hiddenAgentCount: 0,
		message: 'Agent drafts that follow these skills will use the updates: <b>Support</b>.',
	},
	{ agents: [], hiddenAgentCount: 1, message: '1 other agent draft will use the updates.' },
	{
		agents: [{ id: 'a', name: 'Support' }],
		hiddenAgentCount: 2,
		message:
			'Agent drafts that follow these skills will use the updates: Support. 2 other agent drafts will use the updates.',
	},
])('reports the accepted updates with $message', async ({ agents, hiddenAgentCount, message }) => {
	vi.mocked(store.acceptSourceUpdates).mockResolvedValue({
		updatedCount: 1,
		agents,
		hiddenAgentCount,
	});
	vi.mocked(store.fetchSourceUpdate).mockResolvedValue({
		files: [{ path: 'SKILL.md', before: 'Old', after: 'New' }],
		agents,
		hiddenAgentCount,
	});
	const view = render();
	const file = await view.findByTestId('skill-source-file');
	const impact = view.getByTestId('skill-update-impact');
	expect(impact).toHaveTextContent(message);
	expect(file.compareDocumentPosition(impact) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	expect(view.queryByText('docx · v2 after update')).not.toBeInTheDocument();
	await userEvent.click(view.getByTestId('skill-updates-accept'));
	expect(showMessage).toHaveBeenCalledWith({
		type: 'success',
		dangerouslyUseHTMLString: false,
		title: 'Updated 1 skill',
		message: `${message} Published agents keep their pinned versions until you publish again.`,
	});
});

it('shows a bounded preview and source link for an oversized blocked update', async () => {
	vi.mocked(store.fetchSourceUpdates).mockResolvedValue({
		updates: [update('docx', 'blocked')],
		commit: null,
	});
	vi.mocked(store.fetchSourceUpdate).mockResolvedValue({
		files: [],
		preview: {
			previewFiles: [{ path: 'SKILL.md', text: 'Read this line.' }],
			previewTruncated: true,
		},
		agents: [],
		hiddenAgentCount: 0,
	});
	const view = render();
	expect(await view.findByTestId('skill-source-file')).toHaveTextContent('Read this line.');
	expect(view.getByTestId('skill-source-preview-truncated')).toBeVisible();
	expect(view.queryByTestId('skill-source-file-diff')).not.toBeInTheDocument();
	expect(view.getByRole('link', { name: 'Open in GitHub' })).toHaveAttribute(
		'href',
		'https://github.com/acme/skills/blob/abc/skills/docx/SKILL.md',
	);
	expect(view.getByTestId('skill-updates-accept')).toBeDisabled();
});

it('requires a new acknowledgment when another warning skill is selected', async () => {
	vi.mocked(store.fetchSourceUpdates).mockResolvedValue({
		updates: [update('first', 'needs_review'), update('second', 'needs_review')],
		commit: null,
	});
	const view = render();
	const second = await view.findByRole('checkbox', { name: 'second' });
	await userEvent.click(second);
	await userEvent.click(view.getByTestId('skill-update-reviewed-warnings'));
	expect(view.getByTestId('skill-updates-accept')).toBeEnabled();
	await userEvent.click(second);
	expect(view.getByTestId('skill-update-reviewed-warnings')).not.toBeChecked();
	expect(view.getByTestId('skill-updates-accept')).toBeDisabled();
});

it('keeps only the selected, still acceptable updates after a stale preview', async () => {
	vi.mocked(store.fetchSourceUpdates).mockResolvedValueOnce({
		updates: [update('first'), update('later'), update('blocked'), update('removed')],
		commit: null,
	});
	const view = render();
	await view.findByTestId('skill-source-file');
	await userEvent.click(view.getByRole('checkbox', { name: 'later' }));
	vi.mocked(store.fetchSourceUpdates).mockResolvedValue({
		updates: [update('first'), update('later'), update('blocked', 'blocked'), update('new')],
		commit: null,
	});
	vi.mocked(store.fetchSourceUpdate).mockRejectedValueOnce(
		new ResponseError('Changed', { httpStatusCode: 409, meta: { reason: 'stale' } }),
	);
	await userEvent.click(view.getByText('later', { exact: true }));
	await waitFor(() => expect(store.fetchSourceUpdates).toHaveBeenCalledTimes(2));
	await view.findByRole('checkbox', { name: 'new' });
	await view.findByTestId('skill-source-file');
	expect(view.getByRole('checkbox', { name: 'first' })).toBeChecked();
	expect(view.getByRole('checkbox', { name: 'later' })).not.toBeChecked();
	expect(view.getByRole('checkbox', { name: 'new' })).not.toBeChecked();
	expect(view.queryByRole('checkbox', { name: 'removed' })).not.toBeInTheDocument();
	expect(view.getByTestId('skill-updates-accept')).toHaveTextContent('Update 1 skill');
	await userEvent.click(view.getByRole('tab', { name: 'Blocked (1)' }));
	expect(view.getByRole('checkbox', { name: 'blocked' })).not.toBeChecked();
	expect(view.getByRole('checkbox', { name: 'blocked' })).toBeDisabled();
	expect(view.getByTestId('skill-updates-error')).toHaveTextContent(
		'The updates changed while you were reviewing them',
	);
});
