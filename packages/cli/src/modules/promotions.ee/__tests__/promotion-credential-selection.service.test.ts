import type { CredentialsFinderService } from '@n8n/backend-services';
import type { CredentialsEntity, SharedCredentialsRepository, User } from '@n8n/db';
import { BadRequestError, ForbiddenError } from '@n8n/errors';
import isEqual from 'lodash/isEqual';
import { mock } from 'vitest-mock-extended';

import { PromotionCredentialSelectionService } from '../promotion-credential-selection.service';

const user = mock<User>({ id: 'user-1' });

const credential = (overrides: Partial<CredentialsEntity> = {}): CredentialsEntity =>
	({
		id: 'cred-1',
		name: 'CRM key',
		type: 'httpHeaderAuth',
		data: 'encrypted',
		usageScope: 'project',
		...overrides,
	}) as CredentialsEntity;

function setup(owned: CredentialsEntity[], readable: string[] = owned.map(({ id }) => id)) {
	const shared = mock<SharedCredentialsRepository>();
	shared.findOwnedCredentialsByProjects.mockResolvedValue(owned);
	const finder = mock<CredentialsFinderService>();
	finder.findCredentialIdsWithScopeForUser.mockResolvedValue(new Set(readable));
	return { service: new PromotionCredentialSelectionService(shared, finder), shared, finder };
}

describe('PromotionCredentialSelectionService', () => {
	describe('findUnreadableOwnedIds', () => {
		it('lists the owned credentials that the user cannot read, and no instance credential', async () => {
			const { service } = setup(
				[
					credential({ id: 'open' }),
					credential({ id: 'hidden' }),
					credential({ id: 'shared', usageScope: 'instance' }),
				],
				['open'],
			);

			await expect(service.findUnreadableOwnedIds(user, 'project-1')).resolves.toEqual(
				new Set(['hidden']),
			);
		});

		it('skips the scope lookup when the project owns no matching credential', async () => {
			const { service, finder } = setup([]);

			await expect(service.findUnreadableOwnedIds(user, 'project-1')).resolves.toEqual(new Set());
			expect(finder.findCredentialIdsWithScopeForUser).not.toHaveBeenCalled();
		});

		it('checks only the requested owned credentials when ids are provided', async () => {
			const { service, finder } = setup(
				[credential({ id: 'open' }), credential({ id: 'hidden' }), credential({ id: 'other' })],
				['open'],
			);

			await expect(
				service.findUnreadableOwnedIds(user, 'project-1', ['hidden', 'missing']),
			).resolves.toEqual(new Set(['hidden']));
			expect(finder.findCredentialIdsWithScopeForUser).toHaveBeenCalledWith(['hidden'], user, [
				'credential:read',
			]);
		});
	});

	describe('findSelectableIds', () => {
		it('leaves out an instance credential', async () => {
			const { service } = setup([credential({ id: 'shared', usageScope: 'instance' })]);

			await expect(service.findSelectableIds(user, 'project-1')).resolves.toEqual([]);
		});

		it('keeps a credential that holds no values, and reads none of them', async () => {
			const { service } = setup([credential({ data: '' })]);

			await expect(service.findSelectableIds(user, 'project-1')).resolves.toEqual(['cred-1']);
		});

		it('leaves out a credential that the user cannot read', async () => {
			const { service, finder } = setup([credential()], []);

			await expect(service.findSelectableIds(user, 'project-1')).resolves.toEqual([]);
			expect(finder.findCredentialIdsWithScopeForUser).toHaveBeenCalledWith(['cred-1'], user, [
				'credential:read',
			]);
		});

		it('lists the ids in a stable order', async () => {
			const { service } = setup([credential({ id: 'b' }), credential({ id: 'a' })]);

			await expect(service.findSelectableIds(user, 'project-1')).resolves.toEqual(['a', 'b']);
		});
	});

	describe('assertUpdatable', () => {
		it('names each credential that the user cannot update', async () => {
			const { service, finder } = setup([]);
			finder.findCredentialIdsWithScopeForUser.mockImplementation(
				async (ids, _user, scopes) =>
					new Set(
						isEqual(scopes, ['credential:read', 'credential:update'])
							? ids.filter((id) => id === 'editable')
							: ids,
					),
			);

			await expect(
				service.assertUpdatable(user, [
					{ id: 'editable', name: 'Editable key' },
					{ id: 'read-only', name: 'CRM key' },
				]),
			).rejects.toThrow(
				/^You need permission to update these credentials to promote them: CRM key$/,
			);
		});
	});

	describe('assertSelectable', () => {
		it('does nothing when the selection holds no credential', async () => {
			const { service, shared } = setup([]);

			await service.assertSelectable(user, 'project-1', []);

			expect(shared.findOwnedCredentialsByProjects).not.toHaveBeenCalled();
		});

		it('accepts a credential that holds no values', async () => {
			const { service } = setup([credential({ data: '' })]);

			await expect(
				service.assertSelectable(user, 'project-1', ['cred-1']),
			).resolves.toBeUndefined();
		});

		it('refuses an instance credential as not selectable', async () => {
			const { service } = setup([credential({ usageScope: 'instance' })]);

			await expect(service.assertSelectable(user, 'project-1', ['cred-1'])).rejects.toThrow(
				BadRequestError,
			);
		});

		it('refuses a credential that the user cannot read', async () => {
			const { service } = setup([credential()], []);

			await expect(service.assertSelectable(user, 'project-1', ['cred-1'])).rejects.toThrow(
				ForbiddenError,
			);
		});
	});
});
