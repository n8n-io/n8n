<script setup lang="ts">
/**
 * Source control in the collapsed rail: one branch icon in the branch color. A click opens
 * the branch name with Pull and Push, the same controls as in the sidebar footer.
 */
import { computed } from 'vue';
import { useI18n } from '@n8n/i18n';
import { N8nIcon, N8nPopover, N8nTooltip } from '@n8n/design-system';
import MainSidebarSourceControl from '@/app/components/MainSidebarSourceControl.vue';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';

const i18n = useI18n();
const sourceControlStore = useSourceControlStore();

const isConnected = computed(
	() =>
		sourceControlStore.isEnterpriseSourceControlEnabled &&
		sourceControlStore.preferences.connected &&
		!!sourceControlStore.preferences.branchName,
);
const label = computed(
	() =>
		`${i18n.baseText('settings.sourceControl.title')}: ${sourceControlStore.preferences.branchName}`,
);
</script>

<template>
	<N8nPopover v-if="isConnected" side="right" align="end" width="240px">
		<template #trigger>
			<span :class="$style.wrapper">
				<N8nTooltip :content="label" placement="right" :show-after="600">
					<button
						type="button"
						:class="$style.trigger"
						:aria-label="label"
						data-test-id="app-nav-source-control"
					>
						<span
							:class="$style.swatch"
							:style="{ background: sourceControlStore.preferences.branchColor }"
						/>
						<N8nIcon icon="git-branch" size="medium" />
					</button>
				</N8nTooltip>
			</span>
		</template>
		<template #content>
			<div :class="$style.content">
				<MainSidebarSourceControl :is-collapsed="false" />
			</div>
		</template>
	</N8nPopover>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';

.wrapper {
	display: flex;
}

.trigger {
	position: relative;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: var(--spacing--xl);
	height: var(--spacing--xl);
	padding: 0;
	border: none;
	border-radius: var(--radius);
	background: none;
	color: var(--text-color--subtler);
	cursor: pointer;

	&:hover,
	&[data-state='open'] {
		background-color: var(--background--hover);
		color: var(--text-color);
	}

	&:focus-visible {
		@include focus.focus-ring;
	}
}

// A dot in the branch color, so the rail still tells branches apart.
.swatch {
	position: absolute;
	top: var(--spacing--4xs);
	right: var(--spacing--4xs);
	width: var(--spacing--3xs);
	height: var(--spacing--3xs);
	border-radius: var(--radius--full);
	box-shadow: 0 0 0 2px var(--app-shell--color--background);
}

.content {
	padding: var(--spacing--2xs);
}
</style>
