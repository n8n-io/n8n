<script setup lang="ts">
import { promotionDirectionSchema, type PromotionDirection } from '@n8n/api-types';
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nEmptyState,
	N8nEnterpriseReadinessBadge,
	N8nExternalLink,
	N8nIcon,
	N8nLoading2,
	N8nPreviewBadge,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nSettingsRow,
	N8nSettingsRowConfigure,
	N8nSettingsRowGroup,
	N8nSettingsSection,
	N8nSwitch,
	N8nText,
} from '@n8n/design-system';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, nextTick, onMounted, reactive, ref, type ComponentPublicInstance } from 'vue';
import { I18nT } from 'vue-i18n';
import { useRouter } from 'vue-router';

import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import PromotionEnvironmentCard from '../components/PromotionEnvironmentCard.vue';
import PromotionEnvironmentRemoveDialog from '../components/PromotionEnvironmentRemoveDialog.vue';
import PromotionProjectEnvironmentsRow from '../components/PromotionProjectEnvironmentsRow.vue';
import PromotionSettingsRows from '../components/PromotionSettingsRows.vue';
import { useInstanceProtection } from '../composables/useInstanceProtection';
import { usePromotionCheckout } from '../composables/usePromotionCheckout';
import { isProjectEnvironmentsAvailable } from '../promotionProjectEnvironments';
import {
	ENVIRONMENTS_DOCS_URL,
	ENVIRONMENTS_PLAN_DOCS_URL,
	PROMOTIONS_ENVIRONMENT_ADD_VIEW,
	PROMOTIONS_ENVIRONMENT_EDIT_VIEW,
	PROMOTIONS_PROJECT_ENVIRONMENTS_VIEW,
	PROJECT_ACCESS_SETTINGS_ON_ENVIRONMENTS_PAGE,
	PROMOTION_REVIEW_SETTINGS_ON_ENVIRONMENTS_PAGE,
} from '../promotions.constants';
import {
	fetchPromotionEnvironment,
	fetchPromotionEnvironments,
	type PromotionEnvironment,
} from '../promotionsSettings.api';
import { promotionDirectionIcon } from '../promotionsSettings.utils';

const i18n = useI18n();
const toast = useToast();
const router = useRouter();
const rootStore = useRootStore();
const settingsStore = useSettingsStore();
const rbacStore = useRBACStore();
const canManageSettings = rbacStore.hasScope('promotions:manageEnvironments');
const showProjectAccess =
	PROJECT_ACCESS_SETTINGS_ON_ENVIRONMENTS_PAGE.length > 0 && canManageSettings;
const showProjectEnvironments = computed(isProjectEnvironmentsAvailable);
const projectEnvironmentsEnabled = ref(false);
const documentTitle = useDocumentTitle({ releaseChannel: settingsStore.settings.releaseChannel });
const { next: nextLoad } = useLatestFetch();
const { connectErrors, canConnect, connect } = usePromotionCheckout();
const {
	busy: switchBusy,
	canSwitchBack,
	switchTo: switchEnvironmentsVersion,
} = capabilityRegistry.use(capabilities.environmentsSettings).useVersionSwitch();
const {
	busy: protectionBusy,
	isProtected,
	load: loadProtection,
	set: setProtected,
} = useInstanceProtection();

const environments = ref<Partial<Record<PromotionDirection, PromotionEnvironment>>>({});
const isInitialLoading = ref(true);
const loadError = ref(false);
const busy = reactive(new Map<string, 'connect' | 'remove'>());
const removal = ref<PromotionEnvironment>();
/** The menu button that opened the remove dialog. */
let removalMenu: HTMLElement | null = null;
let removalDirection: PromotionDirection | undefined;
const addButtons: Partial<Record<PromotionDirection, Element | ComponentPublicInstance | null>> =
	{};

async function load() {
	const isLatestLoad = nextLoad();
	loadError.value = false;
	try {
		const context = rootStore.publicApiContext;
		const summaries = await fetchPromotionEnvironments(context, { scope: 'instance' });
		const details = await Promise.all(
			summaries.map(async ({ id }) => await fetchPromotionEnvironment(context, id)),
		);
		if (!isLatestLoad()) return;
		environments.value = Object.fromEntries(details.map((detail) => [detail.direction, detail]));
	} catch (error) {
		if (!isLatestLoad()) return;
		loadError.value = true;
		toast.showError(error, i18n.baseText('settings.promotions.environments.error.title'));
	} finally {
		if (isLatestLoad()) isInitialLoading.value = false;
	}
}

onMounted(async () => {
	documentTitle.set(i18n.baseText('settings.promotions.title'));
	await Promise.all([load(), loadProtection()]);
});

async function testConnection(environment: PromotionEnvironment) {
	busy.set(environment.id, 'connect');
	if (await connect(environment.id)) {
		toast.showMessage({
			title: i18n.baseText('settings.promotions.environment.toast.connected', {
				interpolate: { name: environment.name },
			}),
			type: 'success',
		});
	}
	busy.delete(environment.id);
}

