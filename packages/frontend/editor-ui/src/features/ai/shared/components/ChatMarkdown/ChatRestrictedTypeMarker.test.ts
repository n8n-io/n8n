import { useTypeAvailabilityPoliciesStore } from '@n8n/frontend-module-type-availability-policies';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { Project } from '@n8n/rest-api-client';
import { createTestingPinia } from '@pinia/testing';
import { screen, waitFor, within } from '@testing-library/vue';
import userEvent, { PointerEventsCheckLevel } from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';

import ChatRestrictedTypeMarker from './ChatRestrictedTypeMarker.vue';

const { track, getProject } = vi.hoisted(() => ({ track: vi.fn(), getProject: vi.fn() }));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<object>()),
	getProject,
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

const teamProject = (id: string, adminEmail: string): Project => ({
	id,
	name: id,
	type: 'team',
	icon: null,
	createdAt: '2026-01-01T00:00:00.000Z',
	updatedAt: '2026-01-01T00:00:00.000Z',
	relations: [
		{
			id: adminEmail,
			firstName: 'Ada',
			lastName: 'Admin',
			email: adminEmail,
			role: 'project:admin',
		},
	],
	scopes: [],
	rolesManaged: false,
});

const renderComponent = createComponentRenderer(ChatRestrictedTypeMarker);

describe('ChatRestrictedTypeMarker', () => {
	beforeEach(() => {
		createTestingPinia();
		track.mockClear();
		getProject.mockReset();
		getProject.mockImplementation(
			async (_context: unknown, id: string) =>
				await Promise.resolve(teamProject(id, `admin@${id}.example.com`)),
		);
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

	it('lists the admins of the project of the violation, not of the project the editor holds', async () => {
		const policiesStore = useTypeAvailabilityPoliciesStore();
		policiesStore.policyProject = teamProject('open-project', 'admin@open-project.example.com');
		renderMarker('project');

		const popover = await openPopover();
		await waitFor(() => expect(popover).toHaveTextContent('Contact project admin'));
		const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });
		await user.click(within(popover).getByTestId('node-restricted-contact-admin'));

		const modal = await screen.findByTestId('contact-admin-modal');
		expect(within(modal).getByText('admin@project-1.example.com')).toBeInTheDocument();
		expect(within(modal).queryByText('admin@open-project.example.com')).not.toBeInTheDocument();
		expect(getProject).toHaveBeenCalledWith(expect.anything(), 'project-1');
		expect(policiesStore.fetchForProject).not.toHaveBeenCalled();
	});

	it('shows only the text when the link names no known restricted type', () => {
		renderComponent({ props: { label: 'restricted', href: HREF, restrictedTypes: [] } });

		expect(screen.getByText('restricted')).toBeInTheDocument();
		expect(screen.queryByTestId('chat-restricted-type-marker')).not.toBeInTheDocument();
	});
});
