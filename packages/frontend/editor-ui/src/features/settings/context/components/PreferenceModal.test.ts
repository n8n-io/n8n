import { createComponentRenderer } from '@/__tests__/render';
import { type MockedStore, mockedStore } from '@/__tests__/utils';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { createTestingPinia } from '@pinia/testing';
import { STORES } from '@n8n/stores';
import { useUsersStore } from '@n8n/stores/users.store';
import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { mock } from 'vitest-mock-extended';

import { TELEMETRY_EVENT } from '@n8n/telemetry';

import PreferenceModal from './PreferenceModal.vue';
import { PREFERENCE_TEXT_MAX_LENGTH } from '../context.constants';

import { useContextStore } from '../context.store';
import type { Preference } from '../context.types';
import type { IUser } from '@n8n/rest-api-client/api/users';
import type { Scope } from '@n8n/permissions';
import { ResponseError } from '@n8n/rest-api-client';

const trackMock = vi.fn();
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

// N8nDialog teleports out of the tree (Reka UI's DialogPortal), so replace it
// with a render-inline pass-through that keeps the open state and the header.
vi.mock('@n8n/design-system', async () => {
	const actual = await vi.importActual<typeof import('@n8n/design-system')>('@n8n/design-system');
	const N8nDialog = {
		name: 'N8nDialog',
		props: ['open', 'size', 'header', 'description'],
		emits: ['update:open'],
		template: `
			<div v-if="open" role="dialog" data-test-id="preference-modal">
				<h2>{{ header }}</h2>
				<p v-if="description" data-test-id="preference-modal-description">{{ description }}</p>
				<slot />
			</div>
		`,
	};
	return { ...actual, N8nDialog };
});

vi.mock('vue-router', () => ({
	useRouter: () => ({ push: vi.fn() }),
	useRoute: () => ({ params: {}, query: {} }),
	RouterLink: vi.fn(),
}));

const initialState = {
	[STORES.PROJECTS]: {
		personalProject: { id: 'personal-1', name: 'Me <me@n8n.io>', type: 'personal' },
		myProjects: [
			// The owner of a personal project holds every `projectAiPreference` scope on it.
			{
				id: 'personal-1',
				name: 'Me <me@n8n.io>',
				type: 'personal',
				scopes: ['projectAiPreference:create'],
			},
			// Project admins and editors both hold `projectAiPreference:create`.
			{
				id: 'p-write',
				name: 'Writable Project',
				type: 'team',
				scopes: ['projectAiPreference:create'],
			},
			{
				id: 'p-read',
				name: 'Read Only Project',
				type: 'team',
				scopes: ['projectAiPreference:read'],
			},
		],
	},
};

/** The instance scope is gated on the global `aiPreference:create` scope. */
function currentUser(globalScopes: Scope[]) {
	return mock<IUser>({ id: 'user-1', globalScopes });
}
const renderModal = createComponentRenderer(PreferenceModal);

let pinia: ReturnType<typeof createTestingPinia>;
let contextStore: MockedStore<typeof useContextStore>;
let usersStore: MockedStore<typeof useUsersStore>;

async function scopeOptions() {
	const listOpen = document.querySelector('[role="listbox"][data-state="open"]');
	if (!listOpen) {
		await userEvent.click(screen.getByRole('combobox'));
	}
	return await screen.findAllByRole('option');
}

async function findOption(label: string) {
	const options = await scopeOptions();
	return options.find((option) => option.textContent?.includes(label));
}

