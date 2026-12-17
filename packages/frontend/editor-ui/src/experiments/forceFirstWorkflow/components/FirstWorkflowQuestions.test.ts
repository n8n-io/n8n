import { createTestingPinia } from '@pinia/testing';
import { fireEvent, waitFor } from '@testing-library/vue';

import { createComponentRenderer } from '@/__tests__/render';

import type { QuestionAnswer, QuestionId } from '@/experiments/forceFirstWorkflow/questions';
import FirstWorkflowQuestions from './FirstWorkflowQuestions.vue';

const renderComponent = createComponentRenderer(FirstWorkflowQuestions);

function renderCard(props: {
	questionId: QuestionId;
	answers?: Partial<Record<QuestionId, QuestionAnswer>>;
	canGoBack?: boolean;
	active?: boolean;
}) {
	return renderComponent({
		props: { answers: {}, ...props },
		pinia: createTestingPinia(),
	});
}

/** The card shows the answer for a moment, and then reports it. */
const answered = (emitted: ReturnType<typeof renderCard>['emitted']) => async () =>
	expect(emitted('answer')).toBeTruthy();

describe('FirstWorkflowQuestions', () => {
	it('shows the question', () => {
		const { getByText } = renderCard({ questionId: 'provider' });

		expect(getByText('Which email do you use?')).toBeInTheDocument();
	});

	it('does not tell the user how the questions go, or how many there are', () => {
		const { queryByText, queryByRole } = renderCard({ questionId: 'format' });

		expect(queryByText(/A few quick questions/)).not.toBeInTheDocument();
		expect(queryByRole('navigation')).not.toBeInTheDocument();
	});

	it('answers as soon as the user picks an option', async () => {
		const { getByTestId, emitted } = renderCard({ questionId: 'provider' });

		await fireEvent.click(getByTestId('first-workflow-option-outlook'));

		await waitFor(answered(emitted));
		expect(emitted('answer')).toEqual([[{ id: 'provider', value: 'outlook' }]]);
	});

	it('answers with the key of the option, for the question that the user answers now', async () => {
		const { emitted } = renderCard({ questionId: 'format', active: true });
		vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
			{},
		] as unknown as DOMRectList);

		await fireEvent.keyDown(document.body, { key: '2' });

		await waitFor(answered(emitted));
		expect(emitted('answer')).toEqual([[{ id: 'format', value: 'bullets' }]]);
		vi.restoreAllMocks();
	});

	it('reports one answer, however often the user picks', async () => {
		const { getByTestId, emitted } = renderCard({ questionId: 'provider' });

		await fireEvent.click(getByTestId('first-workflow-option-gmail'));
		await fireEvent.click(getByTestId('first-workflow-option-outlook'));

		await waitFor(answered(emitted));
		expect(emitted('answer')).toEqual([[{ id: 'provider', value: 'gmail' }]]);
	});

	it('shows the earlier answer as chosen', () => {
		const { getByTestId } = renderCard({
			questionId: 'format',
			answers: { format: { id: 'format', value: 'briefing' } },
		});

		expect(getByTestId('first-workflow-option-briefing')).toHaveAttribute('aria-pressed', 'true');
		expect(getByTestId('first-workflow-option-priority')).toHaveAttribute('aria-pressed', 'false');
	});

	describe('going back', () => {
		it('offers no way back on the first question', () => {
			const { queryByTestId } = renderCard({ questionId: 'format' });

			expect(queryByTestId('first-workflow-previous')).not.toBeInTheDocument();
		});

		it('goes back to the question before', async () => {
			const { getByTestId, emitted } = renderCard({ questionId: 'schedule', canGoBack: true });

			await fireEvent.click(getByTestId('first-workflow-previous'));

			expect(emitted('back')).toHaveLength(1);
		});
	});

	describe('the schedule', () => {
		it('answers with the time that the user picks after the cadence', async () => {
			const { getByTestId, emitted } = renderCard({ questionId: 'schedule' });

			await fireEvent.click(getByTestId('first-workflow-repeat-every-day'));
			await fireEvent.click(getByTestId('first-workflow-time-18-0'));

			await waitFor(answered(emitted));
			expect(emitted('answer')).toEqual([
				[{ id: 'schedule', hour: 18, minute: 0, weekdaysOnly: false }],
			]);
		});

		it('reports the cadence as soon as the user chooses it, before the user answers', async () => {
			const { getByTestId, emitted } = renderCard({ questionId: 'schedule' });

			await fireEvent.click(getByTestId('first-workflow-repeat-weekdays'));

			expect(emitted('cadence')).toEqual([[true]]);
			expect(emitted('answer')).toBeUndefined();
		});

		it('leaves the change of the cadence to the answer when the user answered before', async () => {
			const { getByTestId, emitted } = renderCard({
				questionId: 'schedule',
				answers: { schedule: { id: 'schedule', hour: 10, minute: 0, weekdaysOnly: false } },
			});

			await fireEvent.click(getByTestId('first-workflow-repeat-weekdays'));

			await waitFor(answered(emitted));
			expect(emitted('cadence')).toBeUndefined();
			expect(emitted('answer')).toEqual([
				[{ id: 'schedule', hour: 10, minute: 0, weekdaysOnly: true }],
			]);
		});

		it('answers with weekdays when the user chose them first', async () => {
			const { getByTestId, emitted } = renderCard({ questionId: 'schedule' });

			await fireEvent.click(getByTestId('first-workflow-repeat-weekdays'));
			await fireEvent.click(getByTestId('first-workflow-time-8-0'));

			await waitFor(answered(emitted));
			expect(emitted('answer')).toEqual([
				[{ id: 'schedule', hour: 8, minute: 0, weekdaysOnly: true }],
			]);
		});

		it('shows no time until the user has chosen the cadence', () => {
			const { getByTestId, queryByTestId } = renderCard({ questionId: 'schedule' });

			expect(getByTestId('first-workflow-repeat-every-day')).toBeInTheDocument();
			expect(queryByTestId('first-workflow-time-8-0')).not.toBeInTheDocument();
		});

		it('offers only the set times, and no field for another time', async () => {
			const { getByTestId, queryByTestId, queryByText } = renderCard({ questionId: 'schedule' });
			await fireEvent.click(getByTestId('first-workflow-repeat-every-day'));

			expect(getByTestId('first-workflow-time-6-0')).toBeInTheDocument();
			expect(getByTestId('first-workflow-time-18-0')).toBeInTheDocument();
			expect(queryByTestId('first-workflow-custom-time-input')).not.toBeInTheDocument();
			expect(queryByText('Or pick another time')).not.toBeInTheDocument();
		});

		it('opens on the earlier time and cadence', () => {
			const { getByTestId } = renderCard({
				questionId: 'schedule',
				answers: { schedule: { id: 'schedule', hour: 10, minute: 0, weekdaysOnly: true } },
			});

			expect(getByTestId('first-workflow-time-10-0')).toHaveAttribute('aria-pressed', 'true');
			expect(getByTestId('first-workflow-repeat-weekdays')).toHaveAttribute('aria-checked', 'true');
		});

		describe('the cadence of an answered question', () => {
			const earlier = { id: 'schedule', hour: 18, minute: 0, weekdaysOnly: false } as const;

			it('changes the answer at once, and keeps the time', async () => {
				const { getByTestId, emitted } = renderCard({
					questionId: 'schedule',
					answers: { schedule: earlier },
				});

				await fireEvent.click(getByTestId('first-workflow-repeat-weekdays'));

				await waitFor(answered(emitted));
				expect(emitted('answer')).toEqual([
					[{ id: 'schedule', hour: 18, minute: 0, weekdaysOnly: true }],
				]);
			});

			it('does not answer again when the user picks the cadence that is chosen already', async () => {
				const { getByTestId, emitted } = renderCard({
					questionId: 'schedule',
					answers: { schedule: earlier },
				});

				await fireEvent.click(getByTestId('first-workflow-repeat-every-day'));

				expect(emitted('answer')).toBeUndefined();
			});

			it('waits for a time when there is no answer yet', async () => {
				const { getByTestId, emitted } = renderCard({ questionId: 'schedule' });

				await fireEvent.click(getByTestId('first-workflow-repeat-weekdays'));

				expect(emitted('answer')).toBeUndefined();
				expect(getByTestId('first-workflow-repeat-weekdays')).toHaveAttribute(
					'aria-checked',
					'true',
				);
			});
		});
	});
});
