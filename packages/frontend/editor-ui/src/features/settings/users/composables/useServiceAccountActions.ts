import { computed, ref } from 'vue';
import type { ServiceAccountResponse } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import type { ActionDropdownItem } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import {
	deleteServiceAccount,
	disableServiceAccount,
	enableServiceAccount,
} from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import type { ServiceAccountAction } from '@/features/settings/users/users.types';

/** An action that changes the account. `open` only navigates, so it is not one of them. */
export type ServiceAccountChange = Exclude<ServiceAccountAction, 'open'>;

/** The items of the "…" menu of a service account, in the list and on the page of the account. */
export function useServiceAccountMenu() {
	const i18n = useI18n();

	/** The items of the "…" menu of an account. */
	function menuItems(
		account: ServiceAccountResponse,
		{ withOpen = false }: { withOpen?: boolean } = {},
	): Array<ActionDropdownItem<ServiceAccountAction>> {
		return [
			...(withOpen
				? [{ id: 'open' as const, label: i18n.baseText('settings.serviceAccounts.actions.open') }]
				: []),
			account.disabled
				? { id: 'enable', label: i18n.baseText('settings.serviceAccounts.actions.enable') }
				: { id: 'disable', label: i18n.baseText('settings.serviceAccounts.actions.disable') },
			{
				id: 'delete',
				label: i18n.baseText('settings.serviceAccounts.actions.delete'),
				divided: withOpen,
				variant: 'destructive',
			},
		];
	}

	return { menuItems };
}

/**
 * Disable, enable and delete for one service account at a time, for the list and the page of
 * an account. Disable and delete ask for a confirmation first. Enable does not.
 */
export function useServiceAccountActions(options: {
	/** Called after a change succeeded, for example to load the account or the list again. */
	onDone: (change: ServiceAccountChange, account: ServiceAccountResponse) => Promise<void> | void;
}) {
	const i18n = useI18n();
	const rootStore = useRootStore();
	const { showToast, showError } = useToast();

	/** The change that waits for a confirmation. */
	const pending = ref<{ change: 'disable' | 'delete'; account: ServiceAccountResponse } | null>(
		null,
	);
	/** True while a request runs. A second action waits until it ends. */
	const running = ref(false);

	/** Enables at once. Disable and delete open the confirmation. */
	async function request(change: ServiceAccountChange, account: ServiceAccountResponse) {
		if (running.value) return;
		if (change !== 'enable') {
			pending.value = { change, account };
			return;
		}
		await run(change, account);
	}

	async function run(change: ServiceAccountChange, account: ServiceAccountResponse) {
		running.value = true;
		try {
			if (change === 'enable') {
				await enableServiceAccount(rootStore.restApiContext, account.id);
			} else if (change === 'disable') {
				await disableServiceAccount(rootStore.restApiContext, account.id);
			} else {
				await deleteServiceAccount(rootStore.restApiContext, account.id);
			}
			const title = {
				enable: 'settings.serviceAccounts.enabled',
				disable: 'settings.serviceAccounts.disableDialog.done',
				delete: 'settings.serviceAccounts.deleted',
			} as const;
			showToast({ type: 'success', title: i18n.baseText(title[change]), message: account.name });
			pending.value = null;
			await options.onDone(change, account);
		} catch (error) {
			showError(error, i18n.baseText('settings.serviceAccounts.action.error'));
		} finally {
			running.value = false;
		}
	}

	async function confirm() {
		if (!pending.value || running.value) return;
		await run(pending.value.change, pending.value.account);
	}

	/** Closes the confirmation. Does nothing while the request runs. */
	function cancel() {
		if (!running.value) pending.value = null;
	}

	/** The props of the `N8nAlertDialog` that asks for the confirmation. */
	const confirmDialog = computed(() => {
		const isDisable = pending.value?.change === 'disable';
		return {
			open: pending.value !== null,
			title: pending.value
				? i18n.baseText(
						isDisable
							? 'settings.serviceAccounts.disableDialog.title'
							: 'settings.serviceAccounts.deleteDialog.title',
						{ interpolate: { name: pending.value.account.name } },
					)
				: '',
			description: i18n.baseText(
				isDisable
					? 'settings.serviceAccounts.disableDialog.description'
					: 'settings.serviceAccounts.deleteDialog.description',
			),
			actionLabel: i18n.baseText(
				isDisable
					? 'settings.serviceAccounts.disableDialog.action'
					: 'settings.serviceAccounts.deleteDialog.action',
			),
			loading: running.value,
		};
	});

	return { request, confirm, cancel, confirmDialog, running };
}
