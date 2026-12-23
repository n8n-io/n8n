import { useTypeAvailabilityPoliciesStore } from '@n8n/frontend-module-type-availability-policies';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { createTestingPinia } from '@pinia/testing';
import { screen } from '@testing-library/vue';
import userEvent, { PointerEventsCheckLevel } from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';

import ChatRestrictedTypeMarker from './ChatRestrictedTypeMarker.vue';

const { track } = vi.hoisted(() => ({ track: vi.fn() }));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

const HREF = '#n8n-resource://restricted-type/nodeType%3An8n-nodes-base.gmailTrigger';

const violation = (scope: 'instance' | 'project') => ({
	kind: 'node-type-unavailable',
	checkId: 'node-type-availability',
	message: 'Blocked',
	subject: 'n8n-nodes-base.gmailTrigger',
	subjectType: 'nodeType',
	scope,
	projectId: 'project-1',
});

const renderComponent = createComponentRenderer(ChatRestrictedTypeMarker);

describe('ChatRestrictedTypeMarker', () => {
	beforeEach(() => {
		createTestingPinia();
		track.mockClear();
	});

	const renderMarker = (scope: 'instance' | 'project') =>
		renderComponent({
			props: {
				label: 'restricted',
				href: HREF,
				restrictedTypes: [{ name: 'Gmail Trigger', violation: violation(scope) }],
			},
		});

	const openPopover = async () => {
		const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });
		await user.hover(screen.getByTestId('chat-restricted-type-marker'));
		return await screen.findByTestId('node-restricted-popover');
	};

	it('shows the help marker after the text and the instance scope from the violation', async () => {
		renderMarker('instance');

		expect(screen.getByText('restricted')).toBeInTheDocument();
		expect(screen.getByTestId('node-restricted-icon')).toHaveAttribute('data-icon', 'circle-help');
		const popover = await openPopover();
		expect(popover).toHaveTextContent('Gmail Trigger');
		expect(popover).toHaveTextContent('Restricted on this instance');
		expect(popover).toHaveTextContent('Contact instance admin');
	});

	it('sends the Assistant chat surface when the popover opens', async () => {
		renderMarker('instance');

		await openPopover();

		expect(track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_OPENED_RESTRICTED_TYPE_DETAILS,
			expect.objectContaining({ scope: 'instance', source: 'assistant_chat' }),
		);
	});

	it('loads the project of the violation and sends a project restriction to its admin', async () => {
		const store = useTypeAvailabilityPoliciesStore();
		store.policyProject = {
			id: 'project-1',
			name: 'Acme',
			type: 'team',
			icon: null,
			createdAt: '2026-01-01T00:00:00.000Z',
			updatedAt: '2026-01-01T00:00:00.000Z',
			relations: [],
			scopes: [],
			rolesManaged: false,
		};
		renderMarker('project');

		expect(store.fetchForProject).toHaveBeenCalledWith('project-1');
		expect(await openPopover()).toHaveTextContent('Contact project admin');
	});

	it('shows only the text when the link names no known restricted type', () => {
		renderComponent({ props: { label: 'restricted', href: HREF, restrictedTypes: [] } });

		expect(screen.getByText('restricted')).toBeInTheDocument();
		expect(screen.queryByTestId('chat-restricted-type-marker')).not.toBeInTheDocument();
	});
});
