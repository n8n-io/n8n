import { createComponentRenderer } from '@/__tests__/render';
import { type MockedStore, mockedStore } from '@/__tests__/utils';
import { createTestingPinia } from '@pinia/testing';
import type {
	DiscoveredSkill,
	SkillScanFinding,
	SkillSourceConnectResponse,
	SkillSourceCredentialOption,
	SkillSourceDiscovery,
	SkillSourceListItem,
	SkillSourceRepositoryList,
} from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import userEvent from '@testing-library/user-event';
import { waitFor, within } from '@testing-library/vue';
import { nextTick } from 'vue';

import { useUIStore } from '@/app/stores/ui.store';
import type { AgentSkillModalScopeOption } from '@/features/agents/components/AgentSkillModal.vue';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import type { Project, ProjectListItem } from '@/features/collaboration/projects/projects.types';

import SkillSourceConnectDialog from './SkillSourceConnectDialog.vue';
import { useSkillsStore } from '../skills.store';

const showErrorMock = vi.fn();
const oauth = vi.hoisted(() => ({
	canOAuthCredentialQuickConnect: vi.fn(() => false),
	createAndAuthorize: vi.fn(),
	cancelAuthorize: vi.fn(),
}));
vi.mock('@/features/credentials/composables/useCredentialOAuth', () => ({
	useCredentialOAuth: () => oauth,
}));
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: showErrorMock, showMessage: vi.fn() }),
}));

// N8nDialog teleports out of the tree (Reka UI's DialogPortal), so it renders inline here. The
// v2 select and combobox also open in a portal, so they are native controls with the same
// props and events. The design system tests cover their own search and keyboard behavior.
vi.mock('@n8n/design-system', async () => {
	const actual = await vi.importActual<typeof import('@n8n/design-system')>('@n8n/design-system');
	const N8nDialog = {
		name: 'N8nDialog',
		props: ['open', 'size', 'header'],
		emits: ['update:open'],
		template: `
			<div v-if="open" role="dialog" :data-size="size">
				<slot />
			</div>
		`,
	};
	const N8nSelect2 = {
		name: 'N8nSelect2',
		inheritAttrs: false,
		props: ['modelValue', 'items', 'disabled', 'placeholder'],
		emits: ['update:modelValue'],
		// A native option holds text only, so the custom item labels render after the select.
		template: `
			<select
				v-bind="$attrs"
				:value="modelValue"
				:disabled="disabled"
				@change="$emit('update:modelValue', $event.target.value)"
			>
				<option
					v-for="item in items.filter((entry) => entry.type !== 'separator')"
					:key="item.value"
					:value="item.value"
				>{{ item.label }}</option>
			</select>
			<template v-for="item in items.filter((entry) => entry.type !== 'separator')" :key="'label-' + item.value">
				<slot name="item-label" :item="item" />
			</template>
		`,
	};
	const N8nCombobox2 = {
		name: 'N8nCombobox2',
		props: ['modelValue', 'items', 'placeholder', 'emptyText', 'loading'],
		emits: ['update:modelValue', 'update:searchTerm'],
		template: `
			<div>
				<input
					:placeholder="placeholder"
					data-test-id="repository-search"
					@input="$emit('update:searchTerm', $event.target.value)"
				/>
				<span data-test-id="repository-value">{{ modelValue }}</span>
				<button
					v-for="item in items"
					:key="item.value"
					type="button"
					data-test-id="repository-option"
					@click="$emit('update:modelValue', item.value)"
				>{{ item.label }}</button>
				<span v-if="items.length === 0" data-test-id="repository-empty">{{ emptyText }}</span>
			</div>
		`,
	};
	return {
		...actual,
		N8nDialog,
		N8nSelect2,
		N8nCombobox2,
		N8nDialogTitle: { template: '<h2><slot /></h2>' },
	};
});

const SCOPES: AgentSkillModalScopeOption[] = [
	{ value: 'instance', label: 'Global', icon: 'globe' },
	{ value: 'project:personal-1', label: 'Personal project', icon: 'user' },
	{ value: 'project:team-1', label: 'Marketing', icon: 'layers' },
];

const SKILL_MD =
	'---\nname: brand-voice\ndescription: Write clear copy.\n---\n\nUse short sentences.';

function discovered(overrides: Partial<DiscoveredSkill> = {}): DiscoveredSkill {
	return {
		key: 'skills/brand-voice',
		location: 'skills/brand-voice',
		name: 'brand-voice',
		description: 'Write clear customer-facing copy.',
		skippedFiles: [],
		previewFiles: [{ path: 'SKILL.md', text: SKILL_MD }],
		previewTruncated: false,
		nameTaken: false,
		error: null,
		check: { verdict: 'pass', findings: [] },
		webUrl: 'https://github.com/acme/skills/tree/main/skills/brand-voice',
		...overrides,
	};
}

function discovery(overrides: Partial<SkillSourceDiscovery> = {}): SkillSourceDiscovery {
	return {
		source: {
			type: 'github',
			label: 'acme/skills',
			ref: 'main',
			path: '',
			webUrl: 'https://github.com/acme/skills',
		},
		duplicate: { kind: 'none' },
		skills: [
			discovered(),
			discovered({ key: 'skills/seo-check', location: 'skills/seo-check', name: 'seo-check' }),
		],
		truncated: false,
		...overrides,
	};
}

const renderDialog = createComponentRenderer(SkillSourceConnectDialog);

const TOKEN: SkillSourceCredentialOption = { id: 'cred-1', name: 'Ada token', type: 'githubApi' };
const APP: SkillSourceCredentialOption = { id: 'cred-2', name: 'Acme app', type: 'githubAppApi' };
const OAUTH: SkillSourceCredentialOption = {
	id: 'cred-3',
	name: 'Ada account',
	type: 'githubOAuth2Api',
};

const REPOSITORIES: SkillSourceRepositoryList = {
	repositories: [
		{ owner: 'acme', name: 'skills', private: true, url: 'https://github.com/acme/skills' },
		{ owner: 'acme', name: 'playbooks', private: false, url: 'https://github.com/acme/playbooks' },
		{ owner: 'ada', name: 'notes', private: true, url: 'https://github.com/ada/notes' },
	],
	truncated: false,
};

let skillsStore: MockedStore<typeof useSkillsStore>;
let uiStore: MockedStore<typeof useUIStore>;

type View = ReturnType<typeof render>;

function render(scopeOptions = SCOPES) {
	return renderDialog({ props: { open: true, scopeOptions } });
}

async function selectScope(view: View, value: string) {
	await userEvent.selectOptions(view.getByTestId('skill-source-scope-select'), value);
}

async function selectCredential(view: View, value: string) {
	const select = view.getByTestId('skill-source-credential-select');
	await waitFor(() => expect(within(select).getByRole('option', { name: value })).toBeTruthy());
	await userEvent.selectOptions(select, within(select).getByRole('option', { name: value }));
}

/** Waits until the credential list loaded, so only other loads can keep the select busy. */
async function selectCredentialOptionsLoaded(view: View) {
	const select = view.getByTestId('skill-source-credential-select');
	await waitFor(() =>
		expect(within(select).getByRole('option', { name: 'Ada token' })).toBeTruthy(),
	);
}

async function typeRepository(view: View, text: string) {
	await userEvent.type(view.getByTestId('repository-search'), text);
}

async function pickRepository(view: View, label: string) {
	await userEvent.click(await view.findByRole('button', { name: label }));
}

async function next(view: View) {
	await userEvent.click(view.getByTestId('skill-source-next'));
}

/** Pastes a link with no credential and goes to the review. */
async function review(view: View, link = 'https://github.com/acme/skills') {
	await typeRepository(view, link);
	await next(view);
	await view.findByTestId('skill-source-review');
	await view.findAllByTestId('skill-source-skill');
}

