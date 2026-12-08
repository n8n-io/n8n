<script setup lang="ts">
import { computed } from 'vue';
import type { RichCardBadgeTone, RichCardTableCell } from '@n8n/api-types';
import {
	N8nBadge,
	N8nButton,
	N8nCallout,
	N8nRadioGroup,
	N8nRadioGroupItem,
	N8nScrollArea,
	N8nText,
	type BadgeVariant,
} from '@n8n/design-system';
import { N8nOption, N8nSelect } from '@n8n/design-system/legacy';

import AgentMarkdownChunk from '@/features/agents/components/AgentMarkdownChunk.vue';
import type {
	N8nChatCardComponent,
	N8nChatInteractionInput,
	N8nChatResumeValue,
} from '@/features/ai/shared/agentsChat/n8nChatInteraction';

const props = defineProps<{
	input: N8nChatInteractionInput;
	resolvedValue?: N8nChatResumeValue;
	disabled?: boolean;
}>();

const emit = defineEmits<{
	submit: [resumeData: N8nChatResumeValue];
}>();

type ButtonComponent = Extract<N8nChatCardComponent, { type: 'button' }>;
type SelectComponent = Extract<N8nChatCardComponent, { type: 'select' | 'radio_select' }>;
/** A top-level button component or a section's accessory button. */
type CardButton = Pick<ButtonComponent, 'label' | 'text' | 'value' | 'style'>;

/**
 * Consecutive `button` components flow together on one (wrapping) row instead
 * of stacking one per line; every other component renders as its own block.
 */
type CardBlock =
	| { kind: 'buttons'; buttons: ButtonComponent[] }
	| { kind: 'component'; component: N8nChatCardComponent };

const blocks = computed<CardBlock[]>(() => {
	const result: CardBlock[] = [];
	for (const component of props.input.card.components) {
		if (component.type === 'button') {
			const last = result[result.length - 1];
			if (last?.kind === 'buttons') {
				last.buttons.push(component);
			} else {
				result.push({ kind: 'buttons', buttons: [component] });
			}
		} else {
			result.push({ kind: 'component', component });
		}
	}
	return result;
});

const fallbackSummary = computed(() => {
	if (props.input.card.title || props.input.card.message) return undefined;
	const text = props.input.text?.trim();
	return text ? text : undefined;
});

/**
 * Map the card's button style to a design-system button variant, mirroring
 * how the platform mappers treat them: `primary` = emphasized, `danger` =
 * destructive, `default`/unset = neutral.
 */
function buttonVariant(btn: CardButton): 'solid' | 'destructive' | 'outline' {
	if (btn.style === 'primary') return 'solid';
	if (btn.style === 'danger') return 'destructive';
	return 'outline';
}

function submitButton(btn: CardButton) {
	if (props.disabled) return;
	emit('submit', { type: 'button', value: btn.value });
}

function submitOption(component: SelectComponent, value: string | undefined) {
	if (props.disabled || value === undefined) return;
	emit('submit', { type: 'select', ...(component.id && { id: component.id }), value });
}

function isButtonSelected(btn: CardButton): boolean {
	return props.resolvedValue?.type === 'button' && props.resolvedValue.value === btn.value;
}

function isOptionSelected(component: SelectComponent, value: string): boolean {
	return (
		props.resolvedValue?.type === 'select' &&
		props.resolvedValue.value === value &&
		(props.resolvedValue.id === undefined || props.resolvedValue.id === component.id)
	);
}

/** Chosen value for a select/radio_select group: the resolved answer, if any. */
function selectedOptionValue(component: SelectComponent): string | undefined {
	const match = component.options.find((option) => isOptionSelected(component, option.value));
	return match?.value;
}

function isBadgeCell(cell: RichCardTableCell): cell is Exclude<RichCardTableCell, string> {
	return typeof cell === 'object' && cell !== null && 'badge' in cell;
}

function badgeVariant(tone?: RichCardBadgeTone): BadgeVariant {
	switch (tone) {
		case 'primary':
			return 'primary';
		case 'info':
			return 'info';
		case 'warning':
			return 'warning';
		case 'danger':
			return 'danger';
		case 'success':
			return 'success';
		default:
			return 'subtle';
	}
}
</script>

