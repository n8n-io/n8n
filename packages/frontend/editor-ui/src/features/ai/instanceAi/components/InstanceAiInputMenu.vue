<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue';
import {
	N8nButton,
	N8nDropdownMenu,
	N8nIcon,
	N8nIconButton,
	N8nNodeIcon,
	N8nPopover,
	N8nSpinner,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { ToolConnectionStatus } from '@/features/shared/toolsConnection/types';
import {
	type InputMenuItem,
	useInstanceAiInputMenuItems,
} from '../composables/useInstanceAiInputMenuItems';
import { useLocalBrowserCoachmark } from '../composables/useLocalBrowserCoachmark';

const props = withDefaults(
	defineProps<{ disabled?: boolean; isStreaming?: boolean; projectId?: string }>(),
	{
		disabled: false,
		isStreaming: false,
	},
);
const emit = defineEmits<{ attachFiles: [] }>();
const i18n = useI18n();
const telemetry = useTelemetry();
const { menuItems, disconnectedConnectionCount, refreshSkills, handleSubMenuToggle, handleSearch } =
	useInstanceAiInputMenuItems(
		() => emit('attachFiles'),
		() => props.projectId,
	);

const tooltip = computed(() => {
	if (props.disabled && props.isStreaming) {
		return i18n.baseText('instanceAi.inputMenu.stopResponse');
	}
	const count = disconnectedConnectionCount.value;
	if (count === 0) return i18n.baseText('instanceAi.inputMenu.open');
	if (count === 1) return i18n.baseText('instanceAi.inputMenu.connectionNeedsAttention');
	return i18n.baseText('instanceAi.inputMenu.connectionsNeedAttention', {
		interpolate: { count: String(count) },
	});
});

const STATUS_LABEL_KEYS = {
	connected: 'instanceAi.inputMenu.status.connected',
	connecting: 'instanceAi.inputMenu.status.connecting',
	disconnected: 'instanceAi.inputMenu.status.disconnected',
} satisfies Record<Exclude<ToolConnectionStatus, 'none'>, BaseTextKey>;

function findMenuItem(items: InputMenuItem[], id: string): InputMenuItem | undefined {
	for (const item of items) {
		if (item.id === id) return item;
		const child = item.children ? findMenuItem(item.children, id) : undefined;
		if (child) return child;
	}
	return undefined;
}

async function handleSelect(id: string) {
	await findMenuItem(menuItems.value, id)?.data?.action?.();
}

function trackInputPlusButtonClick() {
	telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.USER_CLICKED_AI_ASSISTANT_INPUT_PLUS_BUTTON, {});
}

const isOpen = ref(false);

watch(
	() => props.disabled,
	(disabled) => {
		if (disabled) isOpen.value = false;
	},
);

function handleUpdateDropdownModelValue(open: boolean) {
	isOpen.value = open;
	if (open) {
		void refreshSkills();
		trackInputPlusButtonClick();
	}
}

const localBrowserCoachmark = useLocalBrowserCoachmark();
const menuAnchor = useTemplateRef<HTMLElement>('menuAnchor');
</script>

