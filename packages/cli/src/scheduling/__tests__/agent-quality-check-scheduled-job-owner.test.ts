import type { ModuleRegistry } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import { QualityCheckScheduleRepository } from '@/modules/agent-evals/repositories/quality-check-schedule.repository';

import { AgentQualityCheckScheduledJobOwner } from '../agent-quality-check-scheduled-job-owner';

const AGENT_ID = 'agent-1';

describe('AgentQualityCheckScheduledJobOwner', () => {
	const moduleRegistry = mock<ModuleRegistry>();
	const schedules = mock<QualityCheckScheduleRepository>();

	const makeOwner = () => new AgentQualityCheckScheduledJobOwner(moduleRegistry);

	beforeEach(() => {
		vi.clearAllMocks();
		moduleRegistry.isActive.mockReturnValue(true);
		Container.set(QualityCheckScheduleRepository, schedules);
	});

	afterEach(() => {
		Container.reset();
	});

	it('names the agent as the owner of its one check job', () => {
		const owner = makeOwner();

		expect(owner.owner(AGENT_ID)).toEqual({
			ownerType: 'agent-quality-check',
			ownerId: AGENT_ID,
			ownerMemberId: 'check',
		});
		expect(owner.ref(AGENT_ID)).toEqual({ ownerType: 'agent-quality-check', ownerId: AGENT_ID });
	});

	it('reports the agents that still have a schedule', async () => {
		schedules.findExistingAgentIds.mockResolvedValue(new Set([AGENT_ID]));

		const existing = await makeOwner().findExisting([AGENT_ID, 'agent-2']);

		expect(schedules.findExistingAgentIds).toHaveBeenCalledWith([AGENT_ID, 'agent-2']);
		expect(existing).toEqual(new Set([AGENT_ID]));
	});

	it('throws when the agent-evals module is inactive, so the sweep leaves the check jobs alone', async () => {
		moduleRegistry.isActive.mockReturnValue(false);

		await expect(makeOwner().findExisting([AGENT_ID])).rejects.toThrow(
			'agent-evals module is not active',
		);
		expect(schedules.findExistingAgentIds).not.toHaveBeenCalled();
	});
});
