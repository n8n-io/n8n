import { createComponentRenderer } from '@/__tests__/render';
import userEvent from '@testing-library/user-event';
import { reactive } from 'vue';
import MicroSurveyCard from './MicroSurveyCard.vue';

const store = vi.hoisted(() => ({
	state: null as null | {
		activeSurvey: unknown;
		stage: string;
		respond: ReturnType<typeof vi.fn>;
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
	question: 'How easy was it to publish this workflow?',
	scale: 5,
	delayMs: 0,
	followUp: {
		message: 'Want to talk to us?',
		linkLabel: 'Book a session',
		url: 'https://calendly.com/acme/20min',
	},
};

const renderComponent = createComponentRenderer(MicroSurveyCard);

describe('MicroSurveyCard', () => {
	beforeEach(() => {
		store.state = reactive({
			activeSurvey: survey,
			stage: 'question',
			respond: vi.fn(),
			openBooking: vi.fn(),
			optOut: vi.fn(),
			dismiss: vi.fn(),
		});
	});

	it('links the privacy policy and offers the opt-out on the question screen', () => {
		const { getByTestId } = renderComponent();

		const privacy = getByTestId('micro-survey-privacy-policy');
		expect(privacy).toHaveAttribute('href', 'https://n8n.io/legal/privacy');
		expect(privacy).toHaveAttribute('target', '_blank');
		expect(getByTestId('micro-survey-opt-out')).toBeInTheDocument();
	});

	it('says the booking runs through Calendly before the booking button', async () => {
		store.state!.stage = 'follow_up';
		const { getByTestId, queryByTestId } = renderComponent();

		expect(getByTestId('micro-survey-booking-notice')).toHaveTextContent(
			"You'll book through Calendly. It opens in a new tab.",
		);
		expect(queryByTestId('micro-survey-calendar')).not.toBeInTheDocument();

		await userEvent.click(getByTestId('micro-survey-link'));
		expect(store.state!.openBooking).toHaveBeenCalled();
	});

	it('hides the opt-out once the survey is answered', () => {
		store.state!.stage = 'thanks';
		const { queryByTestId, getByTestId } = renderComponent();

		expect(queryByTestId('micro-survey-opt-out')).not.toBeInTheDocument();
		expect(getByTestId('micro-survey-privacy-policy')).toBeInTheDocument();
	});
});