<template>
	<span ref="menuAnchor" :class="$style.menuAnchor">
		<N8nPopover
			:open="localBrowserCoachmark.shouldShowCoachmark.value"
			:reference="menuAnchor ?? undefined"
			side="right"
			align="center"
			:side-offset="8"
			show-arrow
			:enable-scrolling="false"
			suppress-auto-focus
			:z-index="2200"
			:content-class="$style.coachmark"
		>
			<template #content>
				<div data-test-id="instance-ai-local-browser-coachmark">
					<span :class="$style.coachmarkTitle">{{
						i18n.baseText('instanceAi.cloudBrowser.localBrowserCoachmark.title')
					}}</span>
					<p :class="$style.coachmarkBody">
						{{ i18n.baseText('instanceAi.cloudBrowser.localBrowserCoachmark.body') }}
					</p>
					<N8nButton
						size="small"
						:label="i18n.baseText('instanceAi.cloudBrowser.localBrowserCoachmark.gotIt')"
						:class="$style.coachmarkButton"
						data-test-id="instance-ai-local-browser-coachmark-got-it"
						@click="localBrowserCoachmark.onDismissCoachmark()"
					/>
				</div>
			</template>
		</N8nPopover>
		<!-- The "Open" submenu can list 40 resources. The same cap as the preview tab picker
		makes them scroll under the search field. -->
		<N8nDropdownMenu
			:model-value="isOpen"
			:items="menuItems"
			placement="top-start"
			sub-menu-max-height="320px"
			:disabled="props.disabled"
			data-test-id="instance-ai-input-menu"
			@select="handleSelect"
			@search="handleSearch"
			@submenu:toggle="handleSubMenuToggle"
			@update:model-value="handleUpdateDropdownModelValue"
		>
			<template #trigger>
				<!-- Keep the explanation available when the dropdown disables its trigger. -->
				<N8nTooltip
					as-child
					:disabled="false"
					:content-class="$style.triggerTooltip"
					placement="top"
				>
					<template #content>{{ tooltip }}</template>
					<N8nIconButton
						icon="plus"
						variant="ghost"
						size="medium"
						icon-size="large"
						:disabled="props.disabled"
						:focusable-when-disabled="props.isStreaming"
						:aria-label="
							props.disabled && props.isStreaming
								? i18n.baseText('instanceAi.inputMenu.open')
								: tooltip
						"
						:class="[
							$style.trigger,
							{ [$style.triggerWithStatus]: disconnectedConnectionCount > 0 },
						]"
					/>
				</N8nTooltip>
			</template>

			<template #item-leading="{ item, ui }">
				<N8nNodeIcon
					v-if="item.data?.toolIcon"
					:type="item.data.toolIcon.type"
					:src="item.data.toolIcon.type === 'file' ? item.data.toolIcon.src : undefined"
					:name="item.data.toolIcon.type === 'icon' ? item.data.toolIcon.name : undefined"
					:size="16"
					:class="ui.class"
				/>
				<N8nIcon
					v-else-if="item.icon?.type === 'icon'"
					:icon="item.icon.value"
					size="large"
					:class="ui.class"
				/>
			</template>

			<template #item-label="{ item, ui }">
				<N8nText
					size="medium"
					:color="item.disabled ? 'text-xlight' : 'text-dark'"
					:class="[ui.class, $style.itemLabel, !item.children?.length && $style.itemLabelLeaf]"
				>
					<span>{{ item.label }}</span>
					<span
						v-if="
							item.data?.status &&
							item.data.status !== 'none' &&
							!(item.id === 'tools' && item.data.status === 'connected')
						"
						:class="$style.statusIndicator"
						:aria-label="i18n.baseText(STATUS_LABEL_KEYS[item.data.status])"
					>
						<N8nSpinner v-if="item.data.status === 'connecting'" size="small" />
						<N8nIcon
							v-else-if="item.data.status === 'connected'"
							icon="check"
							size="small"
							:class="[$style.statusIcon, $style.connected]"
						/>
						<span
							v-else-if="item.id === 'tools'"
							:class="[$style.statusDot, $style.disconnectedDot]"
						/>
						<N8nIcon
							v-else
							icon="circle-x"
							size="small"
							:class="[$style.statusIcon, $style.disconnected]"
						/>
					</span>
				</N8nText>
			</template>
		</N8nDropdownMenu>
	</span>
</template>

<style lang="scss" module>
.menuAnchor {
	display: inline-flex;
}

// Same look as the canvas and Ask mode coachmarks.
.coachmark {
	width: 250px;
	padding: var(--spacing--xs);
	background: light-dark(var(--color--neutral-950), var(--color--neutral-150));
	color: light-dark(var(--color--neutral-white), var(--color--neutral-950));

	svg {
		fill: light-dark(var(--color--neutral-950), var(--color--neutral-150));
		stroke: light-dark(var(--color--neutral-950), var(--color--neutral-150));
	}
}

.coachmarkTitle {
	display: block;
	padding-bottom: var(--spacing--4xs);
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
	line-height: 1.45;
}

.coachmarkBody {
	margin: 0;
	font-size: var(--font-size--sm);
	line-height: var(--line-height--xl);
}

.coachmarkButton {
	margin-top: var(--spacing--2xs);
	background-color: var(--color--primary);

	&:hover {
		background-color: var(--color--primary);
	}
}

.triggerTooltip {
	max-width: calc(100vw - 2 * var(--spacing--sm));
	white-space: normal;
}

.trigger {
	position: relative;
	display: inline-flex;
}

.triggerWithStatus::after {
	content: '';
	position: absolute;
	top: var(--spacing--5xs);
	right: var(--spacing--5xs);
	width: var(--spacing--2xs);
	height: var(--spacing--2xs);
	border-radius: 50%;
	background: var(--color--danger--accent);
	box-shadow: 0 0 0 var(--spacing--5xs) var(--background--surface);
	transform: translate(50%, -50%);
	pointer-events: none;
}

.itemLabel {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
}

.itemLabelLeaf {
	padding-right: var(--spacing--xs);
}

.statusDot {
	width: var(--spacing--2xs);
	height: var(--spacing--2xs);
	flex: 0 0 auto;
	border-radius: 50%;
}

.statusIcon {
	flex: 0 0 auto;
}

.statusIndicator {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: var(--spacing--sm);
	height: var(--spacing--sm);
	flex: 0 0 var(--spacing--sm);
	margin-left: var(--spacing--sm);
}

.connected {
	color: var(--color--success--accent);
}

.disconnected {
	color: var(--color--danger--accent);
}

.disconnectedDot {
	background: var(--color--danger--accent);
}
</style>
