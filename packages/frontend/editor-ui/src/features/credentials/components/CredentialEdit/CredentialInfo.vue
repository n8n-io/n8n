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
			<div :class="$style.label">
				<N8nInputLabel
					:input-name="descriptionId"
					:label="i18n.baseText('credentialEdit.credentialInfo.description')"
				/>
			</div>
			<div :class="$style.value">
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
			<div :class="$style.label">
				<N8nText :compact="true" :bold="true">
					{{ i18n.baseText('credentialEdit.credentialInfo.created') }}
				</N8nText>
			</div>
			<div :class="[$style.value, $style.valueLabel]">
				<N8nText :compact="true"
					><TimeAgo :date="currentCredential.createdAt" :capitalize="true"
				/></N8nText>
			</div>
		</div>
		<div v-if="currentCredential" :class="$style.row">
			<div :class="$style.label">
				<N8nText :compact="true" :bold="true">
					{{ i18n.baseText('credentialEdit.credentialInfo.lastModified') }}
				</N8nText>
			</div>
			<div :class="[$style.value, $style.valueLabel]">
				<N8nText :compact="true"
					><TimeAgo :date="currentCredential.updatedAt" :capitalize="true"
				/></N8nText>
			</div>
		</div>
		<div v-if="currentCredential" :class="$style.row">
			<div :class="$style.label">
				<N8nText :compact="true" :bold="true">
					{{ i18n.baseText('credentialEdit.credentialInfo.id') }}
				</N8nText>
			</div>
			<div :class="[$style.value, $style.valueLabel]">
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
	display: grid;
	// One third of the row, and never wider than the 5xl spacing token.
	grid-template-columns: minmax(0, min(calc(100% / 3), var(--spacing--5xl))) minmax(0, 1fr);
	align-items: start;
}

.label {
	min-width: 0;
	font-weight: var(--font-weight--medium);
}

.value {
	min-width: 0;
}

.accessLabel {
	composes: label;
	margin-top: var(--spacing--5xs);
}

.valueLabel {
	font-weight: var(--font-weight--regular);
}
</style>
