import { trackMicroSurveyFeedbackSent } from '@/experiments/microSurveys/microSurveys.telemetry';

const { track } = vi.hoisted(() => ({ track: vi.fn() }));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

const context = { surveyId: 'publish-ease-1', trigger: 'workflow_published', sender: 'research' };

describe('trackMicroSurveyFeedbackSent', () => {
	beforeEach(() => {
		track.mockClear();
	});

	it('removes personal data from the answer before it is sent', () => {
		trackMicroSurveyFeedbackSent(context, 2, 'It broke. Write to jane.doe@example.com', 3);

		const [, properties] = track.mock.calls[0];
		expect(properties.feedback).not.toContain('jane.doe@example.com');
		expect(properties.feedback).toContain('[REDACTED:email]');
		expect(properties).toMatchObject({ survey_id: 'publish-ease-1', step: 2, score: 3 });
	});

	it('sends an answer without personal data as written', () => {
		trackMicroSurveyFeedbackSent(context, 2, 'The publish button was hard to find', undefined);

		const [, properties] = track.mock.calls[0];
		expect(properties.feedback).toBe('The publish button was hard to find');
		expect(properties).not.toHaveProperty('score');
	});
});
