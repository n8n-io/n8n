import { computed, unref, type Ref } from 'vue';
// Experiment cleanup (169_clarify_publishing): restore `useI18n` from '@n8n/i18n' and `const i18n = useI18n();`
import { useClarifyPublishingI18n } from '@/experiments/clarifyPublishing/composables/useClarifyPublishingI18n';
// EOF Experiment cleanup
import { formatTimestamp } from '../utils';

type PublishInfo = {
	publishedBy: string | null;
	publishedAt: string;
};

export const usePublishedByDetails = (publishInfo: Ref<PublishInfo | undefined>) => {
	// Experiment cleanup (169_clarify_publishing)
	const i18n = useClarifyPublishingI18n();
	// EOF Experiment cleanup

	return computed(() => {
		const info = unref(publishInfo);
		if (!info) {
			return '';
		}

		const { date, time } = formatTimestamp(info.publishedAt);
		const publishedAt = i18n.baseText('workflowHistory.item.createdAt', {
			interpolate: { date, time },
		});
		const publishedByLabel = i18n.baseText('workflowHistory.item.publishedBy');
		const publishedBy = info.publishedBy ?? 'Unknown';

		return `${publishedByLabel} ${publishedBy}, ${publishedAt}`;
	});
};
