<script setup lang="ts">
import type { AppAuth, AppVisibility } from '@n8n/api-types';
import {
	N8nIcon,
	N8nInputLabel,
	N8nOption,
	N8nSelect,
	N8nText,
	type IconName,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

const OPTIONS: Array<{ value: AppVisibility; icon: IconName }> = [
	{ value: 'project', icon: 'users' },
	{ value: 'instance', icon: 'shield' },
];

const props = defineProps<{ disabled?: boolean; auth?: AppAuth }>();

const visibility = defineModel<AppVisibility>({ required: true });

const i18n = useI18n();

/** With an external provider, the provider decides who can open the app. */
const externalProvider = computed(() => {
	const auth = props.auth;
	if (auth?.provider !== 'oidc') return undefined;
	return auth.displayName ?? new URL(auth.issuer).host;
});

const selectedIcon = computed(
	() => OPTIONS.find(({ value }) => value === visibility.value)?.icon ?? 'users',
);
</script>

<template>
	<div :class="$style.visibility">
		<N8nInputLabel :label="i18n.baseText('apps.visibility.label')" size="small" color="text-dark">
			<N8nText
				v-if="externalProvider"
				tag="p"
				size="small"
				:class="$style.option"
				data-test-id="app-visibility-external"
			>
				<N8nIcon icon="globe" />
				{{
					i18n.baseText('apps.visibility.external', { interpolate: { provider: externalProvider } })
				}}
			</N8nText>
			<N8nSelect
				v-else
				v-model="visibility"
				:disabled="disabled"
				data-test-id="app-visibility-select"
			>
				<template #prefix>
					<N8nIcon :icon="selectedIcon" />
				</template>
				<N8nOption
					v-for="option in OPTIONS"
					:key="option.value"
					:value="option.value"
					:label="i18n.baseText(`apps.visibility.${option.value}`)"
					:data-test-id="`app-visibility-option-${option.value}`"
				>
					<span :class="$style.option">
						<N8nIcon :icon="option.icon" />
						{{ i18n.baseText(`apps.visibility.${option.value}`) }}
					</span>
				</N8nOption>
			</N8nSelect>
		</N8nInputLabel>
		<slot />
	</div>
</template>

<style lang="scss" module>
.visibility {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.option {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}
</style>