describe('SkillSourceConnectDialog', () => {
	beforeEach(() => {
		oauth.canOAuthCredentialQuickConnect.mockReset().mockReturnValue(false);
		oauth.createAndAuthorize.mockReset();
		oauth.cancelAuthorize.mockReset();
		createTestingPinia();
		skillsStore = mockedStore(useSkillsStore);
		skillsStore.fetchSourceCredentials.mockResolvedValue([]);
		skillsStore.fetchSourceRepositories.mockResolvedValue({ repositories: [], truncated: false });
		uiStore = mockedStore(useUIStore);
		const projectsStore = mockedStore(useProjectsStore);
		projectsStore.personalProject = {
			id: 'personal-1',
			scopes: ['credential:create'],
		} as Project;
		projectsStore.myProjects = [
			{ id: 'team-1', type: 'team', name: 'Marketing', scopes: ['credential:create'] },
			{ id: 'team-2', type: 'team', name: 'Sales', scopes: ['credential:read'] },
		] as ProjectListItem[];
		showErrorMock.mockClear();
	});

	it('shows the project scope and its icon in the review', async () => {
		mockedStore(useProjectsStore).myProjects[0].icon = { type: 'emoji', value: '🚀' };
		skillsStore.discoverSource.mockResolvedValue(discovery());
		const view = render();
		await selectScope(view, 'project:team-1');
		await review(view);

		expect(view.getByTestId('skill-scope-badge')).toHaveTextContent(/🚀\s*Marketing/);
	});

	it('shows the icon of the scope option in the review when the project is not listed', async () => {
		skillsStore.discoverSource.mockResolvedValue(discovery());
		const view = render([
			...SCOPES,
			{
				value: 'project:team-unlisted',
				label: 'Finance',
				icon: 'layers',
				projectIcon: { type: 'emoji', value: '💰' },
			},
		]);
		await selectScope(view, 'project:team-unlisted');
		await review(view);

		expect(view.getByTestId('skill-scope-badge')).toHaveTextContent(/💰\s*Finance/);
	});

	describe('the connect form', () => {
		it('asks for the scope, the credential and the repository in one modal', async () => {
			const view = render();

			expect(view.getByRole('heading')).toHaveTextContent('Import skills');
			expect(view.getByText('Who can use these skills')).toBeInTheDocument();
			expect(view.getByText('GitHub credential')).toBeInTheDocument();
			expect(view.getByText('Repository')).toBeInTheDocument();
			expect(view.getByTestId('skill-source-scope-select')).toHaveValue('instance');
			expect(view.queryByTestId('skill-source-owner-select')).not.toBeInTheDocument();
			await waitFor(() =>
				expect(skillsStore.fetchSourceCredentials).toHaveBeenCalledWith({ scope: 'instance' }),
			);
			expect(view.getByTestId('skill-source-next')).toBeDisabled();
		});

		it('stays on the form until the read finishes, then opens the full review', async () => {
			const pending = createDeferredPromise<SkillSourceDiscovery>();
			skillsStore.discoverSource.mockReturnValue(pending.promise);
			const view = render();
			await typeRepository(view, 'https://github.com/acme/skills');

			await next(view);

			expect(view.queryByTestId('skill-source-review')).not.toBeInTheDocument();
			expect(view.getByTestId('skill-source-next')).toBeDisabled();

			pending.resolve(discovery());

			expect(await view.findByRole('checkbox', { name: 'brand-voice' })).toBeChecked();
			expect(view.getByRole('dialog')).toHaveAttribute('data-size', 'full');
			expect(view.getByTestId('skill-source-summary')).toHaveTextContent('acme/skills · main');
		});

		it('takes a pasted link with no credential, and reads it', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery());
			const view = render();

			await typeRepository(view, 'github.com/acme/skills/tree/main/skills');
			await next(view);

			expect(skillsStore.discoverSource).toHaveBeenCalledWith({
				url: 'https://github.com/acme/skills/tree/main/skills',
				scope: 'instance',
			});
			expect(await view.findByTestId('skill-source-review')).toBeInTheDocument();
		});

		it('asks for a link while no credential is picked', async () => {
			const view = render();

			await typeRepository(view, 'acme');

			expect(view.getByTestId('repository-empty')).toHaveTextContent(
				'Paste a link to a public repository, or pick a credential to list its repositories.',
			);
			expect(view.getByTestId('skill-source-next')).toBeDisabled();
		});

		it('lists the repositories of the credential across all owners, and reads the picked one', async () => {
			skillsStore.fetchSourceCredentials.mockResolvedValue([TOKEN, APP]);
			skillsStore.fetchSourceRepositories.mockResolvedValue(REPOSITORIES);
			skillsStore.discoverSource.mockResolvedValue(discovery());
			const view = render();

			await selectCredential(view, 'Ada token');

			await waitFor(() =>
				expect(skillsStore.fetchSourceRepositories).toHaveBeenCalledWith({
					scope: 'instance',
					credentialId: 'cred-1',
				}),
			);
			const options = await view.findAllByTestId('repository-option');
			expect(options.map((option) => option.textContent)).toEqual([
				'acme/skills',
				'acme/playbooks',
				'ada/notes',
			]);

			await pickRepository(view, 'ada/notes');
			await next(view);

			expect(skillsStore.discoverSource).toHaveBeenCalledWith({
				url: 'https://github.com/ada/notes',
				scope: 'instance',
				credentialId: 'cred-1',
			});
		});

		it('keeps the credential and the picked repository when the new scope can use them', async () => {
			skillsStore.fetchSourceCredentials.mockResolvedValue([TOKEN, APP]);
			skillsStore.fetchSourceRepositories.mockResolvedValue(REPOSITORIES);
			skillsStore.discoverSource.mockResolvedValue(discovery());
			const view = render();
			await selectCredential(view, 'Ada token');
			await pickRepository(view, 'ada/notes');

			await selectScope(view, 'project:team-1');
			await waitFor(() =>
				expect(skillsStore.fetchSourceRepositories).toHaveBeenLastCalledWith({
					scope: 'project',
					projectId: 'team-1',
					credentialId: 'cred-1',
				}),
			);
			await view.findAllByTestId('repository-option');
			await next(view);

			expect(skillsStore.discoverSource).toHaveBeenCalledWith({
				url: 'https://github.com/ada/notes',
				scope: 'project',
				projectId: 'team-1',
				credentialId: 'cred-1',
			});
		});

		it('clears the credential and the picked repository when the new scope cannot use them', async () => {
			skillsStore.fetchSourceCredentials.mockImplementation(async (target) =>
				target.scope === 'instance' ? [TOKEN] : [APP],
			);
			skillsStore.fetchSourceRepositories.mockResolvedValue(REPOSITORIES);
			const view = render();
			await selectCredential(view, 'Ada token');
			await pickRepository(view, 'ada/notes');

			await selectScope(view, 'project:team-1');

			await waitFor(() => expect(view.getByTestId('skill-source-next')).toBeDisabled());
			expect(view.getByTestId('skill-source-credential-select')).toHaveValue('__none__');
		});

		it('offers a pasted link as the first option next to the repositories of the credential', async () => {
			skillsStore.fetchSourceCredentials.mockResolvedValue([TOKEN]);
			skillsStore.fetchSourceRepositories.mockResolvedValue(REPOSITORIES);
			const view = render();
			await selectCredential(view, 'Ada token');
			await view.findAllByTestId('repository-option');

			await typeRepository(view, 'https://github.com/acme/other/tree/main/skills/pdf/SKILL.md');

			const options = view.getAllByTestId('repository-option');
			expect(options[0]).toHaveTextContent(
				'https://github.com/acme/other/tree/main/skills/pdf/SKILL.md',
			);
			expect(view.getByTestId('skill-source-next')).toBeEnabled();
		});

		it('sends the project of a project scope, and lists the credentials of that project', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery());
			const view = render();

			await selectScope(view, 'project:team-1');
			await review(view);

			expect(skillsStore.fetchSourceCredentials).toHaveBeenLastCalledWith({
				scope: 'project',
				projectId: 'team-1',
			});
			expect(skillsStore.discoverSource).toHaveBeenCalledWith({
				url: 'https://github.com/acme/skills',
				scope: 'project',
				projectId: 'team-1',
			});
		});

		it.each([
			{
				link: 'https://gitlab.com/acme/skills',
				message: 'Only GitHub links work for now. Use https://github.com/owner/repo.',
			},
			{
				link: 'https://github.com/acme',
				message: 'This is not a GitHub repository link. Use https://github.com/owner/repo.',
			},
		])('says why it cannot read $link, without a request', async ({ link, message }) => {
			const view = render();

			await typeRepository(view, link);
			await next(view);

			expect(view.getByTestId('skill-source-link-error')).toHaveTextContent(message);
			expect(skillsStore.discoverSource).not.toHaveBeenCalled();
		});

		it('shows the translated reason when the server cannot read the link', async () => {
			skillsStore.discoverSource.mockRejectedValue(
				new ResponseError('raw server text', { meta: { reason: 'rate_limited' } }),
			);
			const view = render();

			await typeRepository(view, 'https://github.com/acme/skills');
			await next(view);

			const error = await view.findByTestId('skill-source-link-error');
			expect(error).toHaveTextContent(
				'GitHub limits how often n8n can read it. Try again in a few minutes.',
			);
			expect(error).not.toHaveTextContent('raw server text');
		});

		it('shows a duplicate on the form and does not open the review', async () => {
			const pending = createDeferredPromise<SkillSourceDiscovery>();
			skillsStore.discoverSource.mockReturnValue(pending.promise);
			const view = render();
			await typeRepository(view, 'https://github.com/acme/skills');
			await next(view);

			expect(view.queryByTestId('skill-source-review')).not.toBeInTheDocument();

			pending.resolve(
				discovery({ duplicate: { kind: 'blocked', where: 'scope', sourceId: 'source-1' } }),
			);

			const message = await view.findByTestId('skill-source-duplicate');
			expect(message).toHaveTextContent('acme/skills · main is already connected in Global.');
			expect(view.getByTestId('skill-source-view-existing')).toBeVisible();
			expect(view.queryByTestId('skill-source-review')).not.toBeInTheDocument();
		});

		it('opens the visible source from the duplicate message', async () => {
			skillsStore.discoverSource.mockResolvedValue(
				discovery({ duplicate: { kind: 'blocked', where: 'scope', sourceId: 'source-1' } }),
			);
			const view = render();
			await typeRepository(view, 'https://github.com/acme/skills');
			await next(view);

			await userEvent.click(await view.findByTestId('skill-source-view-existing'));

			expect(view.emitted('openSource')).toEqual([['source-1']]);
		});

		it('does not offer to open a source that the user cannot see', async () => {
			skillsStore.discoverSource.mockResolvedValue(
				discovery({ duplicate: { kind: 'blocked', where: 'global', sourceId: null } }),
			);
			const view = render();
			await typeRepository(view, 'https://github.com/acme/skills');
			await next(view);

			expect(await view.findByTestId('skill-source-duplicate')).toBeInTheDocument();
			expect(view.queryByTestId('skill-source-view-existing')).not.toBeInTheDocument();
		});

		it.each([
			{
				where: 'global' as const,
				scope: 'project:team-1',
				message:
					'acme/skills · main is already connected in Global. Every project can use its skills.',
			},
			{
				where: 'scope' as const,
				scope: 'project:team-1',
				message: 'acme/skills · main is already connected in Marketing.',
			},
		])(
			'blocks a repository that is already connected in $where, under the repository field',
			async ({ where, scope, message }) => {
				skillsStore.discoverSource.mockResolvedValue(
					discovery({ duplicate: { kind: 'blocked', where, sourceId: 'src-1' } }),
				);
				const view = render();
				await selectScope(view, scope);

				await typeRepository(view, 'https://github.com/acme/skills');
				await next(view);

				expect(await view.findByTestId('skill-source-duplicate')).toHaveTextContent(message);
				expect(view.queryByTestId('skill-source-review')).not.toBeInTheDocument();
				expect(view.getByTestId('skill-source-next')).toBeDisabled();
			},
		);

		// CONTEXT-598: Overlapping parent-folder and repository-root imports must not report the
		// unconnected parent or root as already connected when only child skill folders exist.
		describe('overlapping child folder imports (CONTEXT-598)', () => {
			const childLifecycleSource = {
				id: '01950000-0000-7000-8000-000000000001',
				type: 'github',
				label: 'n8n-io/skills / skills/n8n-workflow-lifecycle-official',
				ref: 'main',
				path: 'skills/n8n-workflow-lifecycle-official',
				webUrl: 'https://github.com/n8n-io/skills/tree/main/skills/n8n-workflow-lifecycle-official',
				projectId: null,
				projectName: null,
				projectType: null,
				projectIcon: null,
				skillCount: 1,
				updatesAvailable: 0,
				newSkillsAvailable: 0,
				updatesBlocked: 0,
				health: 'connected',
				lastCheckedAt: null,
				missingSkills: [],
				canReplaceCredential: false,
				canReview: true,
				canImport: true,
				canMove: true,
				canDelete: true,
			} satisfies SkillSourceListItem;

			const childConfigSource = {
				...childLifecycleSource,
				id: '01950000-0000-7000-8000-000000000002',
				label: 'n8n-io/skills / skills/n8n-node-configuration-official',
				path: 'skills/n8n-node-configuration-official',
				webUrl: 'https://github.com/n8n-io/skills/tree/main/skills/n8n-node-configuration-official',
			} satisfies SkillSourceListItem;

			beforeEach(() => {
				skillsStore.sources = [childLifecycleSource, childConfigSource];
			});

			it('names the connected child folder when the exact same folder is re-imported', async () => {
				skillsStore.discoverSource.mockResolvedValue(
					discovery({
						source: {
							type: 'github',
							label: childLifecycleSource.label,
							ref: childLifecycleSource.ref,
							path: childLifecycleSource.path,
							webUrl: childLifecycleSource.webUrl,
						},
						duplicate: { kind: 'blocked', where: 'global', sourceId: childLifecycleSource.id },
						skills: [],
					}),
				);
				const view = render();

				await typeRepository(view, childLifecycleSource.webUrl);
				await next(view);

				const message = await view.findByTestId('skill-source-duplicate');
				expect(message).toHaveTextContent(
					'n8n-io/skills / skills/n8n-workflow-lifecycle-official · main is already connected in Global.',
				);
				expect(view.queryByTestId('skill-source-review')).not.toBeInTheDocument();
				expect(view.getByTestId('skill-source-next')).toBeDisabled();

				await userEvent.click(view.getByTestId('skill-source-view-existing'));
				expect(view.emitted('openSource')).toEqual([[childLifecycleSource.id]]);
			});

			it.each([
				{
					kind: 'parent folder',
					url: 'https://github.com/n8n-io/skills/tree/main/skills',
					label: 'n8n-io/skills / skills',
					path: 'skills',
					unconnectedClaim: 'n8n-io/skills / skills · main is already connected',
				},
				{
					kind: 'repository root',
					url: 'https://github.com/n8n-io/skills',
					label: 'n8n-io/skills',
					path: '',
					unconnectedClaim: 'n8n-io/skills · main is already connected',
				},
			])(
				'does not describe an unconnected $kind as connected and navigates to the overlapping child source',
				async ({ url, label, path, unconnectedClaim }) => {
					skillsStore.discoverSource.mockResolvedValue(
						discovery({
							source: {
								type: 'github',
								label,
								ref: 'main',
								path,
								webUrl: url,
							},
							duplicate: { kind: 'blocked', where: 'global', sourceId: childLifecycleSource.id },
							skills: [],
						}),
					);
					const view = render();

					await typeRepository(view, url);
					await next(view);

					const message = await view.findByTestId('skill-source-duplicate');
					expect(view.queryByTestId('skill-source-review')).not.toBeInTheDocument();
					expect(view.getByTestId('skill-source-next')).toBeDisabled();
					expect(message).not.toHaveTextContent(unconnectedClaim);
					expect(message).toHaveTextContent(
						`${label} · main overlaps an existing source in Global: n8n-io/skills / skills/n8n-workflow-lifecycle-official · main. Every project can use its skills.`,
					);

					await userEvent.click(view.getByTestId('skill-source-view-existing'));
					expect(view.emitted('openSource')).toEqual([[childLifecycleSource.id]]);
				},
			);

			it('names the overlapping child source in a project scope and opens it from View source', async () => {
				const projectChild = {
					...childLifecycleSource,
					id: '01950000-0000-7000-8000-000000000003',
					projectId: 'team-1',
					projectName: 'Marketing',
					projectType: 'team' as const,
				} satisfies SkillSourceListItem;
				skillsStore.sources = [projectChild];
				skillsStore.discoverSource.mockResolvedValue(
					discovery({
						source: {
							type: 'github',
							label: 'n8n-io/skills / skills',
							ref: 'main',
							path: 'skills',
							webUrl: 'https://github.com/n8n-io/skills/tree/main/skills',
						},
						duplicate: {
							kind: 'blocked',
							where: 'scope',
							sourceId: projectChild.id,
							overlap: true,
							existingSource: {
								label: projectChild.label,
								ref: projectChild.ref,
								path: projectChild.path,
							},
						},
						skills: [],
					}),
				);
				const view = render();
				await selectScope(view, 'project:team-1');

				await typeRepository(view, 'https://github.com/n8n-io/skills/tree/main/skills');
				await next(view);

				const message = await view.findByTestId('skill-source-duplicate');
				expect(message).toHaveTextContent(
					'n8n-io/skills / skills · main overlaps an existing source in Marketing: n8n-io/skills / skills/n8n-workflow-lifecycle-official · main.',
				);
				await userEvent.click(view.getByTestId('skill-source-view-existing'));
				expect(view.emitted('openSource')).toEqual([[projectChild.id]]);
			});

			it('uses existingSource from discovery when the store sources list is stale', async () => {
				skillsStore.sources = [];
				skillsStore.discoverSource.mockResolvedValue(
					discovery({
						source: {
							type: 'github',
							label: 'n8n-io/skills',
							ref: 'main',
							path: '',
							webUrl: 'https://github.com/n8n-io/skills',
						},
						duplicate: {
							kind: 'blocked',
							where: 'global',
							sourceId: childLifecycleSource.id,
							overlap: true,
							existingSource: {
								label: childLifecycleSource.label,
								ref: childLifecycleSource.ref,
								path: childLifecycleSource.path,
							},
						},
						skills: [],
					}),
				);
				const view = render();

				await typeRepository(view, 'https://github.com/n8n-io/skills');
				await next(view);

				const message = await view.findByTestId('skill-source-duplicate');
				expect(message).toHaveTextContent(
					'n8n-io/skills · main overlaps an existing source in Global: n8n-io/skills / skills/n8n-workflow-lifecycle-official · main. Every project can use its skills.',
				);
				await userEvent.click(view.getByTestId('skill-source-view-existing'));
				expect(view.emitted('openSource')).toEqual([[childLifecycleSource.id]]);
			});

			it('explains an inaccessible Global overlap without naming the unconnected parent as connected or offering View source', async () => {
				skillsStore.sources = [];
				skillsStore.discoverSource.mockResolvedValue(
					discovery({
						source: {
							type: 'github',
							label: 'n8n-io/skills / skills',
							ref: 'main',
							path: 'skills',
							webUrl: 'https://github.com/n8n-io/skills/tree/main/skills',
						},
						duplicate: {
							kind: 'blocked',
							where: 'global',
							sourceId: null,
							overlap: true,
						},
						skills: [],
					}),
				);
				const view = render();
				await selectScope(view, 'project:team-1');

				await typeRepository(view, 'https://github.com/n8n-io/skills/tree/main/skills');
				await next(view);

				const message = await view.findByTestId('skill-source-duplicate');
				expect(message).toHaveTextContent(
					'n8n-io/skills / skills · main overlaps an existing source in Global. Every project can use its skills.',
				);
				expect(message).not.toHaveTextContent('is already connected');
				expect(view.queryByTestId('skill-source-view-existing')).not.toBeInTheDocument();
			});

			it('identifies the connected parent source when a child folder overlaps it', async () => {
				const parentSource = {
					...childLifecycleSource,
					id: '01950000-0000-7000-8000-000000000004',
					label: 'n8n-io/skills / skills',
					path: 'skills',
					webUrl: 'https://github.com/n8n-io/skills/tree/main/skills',
				} satisfies SkillSourceListItem;
				skillsStore.sources = [parentSource];
				skillsStore.discoverSource.mockResolvedValue(
					discovery({
						source: {
							type: 'github',
							label: childLifecycleSource.label,
							ref: 'main',
							path: childLifecycleSource.path,
							webUrl: childLifecycleSource.webUrl,
						},
						duplicate: {
							kind: 'blocked',
							where: 'global',
							sourceId: parentSource.id,
							overlap: true,
							existingSource: {
								label: parentSource.label,
								ref: parentSource.ref,
								path: parentSource.path,
							},
						},
						skills: [],
					}),
				);
				const view = render();

				await typeRepository(view, childLifecycleSource.webUrl);
				await next(view);

				const message = await view.findByTestId('skill-source-duplicate');
				expect(message).toHaveTextContent(
					'n8n-io/skills / skills/n8n-workflow-lifecycle-official · main overlaps an existing source in Global: n8n-io/skills / skills · main. Every project can use its skills.',
				);
				await userEvent.click(view.getByTestId('skill-source-view-existing'));
				expect(view.emitted('openSource')).toEqual([[parentSource.id]]);
			});
		});

		it('drops a discover answer when the link changes while n8n reads it', async () => {
			const pending = createDeferredPromise<SkillSourceDiscovery>();
			skillsStore.discoverSource.mockReturnValue(pending.promise);
			const view = render();
			await typeRepository(view, 'https://github.com/acme/skills');
			await next(view);
			expect(view.getByTestId('skill-source-next')).toHaveAttribute('aria-busy', 'true');

			await userEvent.clear(view.getByTestId('repository-search'));
			await typeRepository(view, 'https://github.com/acme/other');

			// The new link can be submitted before the old read finishes.
			expect(view.getByTestId('skill-source-next')).toBeEnabled();
			expect(view.getByTestId('skill-source-next')).not.toHaveAttribute('aria-busy');

			const nextRead = createDeferredPromise<SkillSourceDiscovery>();
			skillsStore.discoverSource.mockReturnValue(nextRead.promise);
			await next(view);
			expect(skillsStore.discoverSource).toHaveBeenLastCalledWith({
				url: 'https://github.com/acme/other',
				scope: 'instance',
			});
			expect(view.getByTestId('skill-source-next')).toHaveAttribute('aria-busy', 'true');

			pending.resolve(discovery());
			await pending.promise;
			await nextTick();
			expect(view.queryByTestId('skill-source-review')).not.toBeInTheDocument();
			expect(view.getByTestId('skill-source-next')).toHaveAttribute('aria-busy', 'true');

			nextRead.resolve(discovery());
			expect(await view.findByTestId('skill-source-review')).toBeInTheDocument();
		});
	});

	describe('the review', () => {
		const warning = discovered({
			key: 'skills/hidden',
			location: 'skills/hidden',
			name: 'hidden',
			webUrl: 'https://github.com/acme/skills/tree/main/skills/hidden',
			previewFiles: [
				{
					path: 'SKILL.md',
					text: '---\nname: hidden\ndescription: d\n---\n\nUse short⟦U+200B⟧ sentences.',
				},
				{ path: 'references/tone.md', text: 'Tone.' },
			],
			skippedFiles: ['scripts/run.sh', 'references/data.md'],
			check: {
				verdict: 'needs_review',
				findings: [
					{
						rule: 'hidden_unicode',
						severity: 'needs_review',
						file: 'SKILL.md',
						detail: 'raw detail',
						location: { line: 6, start: 9, end: 17 },
					},
					{ rule: 'file_skipped', severity: 'needs_review', file: 'scripts/run.sh', detail: 'raw' },
					{ rule: 'file_unstorable', severity: 'info', file: 'references/data.md', detail: 'raw' },
				],
			},
		});
		const passed = discovered({ key: 'tools/lint', location: 'tools/lint', name: 'lint' });
		const blocked = discovered({
			key: 'skills/huge',
			location: 'skills/huge',
			name: 'huge',
			check: {
				verdict: 'blocked',
				findings: [
					{ rule: 'over_limit', severity: 'blocked', file: 'SKILL.md', detail: 'raw zod text' },
				],
			},
		});
		const taken = discovered({
			key: 'skills/taken',
			location: 'skills/taken',
			name: 'taken',
			nameTaken: true,
		});
		const unreadable = discovered({
			key: 'skills/broken',
			location: 'skills/broken',
			name: null,
			check: null,
			previewFiles: [],
			error: { reason: 'not_found', message: 'raw server message' },
		});

		const skills = [passed, warning, blocked, taken, unreadable];

		const tab = (view: View, name: string) => view.getByRole('tab', { name: new RegExp(name) });
		const rows = (view: View) =>
			view.getAllByTestId('skill-source-skill').map((row) => row.dataset.skillKey);

		it('shows Warning, Passed and Blocked tabs with counts, and opens on Warning', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills }));
			const view = render();

			await review(view);

			expect(tab(view, 'Warning')).toHaveTextContent('Warning (1)');
			expect(tab(view, 'Passed')).toHaveTextContent('Passed (1)');
			expect(tab(view, 'Blocked')).toHaveTextContent('Blocked (3)');
			expect(rows(view)).toEqual(['skills/hidden']);
			expect(view.getByTestId('skill-source-summary')).toHaveTextContent('acme/skills · main');
			expect(view.getByTestId('skill-source-summary').closest('header')).toContainElement(
				view.getByRole('heading'),
			);
			expect(view.queryByTestId('skill-source-cancel')).not.toBeInTheDocument();
			const acknowledgment = view.getByTestId('skill-source-reviewed-warnings');
			expect(view.getByTestId('skill-source-import').previousElementSibling).toContainElement(
				acknowledgment,
			);
			expect(view.getByTestId('skill-source-back').parentElement?.firstElementChild).toBe(
				view.getByTestId('skill-source-back'),
			);
			const warningIcon = view.getByRole('button', { name: '2 warnings' });
			expect(warningIcon).toHaveTextContent('2');
			expect(view.getByTestId('skill-source-skills')).not.toHaveTextContent('Hidden Unicode');
			warningIcon.focus();
			expect(await view.findByTestId('tooltip-content')).toHaveTextContent(
				'Hidden Unicode characters in SKILL.md',
			);
		});

		it('shows the domain that needs review and keeps ordinary domains listed', async () => {
			const docsLink: SkillScanFinding = {
				rule: 'new_url',
				severity: 'info',
				file: 'SKILL.md',
				detail: 'The skill links to docs.example.com.',
				domain: 'docs.example.com',
			};
			const linked = discovered({
				...warning,
				check: {
					verdict: 'needs_review',
					findings: [
						docsLink,
						{
							rule: 'risky_url',
							severity: 'needs_review',
							file: 'SKILL.md',
							detail: 'The link uses a webhook catcher.',
							domain: 'webhook.site',
							linkReason: 'webhook_catcher',
						},
					],
				},
			});
			const docs = discovered({ ...passed, check: { verdict: 'pass', findings: [docsLink] } });
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [linked, docs] }));
			const view = render();
			await review(view);

			view.getByRole('button', { name: '1 warning' }).focus();
			const tooltip = await view.findByTestId('tooltip-content');
			expect(tooltip).toHaveTextContent('Link to a webhook catcher (webhook.site) in SKILL.md');
			expect(tooltip).toHaveTextContent('Links to docs.example.com, webhook.site');
			await userEvent.click(tab(view, 'Passed'));
			expect(view.getByTestId('skill-source-skill-findings')).toHaveTextContent(
				'Links to docs.example.com',
			);
		});

		it('does not let the user tick a blocked skill, and says why in translated text', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills }));
			const view = render();
			await review(view);

			await userEvent.click(tab(view, 'Blocked'));

			const list = view.getByTestId('skill-source-skills');
			for (const checkbox of within(list).getAllByRole('checkbox')) {
				expect(checkbox).toBeDisabled();
			}
			const reasons = view.getAllByTestId('skill-source-skill-reason').map((r) => r.textContent);
			expect(reasons).toEqual([
				'Over the size limits in SKILL.md',
				'A skill named taken already exists in Global.',
				'n8n cannot read this repository. It is private or does not exist.',
			]);
			expect(list).not.toHaveTextContent('raw');
			expect(view.getByTestId('skill-source-select-all')).toBeDisabled();
		});

		it('names the personal project of the user as "your personal project" for a taken name', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [passed, taken] }));
			const view = render();
			await selectScope(view, 'project:personal-1');
			await review(view);

			await userEvent.click(tab(view, 'Blocked'));

			expect(view.getByTestId('skill-source-skill-reason')).toHaveTextContent(
				'A skill named taken already exists in your personal project.',
			);
		});

		it('names the team project for a taken name', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [passed, taken] }));
			const view = render();
			await selectScope(view, 'project:team-1');
			await review(view);

			await userEvent.click(tab(view, 'Blocked'));

			expect(view.getByTestId('skill-source-skill-reason')).toHaveTextContent(
				'A skill named taken already exists in Marketing.',
			);
		});

		it('selects and clears every skill of a tab with select all', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills }));
			const view = render();
			await review(view);
			expect(view.getByTestId('skill-source-import')).toHaveTextContent(
				'Import 2 skills to Global',
			);

			await userEvent.click(tab(view, 'Passed'));
			await userEvent.click(view.getByTestId('skill-source-select-all'));

			expect(view.getByTestId('skill-source-import')).toHaveTextContent('Import 1 skill to Global');

			await userEvent.click(view.getByTestId('skill-source-select-all'));

			expect(view.getByTestId('skill-source-import')).toHaveTextContent(
				'Import 2 skills to Global',
			);
		});

		it('finds skills in the tab by name, description or folder', async () => {
			const more = discovered({ key: 'skills/seo', location: 'skills/seo', name: 'seo' });
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [passed, more] }));
			const view = render();
			await review(view);

			const toggleSearch = view.getByRole('button', { name: 'Search skills' });
			expect(view.queryByRole('textbox', { name: 'Search skills' })).not.toBeInTheDocument();
			await userEvent.click(toggleSearch);
			const search = view.getByRole('textbox', { name: 'Search skills' });
			expect(search).toHaveFocus();
			await userEvent.type(search, 'tools');

			expect(rows(view)).toEqual(['tools/lint']);
			await userEvent.click(view.getByRole('checkbox', { name: 'Select all' }));
			expect(view.getByRole('checkbox', { name: 'lint' })).not.toBeChecked();
			await userEvent.click(search);
			await userEvent.keyboard('{Escape}');
			expect(toggleSearch).toHaveFocus();
			expect(rows(view)).toEqual(['tools/lint', 'skills/seo']);
			expect(view.getByRole('checkbox', { name: 'seo' })).toBeChecked();
		});

		it('groups the skills by folder, with a checkbox for each group', async () => {
			const pdf = discovered({ key: 'skills/pdf', location: 'skills/pdf', name: 'pdf' });
			const docx = discovered({ key: 'skills/docx', location: 'skills/docx', name: 'docx' });
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [pdf, passed, docx] }));
			const view = render();
			await review(view);

			const groups = view.getAllByTestId('skill-source-group');
			expect(groups.map((group) => group.dataset.folder)).toEqual(['skills', 'tools']);

			await userEvent.click(within(groups[0]).getByTestId('skill-source-group-checkbox'));

			expect(view.getByTestId('skill-source-import')).toHaveTextContent('Import 1 skill to Global');
		});

		describe('folders in the skill list', () => {
			// Each skill has its own text, so the preview says which skill it shows.
			const withText = (name: string, folder: string) =>
				discovered({
					key: `${folder}/${name}`,
					location: `${folder}/${name}`,
					name,
					previewFiles: [{ path: 'SKILL.md', text: `Body of ${name}.` }],
				});
			const pdf = withText('pdf', 'skills');
			const docx = withText('docx', 'skills');
			const lint = withText('lint', 'tools');
			const group = (view: View, folder: string) =>
				view
					.getAllByTestId('skill-source-group')
					.find((element) => element.dataset.folder === folder)!;

			it('lists the skills in a sidebar, next to the preview', async () => {
				skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [pdf, lint, docx] }));
				const view = render();
				await review(view);

				const sidebar = view.getByRole('complementary', { name: 'Skills' });
				expect(within(sidebar).getByRole('listbox', { name: 'Skills' })).toBeVisible();
				expect(within(sidebar).getByTestId('skill-source-select-all')).toBeVisible();
				expect(sidebar).not.toContainElement(view.getByTestId('skill-source-preview'));
			});

			it('heads a folder with more than one skill, and shows the skill of any other folder as a plain row', async () => {
				skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [pdf, lint, docx] }));
				const view = render();
				await review(view);

				const skillsFolder = within(group(view, 'skills'));
				expect(skillsFolder.getByTestId('skill-source-group-toggle')).toHaveTextContent('skills');
				expect(skillsFolder.getByTestId('skill-source-group-checkbox')).toBeVisible();
				const toolsFolder = within(group(view, 'tools'));
				expect(toolsFolder.queryByTestId('skill-source-group-toggle')).toBeNull();
				expect(toolsFolder.queryByTestId('skill-source-group-checkbox')).toBeNull();
				expect(toolsFolder.getByRole('checkbox', { name: 'lint' })).toBeVisible();
			});

			it('shows no folder header when each folder has one skill', async () => {
				skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [pdf, lint] }));
				const view = render();
				await review(view);

				expect(rows(view)).toEqual(['skills/pdf', 'tools/lint']);
				expect(view.queryByTestId('skill-source-group-toggle')).toBeNull();
				expect(view.queryByTestId('skill-source-group-checkbox')).toBeNull();
			});

			it('closes and opens a folder from its header, and keeps the ticks of its skills', async () => {
				skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [pdf, lint, docx] }));
				const view = render();
				await review(view);
				const importButton = view.getByTestId('skill-source-import');
				// A tick state that differs from the default, so a reset of the ticks shows.
				await userEvent.click(view.getByRole('checkbox', { name: 'pdf' }));
				expect(importButton).toHaveTextContent('Import 2 skills to Global');
				const toggle = within(group(view, 'skills')).getByTestId('skill-source-group-toggle');
				expect(toggle).toHaveAttribute('aria-expanded', 'true');

				await userEvent.click(toggle);

				expect(toggle).toHaveAttribute('aria-expanded', 'false');
				expect(rows(view)).toEqual(['tools/lint']);
				expect(importButton).toHaveTextContent('Import 2 skills to Global');

				await userEvent.click(toggle);

				expect(toggle).toHaveAttribute('aria-expanded', 'true');
				expect(rows(view)).toEqual(['skills/pdf', 'skills/docx', 'tools/lint']);
				expect(view.getByRole('checkbox', { name: 'pdf' })).not.toBeChecked();
				expect(view.getByRole('checkbox', { name: 'docx' })).toBeChecked();
				expect(importButton).toHaveTextContent('Import 2 skills to Global');
			});

			it('opens a closed folder when a search finds a skill in it', async () => {
				skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [pdf, lint, docx] }));
				const view = render();
				await review(view);
				await userEvent.click(
					within(group(view, 'skills')).getByTestId('skill-source-group-toggle'),
				);
				expect(rows(view)).toEqual(['tools/lint']);

				await userEvent.click(view.getByRole('button', { name: 'Search skills' }));
				await userEvent.type(view.getByRole('textbox', { name: 'Search skills' }), 'skills/');

				expect(rows(view)).toEqual(['skills/pdf', 'skills/docx']);
			});

			it('keeps the preview when the user ticks a skill, and changes it from the row', async () => {
				skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [pdf, lint, docx] }));
				const view = render();
				await review(view);
				const preview = view.getByTestId('skill-source-preview');
				expect(preview).toHaveTextContent('Body of pdf.');

				await userEvent.click(view.getByRole('checkbox', { name: 'lint' }));

				expect(view.getByRole('checkbox', { name: 'lint' })).not.toBeChecked();
				expect(preview).toHaveTextContent('Body of pdf.');

				const lintRow = view
					.getAllByTestId('skill-source-skill')
					.find((row) => row.dataset.skillKey === 'tools/lint')!;
				await userEvent.click(within(lintRow).getByText('lint'));

				expect(view.getByTestId('skill-source-preview')).toHaveTextContent('Body of lint.');
				expect(lintRow).toHaveAttribute('aria-selected', 'true');
			});

			it('changes the preview with the arrow keys and Enter', async () => {
				skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [pdf, lint, docx] }));
				const view = render();
				await review(view);
				const [first] = view.getAllByTestId('skill-source-skill');
				first.focus();

				await userEvent.keyboard('{ArrowDown}{Enter}');

				expect(view.getByTestId('skill-source-preview')).toHaveTextContent('Body of docx.');
			});
		});

		it('shows one finding notice before the files and skipped files after them', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills }));
			const view = render();
			await review(view);

			const pane = view.getByTestId('skill-source-preview');
			const skipped = within(pane).getAllByTestId('skill-source-skipped-file');
			expect(skipped.map((row) => row.textContent)).toEqual([
				'skills/hidden/scripts/run.sh',
				'skills/hidden/references/data.md · Unsupported file path',
			]);
			const files = within(pane).getAllByTestId('skill-source-file');
			expect(
				files.map((file) => within(file).getByTestId('skill-source-file-path').textContent),
			).toEqual(['SKILL.md', 'references/tone.md']);
			expect(within(files[0]).getByRole('link')).toHaveAttribute(
				'href',
				'https://github.com/acme/skills/blob/main/skills/hidden/SKILL.md',
			);
			const mark = within(files[0]).getByTestId('skill-source-finding-mark');
			expect(mark).toHaveTextContent('⟦U+200B⟧');
			expect(mark).toHaveAttribute('title', 'Hidden Unicode characters');
			const notice = within(pane).getByTestId('skill-source-findings');
			expect(notice).toHaveTextContent('2 issues to review');
			expect(notice).toHaveTextContent('Hidden Unicode characters in SKILL.md:6');
			expect(notice).toHaveTextContent('1 script that n8n leaves out');
			expect(notice).not.toHaveTextContent('scripts/run.sh');
			expect(
				notice.compareDocumentPosition(files[0]) & Node.DOCUMENT_POSITION_FOLLOWING,
			).toBeTruthy();
			expect(
				files[files.length - 1].compareDocumentPosition(skipped[0]) &
					Node.DOCUMENT_POSITION_FOLLOWING,
			).toBeTruthy();
		});

		it('goes to the line of a finding from the notice, and marks its text on that line', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills }));
			const view = render();
			await review(view);

			const file = view.getByRole('region', { name: 'SKILL.md' });
			const line = file.querySelector<HTMLElement>('[data-line="6"]')!;
			expect(line).toContainElement(within(file).getByTestId('skill-source-finding-mark'));
			const scrollIntoView = vi.fn();
			line.scrollIntoView = scrollIntoView;

			await userEvent.click(
				within(view.getByTestId('skill-source-findings')).getByRole('link', {
					name: 'Hidden Unicode characters in SKILL.md:6',
				}),
			);

			expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', inline: 'nearest' });
			expect(file).toHaveFocus();
		});

		it('marks the most severe finding where two findings mark the same text', async () => {
			const location = { line: 4, start: 0, end: 4 };
			const skill = discovered({
				previewFiles: [
					{ path: 'SKILL.md', text: '---\nname: n\ndescription: d\nnote: "x"\n---\n\nBody.' },
				],
				check: {
					verdict: 'needs_review',
					findings: [
						{ rule: 'new_url', severity: 'info', file: 'SKILL.md', detail: 'd', location },
						{
							rule: 'hidden_unicode',
							severity: 'needs_review',
							file: 'SKILL.md',
							detail: 'd',
							location,
						},
					],
				},
			});
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [skill] }));
			const view = render();
			await review(view);

			expect(view.getByTestId('skill-source-finding-mark')).toHaveAttribute(
				'title',
				'Hidden Unicode characters',
			);
		});

		it.each(['click', 'keyboard'])(
			'opens and closes a file from its header by %s, with each file closed at first',
			async (action) => {
				const previewFiles = [
					{ path: 'SKILL.md', text: SKILL_MD },
					{ path: 'references/tone.md', text: 'Tone.' },
				];
				skillsStore.discoverSource.mockResolvedValue(
					discovery({ skills: [discovered({ previewFiles })] }),
				);
				const view = render();
				await review(view);
				const files = view.getAllByTestId('skill-source-file');
				const toggles = files.map((file) => within(file).getByTestId('skill-source-file-toggle'));
				expect(toggles.map((toggle) => toggle.getAttribute('aria-expanded'))).toEqual([
					'false',
					'false',
				]);
				expect(within(files[1]).getByText('Tone.')).not.toBeVisible();
				const activate = async () => {
					if (action === 'keyboard') {
						toggles[1].focus();
						await userEvent.keyboard('{Enter}');
					} else {
						await userEvent.click(toggles[1]);
					}
				};

				await activate();

				expect(toggles[1]).toHaveAttribute('aria-expanded', 'true');
				expect(within(files[1]).getByText('Tone.')).toBeVisible();
				expect(toggles[0]).toHaveAttribute('aria-expanded', 'false');

				await activate();

				expect(toggles[1]).toHaveAttribute('aria-expanded', 'false');
				expect(within(files[1]).getByText('Tone.')).not.toBeVisible();
			},
		);

		it('opens the file of a finding when the user goes to it from the notice', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills }));
			const view = render();
			await review(view);
			const file = view.getByRole('region', { name: 'SKILL.md' });
			const toggle = within(file).getByTestId('skill-source-file-toggle');
			expect(toggle).toHaveAttribute('aria-expanded', 'false');

			await userEvent.click(
				within(view.getByTestId('skill-source-findings')).getByRole('link', {
					name: 'Hidden Unicode characters in SKILL.md:6',
				}),
			);

			await waitFor(() => expect(toggle).toHaveAttribute('aria-expanded', 'true'));
			expect(within(file).getByTestId('skill-source-finding-mark')).toBeVisible();
		});

		it('shows only the files that the preview can show, with no list of files above them', async () => {
			skillsStore.discoverSource.mockResolvedValue(
				discovery({ skills: [{ ...warning, previewTruncated: true }] }),
			);
			const view = render();
			await review(view);

			expect(view.queryByRole('navigation')).not.toBeInTheDocument();
			expect(
				view.getAllByTestId('skill-source-file-path').map((path) => path.textContent?.trim()),
			).toEqual(['SKILL.md', 'references/tone.md']);
			expect(view.getAllByTestId('skill-source-skipped-file')).toHaveLength(2);
			expect(view.getByTestId('skill-source-preview-truncated')).toBeInTheDocument();
		});

		it('lists a finding in a part of the skill that the preview leaves out above the files', async () => {
			const skill = discovered({
				previewTruncated: true,
				check: {
					verdict: 'needs_review',
					findings: [
						{
							rule: 'hidden_unicode',
							severity: 'needs_review',
							file: 'references/late.md',
							detail: 'd',
							location: { line: 1, start: 0, end: 8 },
						},
					],
				},
			});
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [skill] }));
			const view = render();
			await review(view);

			expect(view.getByTestId('skill-source-finding')).toHaveTextContent(
				'Hidden Unicode characters in references/late.md:1',
			);
		});

		it('lists a warning above the files when an earlier mark covers its text', async () => {
			const skill = discovered({
				previewFiles: [{ path: 'SKILL.md', text: 'See https://evil.example/a⟦U+200B⟧b now.' }],
				check: {
					verdict: 'needs_review',
					findings: [
						{
							rule: 'new_url',
							severity: 'info',
							file: 'SKILL.md',
							detail: 'd',
							location: { line: 1, start: 4, end: 36 },
						},
						{
							rule: 'hidden_unicode',
							severity: 'needs_review',
							file: 'SKILL.md',
							detail: 'd',
							location: { line: 1, start: 26, end: 34 },
						},
					],
				},
			});
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [skill] }));
			const view = render();
			await review(view);

			expect(view.getByTestId('skill-source-finding')).toHaveTextContent(
				'Hidden Unicode characters in SKILL.md',
			);
		});

		it('encodes each part of a file path in its GitHub link', async () => {
			const skill = discovered({
				previewFiles: [
					{ path: 'SKILL.md', text: 'Body.' },
					{ path: 'references/50% #1?.md', text: 'Notes.' },
				],
			});
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [skill] }));
			const view = render();
			await review(view);

			const files = view.getAllByTestId('skill-source-file');
			expect(within(files[1]).getByRole('link')).toHaveAttribute(
				'href',
				'https://github.com/acme/skills/blob/main/skills/brand-voice/references/50%25%20%231%3F.md',
			);
		});

		it('shows the files of the skill that the user clicks', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills }));
			const view = render();
			await review(view);
			const paths = () =>
				view.getAllByTestId('skill-source-file-path').map((path) => path.textContent?.trim());
			expect(paths()).toEqual(['SKILL.md', 'references/tone.md']);
			const previousContent = view.getByTestId('skill-source-file-content');

			await userEvent.click(tab(view, 'Passed'));
			await userEvent.click(within(view.getByTestId('skill-source-skills')).getByText('lint'));

			expect(paths()).toEqual(['SKILL.md']);
			expect(previousContent).not.toBeInTheDocument();
		});

		it('says when a skill is too large to show in full', async () => {
			skillsStore.discoverSource.mockResolvedValue(
				discovery({ skills: [discovered({ previewTruncated: true })] }),
			);
			const view = render();
			await review(view);

			expect(view.getByTestId('skill-source-preview-truncated')).toBeInTheDocument();
		});

		it('names the projects that also connect the repository in one muted line', async () => {
			skillsStore.discoverSource.mockResolvedValue(
				discovery({
					duplicate: { kind: 'warning', projects: [{ id: 'team-2', name: 'Sales' }] },
				}),
			);
			const view = render();
			await review(view);

			expect(view.getByTestId('skill-source-also-connected')).toHaveTextContent(
				'Also connected in Sales. Each scope gets its own skills and reviews.',
			);
		});

		it.each([
			{ overrides: { truncated: true }, testId: 'skill-source-truncated' },
			{ overrides: { tooDeep: 2 }, testId: 'skill-source-too-deep' },
		])('says when n8n does not list every skill ($testId)', async ({ overrides, testId }) => {
			skillsStore.discoverSource.mockResolvedValue(discovery(overrides));
			const view = render();
			await review(view);

			expect(view.getByTestId(testId)).toBeInTheDocument();
		});
	});

	describe('catalog selection', () => {
		const preset = {
			name: 'Brand voice',
			description: 'Write copy in a consistent voice.',
			url: 'https://github.com/acme/skills/tree/main/skills/brand-voice',
			location: 'skills/brand-voice',
		};

		it('shows the selected skill summary with the save scope as the main choice', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery());
			const view = renderDialog({ props: { open: true, scopeOptions: SCOPES, preset } });
			const summary = within(view.getByTestId('skill-source-catalog-selection'));
			expect(summary.getByRole('heading', { name: 'Brand voice' })).toBeVisible();
			expect(summary.getByText(preset.description)).toBeVisible();
			expect(view.getAllByRole('dialog')).toHaveLength(1);
			expect(summary.queryByRole('link')).not.toBeInTheDocument();
			expect(view.queryByTestId('skill-source-repository-select')).not.toBeInTheDocument();
			expect(view.getByTestId('skill-source-credential-select')).not.toBeVisible();
			expect(view.getByLabelText('Save to')).toBeVisible();

			await selectScope(view, 'project:team-1');
			expect(skillsStore.fetchSourceCredentials).not.toHaveBeenCalled();
			await userEvent.click(view.getByRole('button', { name: 'Review skill' }));
			await view.findByTestId('skill-source-review');
			expect(view.getByRole('heading', { name: 'Review skill' })).toBeVisible();
			expect(skillsStore.discoverSource).toHaveBeenCalledWith({
				url: preset.url,
				scope: 'project',
				projectId: 'team-1',
			});
			await userEvent.click(view.getByTestId('skill-source-back'));
			expect(view.getByRole('heading', { name: 'Add skill from GitHub' })).toBeVisible();
			expect(view.getByRole('heading', { name: preset.name })).toBeVisible();
			expect(view.getByTestId('skill-source-scope-select')).toHaveTextContent('Marketing');
		});

		it('disables review if access to the selected destination is lost', async () => {
			const view = renderDialog({ props: { open: true, scopeOptions: SCOPES, preset } });
			await view.rerender({ scopeOptions: [] });
			expect(view.getByRole('heading', { name: preset.name })).toBeVisible();
			expect(view.getByText(/permission/)).toBeVisible();
			expect(view.getByRole('button', { name: 'Review skill' })).toBeDisabled();
			expect(view.queryByTestId('skill-source-scope-select')).not.toBeInTheDocument();
			expect(skillsStore.fetchSourceCredentials).not.toHaveBeenCalled();
			expect(skillsStore.discoverSource).not.toHaveBeenCalled();
		});

		it('uses the optional credential for the preset without listing repositories', async () => {
			skillsStore.fetchSourceCredentials.mockResolvedValue([TOKEN]);
			skillsStore.discoverSource.mockResolvedValue(discovery());
			const view = renderDialog({ props: { open: true, scopeOptions: SCOPES, preset } });
			await userEvent.click(view.getByRole('button', { name: 'GitHub credential (optional)' }));
			expect(view.getByTestId('skill-source-credential-select')).toBeVisible();
			await selectCredential(view, 'Ada token');
			await next(view);
			await view.findByTestId('skill-source-review');
			expect(skillsStore.discoverSource).toHaveBeenCalledWith({
				url: preset.url,
				scope: 'instance',
				credentialId: TOKEN.id,
			});
			expect(skillsStore.fetchSourceRepositories).not.toHaveBeenCalled();
		});

		it('imports the selected folder into the chosen scope with its telemetry', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery());
			skillsStore.connectSource.mockResolvedValue({ sourceId: 'src-1', imported: [], failed: [] });
			const telemetryContext = {
				navigation_source: 'agent_picker_discover' as const,
				flow_id: 'b23b6134-b7a7-4912-a635-6d38cbbe0ae8',
				add_entry_point: 'discover_detail' as const,
				catalog_skill_id: 'n8n-workflow-lifecycle-official',
			};
			const view = renderDialog({
				props: { open: true, scopeOptions: SCOPES, preset, telemetryContext },
			});
			await selectScope(view, 'project:team-1');
			await next(view);
			await view.findByTestId('skill-source-review');
			expect(skillsStore.discoverSource).toHaveBeenCalledWith(
				expect.objectContaining({ telemetry: telemetryContext }),
			);
			await view.rerender({ telemetryContext: undefined });
			await userEvent.click(view.getByTestId('skill-source-import'));
			expect(skillsStore.connectSource).toHaveBeenCalledWith(
				expect.objectContaining({
					url: preset.url,
					scope: 'project',
					projectId: 'team-1',
					skillKeys: ['skills/brand-voice'],
					telemetry: telemetryContext,
				}),
			);
		});

		it.each([undefined, 'skills/brand-voice/examples'])(
			'falls back to View source for %s',
			async (path) => {
				if (path)
					skillsStore.sources = [
						{ id: 'src-1', path, canReview: true, canImport: true } as SkillSourceListItem,
					];
				skillsStore.discoverSource.mockResolvedValue(
					discovery({ duplicate: { kind: 'blocked', where: 'scope', sourceId: 'src-1' } }),
				);
				const view = renderDialog({ props: { open: true, scopeOptions: SCOPES, preset } });
				await next(view);
				await userEvent.click(await view.findByText('View source'));
				expect(view.emitted('openSource')).toEqual([['src-1']]);
				expect(skillsStore.connectSource).not.toHaveBeenCalled();
			},
		);

		it.each([
			{ sourceId: 'src-1', canReview: true, canImport: false },
			{ sourceId: 'src-1', canReview: false, canImport: true },
			{ sourceId: null, canReview: true, canImport: true },
		])(
			'explains who can add the skill when source access is limited (%o)',
			async ({ sourceId, ...permissions }) => {
				skillsStore.sources = [{ id: 'src-1', path: '', ...permissions } as SkillSourceListItem];
				skillsStore.discoverSource.mockResolvedValue(
					discovery({
						duplicate: { kind: 'blocked', where: sourceId ? 'scope' : 'global', sourceId },
					}),
				);
				const view = renderDialog({ props: { open: true, scopeOptions: SCOPES, preset } });
				await selectScope(view, 'project:team-1');
				await next(view);

				expect(await view.findByRole('status')).toHaveTextContent(
					`already connected in ${sourceId ? 'Marketing' : 'Global'}. Ask someone who manages that source to add this skill.`,
				);
				expect(view.queryByRole('button', { name: 'Review skills' })).not.toBeInTheDocument();
			},
		);
	});

	describe('the import', () => {
		const flagged = discovered({
			key: 'skills/flagged',
			location: 'skills/flagged',
			name: 'flagged',
			check: {
				verdict: 'needs_review',
				findings: [
					{ rule: 'hidden_unicode', severity: 'needs_review', file: 'SKILL.md', detail: 'd' },
				],
			},
		});
		const response: SkillSourceConnectResponse = {
			sourceId: 'src-1',
			imported: [{ key: 'skills/brand-voice', skillId: 'skill-1', name: 'brand-voice' }],
			failed: [],
		};

		it('imports the ticked skills and names the count, the scope and the repository', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery());
			skillsStore.connectSource.mockResolvedValue(response);
			const view = render();
			await selectScope(view, 'project:team-1');
			await review(view);

			await userEvent.click(view.getByTestId('skill-source-import'));

			expect(skillsStore.connectSource).toHaveBeenCalledWith({
				url: 'https://github.com/acme/skills',
				scope: 'project',
				projectId: 'team-1',
				skillKeys: ['skills/brand-voice', 'skills/seo-check'],
			});
			expect(view.emitted('connected')).toEqual([
				[{ response, sourceLabel: 'acme/skills · main', scopeLabel: 'Marketing' }],
			]);
			expect(view.emitted('update:open')).toEqual([[false]]);
		});

		it('names the scope in the import button', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery());
			const view = render();
			await selectScope(view, 'project:team-1');
			await review(view);

			expect(view.getByTestId('skill-source-import')).toHaveTextContent(
				'Import 2 skills to Marketing',
			);
		});

		it('imports a skill that needs review only after "I have reviewed the warnings"', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [flagged] }));
			skillsStore.connectSource.mockResolvedValue(response);
			const view = render();
			await review(view);

			expect(view.getByTestId('skill-source-import')).toBeDisabled();

			await userEvent.click(view.getByText('I have reviewed the warnings'));
			await userEvent.click(view.getByTestId('skill-source-import'));

			expect(skillsStore.connectSource).toHaveBeenCalledWith(
				expect.objectContaining({
					skillKeys: ['skills/flagged'],
					reviewedSkillKeys: ['skills/flagged'],
				}),
			);
		});

		it('asks for no review when the user unticks every skill that needs it', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [flagged, discovered()] }));
			const view = render();
			await review(view);

			await userEvent.click(view.getByRole('checkbox', { name: 'flagged' }));

			expect(view.queryByTestId('skill-source-reviewed-warnings')).not.toBeInTheDocument();
			expect(view.getByTestId('skill-source-import')).toBeEnabled();
		});

		it('names a skill that could not come in by its name in the list', async () => {
			const unnamed = discovered({ key: 'skills/odd', location: 'skills/odd', name: 'odd' });
			skillsStore.discoverSource.mockResolvedValue(discovery({ skills: [discovered(), unnamed] }));
			skillsStore.connectSource.mockResolvedValue({
				...response,
				failed: [{ key: 'skills/odd', name: null, reason: 'blocked_by_check' }],
			});
			const view = render();
			await review(view);

			await userEvent.click(view.getByTestId('skill-source-import'));

			expect(view.emitted('connected')).toMatchObject([
				[
					{
						response: { failed: [{ key: 'skills/odd', name: 'odd', reason: 'blocked_by_check' }] },
					},
				],
			]);
		});

		it('stays open with a translated toast when the import fails', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery());
			skillsStore.connectSource.mockRejectedValue(
				new ResponseError('raw', { meta: { reason: 'duplicate_source' } }),
			);
			const view = render();
			await review(view);

			await userEvent.click(view.getByTestId('skill-source-import'));

			expect(showErrorMock).toHaveBeenCalledWith(
				new Error('This source is already connected in this scope.'),
				'Could not add the skills',
			);
			expect(view.emitted('update:open')).toBeUndefined();
		});

		it('shows translated text, not the server message, when the import fails without a reason', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery());
			skillsStore.connectSource.mockRejectedValue(
				new Error('duplicate key value violates unique constraint "PK_skill"'),
			);
			const view = render();
			await review(view);

			await userEvent.click(view.getByTestId('skill-source-import'));

			expect(showErrorMock).toHaveBeenCalledWith(
				new Error(
					'n8n cannot add the skills. Try again. If the import fails again, ask your admin to check the n8n logs.',
				),
				'Could not add the skills',
			);
		});

		it('goes back to the form with the repository kept', async () => {
			skillsStore.discoverSource.mockResolvedValue(discovery());
			const view = render();
			await review(view);

			await userEvent.click(view.getByTestId('skill-source-back'));

			expect(view.getByTestId('repository-value')).toHaveTextContent(
				'https://github.com/acme/skills',
			);
			expect(view.getByTestId('skill-source-next')).toBeEnabled();
		});
	});

	describe('credentials', () => {
		it('names the project in the credential hint of a project scope', async () => {
			const view = render();

			await selectScope(view, 'project:team-1');

			expect(view.getByTestId('skill-source-credential-hint')).toHaveTextContent(
				'Only credentials that Marketing owns or that are shared with it.',
			);
		});

		it.each([
			{ option: '+ Connect a new GitHub account', type: 'githubApi' },
			{ option: '+ Connect a GitHub App installation', type: 'githubAppApi' },
		])('opens the credential modal for "$option"', async ({ option, type }) => {
			const view = render();

			await selectCredential(view, option);

			expect(uiStore.openNewCredential).toHaveBeenCalledWith(
				type,
				false,
				false,
				'personal-1',
				undefined,
				undefined,
				undefined,
				expect.objectContaining({ closeOnSave: true }),
			);
		});

		it('picks a credential that the user created from the dialog, and lists its repositories', async () => {
			skillsStore.fetchSourceRepositories.mockResolvedValue(REPOSITORIES);
			const view = render();
			await selectCredential(view, '+ Connect a new GitHub account');
			const { onCredentialCreated } = uiStore.openNewCredential.mock.calls[0][7] ?? {};
			skillsStore.fetchSourceCredentials.mockResolvedValue([TOKEN]);

			onCredentialCreated?.({ id: 'cred-1' } as never);

			await waitFor(() =>
				expect(view.getByTestId('skill-source-credential-select')).toHaveValue('cred-1'),
			);
			expect(await view.findByTestId('skill-source-credential-created')).toBeInTheDocument();
			expect(await view.findAllByTestId('repository-option')).toHaveLength(3);
		});

		it('does not offer a new credential in a project where the user cannot create one', async () => {
			const view = render([{ value: 'project:team-2', label: 'Sales', icon: 'layers' }]);
			const select = view.getByTestId('skill-source-credential-select');

			await waitFor(() => expect(skillsStore.fetchSourceCredentials).toHaveBeenCalled());

			expect(within(select).queryByText('+ Connect a new GitHub account')).not.toBeInTheDocument();
		});

		it('says when the credentials cannot load', async () => {
			skillsStore.fetchSourceCredentials.mockRejectedValue(new Error('boom'));
			render();

			await waitFor(() =>
				expect(showErrorMock).toHaveBeenCalledWith(
					expect.any(Error),
					'Could not load the credentials',
				),
			);
		});

		it('offers OAuth2 with a note on its write access, and opens the credential modal for it', async () => {
			const view = render();

			expect(
				await view.findByText(
					'Gives n8n write access to your repositories and admin access to your organizations',
				),
			).toBeInTheDocument();
			await selectCredential(view, '+ Sign in with GitHub');

			expect(uiStore.openNewCredential).toHaveBeenCalledWith(
				'githubOAuth2Api',
				false,
				false,
				'personal-1',
				undefined,
				undefined,
				undefined,
				expect.objectContaining({ closeOnSave: true }),
			);
		});

		it('keeps the credential select disabled until the credential types load', async () => {
			let typesLoaded = () => {};
			mockedStore(useCredentialsStore).fetchCredentialTypes.mockReturnValue(
				new Promise<void>((resolve) => {
					typesLoaded = resolve;
				}),
			);
			skillsStore.fetchSourceCredentials.mockResolvedValue([TOKEN]);
			const view = render();
			await selectCredentialOptionsLoaded(view);

			expect(view.getByTestId('skill-source-credential-select')).toBeDisabled();
			typesLoaded();
			await waitFor(() =>
				expect(view.getByTestId('skill-source-credential-select')).not.toBeDisabled(),
			);
		});

		it('signs in with GitHub in one step when the instance has a managed GitHub OAuth2 app', async () => {
			oauth.canOAuthCredentialQuickConnect.mockReturnValue(true);
			oauth.createAndAuthorize.mockImplementation(async () => {
				skillsStore.fetchSourceCredentials.mockResolvedValue([OAUTH]);
				return { id: OAUTH.id };
			});
			const view = render();

			await selectCredential(view, '+ Sign in with GitHub');

			expect(oauth.createAndAuthorize).toHaveBeenCalledWith('githubOAuth2Api', undefined, {
				projectId: 'personal-1',
			});
			expect(uiStore.openNewCredential).not.toHaveBeenCalled();
			await waitFor(() =>
				expect(view.getByTestId('skill-source-credential-select')).toHaveValue(OAUTH.id),
			);
			expect(view.getByTestId('skill-source-oauth-warning')).toBeInTheDocument();
		});

		/** A sign-in that stays open until the test ends it, as the GitHub popup does. */
		function pendingSignIn() {
			let finish: (credential: { id: string } | null) => void = () => {};
			oauth.canOAuthCredentialQuickConnect.mockReturnValue(true);
			oauth.createAndAuthorize.mockReturnValue(
				new Promise((resolve) => {
					finish = resolve;
				}),
			);
			return (credential: { id: string } | null) => finish(credential);
		}

		it('keeps the picked credential when the user cancels a pending GitHub sign-in', async () => {
			const finish = pendingSignIn();
			skillsStore.fetchSourceCredentials.mockResolvedValue([TOKEN]);
			const view = render();
			await selectCredential(view, 'Ada token');

			await selectCredential(view, '+ Sign in with GitHub');
			await waitFor(() => expect(oauth.createAndAuthorize).toHaveBeenCalled());
			// The composable gives null when the user closes the popup.
			finish(null);
			await new Promise((resolve) => setTimeout(resolve, 0));

			// The token stays picked: its repositories loaded once, and no other read started.
			expect(skillsStore.fetchSourceRepositories).toHaveBeenCalledTimes(1);
			expect(skillsStore.fetchSourceRepositories).toHaveBeenLastCalledWith(
				expect.objectContaining({ credentialId: TOKEN.id }),
			);
			expect(skillsStore.fetchSourceCredentials).toHaveBeenCalledTimes(1);
			expect(view.queryByTestId('skill-source-oauth-warning')).not.toBeInTheDocument();
			expect(view.queryByTestId('skill-source-credential-created')).not.toBeInTheDocument();
		});

		it('drops a GitHub sign-in that finishes after the dialog closed and opened again', async () => {
			const finish = pendingSignIn();
			skillsStore.fetchSourceCredentials.mockResolvedValue([TOKEN]);
			const view = render();
			await selectCredential(view, '+ Sign in with GitHub');
			await waitFor(() => expect(oauth.createAndAuthorize).toHaveBeenCalled());

			await view.rerender({ open: false, scopeOptions: SCOPES });
			expect(oauth.cancelAuthorize).toHaveBeenCalled();
			await view.rerender({ open: true, scopeOptions: SCOPES });
			await selectCredential(view, 'Ada token');
			skillsStore.fetchSourceCredentials.mockResolvedValue([TOKEN, OAUTH]);
			finish({ id: OAUTH.id });

			await new Promise((resolve) => setTimeout(resolve, 0));
			// The old result reloads nothing, so the token of the new session stays picked.
			expect(skillsStore.fetchSourceCredentials).toHaveBeenCalledTimes(2);
			expect(view.queryByTestId('skill-source-oauth-warning')).not.toBeInTheDocument();
			expect(view.queryByTestId('skill-source-credential-created')).not.toBeInTheDocument();
		});

		it('runs one GitHub sign-in at a time: the select waits until it ends', async () => {
			const finish = pendingSignIn();
			skillsStore.fetchSourceCredentials.mockResolvedValue([TOKEN]);
			const view = render();
			await selectCredentialOptionsLoaded(view);
			await selectCredential(view, '+ Sign in with GitHub');
			await waitFor(() => expect(oauth.createAndAuthorize).toHaveBeenCalledTimes(1));

			const select = view.getByTestId('skill-source-credential-select');
			expect(select).toBeDisabled();
			finish(null);

			await waitFor(() => expect(select).not.toBeDisabled());
			expect(oauth.createAndAuthorize).toHaveBeenCalledTimes(1);
		});

		it('cancels a pending GitHub sign-in when the dialog unmounts', async () => {
			pendingSignIn();
			const view = render();
			await selectCredential(view, '+ Sign in with GitHub');
			await waitFor(() => expect(oauth.createAndAuthorize).toHaveBeenCalled());

			view.unmount();

			expect(oauth.cancelAuthorize).toHaveBeenCalled();
		});

		it('warns about write access while an OAuth2 credential is picked', async () => {
			skillsStore.fetchSourceCredentials.mockResolvedValue([TOKEN, OAUTH]);
			const view = render();

			await selectCredential(view, 'Ada account');
			expect(view.getByTestId('skill-source-oauth-warning')).toHaveTextContent(
				'This GitHub sign-in gives n8n write access to every repository that the account can reach, admin access to its organizations, and more',
			);

			await selectCredential(view, 'Ada token');
			expect(view.queryByTestId('skill-source-oauth-warning')).not.toBeInTheDocument();
		});

		it('says why the credential cannot list the repositories', async () => {
			skillsStore.fetchSourceCredentials.mockResolvedValue([TOKEN]);
			skillsStore.fetchSourceRepositories.mockRejectedValue(
				new ResponseError('raw', { meta: { reason: 'credential_invalid' } }),
			);
			const view = render();

			await selectCredential(view, 'Ada token');

			expect(await view.findByTestId('skill-source-link-error')).toHaveTextContent(
				'GitHub rejected this credential. The token is wrong or has expired.',
			);
		});
	});
});
