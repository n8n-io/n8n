import { v4 as uuid } from 'uuid';
import { skillNavigationSourceSchema, type SkillTelemetryContext } from '@n8n/api-types';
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

	function trackFor<T extends TelemetryEventDef>(
		experiment: typeof RECOMMENDED_SKILLS_EXPERIMENT | typeof SKILLS_DISCOVER_EXPERIMENT,
		event: T,
		properties: InferTelemetryProps<T> & ITelemetryTrackProperties,
	) {
		try {
			if (posthog.getVariant(experiment.name) !== experiment.variant) return false;
			telemetry.track(
				event,
				getExperimentTelemetryPayload(experiment, experiment.variant, properties),
			);
		} catch {
			// Telemetry must not interrupt browsing or saving a skill.
		}
		return true;
	}

	function track<T extends TelemetryEventDef>(
		event: T,
		properties: InferTelemetryProps<T> & ITelemetryTrackProperties,
	) {
		return trackFor(RECOMMENDED_SKILLS_EXPERIMENT, event, properties);
	}

	function trackDiscover<T extends TelemetryEventDef>(
		event: T,
		properties: InferTelemetryProps<T> & ITelemetryTrackProperties,
	) {
		return trackFor(SKILLS_DISCOVER_EXPERIMENT, event, properties);
	}

	function startAdding(
		entryPoint: NonNullable<SkillTelemetryContext['add_entry_point']>,
		selection: Pick<SkillTelemetryContext, 'catalog_skill_id' | 'recommended_skill_id'> = {},
	) {
		const attribution = { ...context, add_entry_point: entryPoint, ...selection };
		const trackStart = entryPoint === 'discover_detail' ? trackDiscover : track;
		return trackStart(TELEMETRY_EVENT.CONTEXT.USER_STARTED_ADDING_SKILL, attribution)
			? attribution
			: undefined;
	}

	return { context, track, trackDiscover, startAdding };
}