describe('PreferenceModal', () => {
	beforeEach(() => {
		pinia = createTestingPinia({ initialState });
		contextStore = mockedStore(useContextStore);
		usersStore = mockedStore(useUsersStore);
		usersStore.currentUser = currentUser([]);
		trackMock.mockReset();
	});

	describe('scope options', () => {
		it('always offers the user scope, which follows the user into every project', async () => {
			renderModal({ props: { open: true, preference: null }, pinia });

			expect(await findOption('Just you · All projects')).toHaveTextContent(
				'Just you · All projects',
			);
		});

		it('offers the personal project next to it, for preferences that apply only there', async () => {
			renderModal({ props: { open: true, preference: null }, pinia });

			expect(await findOption('Just you · Personal project')).toHaveTextContent(
				'Just you · Personal project',
			);
		});

		it('hides "Global" from a user who is not an instance owner or admin', async () => {
			usersStore.currentUser = currentUser([]);

			renderModal({ props: { open: true, preference: null }, pinia });

			expect(await findOption('Global')).toBeUndefined();
		});

		it('offers "Global" to an instance owner or admin', async () => {
			usersStore.currentUser = currentUser(['aiPreference:create']);

			renderModal({ props: { open: true, preference: null }, pinia });

			expect(await findOption('Global')).toHaveTextContent('Global');
		});

		it('offers only the projects the user may write', async () => {
			renderModal({ props: { open: true, preference: null }, pinia });

			expect(await findOption('Writable Project')).toHaveTextContent('Writable Project');
			expect(await findOption('Read Only Project')).toBeUndefined();
		});

		it('keeps the current scope selectable when editing, even without the create right there', async () => {
			// Staying put needs only the update right the Edit button already checked.
			const preference: Preference = {
				id: 'p1',
				content: 'Use sub-workflows.',
				userId: null,
				user: null,
				projectId: 'p-read',
				project: { id: 'p-read', name: 'Read Only Project', type: 'team', icon: null },
				source: 'ui',
				createdBy: null,
				scopes: ['aiPreference:read', 'aiPreference:update'],
				createdAt: '2026-09-08T00:00:00.000Z',
				updatedAt: '2026-09-08T00:00:00.000Z',
			};

			renderModal({ props: { open: true, preference }, pinia });

			expect(await findOption('Read Only Project')).toHaveTextContent('Read Only Project');
		});

		it('locks the scope when the row may be edited but not deleted, because a move deletes it', async () => {
			const preference: Preference = {
				id: 'p1',
				content: 'Use sub-workflows.',
				userId: null,
				user: null,
				projectId: 'p-write',
				project: { id: 'p-write', name: 'Writable Project', type: 'team', icon: null },
				source: 'ui',
				createdBy: null,
				scopes: ['aiPreference:read', 'aiPreference:update'],
				createdAt: '2026-09-08T00:00:00.000Z',
				updatedAt: '2026-09-08T00:00:00.000Z',
			};

			renderModal({ props: { open: true, preference }, pinia });

			// The row stays where it is; the content is still editable.
			expect(await scopeOptions()).toHaveLength(1);
			expect(await findOption('Writable Project')).toHaveTextContent('Writable Project');
		});

		it("adds another user's row as its own option, so an admin can edit it in place", async () => {
			usersStore.currentUser = currentUser(['aiPreference:create', 'aiPreference:update']);
			const preference: Preference = {
				id: 'p1',
				content: 'Theirs.',
				userId: 'user-2',
				user: { id: 'user-2', email: 'jane@acme.com', firstName: 'Jane', lastName: 'Doe' },
				projectId: null,
				project: null,
				source: 'ui',
				createdBy: null,
				scopes: ['aiPreference:read', 'aiPreference:update', 'aiPreference:delete'],
				createdAt: '2026-09-08T00:00:00.000Z',
				updatedAt: '2026-09-08T00:00:00.000Z',
			};

			renderModal({ props: { open: true, preference }, pinia });

			expect(await findOption('Jane Doe · All projects')).toHaveTextContent(
				'Jane Doe · All projects',
			);
		});

		it('shows a project emoji in the scope list and on the closed field', async () => {
			// Copy the project. createTestingPinia keeps the fixture array by
			// reference, so writing icon on the shared object leaks into later tests.
			const projectsStore = mockedStore(useProjectsStore);
			projectsStore.myProjects = projectsStore.myProjects.map((project) =>
				project.id === 'p-write' ? { ...project, icon: { type: 'emoji', value: '🚀' } } : project,
			);

			renderModal({ props: { open: true, preference: null }, pinia });

			const option = await findOption('Writable Project');
			if (!option) throw new Error('Writable Project option is missing');
			expect(option).toHaveTextContent('🚀');

			await userEvent.click(option);

			expect(screen.getByTestId('preference-modal-scope-select')).toHaveTextContent('🚀');
		});
	});

	describe('validation', () => {
		it('keeps Save disabled while the text is empty', () => {
			const { getByTestId } = renderModal({ props: { open: true, preference: null }, pinia });

			expect(getByTestId('preference-modal-save-button')).toBeDisabled();
		});

		it('enables Save once the text is filled', async () => {
			const { getByTestId } = renderModal({ props: { open: true, preference: null }, pinia });

			await userEvent.type(
				getByTestId('preference-modal-text-input').querySelector('textarea')!,
				'Keep replies short.',
			);

			expect(getByTestId('preference-modal-save-button')).toBeEnabled();
		});

		it('keeps Save disabled for whitespace-only text', async () => {
			const { getByTestId } = renderModal({ props: { open: true, preference: null }, pinia });

			await userEvent.type(
				getByTestId('preference-modal-text-input').querySelector('textarea')!,
				'   ',
			);

			// The prompt renderer drops a blank preference, so it must not be saveable.
			expect(getByTestId('preference-modal-save-button')).toBeDisabled();
		});

		it('trims the text it sends', async () => {
			const { getByTestId } = renderModal({ props: { open: true, preference: null }, pinia });

			await userEvent.type(
				getByTestId('preference-modal-text-input').querySelector('textarea')!,
				'  Keep replies short.  ',
			);
			await userEvent.click(getByTestId('preference-modal-save-button'));

			expect(contextStore.createPreference).toHaveBeenCalledWith({
				content: 'Keep replies short.',
				scope: 'user',
				projectId: null,
			});
		});

		it('caps the text at the injection budget', () => {
			const { getByTestId } = renderModal({ props: { open: true, preference: null }, pinia });

			const textarea = getByTestId('preference-modal-text-input').querySelector('textarea');
			expect(textarea).toHaveAttribute('maxlength', String(PREFERENCE_TEXT_MAX_LENGTH));
		});

		it('counts the characters against the cap', async () => {
			const { getByTestId } = renderModal({ props: { open: true, preference: null }, pinia });

			await userEvent.type(
				getByTestId('preference-modal-text-input').querySelector('textarea')!,
				'Keep replies short.',
			);

			expect(getByTestId('preference-modal-counter')).toHaveTextContent(
				`${'Keep replies short.'.length} / ${PREFERENCE_TEXT_MAX_LENGTH}`,
			);
		});
	});

	describe('opening', () => {
		it('reports a new-preference open, so an abandoned create is visible', () => {
			renderModal({ props: { open: true, preference: null }, pinia });

			expect(trackMock).toHaveBeenCalledWith(TELEMETRY_EVENT.CONTEXT.USER_OPENED_PREFERENCE_MODAL, {
				mode: 'new',
			});
		});

		it('names the scope of the row on an edit open', () => {
			const preference: Preference = {
				id: 'p1',
				content: 'Use sub-workflows.',
				userId: null,
				user: null,
				projectId: 'p-write',
				project: { id: 'p-write', name: 'Writable Project', type: 'team', icon: null },
				source: 'ui',
				createdBy: null,
				scopes: ['aiPreference:read', 'aiPreference:update', 'aiPreference:delete'],
				createdAt: '2026-09-08T00:00:00.000Z',
				updatedAt: '2026-09-08T00:00:00.000Z',
			};

			renderModal({ props: { open: true, preference }, pinia });

			expect(trackMock).toHaveBeenCalledWith(TELEMETRY_EVENT.CONTEXT.USER_OPENED_PREFERENCE_MODAL, {
				mode: 'edit',
				scope_type: 'project',
			});
		});

		it('reports nothing while the dialog stays closed', () => {
			renderModal({ props: { open: false, preference: null }, pinia });

			expect(trackMock).not.toHaveBeenCalled();
		});
	});

	describe('starting from an example', () => {
		const example = {
			id: 'answers' as const,
			content: 'Summarize your changes in 3 bullet points.',
		};

		it('fills the text with the example and saves nothing yet', () => {
			const { getByTestId } = renderModal({
				props: { open: true, preference: null, example },
				pinia,
			});

			expect(getByTestId('preference-modal-text-input').querySelector('textarea')).toHaveValue(
				example.content,
			);
			expect(contextStore.createPreference).not.toHaveBeenCalled();
		});

		it('asks the user to change the example', () => {
			const { getByTestId } = renderModal({
				props: { open: true, preference: null, example },
				pinia,
			});

			expect(getByTestId('preference-modal-description')).toHaveTextContent(
				'Change the example so it fits how you work.',
			);
		});

		it('shows no subtitle without an example', () => {
			const { queryByTestId } = renderModal({ props: { open: true, preference: null }, pinia });

			expect(queryByTestId('preference-modal-description')).not.toBeInTheDocument();
		});

		it('reports the example on the open', () => {
			renderModal({ props: { open: true, preference: null, example }, pinia });

			expect(trackMock).toHaveBeenCalledWith(TELEMETRY_EVENT.CONTEXT.USER_OPENED_PREFERENCE_MODAL, {
				mode: 'new',
				example_id: 'answers',
			});
		});

		it('saves the changed example with the default scope and reports the example', async () => {
			const { getByTestId } = renderModal({
				props: { open: true, preference: null, example },
				pinia,
			});

			await userEvent.type(
				getByTestId('preference-modal-text-input').querySelector('textarea')!,
				' Skip greetings.',
			);
			await userEvent.click(getByTestId('preference-modal-save-button'));

			const content = `${example.content} Skip greetings.`;
			expect(contextStore.createPreference).toHaveBeenCalledWith({
				content,
				scope: 'user',
				projectId: null,
			});
			expect(trackMock).toHaveBeenCalledWith(TELEMETRY_EVENT.CONTEXT.USER_CREATED_PREFERENCE, {
				scope_type: 'user',
				text_length: content.length,
				example_id: 'answers',
			});
		});
	});

	describe('submitting', () => {
		it('creates a user-scoped preference by default', async () => {
			const { getByTestId } = renderModal({ props: { open: true, preference: null }, pinia });

			await userEvent.type(
				getByTestId('preference-modal-text-input').querySelector('textarea')!,
				'Keep replies short.',
			);
			await userEvent.click(getByTestId('preference-modal-save-button'));

			expect(contextStore.createPreference).toHaveBeenCalledWith({
				content: 'Keep replies short.',
				scope: 'user',
				projectId: null,
			});
		});

		it('reports a refused save with the reason the service gave', async () => {
			contextStore.createPreference.mockRejectedValue(
				new ResponseError('dup', { httpStatusCode: 409 }),
			);
			const { getByTestId } = renderModal({ props: { open: true, preference: null }, pinia });

			await userEvent.type(
				getByTestId('preference-modal-text-input').querySelector('textarea')!,
				'Keep replies short.',
			);
			await userEvent.click(getByTestId('preference-modal-save-button'));

			expect(trackMock).toHaveBeenCalledWith(TELEMETRY_EVENT.CONTEXT.PREFERENCE_WRITE_REJECTED, {
				surface: 'ui',
				reason: 'duplicate',
				scope_type: 'user',
				text_length: 'Keep replies short.'.length,
			});
			expect(trackMock).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.CONTEXT.USER_CREATED_PREFERENCE,
				expect.anything(),
			);
		});

		it('reports a created preference without its text', async () => {
			const { getByTestId } = renderModal({ props: { open: true, preference: null }, pinia });

			await userEvent.type(
				getByTestId('preference-modal-text-input').querySelector('textarea')!,
				'Keep replies short.',
			);
			await userEvent.click(getByTestId('preference-modal-save-button'));

			expect(trackMock).toHaveBeenCalledWith(TELEMETRY_EVENT.CONTEXT.USER_CREATED_PREFERENCE, {
				scope_type: 'user',
				text_length: 'Keep replies short.'.length,
			});
		});

		const pendingSaveResult: Preference = {
			id: 'p9',
			content: 'Keep replies short.',
			userId: 'user-1',
			user: null,
			projectId: null,
			project: null,
			source: 'ui',
			createdBy: null,
			scopes: [],
			createdAt: '2026-09-08T00:00:00.000Z',
			updatedAt: '2026-09-08T00:00:00.000Z',
		};

		it('does not close a dialog that was reopened during a slow save', async () => {
			let settle: (value: Preference) => void = () => {};
			contextStore.createPreference.mockReturnValue(
				new Promise<Preference>((resolve) => {
					settle = resolve;
				}),
			);

			const { getByTestId, rerender, emitted } = renderModal({
				props: { open: true, preference: null },
				pinia,
			});
			await userEvent.type(
				getByTestId('preference-modal-text-input').querySelector('textarea')!,
				'Keep replies short.',
			);
			await userEvent.click(getByTestId('preference-modal-save-button'));

			// The page closed and reopened the dialog while the save was in flight, so
			// the late completion must not report as the new dialog's save.
			await rerender({ open: false, preference: null });
			await rerender({ open: true, preference: null });
			settle(pendingSaveResult);
			await new Promise(process.nextTick);

			expect(emitted('saved')).toBeUndefined();
		});

		it('reports the save to the page, which closes the dialog and reloads', async () => {
			const { getByTestId, emitted } = renderModal({
				props: { open: true, preference: null },
				pinia,
			});

			await userEvent.type(
				getByTestId('preference-modal-text-input').querySelector('textarea')!,
				'Keep replies short.',
			);
			await userEvent.click(getByTestId('preference-modal-save-button'));
			await new Promise(process.nextTick);

			expect(emitted('saved')).toHaveLength(1);
		});

		it('keeps the draft version when the row refreshes while editing', async () => {
			const preference: Preference = {
				id: 'p1',
				content: 'Use sub-workflows.',
				userId: null,
				user: null,
				projectId: 'p-write',
				project: { id: 'p-write', name: 'Writable Project', type: 'team', icon: null },
				source: 'ui',
				createdBy: null,
				scopes: ['aiPreference:read', 'aiPreference:update', 'aiPreference:delete'],
				createdAt: '2026-09-08T00:00:00.000Z',
				updatedAt: '2026-09-08T00:00:00.000Z',
			};

			const { getByTestId, rerender } = renderModal({
				props: { open: true, preference },
				pinia,
			});

			await rerender({
				preference: { ...preference, content: 'Newer edit', updatedAt: '2026-09-09T00:00:00.000Z' },
			});
			await userEvent.click(getByTestId('preference-modal-save-button'));

			expect(contextStore.updatePreference).toHaveBeenCalledWith('p1', {
				expectedUpdatedAt: preference.updatedAt,
				content: 'Use sub-workflows.',
				scope: 'project',
				projectId: 'p-write',
			});
		});

		it('names the caller as the owner when editing their own user-scoped row', async () => {
			// The server refuses a user-scope edit without an owner, so the id always travels.
			const preference: Preference = {
				id: 'p1',
				content: 'Mine.',
				userId: 'user-1',
				user: { id: 'user-1', email: 'me@n8n.io', firstName: 'Me', lastName: null },
				projectId: null,
				project: null,
				source: 'ui',
				createdBy: null,
				scopes: ['aiPreference:read', 'aiPreference:update', 'aiPreference:delete'],
				createdAt: '2026-09-08T00:00:00.000Z',
				updatedAt: '2026-09-08T00:00:00.000Z',
			};

			const { getByTestId } = renderModal({ props: { open: true, preference }, pinia });

			await userEvent.click(getByTestId('preference-modal-save-button'));

			expect(contextStore.updatePreference).toHaveBeenCalledWith('p1', {
				expectedUpdatedAt: preference.updatedAt,
				content: 'Mine.',
				scope: 'user',
				projectId: null,
				userId: 'user-1',
			});
		});

		it('names the caller as the owner when moving a project row back to themselves', async () => {
			const preference: Preference = {
				id: 'p1',
				content: 'Use sub-workflows.',
				userId: null,
				user: null,
				projectId: 'p-write',
				project: { id: 'p-write', name: 'Writable Project', type: 'team', icon: null },
				source: 'ui',
				createdBy: null,
				scopes: ['aiPreference:read', 'aiPreference:update', 'aiPreference:delete'],
				createdAt: '2026-09-08T00:00:00.000Z',
				updatedAt: '2026-09-08T00:00:00.000Z',
			};

			const { getByTestId } = renderModal({ props: { open: true, preference }, pinia });

			await userEvent.click((await findOption('Just you · All projects'))!);
			await userEvent.click(getByTestId('preference-modal-save-button'));

			expect(contextStore.updatePreference).toHaveBeenCalledWith('p1', {
				expectedUpdatedAt: preference.updatedAt,
				content: 'Use sub-workflows.',
				scope: 'user',
				projectId: null,
				userId: 'user-1',
			});
		});

		it("sends the owner back when editing another user's preference", async () => {
			usersStore.currentUser = currentUser(['aiPreference:create', 'aiPreference:update']);
			const preference: Preference = {
				id: 'p1',
				content: 'Theirs.',
				userId: 'user-2',
				user: { id: 'user-2', email: 'jane@acme.com', firstName: 'Jane', lastName: 'Doe' },
				projectId: null,
				project: null,
				source: 'ui',
				createdBy: null,
				scopes: ['aiPreference:read', 'aiPreference:update', 'aiPreference:delete'],
				createdAt: '2026-09-08T00:00:00.000Z',
				updatedAt: '2026-09-08T00:00:00.000Z',
			};

			const { getByTestId } = renderModal({
				props: { open: true, preference },
				pinia,
			});

			await userEvent.click(getByTestId('preference-modal-save-button'));

			// Without the owner the server would hand the row to the admin.
			expect(contextStore.updatePreference).toHaveBeenCalledWith('p1', {
				expectedUpdatedAt: preference.updatedAt,
				content: 'Theirs.',
				scope: 'user',
				projectId: null,
				userId: 'user-2',
			});
		});

		it('creates a preference for the personal project when that scope is picked', async () => {
			const { getByTestId } = renderModal({ props: { open: true, preference: null }, pinia });

			await userEvent.type(
				getByTestId('preference-modal-text-input').querySelector('textarea')!,
				'Only here.',
			);
			await userEvent.click((await findOption('Just you · Personal project'))!);
			await userEvent.click(getByTestId('preference-modal-save-button'));

			expect(contextStore.createPreference).toHaveBeenCalledWith({
				content: 'Only here.',
				scope: 'project',
				projectId: 'personal-1',
			});
		});

		it('reports an unchanged scope as scope_changed false', async () => {
			const preference: Preference = {
				id: 'p1',
				content: 'Use sub-workflows.',
				userId: null,
				user: null,
				projectId: 'p-write',
				project: { id: 'p-write', name: 'Writable Project', type: 'team', icon: null },
				source: 'ui',
				createdBy: null,
				scopes: ['aiPreference:read', 'aiPreference:update', 'aiPreference:delete'],
				createdAt: '2026-09-08T00:00:00.000Z',
				updatedAt: '2026-09-08T00:00:00.000Z',
			};

			const { getByTestId } = renderModal({
				props: { open: true, preference },
				pinia,
			});

			await userEvent.click(getByTestId('preference-modal-save-button'));

			expect(trackMock).toHaveBeenCalledWith(TELEMETRY_EVENT.CONTEXT.USER_UPDATED_PREFERENCE, {
				scope_type: 'project',
				text_length: 'Use sub-workflows.'.length,
				scope_changed: false,
				project_id: 'p-write',
				surface: 'ui',
			});
		});
	});
});
