import {
	trackMicroSurveyChoiceAnswered,
	trackMicroSurveyFeedbackSent,
	trackMicroSurveyLinkClicked,
} from '@/experiments/microSurveys/microSurveys.telemetry';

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

	it('removes dates and cuts long answers to 500 characters', () => {
		trackMicroSurveyFeedbackSent(
			context,
			2,
			`Since 2026-03-14 it fails. ${'a'.repeat(600)}`,
			undefined,
		);

		const [, properties] = track.mock.calls[0];
		expect(properties.feedback).toMatch(/^Since \[REDACTED:date\] it fails\. a+\.\.\.$/);
		expect(properties.feedback).toHaveLength(503);
	});
});

describe('trackMicroSurveyChoiceAnswered', () => {
	beforeEach(() => {
		track.mockClear();
	});

	it.each([
		[7, { score: 7 }],
		[undefined, {}],
	])('sends the score of an earlier step only when there is one (%s)', (score, extra) => {
		trackMicroSurveyChoiceAnswered(
			context,
			2,
			{ choices: ['An AI agent'], other: false, multiple: true },
			score,
		);

		const [event, properties] = track.mock.calls[0];
		expect(event.name).toBe('User answered micro survey choice');
		expect(properties).toEqual({
			survey_id: 'publish-ease-1',
			trigger: 'workflow_published',
			sender: 'research',
			step: 2,
			choices: ['An AI agent'],
			other: false,
			multiple: true,
			...extra,
		});
		expect(Object.keys(properties)).toHaveLength(7 + Object.keys(extra).length);
	});
});

describe('trackMicroSurveyLinkClicked', () => {
	beforeEach(() => {
		track.mockClear();
	});

	it.each([
		[4, { score: 4 }],
		[undefined, {}],
	])('sends the score only when there is one (%s)', (score, extra) => {
		trackMicroSurveyLinkClicked(context, 3, score);

		const [event, properties] = track.mock.calls[0];
		expect(event.name).toBe('User clicked micro survey link');
		expect(properties).toEqual({
			survey_id: 'publish-ease-1',
			trigger: 'workflow_published',
			sender: 'research',
			step: 3,
			...extra,
		});
		expect(Object.keys(properties)).toHaveLength(4 + Object.keys(extra).length);
	});
});
