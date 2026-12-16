import { TelemetryKey } from '@n8n/composables/registries/telemetryRegistry';
import { updateNpsSurveyState } from '@n8n/rest-api-client/api/npsSurvey';
import { useSettingsStore } from '@n8n/stores/settings.store';
import userEvent from '@testing-library/user-event';
import { cleanup, screen, waitFor } from '@testing-library/vue';
import type { ITelemetryTrackProperties, IUserSettings } from 'n8n-workflow';
import { createPinia, setActivePinia } from 'pinia';

import { createComponentRenderer } from '@/__tests__/render';
import { TIME } from '@/app/constants';
import { useNpsSurveyStore } from '@/app/stores/npsSurvey.store';
import NpsSurvey from './NpsSurvey.vue';

vi.mock('@n8n/rest-api-client/api/npsSurvey');

const firstVisit = Date.UTC(2025, 0, 1);

describe('NPS survey', () => {
	let settings: IUserSettings;
	let feedback: ITelemetryTrackProperties[];
	const telemetry = {
		track(event: string, properties: ITelemetryTrackProperties) {
			if (event === 'User responded value survey feedback') feedback.push(properties);
		},
	};
	const renderSurvey = createComponentRenderer(NpsSurvey, {
		global: { provide: { [TelemetryKey]: telemetry } },
	});

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		feedback = [];
		settings = { userActivated: true, userActivatedAt: firstVisit - 3 * TIME.DAY };
		vi.mocked(updateNpsSurveyState).mockImplementation((_, state) => {
			settings.npsSurvey = state;
			return Promise.resolve();
		});
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	async function surveyOnDay(day: number) {
		// Each login starts with fresh stores and the survey state saved on the previous visit.
		cleanup();
		vi.setSystemTime(firstVisit + day * TIME.DAY);
		const pinia = createPinia();
		setActivePinia(pinia);
		useSettingsStore().settings.telemetry = { enabled: true };
		const store = useNpsSurveyStore();
		store.setupNpsSurveyOnLogin('1', settings);
		renderSurvey({ pinia });
		await store.showNpsSurveyIfPossible();
		return screen.queryByRole('dialog');
	}

	it('lets a recently activated user submit feedback and asks again after six months', async () => {
		expect(await surveyOnDay(0)).toBeVisible();
		expect(screen.getAllByRole('button', { name: /^\d+$/ })).toHaveLength(11);
		await userEvent.click(screen.getByRole('button', { name: '0' }));
		await userEvent.type(screen.getByRole('textbox'), 'More examples, please');
		await userEvent.click(screen.getByRole('button', { name: 'Send' }));

		expect(feedback).toMatchObject([{ nps: '0', feedback: 'More examples, please' }]);
		await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

		expect(await surveyOnDay(1)).not.toBeInTheDocument();
		expect(await surveyOnDay(179)).not.toBeInTheDocument();
		expect(await surveyOnDay(180)).toBeVisible();
	});

	it('asks weekly until the third dismissal, then waits six months', async () => {
		const thirdDismissal = 14;
		for (const day of [0, 7, thirdDismissal]) {
			expect(await surveyOnDay(day)).toBeVisible();
			await userEvent.click(screen.getByRole('button', { name: /close/i }));
			await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

			expect(await surveyOnDay(day)).not.toBeInTheDocument();
			expect(await surveyOnDay(day + 1)).not.toBeInTheDocument();
			expect(await surveyOnDay(day + 6)).not.toBeInTheDocument();
		}

		expect(await surveyOnDay(thirdDismissal + 7)).not.toBeInTheDocument();
		expect(await surveyOnDay(thirdDismissal + 179)).not.toBeInTheDocument();
		expect(await surveyOnDay(thirdDismissal + 180)).toBeVisible();
	});
});
