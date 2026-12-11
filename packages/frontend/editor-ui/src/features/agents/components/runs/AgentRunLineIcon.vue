<script setup lang="ts">
/**
 * The icon slot of a run line. A new icon rolls up into the slot and the old one leaves upwards, so
 * the text beside it never moves. A verdict icon lands with a slight overshoot instead.
 */
import { N8nIcon, type IconName } from '@n8n/design-system';
import { computed } from 'vue';

import AgentAvatar from '@/features/agents/components/AgentAvatar.vue';

import type { AgentRunLineKind } from './agentRunTile.types';
import { isVerdictKind } from './agentRunTile.utils';

const props = defineProps<{
	kind: AgentRunLineKind;
	/** Off for the quiet ended tile: the icon is there from the start. */
	animated?: boolean;
}>();

type Tone = 'neutral' | 'thinking' | 'held' | 'success' | 'danger' | 'warning';

const ICONS: Record<Exclude<AgentRunLineKind, 'agent'>, { icon: IconName; tone: Tone }> = {
	user: { icon: 'message-square', tone: 'neutral' },
	thinking: { icon: 'sparkles', tone: 'thinking' },
	tool: { icon: 'wrench', tone: 'neutral' },
	held: { icon: 'circle-pause', tone: 'held' },
	waiting: { icon: 'hourglass', tone: 'neutral' },
	achieved: { icon: 'circle-check', tone: 'success' },
	not_achieved: { icon: 'circle-x', tone: 'danger' },
	inconclusive: { icon: 'circle-help', tone: 'warning' },
	failed: { icon: 'circle-alert', tone: 'danger' },
};

const spec = computed(() => (props.kind === 'agent' ? undefined : ICONS[props.kind]));
const transitionName = computed(() => {
	if (!props.animated) return 'none';
	return isVerdictKind(props.kind) ? 'land' : 'roll';
});
</script>

<template>
	<span :class="$style.slot" aria-hidden="true">
		<Transition
			:enter-from-class="$style[`${transitionName}-enter-from`]"
			:enter-active-class="$style[`${transitionName}-enter-active`]"
			:leave-active-class="$style[`${transitionName}-leave-active`]"
			:leave-to-class="$style[`${transitionName}-leave-to`]"
		>
			<span :key="kind" :class="$style.item" :data-kind="kind">
				<AgentAvatar v-if="kind === 'agent'" kind="idle" size="xs" />
				<span v-else-if="spec" :class="[$style.badge, $style[spec.tone]]">
					<N8nIcon :icon="spec.icon" :size="12" />
				</span>
			</span>
		</Transition>
	</span>
</template>

<style module lang="scss">
.slot {
	position: relative;
	display: inline-flex;
	flex: none;
	width: var(--spacing--md);
	height: var(--spacing--md);
	overflow: hidden;
	border-radius: var(--radius--full);
}

.item {
	position: absolute;
	inset: 0;
	display: inline-flex;
	align-items: center;
	justify-content: center;
}

.badge {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: 100%;
	height: 100%;
	border-radius: var(--radius--full);
}

.neutral {
	background: var(--background--subtle);
	color: var(--icon-color--strong);
}

.thinking {
	background: var(--callout--color--background--secondary);
	color: var(--callout--icon-color--secondary);
}

.held {
	background: var(--background--warning);
	color: var(--icon-color--warning);
}

.success {
	background: var(--background--success);
	color: var(--icon-color--success);
}

.danger {
	background: var(--background--danger);
	color: var(--icon-color--danger);
}

.warning {
	background: var(--background--warning);
	color: var(--icon-color--warning);
}

// Roll: the new icon comes up from below, the old one leaves through the top.
.roll-enter-active,
.roll-leave-active {
	transition:
		transform var(--duration--snappy) var(--easing--ease-out-quint),
		opacity var(--duration--snappy) var(--easing--ease-out-quint);
}

.roll-enter-from {
	transform: translateY(100%);
	opacity: 0;
}

.roll-leave-to {
	transform: translateY(-100%);
	opacity: 0;
}

// Land: the verdict settles with a small overshoot. The old icon leaves as in a roll.
.land-enter-active {
	transition:
		transform var(--duration--snappy) var(--easing--spring),
		opacity var(--duration--snappy) var(--easing--ease-out-quint);
}

.land-leave-active {
	transition:
		transform var(--duration--snappy) var(--easing--ease-out-quint),
		opacity var(--duration--snappy) var(--easing--ease-out-quint);
}

.land-enter-from {
	transform: scale(0.9);
	opacity: 0;
}

.land-leave-to {
	transform: translateY(-100%);
	opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
	.roll-enter-active,
	.roll-leave-active,
	.land-enter-active,
	.land-leave-active {
		transition: opacity var(--duration--snappy) ease;
	}

	.roll-enter-from,
	.roll-leave-to,
	.land-enter-from,
	.land-leave-to {
		transform: none;
	}
}
</style>
