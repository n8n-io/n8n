import { v4 as uuid } from 'uuid';
import {
	getRecommendedSkillsTreatment,
	skillNavigationSourceSchema,
	type SkillTelemetryContext,
} from '@n8n/api-types';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { TELEMETRY_EVENT, type InferTelemetryProps, type TelemetryEventDef } from '@n8n/telemetry';
import type { ITelemetryTrackProperties } from 'n8n-workflow';
import {
	RECOMMENDED_SKILLS_EXPERIMENT,
	SKILLS_DISCOVER_EXPERIMENT,
} from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { getExperimentTelemetryPayload } from '@/experiments/utils';

export function skillNavigationQuery(source: SkillTelemetryContext['navigation_source']) {
	return { skillsFrom: source };
}

export function useSkillTelemetry(source: unknown) {
	const telemetry = useTelemetry();
	const posthog = usePostHog();
	const parsed = skillNavigationSourceSchema.safeParse(source);
	const context: SkillTelemetryContext = {
		navigation_source: parsed.success ? parsed.data : 'direct_or_unknown',
		flow_id: uuid(),
	};

	function treatment(discover: boolean) {
		if (discover) {
			const experiment = SKILLS_DISCOVER_EXPERIMENT;
			if (posthog.getVariant(experiment.name) !== experiment.variant) return undefined;
			return { experiment, variant: experiment.variant };
		}
		const experiment = RECOMMENDED_SKILLS_EXPERIMENT;
		const variant = getRecommendedSkillsTreatment(posthog.getVariant(experiment.name));
		return variant ? { experiment, variant } : undefined;
	}

	function track<T extends TelemetryEventDef>(
		event: T,
		properties: InferTelemetryProps<T> & ITelemetryTrackProperties,
	) {
		try {
			const discover =
				event.name === TELEMETRY_EVENT.CONTEXT.USER_VIEWED_SKILL_CATALOG.name ||
				event.name === TELEMETRY_EVENT.CONTEXT.USER_VIEWED_CATALOG_SKILL.name ||
				properties.view === 'discover' ||
				properties.view === 'detail' ||
				properties.add_entry_point === 'discover_detail';
			const assignment = treatment(discover);
			if (!assignment) return false;
			telemetry.track(
				event,
				getExperimentTelemetryPayload(assignment.experiment, assignment.variant, properties),
			);
		} catch {
			// Telemetry must not interrupt browsing or saving a skill.
		}
		return true;
	}

	function startAdding(
		entryPoint: NonNullable<SkillTelemetryContext['add_entry_point']>,
		selection: Pick<SkillTelemetryContext, 'catalog_skill_id' | 'recommended_skill_id'> = {},
	) {
		const attribution = { ...context, add_entry_point: entryPoint, ...selection };
		return track(TELEMETRY_EVENT.CONTEXT.USER_STARTED_ADDING_SKILL, attribution)
			? attribution
			: undefined;
	}

	return { context, track, startAdding };
}
