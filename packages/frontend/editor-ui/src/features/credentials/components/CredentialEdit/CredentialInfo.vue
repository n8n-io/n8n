<script setup lang="ts">
import TimeAgo from '@/app/components/TimeAgo.vue';
import CharacterCount from '@/app/components/CharacterCount.vue';
import { useI18n } from '@n8n/i18n';
import type { ICredentialsDecryptedResponse, ICredentialsResponse } from '../../credentials.types';
import { N8nInput, N8nInputLabel, N8nText } from '@n8n/design-system';
import { CREDENTIAL_DESCRIPTION_MAX_LENGTH } from '@n8n/api-types';
import { useId } from 'vue';
type Props = {
	currentCredential: ICredentialsResponse | ICredentialsDecryptedResponse | null;
	description: string;
	readonly: boolean;
};

defineProps<Props>();

const emit = defineEmits<{ 'update:description': [value: string] }>();

const i18n = useI18n();
const descriptionId = useId();
const descriptionCountId = `${descriptionId}-count`;
</script>

<template>
	<div :class="$style.container">
		<div :class="$style.row">
			<div :class="[$style.col, $style.span8, $style.label]">
				<N8nInputLabel
					:input-name="descriptionId"
					:label="i18n.baseText('credentialEdit.credentialInfo.description')"
				/>
			</div>
			<div :class="[$style.col, $style.span16]">
				<N8nInput
					:id="descriptionId"
					:aria-describedby="readonly ? undefined : descriptionCountId"
					:model-value="description"
					type="textarea"
					:autosize="{ minRows: 4, maxRows: 8 }"
					:maxlength="CREDENTIAL_DESCRIPTION_MAX_LENGTH"
					:readonly="readonly"
					:placeholder="
						readonly
							? undefined
							: i18n.baseText('credentialEdit.credentialInfo.description.placeholder')
					"
					data-test-id="credential-description"
					@update:model-value="emit('update:description', $event)"
				/>
				<CharacterCount
					v-if="!readonly"
					:id="descriptionCountId"
					:value="description"
					:max="CREDENTIAL_DESCRIPTION_MAX_LENGTH"
					show-when-empty
					data-test-id="credential-description-character-count"
				/>
			</div>
		</div>
		<div v-if="currentCredential" :class="$style.row">
			<div :class="[$style.col, $style.span8, $style.label]">
				<N8nText :compact="true" :bold="true">
					{{ i18n.baseText('credentialEdit.credentialInfo.created') }}
				</N8nText>
			</div>
			<div :class="[$style.col, $style.span16, $style.valueLabel]">
				<N8nText :compact="true"
					><TimeAgo :date="currentCredential.createdAt" :capitalize="true"
				/></N8nText>
			</div>
		</div>
		<div v-if="currentCredential" :class="$style.row">
			<div :class="[$style.col, $style.span8, $style.label]">
				<N8nText :compact="true" :bold="true">
					{{ i18n.baseText('credentialEdit.credentialInfo.lastModified') }}
				</N8nText>
			</div>
			<div :class="[$style.col, $style.span16, $style.valueLabel]">
				<N8nText :compact="true"
					><TimeAgo :date="currentCredential.updatedAt" :capitalize="true"
				/></N8nText>
			</div>
		</div>
		<div v-if="currentCredential" :class="$style.row">
			<div :class="[$style.col, $style.span8, $style.label]">
				<N8nText :compact="true" :bold="true">
					{{ i18n.baseText('credentialEdit.credentialInfo.id') }}
				</N8nText>
			</div>
			<div :class="[$style.col, $style.span16, $style.valueLabel]">
				<N8nText :compact="true">{{ currentCredential.id }}</N8nText>
			</div>
		</div>
	</div>
</template>

<style lang="scss" module>
.container {
	> * {
		margin-bottom: var(--spacing--lg);
	}
}

.row {
	display: flex;
	flex-wrap: wrap;
	align-items: flex-start;
}

.col {
	box-sizing: border-box;
	min-width: 0;
}

// 8/24 and 16/24 keep the previous label and value columns.
.span8 {
	width: #{'calc(8 / 24 * 100%)'};
}

.span16 {
	width: #{'calc(16 / 24 * 100%)'};
}

.label {
	font-weight: var(--font-weight--medium);
	max-width: 230px;
}

.accessLabel {
	composes: label;
	margin-top: var(--spacing--5xs);
}

.valueLabel {
	font-weight: var(--font-weight--regular);
}
</style>
