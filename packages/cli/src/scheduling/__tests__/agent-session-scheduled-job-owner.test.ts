import type { ModuleRegistry } from '@n8n/backend-common';
import { ScheduledJobOwnerType } from '@n8n/constants';
import { UnexpectedError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { AgentSessionScheduledJobOwner } from '../agent-session-scheduled-job-owner';

describe('AgentSessionScheduledJobOwner', () => {
	it('builds member and owner refs under ScheduledJobOwnerType.AgentSession', () => {
		const moduleRegistry = mock<ModuleRegistry>();
		const owner = new AgentSessionScheduledJobOwner(moduleRegistry);

		expect(owner.ownerType).toBe(ScheduledJobOwnerType.AgentSession);
		expect(owner.member('thread-1', 'timer-1')).toEqual({
			ownerType: ScheduledJobOwnerType.AgentSession,
			ownerId: 'thread-1',
			ownerMemberId: 'timer-1',
		});
		expect(owner.ref('thread-1')).toEqual({
			ownerType: ScheduledJobOwnerType.AgentSession,
			ownerId: 'thread-1',
		});
		expect(owner.standaloneMember('agent-1', 'timer-1')).toEqual({
			ownerType: ScheduledJobOwnerType.AgentWakeup,
			ownerId: 'agent-1',
			ownerMemberId: 'timer-1',
		});
		expect(owner.standaloneRef('agent-1')).toEqual({
			ownerType: ScheduledJobOwnerType.AgentWakeup,
			ownerId: 'agent-1',
		});
	});

	it('throws when the agents module is not active so reconciliation skips session jobs', async () => {
		const moduleRegistry = mock<ModuleRegistry>();
		moduleRegistry.isActive.mockReturnValue(false);
		const owner = new AgentSessionScheduledJobOwner(moduleRegistry);

		await expect(owner.findExisting(['thread-1'])).rejects.toThrow(UnexpectedError);
	});
});