<template>
	<div :class="$style.card" data-testid="n8n-chat-action-card">
		<div v-if="input.card.title || input.card.message || fallbackSummary" :class="$style.header">
			<N8nText v-if="input.card.title" step="sm" bold>{{ input.card.title }}</N8nText>
			<div v-if="input.card.message" :class="$style.message">
				<AgentMarkdownChunk :source="input.card.message" :class="$style.markdownText" />
			</div>
			<N8nText v-else-if="fallbackSummary" step="sm" bold>
				{{ fallbackSummary }}
			</N8nText>
		</div>

		<template v-for="(block, blockIdx) in blocks" :key="blockIdx">
			<div
				v-if="block.kind === 'buttons'"
				:class="$style.buttonRow"
				data-testid="n8n-chat-card-button-row"
			>
				<N8nButton
					v-for="(button, buttonIdx) in block.buttons"
					:key="buttonIdx"
					size="small"
					:variant="buttonVariant(button)"
					:disabled="disabled && !isButtonSelected(button)"
					data-testid="n8n-chat-card-button"
					@click="submitButton(button)"
				>
					{{ button.label ?? button.text ?? button.value }}
				</N8nButton>
			</div>

			<template v-else>
				<div
					v-if="
						block.component.type === 'section' && (block.component.text || block.component.button)
					"
					:class="$style.section"
				>
					<AgentMarkdownChunk
						v-if="block.component.text"
						:source="block.component.text"
						:class="$style.markdownText"
					/>
					<N8nButton
						v-if="block.component.button"
						:class="$style.sectionButton"
						size="small"
						:variant="buttonVariant(block.component.button)"
						:disabled="disabled && !isButtonSelected(block.component.button)"
						data-testid="n8n-chat-card-section-button"
						@click="submitButton(block.component.button)"
					>
						{{
							block.component.button.label ??
							block.component.button.text ??
							block.component.button.value
						}}
					</N8nButton>
				</div>

				<hr v-else-if="block.component.type === 'divider'" :class="$style.divider" />

				<div v-else-if="block.component.type === 'radio_select'" :class="$style.selectGroup">
					<N8nText v-if="block.component.label" :class="$style.selectLabel" step="sm" bold>
						{{ block.component.label }}
					</N8nText>
					<N8nRadioGroup
						:model-value="selectedOptionValue(block.component)"
						:disabled="disabled"
						@update:model-value="submitOption(block.component, $event)"
					>
						<N8nRadioGroupItem
							v-for="option in block.component.options ?? []"
							:key="option.value"
							:value="option.value"
							:label="option.label"
							:description="option.description"
							data-testid="n8n-chat-card-radio"
						/>
					</N8nRadioGroup>
				</div>

				<div v-else-if="block.component.type === 'select'" :class="$style.selectGroup">
					<N8nText v-if="block.component.label" :class="$style.selectLabel" step="sm" bold>
						{{ block.component.label }}
					</N8nText>
					<N8nSelect
						:model-value="selectedOptionValue(block.component)"
						size="small"
						:disabled="disabled"
						:placeholder="block.component.placeholder"
						data-testid="n8n-chat-card-select"
						@update:model-value="submitOption(block.component, $event)"
					>
						<N8nOption
							v-for="option in block.component.options ?? []"
							:key="option.value"
							:value="option.value"
							:label="option.label"
						/>
					</N8nSelect>
				</div>

				<div v-else-if="block.component.type === 'fields'" :class="$style.fieldsGroup">
					<div
						v-for="field in block.component.fields ?? block.component.items ?? []"
						:key="field.label"
						:class="$style.fieldRow"
					>
						<N8nText step="sm" color="text-light" :class="$style.fieldLabel">
							{{ field.label }}
						</N8nText>
						<div :class="$style.fieldValue">
							<AgentMarkdownChunk :source="field.value" :class="$style.markdownText" />
						</div>
					</div>
				</div>

				<img
					v-else-if="block.component.type === 'image' && block.component.url"
					:src="block.component.url"
					:alt="block.component.alt ?? block.component.altText ?? ''"
					:class="$style.image"
				/>

				<!-- Lightweight semantic table for inline chat summaries (N8nDatatable is a full-page paginated grid). -->
				<N8nScrollArea
					v-else-if="block.component.type === 'table'"
					enable-horizontal-scroll
					:enable-vertical-scroll="false"
					edge-fade="x"
					:class="$style.tableWrapper"
					data-testid="n8n-chat-card-table"
				>
					<table :class="$style.table">
						<thead>
							<tr>
								<th
									v-for="(column, colIdx) in block.component.columns"
									:key="colIdx"
									scope="col"
									:class="$style.tableHeaderCell"
								>
									{{ column }}
								</th>
							</tr>
						</thead>
						<tbody>
							<tr
								v-for="(row, rowIdx) in block.component.rows"
								:key="rowIdx"
								:class="$style.tableRow"
							>
								<td
									v-for="(cell, cellIdx) in row"
									:key="cellIdx"
									:class="[$style.tableCell, cellIdx === 0 && $style.tableKeyCell]"
								>
									<N8nBadge
										v-if="isBadgeCell(cell)"
										:variant="badgeVariant(cell.tone)"
										size="xsmall"
									>
										{{ cell.badge }}
									</N8nBadge>
									<AgentMarkdownChunk v-else :source="cell" :class="$style.markdownText" />
								</td>
							</tr>
						</tbody>
					</table>
				</N8nScrollArea>

				<N8nCallout
					v-else-if="block.component.type === 'callout'"
					:theme="block.component.theme ?? 'info'"
					slim
					:class="$style.callout"
					data-testid="n8n-chat-card-callout"
				>
					<div :class="$style.calloutBody">
						<N8nText v-if="block.component.title" step="xs" bold>
							{{ block.component.title }}
						</N8nText>
						<AgentMarkdownChunk :source="block.component.text" :class="$style.calloutText" />
					</div>
				</N8nCallout>
			</template>
		</template>
	</div>
