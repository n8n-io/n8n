import { GROUPS_WITH_MANY_BOUNDARIES_FLAG, GROUPS_WITH_TRIGGERS_FLAG } from '@n8n/api-types';
import type { User } from '@n8n/db';
import type { Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { CliFeatureFlagService } from '@/services/feature-flag.service';

import { NodeGroupRulesFlagGate } from '../node-group-rules-flag-gate';

describe('NodeGroupRulesFlagGate', () => {
	let featureFlags: Mocked<CliFeatureFlagService>;
	let gate: NodeGroupRulesFlagGate;

	const user = mock<User>({ id: 'user-1' });

	beforeEach(() => {
		featureFlags = mock<CliFeatureFlagService>();
		gate = new NodeGroupRulesFlagGate(featureFlags);
	});

	it('enables each rule from its own flag', async () => {
		featureFlags.resolveAll.mockResolvedValue({
			featureFlags: {
				[GROUPS_WITH_TRIGGERS_FLAG]: true,
				[GROUPS_WITH_MANY_BOUNDARIES_FLAG]: true,
			},
			featureFlagPayloads: {},
		});

		expect(await gate.getEnabledRules(user)).toEqual({
			allowTriggerInGroup: true,
			allowMultipleBoundaryNodes: true,
		});
	});

	it('enables the trigger rule alone', async () => {
		featureFlags.resolveAll.mockResolvedValue({
			featureFlags: { [GROUPS_WITH_TRIGGERS_FLAG]: true },
			featureFlagPayloads: {},
		});

		expect(await gate.getEnabledRules(user)).toEqual({
			allowTriggerInGroup: true,
			allowMultipleBoundaryNodes: false,
		});
	});

	it('enables the boundary rule alone', async () => {
		featureFlags.resolveAll.mockResolvedValue({
			featureFlags: { [GROUPS_WITH_MANY_BOUNDARIES_FLAG]: true },
			featureFlagPayloads: {},
		});

		expect(await gate.getEnabledRules(user)).toEqual({
			allowTriggerInGroup: false,
			allowMultipleBoundaryNodes: true,
		});
	});

	it('disables both rules when the flags are absent', async () => {
		featureFlags.resolveAll.mockResolvedValue({ featureFlags: {}, featureFlagPayloads: {} });

		expect(await gate.getEnabledRules(user)).toEqual({
			allowTriggerInGroup: false,
			allowMultipleBoundaryNodes: false,
		});
	});

	it('disables both rules when the flags are explicitly off', async () => {
		featureFlags.resolveAll.mockResolvedValue({
			featureFlags: {
				[GROUPS_WITH_TRIGGERS_FLAG]: false,
				[GROUPS_WITH_MANY_BOUNDARIES_FLAG]: false,
			},
			featureFlagPayloads: {},
		});

		expect(await gate.getEnabledRules(user)).toEqual({
			allowTriggerInGroup: false,
			allowMultipleBoundaryNodes: false,
		});
	});

	it('reads feature flags once for both rules', async () => {
		featureFlags.resolveAll.mockResolvedValue({ featureFlags: {}, featureFlagPayloads: {} });

		await gate.getEnabledRules(user);

		expect(featureFlags.resolveAll).toHaveBeenCalledTimes(1);
	});
});
