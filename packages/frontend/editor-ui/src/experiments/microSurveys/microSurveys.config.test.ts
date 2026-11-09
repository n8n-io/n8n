import {
	isCalendlyBookingMessage,
	matchesTriggerProperties,
	parseMicroSurveysConfig,
	shouldShowFollowUp,
	toBookingEmbedUrl,
} from './microSurveys.config';

const validSurvey = {
	id: 'publish-ease-1',
	trigger: 'workflow_published',
	question: 'How easy was it to publish this workflow?',
};

describe('parseMicroSurveysConfig', () => {
	it('returns no surveys for a missing or invalid payload', () => {
		expect(parseMicroSurveysConfig(undefined).surveys).toEqual([]);
		expect(parseMicroSurveysConfig('nope').surveys).toEqual([]);
		expect(parseMicroSurveysConfig({ surveys: 'nope' }).surveys).toEqual([]);
	});

	it('applies defaults for scale, delay and cooldown', () => {
		const config = parseMicroSurveysConfig({ surveys: [validSurvey] });

		expect(config.cooldownDays).toBe(14);
		expect(config.surveys).toHaveLength(1);
		expect(config.surveys[0]).toMatchObject({ scale: 5, delayMs: 1500 });
	});

	it('accepts a telemetry event name as the trigger', () => {
		const config = parseMicroSurveysConfig({
			surveys: [{ ...validSurvey, trigger: 'User opened nodes panel' }],
		});

		expect(config.surveys[0].trigger).toBe('User opened nodes panel');
	});

	it('keeps valid surveys when another entry is invalid', () => {
		const config = parseMicroSurveysConfig({
			cooldownDays: 3,
			surveys: [validSurvey, { id: 'broken', trigger: '', question: 'x' }],
		});

		expect(config.cooldownDays).toBe(3);
		expect(config.surveys.map((survey) => survey.id)).toEqual(['publish-ease-1']);
	});

	it('rejects a follow-up link that is not a URL', () => {
		const config = parseMicroSurveysConfig({
			surveys: [{ ...validSurvey, followUp: { message: 'm', linkLabel: 'l', url: 'not a url' } }],
		});

		expect(config.surveys).toEqual([]);
	});
});

describe('shouldShowFollowUp', () => {
	const [survey] = parseMicroSurveysConfig({
		surveys: [
			{
				...validSurvey,
				followUp: { message: 'm', linkLabel: 'l', url: 'https://example.com', scores: [1, 2] },
			},
		],
	}).surveys;

	it('shows the follow-up only for the listed scores', () => {
		expect(shouldShowFollowUp(survey, 1)).toBe(true);
		expect(shouldShowFollowUp(survey, 5)).toBe(false);
	});

	it('shows the follow-up for every score when no scores are listed', () => {
		const anyScore = { ...survey, followUp: { ...survey.followUp!, scores: undefined } };
		expect(shouldShowFollowUp(anyScore, 4)).toBe(true);
	});
});

describe('toBookingEmbedUrl', () => {
	it('adds the inline embed parameters to a Calendly link', () => {
		const url = new URL(
			toBookingEmbedUrl('https://calendly.com/acme/20min?month=2026-11', 'n8n.test'),
		);

		expect(url.searchParams.get('embed_type')).toBe('Inline');
		expect(url.searchParams.get('embed_domain')).toBe('n8n.test');
		expect(url.searchParams.get('month')).toBe('2026-11');
	});

	it('keeps other booking links as they are', () => {
		expect(toBookingEmbedUrl('https://cal.example.com/acme', 'n8n.test')).toBe(
			'https://cal.example.com/acme',
		);
	});
});

describe('isCalendlyBookingMessage', () => {
	it('accepts only scheduled events from the Calendly origin', () => {
		const data = { event: 'calendly.event_scheduled' };

		expect(isCalendlyBookingMessage({ origin: 'https://calendly.com', data })).toBe(true);
		expect(isCalendlyBookingMessage({ origin: 'https://other.example', data })).toBe(false);
		expect(
			isCalendlyBookingMessage({
				origin: 'https://calendly.com',
				data: { event: 'calendly.page_height' },
			}),
		).toBe(false);
	});
});

describe('matchesTriggerProperties', () => {
	const [survey] = parseMicroSurveysConfig({
		surveys: [{ ...validSurvey, triggerProperties: { mode: 'trigger', is_first: true } }],
	}).surveys;

	it('matches when every listed property is equal', () => {
		expect(matchesTriggerProperties(survey, { mode: 'trigger', is_first: true, other: 1 })).toBe(
			true,
		);
	});

	it('does not match when a listed property differs or is missing', () => {
		expect(matchesTriggerProperties(survey, { mode: 'trigger', is_first: false })).toBe(false);
		expect(matchesTriggerProperties(survey, { mode: 'trigger' })).toBe(false);
	});
});
