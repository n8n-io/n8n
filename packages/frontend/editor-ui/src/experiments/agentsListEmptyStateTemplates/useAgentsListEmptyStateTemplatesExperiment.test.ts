import { ref } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
	AGENTS_LIST_EMPTY_STATE_TEMPLATES_EXPERIMENT,
	EXPERIMENTS_TO_TRACK,
} from '@/app/constants/experiments';
import { useAgentPermissions } from '@/features/agents/composables/useAgentPermissions';

import { useAgentsListEmptyStateTemplatesExperiment } from './useAgentsListEmptyStateTemplatesExperiment';

const getVariant = vi.fn();
const trackExposure = vi.fn();
const instanceAiReady = ref(true);
const canCreateAgent = ref(true);

vi.mock('@/app/stores/posthog.store', () => ({
	usePostHog: vi.fn(() => ({ getVariant, trackExposure })),
}));

vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', () => ({
	useInstanceAiReady: () => instanceAiReady,
}));

vi.mock('@/features/agents/composables/useAgentPermissions', () => ({
	useAgentPermissions: vi.fn(() => ({ canCreate: canCreateAgent })),
}));

describe('useAgentsListEmptyStateTemplatesExperiment', () => {
	beforeEach(() => {
		getVariant.mockReset();
		trackExposure.mockReset();
		instanceAiReady.value = true;
		canCreateAgent.value = true;
		vi.mocked(useAgentPermissions).mockClear();
	});

	it('enables the templates only for the test variant', () => {
		getVariant.mockReturnValue(AGENTS_LIST_EMPTY_STATE_TEMPLATES_EXPERIMENT.test);

		expect(useAgentsListEmptyStateTemplatesExperiment('project-1').isFeatureEnabled.value).toBe(
			true,
		);
		expect(getVariant).toHaveBeenCalledWith(AGENTS_LIST_EMPTY_STATE_TEMPLATES_EXPERIMENT.name);
	});

	it('reads the create permission for the project it was given', () => {
		getVariant.mockReturnValue(AGENTS_LIST_EMPTY_STATE_TEMPLATES_EXPERIMENT.test);

		useAgentsListEmptyStateTemplatesExperiment('project-1').isFeatureEnabled.value;

		expect(useAgentPermissions).toHaveBeenCalledWith('project-1');
	});

	it.each([AGENTS_LIST_EMPTY_STATE_TEMPLATES_EXPERIMENT.control, undefined, false, 'unknown'])(
		'does not enable the templates for the flag value %s',
		(assigned) => {
			getVariant.mockReturnValue(assigned);

			expect(useAgentsListEmptyStateTemplatesExperiment('project-1').isFeatureEnabled.value).toBe(
				false,
			);
		},
	);

	it.each([
		AGENTS_LIST_EMPTY_STATE_TEMPLATES_EXPERIMENT.control,
		AGENTS_LIST_EMPTY_STATE_TEMPLATES_EXPERIMENT.test,
	])('exposes the %s variant', (assigned) => {
		getVariant.mockReturnValue(assigned);

		expect(useAgentsListEmptyStateTemplatesExperiment('project-1').variant.value).toBe(assigned);
	});

	it('returns no enabled feature and tracks no exposure when Instance AI is not ready', () => {
		getVariant.mockReturnValue(AGENTS_LIST_EMPTY_STATE_TEMPLATES_EXPERIMENT.test);
		instanceAiReady.value = false;

		const experiment = useAgentsListEmptyStateTemplatesExperiment('project-1');
		experiment.trackExposure();

		expect(experiment.isFeatureEnabled.value).toBe(false);
		expect(trackExposure).not.toHaveBeenCalled();
	});

	it('returns no variant and tracks no exposure without create permission', () => {
		getVariant.mockReturnValue(AGENTS_LIST_EMPTY_STATE_TEMPLATES_EXPERIMENT.test);
		canCreateAgent.value = false;

		const experiment = useAgentsListEmptyStateTemplatesExperiment('project-1');
		experiment.trackExposure();

		expect(experiment.variant.value).toBeUndefined();
		expect(experiment.isFeatureEnabled.value).toBe(false);
		expect(trackExposure).not.toHaveBeenCalled();
	});

	it.each([
		AGENTS_LIST_EMPTY_STATE_TEMPLATES_EXPERIMENT.control,
		AGENTS_LIST_EMPTY_STATE_TEMPLATES_EXPERIMENT.test,
	])('tracks exposure for the %s arm', (assigned) => {
		getVariant.mockReturnValue(assigned);

		useAgentsListEmptyStateTemplatesExperiment('project-1').trackExposure();

		expect(trackExposure).toHaveBeenCalledTimes(1);
		expect(trackExposure).toHaveBeenCalledWith(AGENTS_LIST_EMPTY_STATE_TEMPLATES_EXPERIMENT.name);
	});

	it('tracks no exposure without a variant', () => {
		getVariant.mockReturnValue(undefined);

		useAgentsListEmptyStateTemplatesExperiment('project-1').trackExposure();

		expect(trackExposure).not.toHaveBeenCalled();
	});

	it('registers the experiment for centralized enrollment tracking', () => {
		expect(EXPERIMENTS_TO_TRACK).toContain(AGENTS_LIST_EMPTY_STATE_TEMPLATES_EXPERIMENT.name);
	});
});
