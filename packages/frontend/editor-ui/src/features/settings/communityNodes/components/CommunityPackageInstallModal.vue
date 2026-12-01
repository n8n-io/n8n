<script setup lang="ts">
import { useInstallNode } from '../composables/useInstallNode';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import {
	COMMUNITY_PACKAGE_INSTALL_MODAL_KEY,
	COMMUNITY_NODES_INSTALLATION_DOCS_URL,
	COMMUNITY_NODES_RISKS_DOCS_URL,
	NPM_KEYWORD_SEARCH_URL,
} from '../communityNodes.constants';
import { useUIStore } from '@/app/stores/ui.store';
import { useI18n } from '@n8n/i18n';
import { computed, ref } from 'vue';
import {
	N8nButton,
	N8nCheckbox,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nInput,
	N8nInputLabel,
	N8nLink,
	N8nText,
} from '@n8n/design-system';
import { useQuickConnect } from '@/features/credentials/quickConnect/composables/useQuickConnect';

defineOptions({ inheritAttrs: false });

interface ModalData {
	packageName?: string;
	disableInput?: boolean;
	hideSuggestion?: boolean;
	nodeType?: string;
}

const telemetry = useTelemetry();
const i18n = useI18n();
const { installNode, loading } = useInstallNode();
const uiStore = useUIStore();

const modalOpen = computed(
	() => uiStore.modalsById[COMMUNITY_PACKAGE_INSTALL_MODAL_KEY]?.open === true,
);

const modalData = computed(
	() => uiStore.modalsById[COMMUNITY_PACKAGE_INSTALL_MODAL_KEY]?.data as ModalData | undefined,
);
const packageName = ref(modalData.value?.packageName ?? '');
const userAgreed = ref(false);
const checkboxWarning = ref(false);
const infoTextErrorMessage = ref('');
const { getQuickConnectOptionByPackageName } = useQuickConnect();
const quickConnect = computed(() => getQuickConnectOptionByPackageName(packageName.value));

const openNPMPage = () => {
	telemetry.track('user clicked cnr browse button', { source: 'cnr install modal' });
	window.open(NPM_KEYWORD_SEARCH_URL, '_blank');
};

const onInstallClick = async () => {
	if (!userAgreed.value) {
		checkboxWarning.value = true;
	} else {
		infoTextErrorMessage.value = '';
		const result = await installNode({
			type: 'unverified',
			packageName: packageName.value,
			nodeType: modalData.value?.nodeType,
			telemetry: {
				source: 'cnr settings page',
				hasQuickConnect: quickConnect.value !== undefined,
			},
		});
		if (result.error && 'httpStatusCode' in result.error && result.error.httpStatusCode === 400) {
			infoTextErrorMessage.value = result.error.message;
		}

		if (result.success) {
			void closeDialog();
		}
	}
};

const onCheckboxChecked = () => {
	checkboxWarning.value = false;
};

const onModalClose = () => {
	return !loading.value;
};

async function closeDialog() {
	const shouldClose = onModalClose();
	if (shouldClose === false) {
		return;
	}
	uiStore.closeModal(COMMUNITY_PACKAGE_INSTALL_MODAL_KEY);
}

function onDialogOpenUpdate(open: boolean) {
	if (!open) void closeDialog();
}

const onInputBlur = () => {
	packageName.value = packageName.value.replaceAll('npm i ', '').replaceAll('npm install ', '');
};

const onMoreInfoTopClick = () => {
	telemetry.track('user clicked cnr docs link', { source: 'install package modal top' });
};

const onLearnMoreLinkClick = () => {
	telemetry.track('user clicked cnr docs link', {
		source: 'install package modal bottom',
	});
};
</script>

