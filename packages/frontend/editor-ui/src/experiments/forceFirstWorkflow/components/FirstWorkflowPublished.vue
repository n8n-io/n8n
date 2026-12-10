<script lang="ts" setup>
import { N8nButton, N8nIcon, N8nLogo, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

defineProps<{
	workflowName: string;
	/** When the workflow runs, as the canvas shows it: "Every day at 8:00 AM". */
	schedule: string;
	/** The user added Slack to the digest, so the page no longer offers it. */
	hasSlack?: boolean;
}>();

const emit = defineEmits<{ addSlack: []; startNew: [] }>();

const i18n = useI18n();

// Pieces of the burst around the check mark. Each flies to its own offset.
const CONFETTI = [
	[-170, -120],
	[-120, -170],
	[-60, -190],
	[0, -200],
	[60, -190],
	[120, -170],
	[170, -120],
	[-210, -30],
	[210, -30],
	[-190, 60],
	[190, 60],
	[-90, 120],
	[90, 120],
	[0, 150],
].map(([dx, dy], index) => ({
	id: index,
	style: {
		'--dx': `${dx}px`,
		'--dy': `${dy}px`,
		'--rotation': `${(index % 2 === 0 ? 1 : -1) * (180 + index * 25)}deg`,
		'--delay': `${0.35 + (index % 5) * 0.06}s`,
	},
	isRound: index % 2 !== 0,
	isLarge: index % 3 === 0,
	tone: index % 4,
}));
</script>

<template>
	<div :class="$style.page" data-test-id="first-workflow-published">
		<header :class="$style.header">
			<N8nLogo size="small" :collapsed="false" release-channel="stable" />
		</header>

		<main :class="$style.main">
			<section :class="$style.celebration">
				<div :class="$style.badge" aria-hidden="true">
					<span :class="$style.ring" />
					<span :class="[$style.ring, $style.ringLate]" />
					<span
						v-for="piece in CONFETTI"
						:key="piece.id"
						:class="[
							$style.piece,
							piece.isRound && $style.pieceRound,
							piece.isLarge && $style.pieceLarge,
							$style[`tone${piece.tone}`],
						]"
						:style="piece.style"
					/>
					<span :class="$style.check">
						<N8nIcon icon="check" size="xxlarge" />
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
				<N8nText tag="p" :class="$style.body" color="text-base">
					{{
						i18n.baseText(
							hasSlack
								? 'experiments.forceFirstWorkflow.published.slackDone.body'
								: 'experiments.forceFirstWorkflow.published.body',
						)
					}}
				</N8nText>
			</section>

			<section :class="$style.status" data-test-id="first-workflow-published-status">
				<span :class="$style.statusIcon" aria-hidden="true">
					<N8nIcon icon="mail" size="large" />
				</span>
				<span :class="$style.statusText">
					<N8nText bold>{{ workflowName }}</N8nText>
					<N8nText size="small" color="text-light">{{ schedule }}</N8nText>
				</span>
				<span :class="$style.active">
					<span :class="$style.dot" />
					{{ i18n.baseText('experiments.forceFirstWorkflow.published.active') }}
				</span>
			</section>

			<section :class="$style.next">
				<N8nText tag="h2" size="large" bold :class="$style.nextTitle">
					{{ i18n.baseText('experiments.forceFirstWorkflow.published.next') }}
				</N8nText>

				<div :class="$style.cards">
					<article v-if="!hasSlack" :class="[$style.card, $style.cardSuggested]">
						<span :class="$style.suggested">
							{{ i18n.baseText('experiments.forceFirstWorkflow.published.suggested') }}
						</span>
						<N8nText tag="h3" bold>
							{{ i18n.baseText('experiments.forceFirstWorkflow.published.slack.title') }}
						</N8nText>
						<N8nText color="text-base">
							{{ i18n.baseText('experiments.forceFirstWorkflow.published.slack.body') }}
						</N8nText>
						<N8nButton
							size="large"
							:class="$style.cta"
							:label="i18n.baseText('experiments.forceFirstWorkflow.published.slack.cta')"
							data-test-id="first-workflow-add-slack"
							data-attr="first-workflow-add-slack"
							@click="emit('addSlack')"
						/>
					</article>

					<article :class="$style.card">
						<N8nText tag="h3" bold>
							{{ i18n.baseText('experiments.forceFirstWorkflow.published.new.title') }}
						</N8nText>
						<N8nText color="text-base">
							{{ i18n.baseText('experiments.forceFirstWorkflow.published.new.body') }}
						</N8nText>
						<N8nButton
							variant="outline"
							size="large"
							:class="$style.cta"
							:label="i18n.baseText('experiments.forceFirstWorkflow.published.new.cta')"
							data-test-id="first-workflow-start-new"
							data-attr="first-workflow-start-new"
							@click="emit('startNew')"
						/>
					</article>
				</div>
			</section>
		</main>
	</div>
</template>

<style lang="scss" module>
@keyframes fade-up {
	from {
		opacity: 0;
		transform: translateY(14px);
	}
	to {
		opacity: 1;
		transform: none;
	}
}

@keyframes pop {
	0% {
		opacity: 0;
		transform: scale(0.6);
	}
	70% {
		transform: scale(1.08);
	}
	100% {
		opacity: 1;
		transform: scale(1);
	}
}

@keyframes ring-out {
	0% {
		opacity: 0.5;
		transform: scale(0.8);
	}
	100% {
		opacity: 0;
		transform: scale(1.9);
	}
}

