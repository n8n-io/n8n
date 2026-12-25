<script setup lang="ts">
import { N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { getProject } from '@n8n/rest-api-client/api/projects';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, onMounted, ref } from 'vue';

// Marks where the bold project name goes, so the translated sentence keeps its own word order.
const PROJECT_MARKER = '\u0000';

const props = defineProps<{
	projectId: string;
	/** The app is not published yet, so the note tells who will be able to open it. */
	publishing?: boolean;
}>();

const i18n = useI18n();
const rootStore = useRootStore();
const projectName = ref('');

const parts = computed(() => {
	if (!projectName.value) {
		return {
			before: i18n.baseText(
				props.publishing
					? 'apps.publish.dialog.availability.projectFallback'
					: 'apps.access.projectFallback',
			),
		};
	}
	const [before = '', after = ''] = i18n
		.baseText(
			props.publishing ? 'apps.publish.dialog.availability.project' : 'apps.access.project',
			{ interpolate: { projectName: PROJECT_MARKER } },
		)
		.split(PROJECT_MARKER);
	return { before, name: projectName.value, after };
});

onMounted(async () => {
	try {
		const project = await getProject(rootStore.restApiContext, props.projectId);
		projectName.value =
			project.type === 'personal' ? i18n.baseText('projects.menu.personal') : (project.name ?? '');
	} catch {
		projectName.value = '';
	}
});
</script>

<template>
	<N8nText tag="p" size="small" :class="$style.note" data-test-id="app-project-access-note">
		<N8nIcon icon="info" :size="12" :class="$style.icon" />
		<span>
			{{ parts.before
			}}<strong v-if="parts.name" :class="$style.projectName">{{ parts.name }}</strong
			>{{ parts.after }}
		</span>
	</N8nText>
</template>

<style lang="scss" module>
.note {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	color: var(--text-color);
}

.icon {
	flex-shrink: 0;
}

.projectName {
	font-weight: var(--font-weight--bold);
}
</style>
