<script setup lang="ts">
import { N8nButton, N8nIcon, N8nText, N8nTooltip } from '@n8n/design-system';
import { fetchConfigurations } from '@n8n/frontend-module-self-healing';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';

import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSelfHealingEntry } from '@/features/shared/selfHealing/useSelfHealingEntry';

const i18n = useI18n();
const route = useRoute();
const rootStore = useRootStore();
const projectsStore = useProjectsStore();
const selfHealing = useSelfHealingEntry();

// The Overview page has no project, so the button sets up the personal project there.
const projectId = computed(() =>
	typeof route.params.projectId === 'string'
		? route.params.projectId
		: projectsStore.personalProject?.id,
);
// Undefined until the configurations load, so the button stays hidden while loading and on error.
const hasEnabledConfiguration = ref<boolean>();

watch(
	() => (selfHealing.canConfigure(projectId.value) ? projectId.value : undefined),
	async (id, _, onCleanup) => {
		hasEnabledConfiguration.value = undefined;
		if (!id) return;
		// A response for a project the user has left must not decide the button.
		let stale = false;
		onCleanup(() => (stale = true));
		try {
			const configurations = await fetchConfigurations(rootStore.restApiContext, id);
			if (stale) return;
			hasEnabledConfiguration.value = configurations.some(({ enabled }) => enabled);
		} catch {
			// The button is optional, so a failed check keeps it hidden.
		}
	},
	{ immediate: true },
);

async function onClick() {
	await selfHealing.openNewConfiguration({
		project: projectId.value,
		source: 'executions_list_toolbar',
	});
}
</script>

<template>
	<N8nTooltip v-if="hasEnabledConfiguration === false" placement="bottom" as-child>
		<template #content>
			<div :class="$style.tooltip">
				<N8nText bold step="xs">{{
					i18n.baseText('executionsList.selfHealing.tooltip.title')
				}}</N8nText>
				{{ i18n.baseText('executionsList.selfHealing.tooltip.description') }}
			</div>
		</template>
		<N8nButton
			variant="outline"
			size="medium"
			data-test-id="executions-enable-self-healing"
			data-attr="executions-enable-self-healing"
			@click="onClick"
		>
			<N8nIcon icon="shield-check" />
			{{ i18n.baseText('executionsList.selfHealing.enable') }}
		</N8nButton>
	</N8nTooltip>
</template>

<style lang="scss" module>
.tooltip {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}
</style>
