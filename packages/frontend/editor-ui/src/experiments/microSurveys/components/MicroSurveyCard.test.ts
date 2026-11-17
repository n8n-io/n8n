import { createComponentRenderer } from '@/__tests__/render';
import userEvent from '@testing-library/user-event';
import { reactive } from 'vue';
import MicroSurveyCard from './MicroSurveyCard.vue';

const store = vi.hoisted(() => ({
	state: null as null | {
		activeSurvey: unknown;
		stage: string;
		open: ReturnType<typeof vi.fn>;
		respond: ReturnType<typeof vi.fn>;
		sendFeedback: ReturnType<typeof vi.fn>;
		openBooking: ReturnType<typeof vi.fn>;
		optOut: ReturnType<typeof vi.fn>;
		dismiss: ReturnType<typeof vi.fn>;
	},
}));

vi.mock('../microSurveys.store', () => ({
	useMicroSurveysStore: () => store.state,
}));

const survey = {
	id: 'publish-ease-1',
	trigger: 'workflow_published',
	teaser: 'Quick question about publishing?',
	question: 'How easy was it to publish this workflow?',
	scale: 5,
	delayMs: 0,
	followUp: {
		message: 'Want to tell us more?',
		feedbackPlaceholder: 'What made it hard?',
		linkLabel: 'Book a 20 min call',
		url: 'https://calendly.com/acme/20min',
	},
};

const renderComponent = createComponentRenderer(MicroSurveyCard);

describe('MicroSurveyCard', () => {
	beforeEach(() => {
		store.state = reactive({
			activeSurvey: survey,
			stage: 'nudge',
			open: vi.fn(),
			respond: vi.fn(),
			sendFeedback: vi.fn(),
			openBooking: vi.fn(),
			optOut: vi.fn(),
			dismiss: vi.fn(),
		});
	});

	it('shows only the small prompt until the user opens it', async () => {
		const { getByTestId, queryByTestId } = renderComponent();

		expect(getByTestId('micro-survey-nudge')).toHaveTextContent('Quick question about publishing?');
		expect(queryByTestId('micro-survey-scores')).not.toBeInTheDocument();

		await userEvent.click(getByTestId('micro-survey-nudge'));
		expect(store.state!.open).toHaveBeenCalled();
	});

	it('answers with the score the user clicks', async () => {
		store.state!.stage = 'question';
		const { getByTestId } = renderComponent();

		await userEvent.click(getByTestId('micro-survey-score-3'));

		expect(store.state!.respond).toHaveBeenCalledWith(3);
	});

	it('links the privacy policy and offers the opt-out on the question screen', () => {
		store.state!.stage = 'question';
		const { getByTestId, queryByTestId } = renderComponent();

		const privacy = getByTestId('micro-survey-privacy-policy');
		expect(privacy).toHaveAttribute('href', 'https://n8n.io/legal/privacy');
		expect(privacy).toHaveTextContent('Privacy policy');
		expect(privacy).toHaveAttribute('target', '_blank');
		expect(getByTestId('micro-survey-opt-out')).toBeInTheDocument();
		expect(queryByTestId('micro-survey-booking-notice')).not.toBeInTheDocument();
	});

	it('asks only for written feedback on the follow-up screen', async () => {
		store.state!.stage = 'follow_up';
		const { getByTestId, getByPlaceholderText, queryByTestId } = renderComponent();

		expect(queryByTestId('micro-survey-link')).not.toBeInTheDocument();
		expect(queryByTestId('micro-survey-booking-notice')).not.toBeInTheDocument();
		expect(getByTestId('micro-survey-send')).toBeDisabled();

		await userEvent.type(getByPlaceholderText('What made it hard?'), 'Credentials were confusing');
		await userEvent.click(getByTestId('micro-survey-send'));
		expect(store.state!.sendFeedback).toHaveBeenCalledWith('Credentials were confusing');
	});

	it('offers one call button and names Calendly on the call offer screen', async () => {
		store.state!.stage = 'booking';
		const { getByTestId, queryByTestId, getByText } = renderComponent();

		expect(
			getByText('Thanks for sharing. Want to talk it through on a short call?'),
		).toBeInTheDocument();
		expect(getByTestId('micro-survey-booking-notice')).toHaveTextContent(
			'Calls are booked through Calendly, in a new tab.',
		);
		expect(queryByTestId('micro-survey-send')).not.toBeInTheDocument();
		expect(getByTestId('micro-survey-link')).toHaveTextContent('Book a 20 min call');

		await userEvent.click(getByTestId('micro-survey-link'));
		expect(store.state!.openBooking).toHaveBeenCalled();
	});

	it('shows only the thanks and the close button once the survey is answered', () => {
		store.state!.stage = 'thanks';
		const { queryByTestId, getByTestId } = renderComponent();

		expect(queryByTestId('micro-survey-opt-out')).not.toBeInTheDocument();
		expect(queryByTestId('micro-survey-privacy-policy')).not.toBeInTheDocument();
		expect(getByTestId('micro-survey-close')).toBeInTheDocument();
	});

	it('moves focus to the first score when the question opens, but not when the prompt appears', async () => {
		const { getByTestId } = renderComponent();
		expect(document.activeElement).not.toBe(getByTestId('micro-survey-nudge'));

		store.state!.stage = 'question';
		await vi.waitFor(() =>
			expect(document.activeElement).toBe(getByTestId('micro-survey-score-1')),
		);
	});
});
