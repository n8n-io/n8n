<script setup lang="ts">
import type { PolicyAction, TeamProjectTypeAccessSource } from '@n8n/api-types';
import { N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';

import { ACCESS_ICON, ACCESS_LABEL_KEY } from '../policy-access/accessDisplay';

/**
 * The instance row has no `source`. The project list and the access come from two reads, so a
 * project can have no `access` for a short time.
 */
defineProps<{ access?: PolicyAction; source?: TeamProjectTypeAccessSource }>();

const i18n = useI18n();

const SOURCE_LABEL_KEY: Record<TeamProjectTypeAccessSource, BaseTextKey> = {
	'instance-lock': 'typeAvailabilityPolicies.projectsOverview.typeAccess.source.instanceLock',
	project: 'typeAvailabilityPolicies.projectsOverview.typeAccess.source.project',
	instance: 'typeAvailabilityPolicies.projectsOverview.typeAccess.source.instance',
};
</script>

<template>
	<span :class="$style.cell" data-test-id="project-policies-type-access-cell">
		<N8nText v-if="!access" color="text-light">
			{{ i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.noValue') }}
		</N8nText>
		<span v-else :class="$style.access">
			<N8nIcon v-bind="ACCESS_ICON[access]" size="medium" />
			<N8nText size="small" color="text-dark">{{
				i18n.baseText(ACCESS_LABEL_KEY[access])
			}}</N8nText>
		</span>
		<N8nText v-if="access && source" size="xsmall" color="text-light">
			{{ i18n.baseText(SOURCE_LABEL_KEY[source]) }}
		</N8nText>
	</span>
</template>

<style lang="scss" module>
.cell {
	display: flex;
	flex-direction: column;
}

.access {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
}
</style>