function openRemoveDialog(environment: PromotionEnvironment, menuButton: HTMLElement | null) {
	removalMenu = menuButton;
	removalDirection = environment.direction;
	removal.value = environment;
}

// The menu item that opened the dialog closed with its menu, so focus the menu button instead.
async function onRemoveDialogCloseAutoFocus(event: Event) {
	event.preventDefault();
	await nextTick();
	removalMenu?.focus();
}

async function onRemoveDialogOutdated() {
	await load();
	await nextTick();
	if (removalMenu?.isConnected) removalMenu.focus();
	else if (removalDirection) focusAddButton(removalDirection);
}

function focusAddButton(direction: PromotionDirection) {
	const addButton = addButtons[direction];
	if (addButton && '$el' in addButton && addButton.$el instanceof HTMLElement)
		addButton.$el.focus();
}

async function onRemoved() {
	const environment = removal.value;
	removal.value = undefined;
	removalMenu = null;
	if (!environment) return;
	busy.set(environment.id, 'remove');
	connectErrors.delete(environment.id);
	await load();
	busy.delete(environment.id);
	toast.showMessage({
		title: i18n.baseText('settings.promotions.environment.toast.removed', {
			interpolate: { name: environment.name },
		}),
		type: 'success',
	});
	await nextTick();
	focusAddButton(environment.direction);
}
</script>

