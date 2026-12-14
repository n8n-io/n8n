import type { EventService } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { UserService } from '@/services/user.service';

import { InstanceAiApprovalModeService } from '../approval-mode.service';

function userWith(approvalMode?: 'manual' | 'auto'): User {
	return {
		id: 'user-1',
		settings: { instanceAi: { credentialId: 'cred-1', ...(approvalMode ? { approvalMode } : {}) } },
	} as User;
}

describe('InstanceAiApprovalModeService', () => {
	const userService = mock<UserService>();
	const eventService = mock<EventService>();
	const service = new InstanceAiApprovalModeService(userService, eventService);

	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('resolveMode', () => {
		it('defaults to Auto for a user without a saved choice', () => {
			expect(service.resolveMode(userWith())).toBe('auto');
		});

		it("keeps the user's saved choice", () => {
			expect(service.resolveMode(userWith('manual'))).toBe('manual');
		});
	});

	describe('getPreferences', () => {
		it('reports the mode', () => {
			expect(service.getPreferences(userWith('manual'))).toEqual({ approvalMode: 'manual' });
		});
	});

	describe('saveMode', () => {
		it('saves the mode next to the other Assistant settings of the user', async () => {
			await expect(service.saveMode(userWith(), 'manual')).resolves.toEqual({
				approvalMode: 'manual',
			});
			expect(userService.updateSettings).toHaveBeenCalledWith('user-1', {
				instanceAi: { credentialId: 'cred-1', approvalMode: 'manual' },
			});
			expect(eventService.emit).toHaveBeenCalledWith('assistant-approval-mode-updated', {
				user: expect.objectContaining({ id: 'user-1' }),
				from: 'auto',
				to: 'manual',
			});
		});

		it('emits no audit event when the mode stays the same', async () => {
			await service.saveMode(userWith('manual'), 'manual');

			expect(userService.updateSettings).toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});
	});
});
