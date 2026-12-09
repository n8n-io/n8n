import {
	appBindingSchema,
	type AppBinding,
	type AppBindingsResponse,
	type AppBindingWarning,
	type AppDescribedBinding,
	type AppResponse,
} from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, toValue, type MaybeRefOrGetter } from 'vue';

import { getAppBindings, setAppBindings } from '../apps.api';

function toAppBinding(binding: AppDescribedBinding): AppBinding {
	return appBindingSchema.parse(binding);
}

export function useAppBindings(app: MaybeRefOrGetter<AppResponse>) {
	const i18n = useI18n();
	const toast = useToast();
	const rootStore = useRootStore();

	const bindings = ref<AppDescribedBinding[]>([]);
	const warnings = ref<AppBindingWarning[]>([]);
	const loading = ref(false);
	const loaded = ref(false);
	let versionId = toValue(app).draftVersionId;
	// Loads and saves run one at a time, so an older response never overwrites a newer one.
	let queue = Promise.resolve();

	async function enqueue<T>(task: () => Promise<T>) {
		const result = queue.then(task);
		queue = result.then(
			() => undefined,
			() => undefined,
		);
		return await result;
	}

	const warningsByKey = computed(
		() => new Map(warnings.value.map((warning) => [warning.key, warning])),
	);

	function apply(response: AppBindingsResponse) {
		versionId = response.versionId;
		bindings.value = response.bindings;
		warnings.value = response.warnings;
		loaded.value = true;
	}

	async function fetchBindings() {
		const { projectId, id } = toValue(app);
		loading.value = true;
		try {
			apply(await getAppBindings(rootStore.restApiContext, projectId, id));
			return true;
		} catch (error) {
			loaded.value = false;
			toast.showError(error, i18n.baseText('apps.configure.connections.loadError'));
			return false;
		} finally {
			loading.value = false;
		}
	}

	async function change(next: AppBinding[]) {
		const { projectId, id } = toValue(app);
		try {
			const response = await setAppBindings(
				rootStore.restApiContext,
				projectId,
				id,
				versionId,
				next,
			);
			apply(response);
			return response;
		} catch (error) {
			toast.showError(error, i18n.baseText('apps.configure.connections.saveError'));
			if (error instanceof ResponseError && error.httpStatusCode === 409) await fetchBindings();
			return undefined;
		}
	}

	async function load() {
		return await enqueue(fetchBindings);
	}

	async function save(update: (current: AppBinding[]) => AppBinding[]) {
		return await enqueue(async () => {
			if (!loaded.value && !(await fetchBindings())) return undefined;
			return await change(update(bindings.value.map(toAppBinding)));
		});
	}

	return { bindings, warningsByKey, loading, loaded, load, save };
}