@keyframes burst {
	0% {
		opacity: 0;
		transform: translate(0, 0) rotate(0deg) scale(0.4);
	}
	15% {
		opacity: 1;
	}
	100% {
		opacity: 0;
		transform: translate(var(--dx), var(--dy)) rotate(var(--rotation)) scale(1);
	}
}

@keyframes live-pulse {
	0% {
		box-shadow: 0 0 0 0 color-mix(in srgb, var(--color--success) 50%, transparent);
	}
	100% {
		box-shadow: 0 0 0 8px color-mix(in srgb, var(--color--success) 0%, transparent);
	}
}

.page {
	display: flex;
	flex-direction: column;
	width: 100vw;
	min-height: 100vh;
	background: var(--color--background--light-2);
	overflow: hidden;
}

.header {
	display: flex;
	align-items: center;
	padding: var(--spacing--xs) var(--spacing--md);
	background: var(--color--background--light-3);
	border-bottom: var(--border);
}

.main {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--xl);
	width: 100%;
	max-width: 860px;
	margin: 0 auto;
	padding: var(--spacing--3xl) var(--spacing--md) var(--spacing--3xl);
}

.celebration {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--md);
	text-align: center;
}

.badge {
	position: relative;
	width: 112px;
	height: 112px;
}

.ring {
	position: absolute;
	inset: 0;
	border: 2px solid var(--color--primary);
	border-radius: 50%;
	animation: ring-out 2.4s ease-out infinite;
}

.ringLate {
	animation-delay: 1.2s;
}

.check {
	position: absolute;
	inset: 8px;
	display: flex;
	align-items: center;
	justify-content: center;
	color: var(--color--foreground--tint-2);
	background: var(--color--success);
	border-radius: 50%;
	box-shadow: var(--shadow);
	animation: pop 0.6s cubic-bezier(0.2, 0.8, 0.2, 1) both;
}

.piece {
	position: absolute;
	top: 50%;
	left: 50%;
	width: 8px;
	height: 8px;
	margin: -4px 0 0 -4px;
	border-radius: 2px;
	animation: burst 1.5s cubic-bezier(0.15, 0.7, 0.3, 1) var(--delay) both;
}

.pieceRound {
	border-radius: 50%;
}

.pieceLarge {
	width: 10px;
	height: 10px;
}

.tone0 {
	background: var(--color--primary);
}

.tone1 {
	background: var(--color--success);
}

.tone2 {
	background: var(--color--warning);
}

.tone3 {
	background: var(--color--secondary);
}

.headline,
.body {
	animation: fade-up 0.6s cubic-bezier(0.2, 0.8, 0.2, 1) both;
}

.headline {
	animation-delay: 0.15s;
	text-wrap: balance;
}

.body {
	max-width: 520px;
	animation-delay: 0.25s;
	text-wrap: pretty;
}

.status {
	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
	width: 100%;
	max-width: 560px;
	padding: var(--spacing--sm) var(--spacing--md);
	background: var(--color--background--light-3);
	border: var(--border);
	border-radius: var(--radius--lg);
	box-shadow: var(--shadow--light);
	animation: fade-up 0.6s cubic-bezier(0.2, 0.8, 0.2, 1) 0.35s both;
}

.statusIcon {
	display: flex;
	flex: none;
	align-items: center;
	justify-content: center;
	width: 44px;
	height: 44px;
	color: var(--color--primary);
	background: var(--color--background--light-1);
	border-radius: var(--radius);
}

.statusText {
	display: flex;
	flex: 1 1 auto;
	flex-direction: column;
	min-width: 0;
}

.active {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--5xs) var(--spacing--xs);
	font-size: var(--font-size--2xs);
	font-weight: var(--font-weight--medium);
	color: var(--color--success--shade-1);
	background: var(--color--success--tint-3);
	border-radius: var(--radius--full);
}

.dot {
	width: 8px;
	height: 8px;
	background: var(--color--success);
	border-radius: 50%;
	animation: live-pulse 1.6s ease-out infinite;
}

.next {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	width: 100%;
	animation: fade-up 0.6s cubic-bezier(0.2, 0.8, 0.2, 1) 0.45s both;
}

.nextTitle {
	text-align: center;
}

.cards {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr));
	gap: var(--spacing--sm);
}

.card {
	position: relative;
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding: var(--spacing--lg);
	background: var(--color--background--light-3);
	border: var(--border);
	border-radius: var(--radius--xl);
	transition:
		transform 0.2s ease,
		box-shadow 0.2s ease;

	&:hover {
		box-shadow: var(--shadow);
		transform: translateY(-4px);
	}
}

.cardSuggested {
	border-color: var(--color--primary--tint-2);
}

.suggested {
	position: absolute;
	top: var(--spacing--sm);
	right: var(--spacing--sm);
	padding: var(--spacing--5xs) var(--spacing--2xs);
	font-size: var(--font-size--3xs);
	font-weight: var(--font-weight--bold);
	color: var(--color--primary--shade-1);
	background: var(--color--primary--tint-3);
	border-radius: var(--radius);
}

.cta {
	width: 100%;
	margin-top: auto;
	border-radius: var(--radius--full);
}

@media (prefers-reduced-motion: reduce) {
	.ring,
	.piece,
	.check,
	.headline,
	.body,
	.status,
	.next,
	.dot {
		animation: none;
	}

	.card {
		transition: none;
	}
}
</style>
