import {
	isStepVisible,
	matchesTriggerProperties,
	parseMicroSurveysConfig,
} from './microSurveys.config';

const validSurvey = {
	id: 'publish-ease-1',
	trigger: 'workflow_published',
	steps: [{ type: 'scale', question: 'How easy was it to publish this workflow?' }],
};

describe('parseMicroSurveysConfig', () => {
	it('returns no surveys for a missing or invalid payload', () => {
		expect(parseMicroSurveysConfig(undefined).surveys).toEqual([]);
		expect(parseMicroSurveysConfig('nope').surveys).toEqual([]);
		expect(parseMicroSurveysConfig({ surveys: 'nope' }).surveys).toEqual([]);
	});

	it('applies defaults for scale, delay, required and cooldown', () => {
		const config = parseMicroSurveysConfig({
			surveys: [
				{ ...validSurvey, steps: [...validSurvey.steps, { type: 'text', question: 'Why?' }] },
			],
		});

		expect(config.cooldownDays).toBe(30);
		expect(config.surveys[0].delayMs).toBe(1500);
		expect(config.surveys[0].steps).toMatchObject([
			{ type: 'scale', scale: 5 },
			{ type: 'text', required: false },
		]);
	});

	it('accepts any mix and order of steps', () => {
		const config = parseMicroSurveysConfig({
			surveys: [
				{
					...validSurvey,
					steps: [
						{ type: 'text', question: 'What did you build?' },
						{ type: 'text', question: 'What was hard?' },
						{ type: 'call', url: 'https://example.com/book' },
					],
				},
			],
		});

		expect(config.surveys[0].steps.map((step) => step.type)).toEqual(['text', 'text', 'call']);
	});

	it('rejects a condition that does not point to an earlier scale step', () => {
		const config = parseMicroSurveysConfig({
			surveys: [
				{
					...validSurvey,
					steps: [
						{ type: 'text', question: 'Why?' },
						{ type: 'call', url: 'https://example.com', showIf: { step: 1, scores: [1] } },
					],
				},
			],
		});

		expect(config.surveys).toEqual([]);
	});

	it('rejects a call step without a valid link', () => {
		const config = parseMicroSurveysConfig({
			surveys: [{ ...validSurvey, steps: [{ type: 'call', url: 'not a url' }] }],
		});

		expect(config.surveys).toEqual([]);
	});

	it('keeps valid surveys when another entry is invalid', () => {
		const config = parseMicroSurveysConfig({
			cooldownDays: 3,
			surveys: [validSurvey, { id: 'broken', trigger: '', steps: [] }],
		});

		expect(config.cooldownDays).toBe(3);
		expect(config.surveys.map((survey) => survey.id)).toEqual(['publish-ease-1']);
	});

	it('converts a survey in the first format to steps', () => {
		const config = parseMicroSurveysConfig({
			surveys: [
				{
					id: 'legacy',
					trigger: 'workflow_published',
					question: 'How easy was it?',
					scale: 6,
					lowLabel: 'Hard',
					followUp: {
						message: 'Want to tell us more?',
						feedbackPlaceholder: 'What made it hard?',
						bookingMessage: 'Want to talk?',
						linkLabel: 'Book a call',
						url: 'https://example.com/book',
						scores: [1, 2],
					},
				},
			],
		});

		const showIf = { step: 1, scores: [1, 2] };
		expect(config.surveys[0].steps).toEqual([
			{ type: 'scale', question: 'How easy was it?', scale: 6, lowLabel: 'Hard' },
			{
				type: 'text',
				question: 'Want to tell us more?',
				placeholder: 'What made it hard?',
				required: false,
				showIf,
			},
			{
				type: 'call',
				question: 'Want to talk?',
				buttonLabel: 'Book a call',
				url: 'https://example.com/book',
				showIf,
			},
		]);
	});
});

describe('isStepVisible', () => {
	const [survey] = parseMicroSurveysConfig({
		surveys: [
			{
				...validSurvey,
				steps: [
					...validSurvey.steps,
					{ type: 'call', url: 'https://example.com', showIf: { step: 1, scores: [1, 2] } },
				],
			},
		],
	}).surveys;
	const call = survey.steps[1];

	it('shows a conditional step only for the listed scores', () => {
		expect(isStepVisible(call, { 1: 2 })).toBe(true);
		expect(isStepVisible(call, { 1: 5 })).toBe(false);
		expect(isStepVisible(call, {})).toBe(false);
	});

	it('always shows a step without a condition', () => {
		expect(isStepVisible(survey.steps[0], {})).toBe(true);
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
