import type { AuthenticatedRequest, Person, PersonRepository } from '@n8n/db';
import type { Response } from 'express';
import { mock } from 'vitest-mock-extended';

import { NotFoundError } from '@n8n/errors';
import type { UserRequest } from '@/requests';
import type { JwtService, UrlService } from '@n8n/backend-services';
import type { UserService } from '@/services/user.service';
import type { UserAvatarStore } from '@/user-avatar/user-avatar-store';

import { UsersController } from '../users.controller';

describe('UsersController', () => {
	const personRepository = mock<PersonRepository>();
	const userService = mock<UserService>();
	const jwtService = mock<JwtService>();
	const urlService = mock<UrlService>();
	const avatarStore = mock<UserAvatarStore>();

	const controller = new UsersController(
		personRepository,
		mock(),
		userService,
		jwtService,
		urlService,
		mock(),
		avatarStore,
	);

	beforeEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();
	});

	describe('getAvatarImage', () => {
		const upload = {
			storedAt: 'db',
			storageKey: 'picture',
			hash: 'abcd',
			mimeType: 'image/png',
		} as const;
		const sso = {
			...upload,
			storageKey: 'synced',
			syncedAt: 'now',
		};
		const target = mock<Person>({
			id: 'member',
			avatar: { source: 'upload', background: 'gray', upload, sso },
		});

		beforeEach(() => {
			personRepository.findById.mockResolvedValue(target);
			avatarStore.read.mockResolvedValue(Buffer.from('image'));
		});

		it.each([
			{ viewer: 'member', kind: 'sso', image: sso },
			{ viewer: 'other', kind: 'upload', image: upload },
		])('serves $kind to $viewer with mandatory revalidation', async ({ viewer, kind, image }) => {
			const req = mock<AuthenticatedRequest>({ user: { id: viewer }, headers: {} });
			const res = mock<Response>();

			await controller.getAvatarImage(req, res, target.id, kind);

			expect(avatarStore.read).toHaveBeenCalledWith(image);
			expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-cache');
			expect(res.setHeader).toHaveBeenCalledWith('ETag', '"abcd"');
		});

		it('checks the selected source before accepting a cached picture', async () => {
			const req = mock<AuthenticatedRequest>({
				user: { id: 'other', role: { slug: 'global:owner' } },
				headers: { 'if-none-match': '"abcd"' },
			});
			const res = mock<Response>();
			res.status.mockReturnThis();

			await controller.getAvatarImage(req, res, target.id, 'upload');
			expect(res.status).toHaveBeenCalledWith(304);

			personRepository.findById.mockResolvedValue(
				mock<Person>({ id: target.id, avatar: { source: 'sso', background: 'gray', upload, sso } }),
			);
			await expect(controller.getAvatarImage(req, res, target.id, 'upload')).rejects.toThrow(
				NotFoundError,
			);
			expect(avatarStore.read).not.toHaveBeenCalled();
		});

		it('does not read an inactive SSO picture for another user', async () => {
			const req = mock<AuthenticatedRequest>({ user: { id: 'other' }, headers: {} });

			await expect(controller.getAvatarImage(req, mock(), target.id, 'sso')).rejects.toThrow(
				NotFoundError,
			);
			expect(avatarStore.read).not.toHaveBeenCalled();
		});
	});

	describe('changeGlobalRole', () => {
		it('delegates to userService.changeGlobalRole', async () => {
			const request = mock<AuthenticatedRequest>({
				user: { id: '123' },
			});
			const payload = mock({ newRoleName: 'global:member' });
			userService.changeGlobalRole.mockResolvedValue({ success: true });

			await expect(controller.changeGlobalRole(request, mock(), payload, '456')).resolves.toEqual({
				success: true,
			});

			expect(userService.changeGlobalRole).toHaveBeenCalledWith(request.user, '456', payload);
		});
	});

	describe('deleteUser', () => {
		it('delegates to userService.deleteUser', async () => {
			const request = mock<UserRequest.Delete>({
				user: { id: '123' },
				params: { id: '456' },
				query: { transferId: 'project-1' },
			});
			userService.deleteUser.mockResolvedValue({ success: true });

			await expect(controller.deleteUser(request)).resolves.toEqual({ success: true });
			expect(userService.deleteUser).toHaveBeenCalledWith(request.user, '456', 'project-1');
		});
	});

	describe('generateInviteLink', () => {
		it('should generate invite link with JWT token', async () => {
			const inviterId = 'inviter-123';
			const inviteeId = 'invitee-456';
			const mockToken = 'jwt-token-123';
			const baseUrl = 'https://example.com';

			const request = mock<AuthenticatedRequest<{ id: string }, {}, {}, {}>>({
				user: { id: inviterId },
				params: { id: inviteeId },
			});

			const targetPerson = mock<Person>({
				id: inviteeId,
			});

			personRepository.findById.mockResolvedValue(targetPerson);
			jwtService.sign.mockReturnValue(mockToken);
			urlService.getInstanceBaseUrl.mockReturnValue(baseUrl);

			const result = await controller.generateInviteLink(request, mock<Response>());

			expect(personRepository.findById).toHaveBeenCalledWith(inviteeId);
			expect(jwtService.sign).toHaveBeenCalledWith(
				'invite',
				{
					inviterId,
					inviteeId,
				},
				{
					expiresIn: '90d',
				},
			);
			expect(urlService.getInstanceBaseUrl).toHaveBeenCalled();
			expect(result).toEqual({
				link: `${baseUrl}/signup?token=${mockToken}`,
			});
		});

		it('should throw NotFoundError when target user does not exist', async () => {
			const inviterId = 'inviter-123';
			const inviteeId = 'invitee-456';

			const request = mock<AuthenticatedRequest<{ id: string }, {}, {}, {}>>({
				user: { id: inviterId },
				params: { id: inviteeId },
			});

			personRepository.findById.mockResolvedValue(null);

			await expect(controller.generateInviteLink(request, mock<Response>())).rejects.toThrow(
				NotFoundError,
			);
			await expect(controller.generateInviteLink(request, mock<Response>())).rejects.toThrow(
				'User to generate invite link for not found',
			);

			expect(personRepository.findById).toHaveBeenCalledTimes(2);
			expect(personRepository.findById).toHaveBeenCalledWith(inviteeId);
			expect(jwtService.sign).not.toHaveBeenCalled();
			expect(urlService.getInstanceBaseUrl).not.toHaveBeenCalled();
		});

		it('should use correct inviterId from authenticated user', async () => {
			const inviterId = 'different-inviter-789';
			const inviteeId = 'invitee-456';
			const mockToken = 'jwt-token-456';
			const baseUrl = 'https://test.example.com';

			const request = mock<AuthenticatedRequest<{ id: string }, {}, {}, {}>>({
				user: { id: inviterId },
				params: { id: inviteeId },
			});

			personRepository.findById.mockResolvedValue(mock<Person>({ id: inviteeId }));
			jwtService.sign.mockReturnValue(mockToken);
			urlService.getInstanceBaseUrl.mockReturnValue(baseUrl);

			await controller.generateInviteLink(request, mock<Response>());

			expect(jwtService.sign).toHaveBeenCalledWith(
				'invite',
				{
					inviterId,
					inviteeId,
				},
				{
					expiresIn: '90d',
				},
			);
		});
	});
});
