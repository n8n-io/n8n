import { AvatarUpdateRequestDto } from '@n8n/api-types';
import type { AuthenticatedRequest, Person } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { UserService } from '@/services/user.service';

import { UserAvatarController } from '../user-avatar.controller';

describe('UserAvatarController', () => {
	it('returns the refreshed avatar choices to the signed-in user after a save', async () => {
		const userService = mock<UserService>();
		const controller = new UserAvatarController(mock(), userService, mock());
		const req = mock<AuthenticatedRequest>({ user: { id: 'member' } });
		const updated = mock<Person>({ id: req.user.id });
		userService.findUserWithAuthIdentities.mockResolvedValue(updated);

		await controller.update(req, mock(), new AvatarUpdateRequestDto({ source: 'generated' }));

		expect(userService.findUserWithAuthIdentities).toHaveBeenCalledWith(req.user.id);
		expect(userService.toPublic).toHaveBeenCalledWith(updated, { viewerId: req.user.id });
	});
});