<template>
	<N8nSettingsLayout :class="$style.layout">
		<N8nSettingsPageHeader
			:title="i18n.baseText('settings.promotions.title')"
			:description="i18n.baseText('settings.promotions.description')"
			:docs-url="ENVIRONMENTS_PLAN_DOCS_URL"
		>
			<template #titleTrailing>
				<N8nPreviewBadge size="xsmall" data-test-id="promotions-preview-badge" />
				<N8nEnterpriseReadinessBadge
					v-if="settingsStore.isEnterprisePlan"
					size="xsmall"
					data-test-id="promotions-enterprise-readiness-badge"
				/>
			</template>
		</N8nSettingsPageHeader>

		<N8nSettingsSection :title="i18n.baseText('settings.promotions.environments.title')">
			<template #description>
				<N8nText size="small" color="text-base">
					<I18nT keypath="settings.promotions.environments.description" tag="span" scope="global">
						<template #environments>
							<N8nExternalLink inline size="small" :href="ENVIRONMENTS_DOCS_URL">{{
								i18n.baseText('settings.promotions.environments.description.link')
							}}</N8nExternalLink>
						</template>
					</I18nT>
				</N8nText>
			</template>
			<N8nLoading2 v-if="isInitialLoading" :rows="2" :shrink-last="false" />
			<N8nEmptyState
				v-else-if="loadError"
				:heading="i18n.baseText('settings.promotions.environments.error.title')"
				:description="i18n.baseText('settings.promotions.environments.error.description')"
				:button-text="i18n.baseText('generic.retry')"
				data-test-id="promotion-environments-load-error"
				@click:button="load"
			/>
			<N8nSettingsRowGroup v-else>
				<div :class="$style.columns">
					<template v-for="direction in promotionDirectionSchema.options" :key="direction">
						<PromotionEnvironmentCard
							v-if="environments[direction]"
							:key="environments[direction].id"
							:class="$style.column"
							:environment="environments[direction]"
							:busy="busy.get(environments[direction].id)"
							:connect-error="connectErrors.get(environments[direction].id)"
							:can-connect="canConnect"
							:data-test-id="`promotion-environment-card-${direction}`"
							@connect="testConnection(environments[direction])"
							@edit="
								router.push({
									name: PROMOTIONS_ENVIRONMENT_EDIT_VIEW,
									params: { environmentId: environments[direction].id },
								})
							"
							@remove="openRemoveDialog(environments[direction], $event)"
						/>
						<div v-else :class="[$style.column, $style.emptyColumn]">
							<N8nSettingsRow :show-divider="false">
								<template #info>
									<div
										:style="{ display: 'flex', alignItems: 'center', gap: 'var(--spacing--2xs)' }"
									>
										<N8nIcon
											:icon="promotionDirectionIcon[direction]"
											color="text-dark"
											size="small"
										/>
										<N8nText bold size="medium" color="text-dark">
											{{ i18n.baseText(`settings.promotions.environments.${direction}.title`) }}
										</N8nText>
									</div>
								</template>
							</N8nSettingsRow>
							<div :class="$style.empty">
								<N8nButton
									:ref="(button) => (addButtons[direction] = button)"
									variant="outline"
									icon="plus"
									:data-test-id="`promotion-environment-add-${direction}`"
									@click="
										router.push({ name: PROMOTIONS_ENVIRONMENT_ADD_VIEW, params: { direction } })
									"
								>
									{{ i18n.baseText('settings.promotions.environments.add') }}
								</N8nButton>
							</div>
						</div>
					</template>
				</div>
			</N8nSettingsRowGroup>
			<N8nSettingsRowGroup>
				<N8nSettingsRow
					:title="i18n.baseText('settings.sourceControl.protected.bold')"
					:description="i18n.baseText('settings.promotions.protected.description')"
				>
					<template #action>
						<N8nSwitch
							:model-value="isProtected"
							:disabled="protectionBusy"
							:aria-label="i18n.baseText('settings.sourceControl.protected.bold')"
							data-test-id="promotion-protected-instance-switch"
							@update:model-value="setProtected"
						/>
					</template>
				</N8nSettingsRow>
				<template v-if="showProjectEnvironments">
					<PromotionProjectEnvironmentsRow v-model:enabled="projectEnvironmentsEnabled" />
					<N8nSettingsRow
						v-if="projectEnvironmentsEnabled"
						clickable
						:title="i18n.baseText('settings.promotions.projectEnvironments.title')"
						:description="
							i18n.baseText('settings.promotions.projectEnvironments.viewAll.description')
						"
						data-test-id="promotion-project-environments-row"
						data-attr="promotion-project-environments-row"
						@click="router.push({ name: PROMOTIONS_PROJECT_ENVIRONMENTS_VIEW })"
					>
						<template #action>
							<N8nSettingsRowConfigure
								:value="i18n.baseText('settings.promotions.projectEnvironments.viewAll.action')"
							/>
						</template>
					</N8nSettingsRow>
				</template>
			</N8nSettingsRowGroup>
		</N8nSettingsSection>
		<N8nSettingsSection
			v-if="canManageSettings"
			:title="i18n.baseText('settings.promotions.reviews.title')"
			:description="i18n.baseText('settings.promotions.reviews.description')"
			data-test-id="promotion-reviews-section"
		>
			<PromotionSettingsRows :settings="PROMOTION_REVIEW_SETTINGS_ON_ENVIRONMENTS_PAGE" />
		</N8nSettingsSection>
		<N8nSettingsSection
			v-if="showProjectAccess"
			:title="i18n.baseText('settings.promotions.projectAccess.title')"
			:description="i18n.baseText('settings.promotions.projectAccess.description')"
			data-test-id="promotion-project-access-section"
		>
			<PromotionSettingsRows :settings="PROJECT_ACCESS_SETTINGS_ON_ENVIRONMENTS_PAGE" />
		</N8nSettingsSection>
		<N8nText
			v-if="canSwitchBack"
			tag="p"
			size="small"
			color="text-light"
			class="mt-2xl"
			data-test-id="promotions-switch-back"
		>
			<I18nT keypath="settings.promotions.switchBack.text" tag="span" scope="global">
				<template #action>
					<button
						type="button"
						:class="$style.switchBack"
						:disabled="switchBusy"
						data-test-id="promotions-switch-to-v1"
						@click="switchEnvironmentsVersion('v1')"
					>
						{{ i18n.baseText('settings.promotions.switchBack.button') }}
					</button>
				</template>
			</I18nT>
		</N8nText>
		<PromotionEnvironmentRemoveDialog
			v-if="removal"
			open
			:environment="removal"
			@update:open="removal = undefined"
			@removed="onRemoved"
			@outdated="onRemoveDialogOutdated"
			@close-auto-focus="onRemoveDialogCloseAutoFocus"
		/>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
.layout {
	container-type: inline-size;
	padding-top: 0;
}

.columns {
	display: grid;
	grid-template-columns: repeat(2, minmax(0, 1fr));

	// The editor's $breakpoint-2xs. The module cannot import the editor styles.
	@container (max-width: 600px) {
		grid-template-columns: minmax(0, 1fr);
	}
}

.column {
	display: flex;
	flex-direction: column;

	& + & {
		border-inline-start: var(--border-width, 1px) solid var(--border-color--subtle);

		// The editor's $breakpoint-2xs. The module cannot import the editor styles.
		@container (max-width: 600px) {
			border-inline-start: none;
			border-block-start: var(--border-width, 1px) solid var(--border-color--subtle);
		}
	}
}

.switchBack {
	padding: 0;
	border: 0;
	background: none;
	font: inherit;
	color: inherit;
	text-decoration: underline;
	cursor: pointer;
}

// The minimum height gives the empty column room, so the button sits in the middle of the
// space below the title.
.emptyColumn {
	min-height: calc(var(--spacing--4xl) + var(--spacing--sm));
}

.empty {
	display: flex;
	flex: 1;
	align-items: center;
	justify-content: center;
	// The title row has its own bottom padding. The bottom padding here moves the button up,
	// so it centers in the space below the title text.
	padding: 0 var(--spacing--sm) var(--spacing--lg);
}
</style>