</template>

<style module lang="scss">
.card {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	padding: var(--spacing--md);
	color: var(--text-color);
	background-color: var(--background--surface);
	background-clip: padding-box;
	border: var(--border);
	border-radius: var(--radius--md);
	box-shadow: var(--shadow--xs);
}

.header {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.message {
	color: var(--text-color--subtler);
}

.markdownText {
	--n8n-markdown--font-size--base: var(--font-size--sm);
	--n8n-markdown--line-height: var(--line-height--lg);
	--n8n-markdown--color: currentColor;
	--n8n-markdown--spacing: var(--spacing--3xs);
}

.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.sectionButton {
	align-self: flex-start;
}

.divider {
	border: none;
	border-top: var(--border-width, 1px) var(--border-style, solid) var(--border-color--subtle);
	margin: 0;
}

.buttonRow {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--xs);
}

.selectGroup {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.selectLabel {
	margin-bottom: var(--spacing--5xs);
}

.fieldsGroup {
	display: grid;
	grid-template-columns: minmax(var(--height--5xl), auto) minmax(0, 1fr);
	gap: var(--spacing--3xs) var(--spacing--md);
	align-items: baseline;
}

.fieldRow {
	display: contents;
}

.fieldLabel {
	white-space: nowrap;
}

.fieldValue {
	min-width: 0;
	color: var(--text-color);
}

.image {
	/* The card is a stretching flex column — without align-self the image is
	   stretched to the card width, upscaling (pixelating) small images. */
	align-self: flex-start;
	max-width: 100%;
	height: auto;
	border-radius: var(--radius--sm);
	outline: 1px solid var(--shadow-color--outline);
	outline-offset: -1px;
}

.tableWrapper {
	width: 100%;
}

.table {
	width: 100%;
	border-collapse: collapse;
	font-size: var(--font-size--sm);
	line-height: var(--line-height--md);
}

.tableHeaderCell {
	padding-block: var(--spacing--3xs);
	padding-inline: 0 var(--spacing--sm);
	text-align: start;
	font-size: var(--font-size--xs);
	font-weight: var(--font-weight--medium);
	color: var(--text-color--subtler);
	border-bottom: var(--border);
	white-space: nowrap;

	&:last-child {
		padding-inline-end: 0;
	}
}

.tableRow {
	border-bottom: var(--border-width, 1px) var(--border-style, solid) var(--border-color--subtle);

	&:last-child {
		border-bottom: none;
	}
}

.tableCell {
	padding-block: var(--spacing--2xs);
	padding-inline: 0 var(--spacing--sm);
	vertical-align: top;
	color: var(--text-color);

	&:last-child {
		padding-inline-end: 0;
	}
}

.tableKeyCell {
	font-weight: var(--font-weight--medium);
	white-space: nowrap;
}

.callout {
	margin: 0;
}

.calloutBody {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
}

.calloutText {
	--n8n-markdown--font-size--base: var(--font-size--xs);
	--n8n-markdown--line-height: var(--line-height--md);
	--n8n-markdown--color: currentColor;
	--n8n-markdown--spacing: var(--spacing--4xs);
}
</style>
