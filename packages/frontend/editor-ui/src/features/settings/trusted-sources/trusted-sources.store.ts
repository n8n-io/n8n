import { ref } from 'vue';
import { defineStore } from 'pinia';
import { useRootStore } from '@n8n/stores/useRootStore';

import * as trustedSourcesApi from './trusted-sources.api';
import type { TrustedSource, TrustedSourceConfigPayload } from './trusted-sources.types';

export const useTrustedSourcesStore = defineStore('trustedSources', () => {
	const rootStore = useRootStore();

	const sources = ref<TrustedSource[]>([]);
	const isLoading = ref(false);

	const remember = (source: TrustedSource) => {
		const index = sources.value.findIndex((item) => item.id === source.id);
		if (index === -1) sources.value.push(source);
		else sources.value[index] = source;
		return source;
	};

	// The list endpoint returns names and surfaces only, so each source is read in full for the table.
	const fetchSources = async () => {
		isLoading.value = true;
		try {
			const summaries = await trustedSourcesApi.getTrustedSourceSummaries(rootStore.restApiContext);
			sources.value = await Promise.all(
				summaries.map(
					async ({ id }) => await trustedSourcesApi.getTrustedSource(rootStore.restApiContext, id),
				),
			);
		} finally {
			isLoading.value = false;
		}
	};

	const fetchSource = async (id: string) =>
		remember(await trustedSourcesApi.getTrustedSource(rootStore.restApiContext, id));

	const createSource = async (body: {
		name: string;
		issuer: string;
		config: TrustedSourceConfigPayload;
	}) => remember(await trustedSourcesApi.createTrustedSource(rootStore.restApiContext, body));

	const updateSource = async (
		id: string,
		body: { name?: string; issuer?: string; config?: TrustedSourceConfigPayload },
	) => remember(await trustedSourcesApi.updateTrustedSource(rootStore.restApiContext, id, body));

	const checkSource = async (id: string) =>
		remember(await trustedSourcesApi.checkTrustedSource(rootStore.restApiContext, id));

	const deleteSource = async (id: string) => {
		await trustedSourcesApi.deleteTrustedSource(rootStore.restApiContext, id);
		sources.value = sources.value.filter((item) => item.id !== id);
	};

	return {
		sources,
		isLoading,
		fetchSources,
		fetchSource,
		createSource,
		updateSource,
		checkSource,
		deleteSource,
	};
});