<template>
	<N8nDialog
		:open="modalOpen"
		size="large"
		:header="i18n.baseText('settings.communityNodes.installModal.title')"
		:show-close-button="!loading"
		@update:open="onDialogOpenUpdate"
	>
		<N8nDialogBody>
			<div :data-test-id="`${COMMUNITY_PACKAGE_INSTALL_MODAL_KEY}-modal`">
				<div v-if="!modalData?.hideSuggestion" :class="[$style.descriptionContainer, 'p-s']">
					<div>
						<N8nText>
							{{ i18n.baseText('settings.communityNodes.installModal.description') }}
						</N8nText>
						{{ ' ' }}
						<N8nLink :to="COMMUNITY_NODES_INSTALLATION_DOCS_URL" @click="onMoreInfoTopClick">
							{{ i18n.baseText('generic.moreInfo') }}
						</N8nLink>
					</div>
					<N8nButton
						:label="i18n.baseText('settings.communityNodes.browseButton.label')"
						icon="external-link"
						:class="$style.browseButton"
						@click="openNPMPage"
					/>
				</div>
				<div :class="[$style.formContainer, 'mt-m']">
					<N8nInputLabel
						:class="$style.labelTooltip"
						:label="i18n.baseText('settings.communityNodes.installModal.packageName.label')"
						:tooltip-text="
							i18n.baseText('settings.communityNodes.installModal.packageName.tooltip', {
								interpolate: { npmURL: NPM_KEYWORD_SEARCH_URL },
							})
						"
					>
						<N8nInput
							v-model="packageName"
							name="packageNameInput"
							type="text"
							data-test-id="package-name-input"
							:maxlength="214"
							:placeholder="
								i18n.baseText('settings.communityNodes.installModal.packageName.placeholder')
							"
							:required="true"
							:disabled="loading || modalData?.disableInput"
							@blur="onInputBlur"
						/>
					</N8nInputLabel>
					<div :class="[$style.infoText, 'mt-4xs']">
						<span
							size="small"
							:class="[$style.infoText, infoTextErrorMessage ? $style.error : '']"
							v-text="infoTextErrorMessage"
						></span>
					</div>
					<N8nCheckbox
						v-model="userAgreed"
						:class="[$style.checkbox, checkboxWarning ? $style.error : '', 'mt-l']"
						:disabled="loading"
						data-test-id="user-agreement-checkbox"
						@change="onCheckboxChecked"
					>
						<template #label>
							<N8nText>
								{{ i18n.baseText('settings.communityNodes.installModal.checkbox.label') }} </N8nText
							><br />
							<N8nLink :to="COMMUNITY_NODES_RISKS_DOCS_URL" @click="onLearnMoreLinkClick">{{
								i18n.baseText('generic.moreInfo')
							}}</N8nLink>
						</template>
					</N8nCheckbox>
				</div>
			</div>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				:loading="loading"
				:disabled="!userAgreed || packageName === '' || loading"
				:label="
					loading
						? i18n.baseText('settings.communityNodes.installModal.installButton.label.loading')
						: i18n.baseText('settings.communityNodes.installModal.installButton.label')
				"
				size="large"
				float="right"
				data-test-id="install-community-package-button"
				@click="onInstallClick"
			/>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style module lang="scss">
.descriptionContainer {
	display: flex;
	justify-content: space-between;
	align-items: center;
	border: var(--border-width) var(--border-style) var(--color--info--tint-1);
	border-radius: var(--radius);
	background-color: light-dark(var(--color--neutral-50), var(--color--neutral-950));

	button {
		& > span {
			flex-direction: row-reverse;
			& > span {
				margin-left: var(--spacing--3xs);
			}
		}
	}
}

.formContainer {
	font-size: var(--font-size--2xs);
	font-weight: var(--font-weight--regular);
	color: var(--text-color--subtle);
}

.checkbox {
	span:nth-child(2) {
		vertical-align: text-top;
	}
}

.error {
	color: var(--color--danger--accent);

	span {
		border-color: var(--color--danger--accent);
	}
}
</style>

<style lang="scss">
.el-tooltip__popper {
	max-width: 240px;
	img {
		width: 100%;
	}
	p {
		line-height: 1.2;
	}
	p + p {
		margin-top: var(--spacing--2xs);
	}
}
</style>
