import { DEFAULT_AGENT_PERSONALISATION } from '@n8n/api-types';
import { i18nInstance } from '@n8n/i18n';
import { createTestingPinia } from '@pinia/testing';
import { waitFor } from '@testing-library/vue';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import { registerTimeAgoLocale } from '@/app/utils/timeAgoLocale';

import ArtifactCard from '../components/ArtifactCard.vue';

const renderComponent = createComponentRenderer(ArtifactCard, {
	pinia: createTestingPinia(),
});

describe('ArtifactCard', () => {
	it('shows the agent identity icon instead of the normal artifact icon for an agent', async () => {
		const { container, getByTestId } = renderComponent({
			props: {
				type: 'agent',
				name: 'Research agent',
				resourceId: 'agent-1',
			},
		});

		const identityIcon = getByTestId('agent-personalisation-icon-tile');

		await waitFor(() => {
			expect(
				identityIcon.querySelector(`svg[data-icon="${DEFAULT_AGENT_PERSONALISATION.icon}"]`),
			).toBeTruthy();
		});

		expect(container.querySelector('svg[data-icon="robot"]')).not.toBeInTheDocument();
		expect(container).toMatchSnapshot();
	});

	describe('metadata line', () => {
		const originalLocale = i18nInstance.global.locale.value;

		afterEach(() => {
			i18nInstance.global.locale.value = originalLocale;
			vi.useRealTimers();
		});

		it('writes a long gap since the last update in weeks, not hours', () => {
			registerTimeAgoLocale('en');
			vi.useFakeTimers({ now: new Date('2026-12-01T12:00:00.000Z'), toFake: ['Date'] });

			const { getByText } = renderComponent({
				props: {
					type: 'workflow',
					name: 'Daily report',
					resourceId: 'wf-1',
					// 431 hours before now
					completedAt: '2026-11-13T13:00:00.000Z',
				},
			});

			expect(getByText(/Last updated/)).toHaveTextContent(
				'Last updated 2 weeks ago │ Created November 13',
			);
		});

		it('writes the created date in the format of the active locale', () => {
			i18nInstance.global.locale.value = 'es';

			const { getByText } = renderComponent({
				props: {
					type: 'workflow',
					name: 'Daily report',
					resourceId: 'wf-1',
					completedAt: '2026-11-24T12:00:00.000Z',
				},
			});

			expect(getByText(/24 de noviembre/)).toBeInTheDocument();
		});
	});
});
