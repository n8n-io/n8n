import {
	isStepVisible,
	isVersionAtLeast,
	isWithinDates,
	sampleBucket,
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

	it('reads the sender, audience flag, dates and link steps', () => {
		const config = parseMicroSurveysConfig({
			surveys: [
				validSurvey,
				{
					...validSurvey,
					id: 'webinar',
					trigger: 'n8n_opened',
					sender: 'cs',
					audienceFlag: 'cs_scaled_emea',
					startsAt: '2026-12-01',
					endsAt: '2026-12-10T18:00:00Z',
					steps: [{ type: 'link', question: 'Join our webinar', url: 'https://example.com/w' }],
				},
				{ ...validSurvey, id: 'bad-date', endsAt: 'next week' },
			],
		});

		expect(config.surveys.map((survey) => [survey.id, survey.sender])).toEqual([
			['publish-ease-1', 'research'],
			['webinar', 'cs'],
		]);
		expect(isWithinDates(config.surveys[1], Date.parse('2026-12-05'))).toBe(true);
		expect(isWithinDates(config.surveys[1], Date.parse('2026-12-11'))).toBe(false);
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

	it('skips a survey with a setting this version does not know', () => {
		const config = parseMicroSurveysConfig({
			surveys: [
				validSurvey,
				{ ...validSurvey, id: 'future-filter', onlyPeopleWhoLikeCats: true },
				{
					...validSurvey,
					id: 'future-step-option',
					steps: [{ type: 'scale', question: 'How easy?', multiSelect: true }],
				},
			],
		});

		expect(config.surveys.map((survey) => survey.id)).toEqual(['publish-ease-1']);
	});

	it('reads the audience filters', () => {
		const [survey] = parseMicroSurveysConfig({
			surveys: [
				{
					...validSurvey,
					roles: ['owner', 'admin'],
					hosting: 'cloud',
					plans: ['Starter'],
					minAccountAgeDays: 7,
					maxAccountAgeDays: 90,
					activated: true,
					minVersion: '2.4.0',
					samplePercent: 25,
					maxShown: 500,
				},
			],
		}).surveys;

		expect(survey).toMatchObject({
			roles: ['owner', 'admin'],
			hosting: 'cloud',
			samplePercent: 25,
			maxShown: 500,
		});
	});

	it('rejects audience filters that cannot work', () => {
		const ids = (surveys: Array<Record<string, unknown>>) =>
			parseMicroSurveysConfig({ surveys }).surveys.map((survey) => survey.id);

		expect(
			ids([
				{ ...validSurvey, id: 'role', roles: ['superuser'] },
				{ ...validSurvey, id: 'hosting', hosting: 'on-premise' },
				{ ...validSurvey, id: 'age', minAccountAgeDays: 30, maxAccountAgeDays: 7 },
				{ ...validSurvey, id: 'version', minVersion: 'latest' },
				{ ...validSurvey, id: 'sample', samplePercent: 0 },
				{ ...validSurvey, id: 'cap', maxShown: 0 },
			]),
		).toEqual([]);
	});

	it('reads choice steps and scales from 0', () => {
		const [survey] = parseMicroSurveysConfig({
			surveys: [
				{
					...validSurvey,
					steps: [
						{ type: 'scale', question: 'How likely?', start: 0, scale: 10 },
						{ type: 'choice', question: 'What did you build?', options: ['Agent', 'Report'] },
						{
							type: 'text',
							question: 'What else?',
							showIf: { step: 2, choices: ['Agent'] },
						},
					],
				},
			],
		}).surveys;

		expect(survey.steps[0]).toMatchObject({ start: 0, scale: 10 });
		expect(survey.steps[1]).toMatchObject({
			multiple: false,
			other: false,
			shuffle: false,
			required: false,
		});
	});

	it('rejects choice steps and conditions that cannot work', () => {
		const ids = (surveys: Array<Record<string, unknown>>) =>
			parseMicroSurveysConfig({ surveys }).surveys.map((survey) => survey.id);
		const choice = { type: 'choice', question: 'Which?', options: ['A', 'B'] };

		expect(
			ids([
				{ ...validSurvey, id: 'one-option', steps: [{ ...choice, options: ['A'] }] },
				{ ...validSurvey, id: 'same-twice', steps: [{ ...choice, options: ['A', 'a'] }] },
				{
					...validSurvey,
					id: 'one-score',
					steps: [{ type: 'scale', question: 'Q', start: 1, scale: 1 }],
				},
				{
					...validSurvey,
					id: 'unknown-option',
					steps: [choice, { type: 'text', question: 'Why?', showIf: { step: 1, choices: ['C'] } }],
				},
				{
					...validSurvey,
					id: 'other-not-on',
					steps: [
						choice,
						{ type: 'text', question: 'Why?', showIf: { step: 1, choices: ['$other'] } },
					],
				},
				{
					...validSurvey,
					id: 'scores-on-choice',
					steps: [choice, { type: 'text', question: 'Why?', showIf: { step: 1, scores: [1] } }],
				},
				{
					...validSurvey,
					id: 'score-below-start',
					steps: [
						{ type: 'scale', question: 'Q', start: 1, scale: 5 },
						{ type: 'text', question: 'Why?', showIf: { step: 1, scores: [0] } },
					],
				},
			]),
		).toEqual([]);
	});

	it('still reads surveys that have the retired teaser key', () => {
		const config = parseMicroSurveysConfig({
			surveys: [
				{ ...validSurvey, teaser: 'Quick question?' },
				{ id: 'legacy', trigger: 'workflow_published', question: 'Easy?', teaser: 'Hi' },
			],
		});

		expect(config.surveys.map((survey) => survey.id)).toEqual(['publish-ease-1', 'legacy']);
	});

	it('keeps only valid scores in a survey of the first format', () => {
		const [survey] = parseMicroSurveysConfig({
			surveys: [
				{
					id: 'legacy',
					trigger: 'workflow_published',
					question: 'Easy?',
					followUp: { message: 'Why?', scores: [0, 1, 2, 9] },
				},
			],
		}).surveys;

		expect(survey.steps[1].showIf).toEqual({ step: 1, scores: [1, 2] });
	});

	it('rejects options that do not fit on one line, and new-user filters on experienced users', () => {
		const ids = (surveys: Array<Record<string, unknown>>) =>
			parseMicroSurveysConfig({ surveys }).surveys.map((survey) => survey.id);
		const choice = { type: 'choice', question: 'Which?', options: ['A', 'x'.repeat(41)] };

		expect(
			ids([
				{ ...validSurvey, id: 'long-option', steps: [choice] },
				{ ...validSurvey, id: 'new-users', maxAccountAgeDays: 14 },
				{ ...validSurvey, id: 'not-activated', activated: false },
				{ ...validSurvey, id: 'offset-without-colon', endsAt: '2026-12-31T18:00:00+0100' },
				{ ...validSurvey, id: 'new-users-ok', experiencedUsersOnly: false, maxAccountAgeDays: 14 },
			]),
		).toEqual(['new-users-ok']);
	});

	it('rejects an id the user settings cannot save', () => {
		const config = parseMicroSurveysConfig({
			surveys: [validSurvey, { ...validSurvey, id: 'x'.repeat(101) }],
		});

		expect(config.surveys.map((survey) => survey.id)).toEqual(['publish-ease-1']);
	});

	it('rejects trigger properties on a built-in trigger, which has none', () => {
		const config = parseMicroSurveysConfig({
			surveys: [{ ...validSurvey, triggerProperties: { mode: 'trigger' } }],
		});

		expect(config.surveys).toEqual([]);
	});

	it('rejects a condition with a score outside the scale', () => {
		const config = parseMicroSurveysConfig({
			surveys: [
				{
					...validSurvey,
					steps: [
						{ type: 'scale', question: 'How easy?', scale: 5 },
						{ type: 'text', question: 'Why?', showIf: { step: 1, scores: [7] } },
					],
				},
			],
		});

		expect(config.surveys).toEqual([]);
	});

	it('accepts only days and times with a time zone, and an end after the start', () => {
		const ids = (surveys: Array<Record<string, unknown>>) =>
			parseMicroSurveysConfig({ surveys }).surveys.map((survey) => survey.id);

		expect(
			ids([
				{ ...validSurvey, id: 'day', endsAt: '2026-12-31' },
				{ ...validSurvey, id: 'utc', endsAt: '2026-12-31T18:00:00Z' },
				{ ...validSurvey, id: 'offset', endsAt: '2026-12-31T18:00:00+01:00' },
				{ ...validSurvey, id: 'no-zone', endsAt: '2026-12-31T18:00:00' },
				{ ...validSurvey, id: 'words', endsAt: 'December 31, 2026' },
				{ ...validSurvey, id: 'reversed', startsAt: '2026-12-10', endsAt: '2026-12-01' },
			]),
		).toEqual(['day', 'utc', 'offset']);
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
			{ type: 'scale', question: 'How easy was it?', start: 1, scale: 6, lowLabel: 'Hard' },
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

describe('isWithinDates', () => {
	const [survey] = parseMicroSurveysConfig({
		surveys: [{ ...validSurvey, startsAt: '2026-12-01', endsAt: '2026-12-31' }],
	}).surveys;

	it('includes the whole start day and the whole end day, in UTC', () => {
		expect(isWithinDates(survey, Date.parse('2026-11-30T23:59:59Z'))).toBe(false);
		expect(isWithinDates(survey, Date.parse('2026-12-01T00:00:00Z'))).toBe(true);
		expect(isWithinDates(survey, Date.parse('2026-12-31T23:59:00Z'))).toBe(true);
		expect(isWithinDates(survey, Date.parse('2027-01-01T00:00:00Z'))).toBe(false);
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
		surveys: [
			{
				...validSurvey,
				trigger: 'User executed workflow',
				triggerProperties: { mode: 'trigger', is_first: true },
			},
		],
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

describe('isVersionAtLeast', () => {
	it('compares each part as a number', () => {
		expect(isVersionAtLeast('2.10.0', '2.4.0')).toBe(true);
		expect(isVersionAtLeast('2.4.0', '2.4.0')).toBe(true);
		expect(isVersionAtLeast('2.3.9', '2.4.0')).toBe(false);
		expect(isVersionAtLeast('3.0.0-rc.1', '2.4.0')).toBe(true);
	});
});

describe('sampleBucket', () => {
	it('gives each user a stable number, spread evenly across 0 to 99', () => {
		expect(sampleBucket('instance#user-1', 'survey-a')).toBe(
			sampleBucket('instance#user-1', 'survey-a'),
		);

		const inSample = Array.from({ length: 10_000 }, (_, index) =>
			sampleBucket(`instance#user-${index}`, 'survey-a'),
		).filter((bucket) => bucket < 25).length;
		expect(inSample).toBeGreaterThan(2_300);
		expect(inSample).toBeLessThan(2_700);
	});
});
