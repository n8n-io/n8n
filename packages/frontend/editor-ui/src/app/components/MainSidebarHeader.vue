<script lang="ts" setup>
import { I18nT } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import { N8nLogo, N8nTooltip, N8nLink, N8nIcon, N8nIconButton } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { PROTECTED_INSTANCE_DOCS_URL } from '@/features/integrations/sourceControl.ee/sourceControl.constants';
import KeyboardShortcutTooltip from '@/app/components/KeyboardShortcutTooltip.vue';
import { useSettingsStore } from '@n8n/stores/settings.store';
import GlobalCreateMenu from '@/app/components/GlobalCreateMenu.vue';
defineProps<{
	isCollapsed: boolean;
	hideCreate?: boolean;
}>();

const emit = defineEmits<{
	collapse: [];
	openCommandBar: [event: MouseEvent];
}>();

const i18n = useI18n();
const sourceControlStore = useSourceControlStore();
const settingsStore = useSettingsStore();

function toggleCollapse() {
	emit('collapse');
}

function openCommandBar(event: MouseEvent) {
	emit('openCommandBar', event);
}
</script>

<template>
	<div
		:class="{
			[$style.header]: true,
			[$style.collapsed]: isCollapsed,
		}"
	>
		<RouterLink v-if="!isCollapsed" :to="{ name: VIEWS.HOMEPAGE }" :class="$style.logo">
			<N8nLogo
				size="small"
				:collapsed="isCollapsed"
				:release-channel="settingsStore.settings.releaseChannel"
			>
				<N8nTooltip
					v-if="sourceControlStore.preferences.branchReadOnly && !isCollapsed"
					placement="bottom"
				>
					<template #content>
						<I18nT keypath="readOnlyEnv.tooltip" scope="global">
							<template #link>
								<N8nLink :to="PROTECTED_INSTANCE_DOCS_URL" size="small">
									{{ i18n.baseText('readOnlyEnv.tooltip.link') }}
								</N8nLink>
							</template>
						</I18nT>
					</template>
					<N8nIcon
						data-test-id="read-only-env-icon"
						icon="lock"
						:class="$style.readOnlyEnvironmentIcon"
					/>
				</N8nTooltip>
			</N8nLogo>
		</RouterLink>
		<GlobalCreateMenu v-if="!hideCreate">
			<template #trigger>
				<N8nIconButton
					class="n8n-button--highlight"
					variant="ghost"
					size="small"
					icon="plus"
					icon-size="large"
					:aria-label="i18n.baseText('mainSidebar.header.addNewItem')"
				/>
			</template>
		</GlobalCreateMenu>
		<KeyboardShortcutTooltip
			v-if="!settingsStore.isCanvasOnly"
			:placement="isCollapsed ? 'right' : 'bottom'"
			:show-after="500"
			:label="i18n.baseText('nodeView.openCommandBar')"
			:shortcut="{ keys: ['k'], metaKey: true }"
		>
			<N8nIconButton
				class="n8n-button--highlight"
				variant="ghost"
				size="small"
				icon="search"
				icon-size="large"
				:aria-label="i18n.baseText('mainSidebar.header.openCommandPalette')"
				@click="openCommandBar"
			/>
		</KeyboardShortcutTooltip>
		<KeyboardShortcutTooltip
			:placement="isCollapsed ? 'right' : 'bottom'"
			:label="
				isCollapsed
					? i18n.baseText('mainSidebar.state.expand')
					: i18n.baseText('mainSidebar.state.collapse')
			"
			:show-after="500"
			:shortcut="{ keys: ['['] }"
		>
			<N8nIconButton
				id="toggle-sidebar-button"
				class="n8n-button--highlight"
				variant="ghost"
				size="small"
				icon="panel-left"
				icon-size="large"
				:aria-label="i18n.baseText('mainSidebar.header.toggleSidebar')"
				@click="toggleCollapse"
			/>
		</KeyboardShortcutTooltip>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus' as focus;

.header {
	display: flex;
	align-items: center;
	padding: var(--spacing--2xs) var(--spacing--3xs);
	justify-content: space-between;
	gap: var(--spacing--4xs);

	img {
		position: relative;
		left: 1px;
		height: 20px;
		margin-right: auto;
	}

	&.collapsed {
		flex-direction: column;
		border-bottom: var(--border);
	}
}

.logo {
	margin-right: auto;
	padding-inline-start: var(--spacing--3xs);

	&:focus-visible {
		@include focus.focus-ring;
	}
}

.readOnlyEnvironmentIcon {
	display: inline-block;
	color: white;
	background-color: var(--color--warning);
	align-self: center;
	padding: 2px;
	border-radius: var(--radius--sm);
	margin: 0 var(--spacing--xs) 0 var(--spacing--3xs);
}
</style>
