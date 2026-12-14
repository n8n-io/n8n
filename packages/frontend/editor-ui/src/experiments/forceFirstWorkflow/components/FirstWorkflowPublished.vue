<script lang="ts" setup>
import { N8nButton, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

defineProps<{
	/** The user added Slack to the digest, so the page no longer offers it. */
	hasSlack?: boolean;
}>();

const emit = defineEmits<{ addSlack: []; startNew: [] }>();

const i18n = useI18n();
</script>

<template>
	<div :class="$style.page" data-test-id="first-workflow-published">
		<div :class="$style.main">
			<section :class="$style.celebration">
				<div :class="$style.badge" aria-hidden="true">
					<span :class="$style.ring" />
					<span :class="$style.check">
						<svg viewBox="0 0 24 24" fill="none" :class="$style.mark">
							<path :class="$style.tick" d="M5.5 12.5l4.5 4.5L18.5 7.5" />
						</svg>
					</span>
				</div>

				<N8nText tag="h1" size="xlarge" bold :class="$style.headline">
					{{
						i18n.baseText(
							hasSlack
								? 'experiments.forceFirstWorkflow.published.slackDone.headline'
								: 'experiments.forceFirstWorkflow.published.headline',
						)
					}}
				</N8nText>
				<N8nText tag="p" color="text-base" :class="$style.next">
					{{ i18n.baseText('experiments.forceFirstWorkflow.published.next') }}
				</N8nText>
			</section>

			<div :class="$style.cards">
				<article v-if="!hasSlack" :class="$style.card">
					<span :class="$style.suggested">
						{{ i18n.baseText('experiments.forceFirstWorkflow.published.suggested') }}
					</span>
					<N8nText tag="h2" bold>
						{{ i18n.baseText('experiments.forceFirstWorkflow.published.slack.title') }}
					</N8nText>
					<N8nButton
						size="large"
						:label="i18n.baseText('experiments.forceFirstWorkflow.published.slack.cta')"
						data-test-id="first-workflow-add-slack"
						data-attr="first-workflow-add-slack"
						@click="emit('addSlack')"
					/>
				</article>

				<article :class="$style.card">
					<N8nText tag="h2" bold>
						{{ i18n.baseText('experiments.forceFirstWorkflow.published.new.title') }}
					</N8nText>
					<N8nButton
						variant="outline"
						size="large"
						:label="i18n.baseText('experiments.forceFirstWorkflow.published.new.cta')"
						data-test-id="first-workflow-start-new"
						data-attr="first-workflow-start-new"
						@click="emit('startNew')"
					/>
				</article>
			</div>
		</div>
	</div>
</template>

<style lang="scss" module>
@keyframes pop {
	0% {
		opacity: 0;
		transform: scale(0.6);
	}
	70% {
		transform: scale(1.06);
	}
	100% {
		opacity: 1;
		transform: scale(1);
	}
}

// The check draws itself once the circle is in place.
@keyframes draw {
	to {
		stroke-dashoffset: 0;
	}
}

@keyframes ring-out {
	0% {
		opacity: 0.5;
		transform: scale(0.85);
	}
	100% {
		opacity: 0;
		transform: scale(1.7);
	}
}

@keyframes fade-up {
	from {
		opacity: 0;
		transform: translateY(var(--spacing--2xs));
	}
}

// The page fills the left panel of the flow, next to the canvas. Like the chat, it sits at the
// bottom and scrolls when it is taller than the panel.
.page {
	display: flex;
	flex: 1;
	flex-direction: column-reverse;
	min-height: 0;
	overflow: hidden auto;
}

.main {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
	width: 100%;
	max-width: 30rem;
	margin: 0 auto;
	padding: var(--spacing--lg) var(--spacing--md);
}

.celebration {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--2xs);
	text-align: center;
}

.badge {
	position: relative;
	width: var(--height--2xl);
	height: var(--height--2xl);
	margin-bottom: var(--spacing--xs);
}

.ring {
	position: absolute;
	inset: 0;
	border: 2px solid var(--background--brand);
	border-radius: 50%;
	opacity: 0;
	animation: ring-out 1.4s var(--easing--ease-out) 0.3s 1 both;
}

.check {
	position: absolute;
	inset: 0;
	display: flex;
	align-items: center;
	justify-content: center;
	background: var(--background--brand);
	border-radius: 50%;
	animation: pop 0.5s var(--easing--ease-out) both;
}

.mark {
	width: 55%;
	height: 55%;
	stroke: var(--color--neutral-white);
	stroke-width: 2.6;
	stroke-linecap: round;
	stroke-linejoin: round;
}

.tick {
	stroke-dasharray: 20;
	stroke-dashoffset: 20;
	animation: draw 0.4s var(--easing--ease-out) 0.35s forwards;
}

.headline {
	text-wrap: balance;
	animation: fade-up 0.5s var(--easing--ease-out) 0.15s both;
}

.next {
	margin: 0;
	animation: fade-up 0.5s var(--easing--ease-out) 0.25s both;
}

.cards {
	display: grid;
	gap: var(--spacing--sm);
	animation: fade-up 0.5s var(--easing--ease-out) 0.35s both;
}

.card {
	position: relative;
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	padding: var(--spacing--md);
	background: var(--background--surface);
	border: var(--border);
	border-radius: var(--radius--lg);

	h2 {
		margin: 0;
	}

	button {
		width: 100%;
	}
}

.suggested {
	position: absolute;
	top: var(--spacing--sm);
	right: var(--spacing--sm);
	padding: var(--spacing--5xs) var(--spacing--2xs);
	font-size: var(--font-size--3xs);
	font-weight: var(--font-weight--bold);
	color: var(--text-color--subtle);
	background: var(--background--subtle);
	border-radius: var(--radius);
}

@media (prefers-reduced-motion: reduce) {
	.ring {
		display: none;
	}

	.check,
	.headline,
	.next,
	.cards {
		animation: none;
	}

	.tick {
		stroke-dashoffset: 0;
		animation: none;
	}
}
</style>
