import { N8nToolsConnectionModal } from '@n8n/design-system/tools-connection';
import type { SlotToolsConnectionModalProps } from '@n8n/frontend-module-sdk';
import { fireEvent } from '@testing-library/vue';
import { createComponentRenderer } from '@/__tests__/render';

it('supports the tools-connection-modal slot contract', async () => {
	const props = {
		open: true,
		items: [
			{
				id: 'workflow:wf-1',
				kind: 'workflow',
				category: 'workflows',
				workflowId: 'wf-1',
				title: 'Look up a customer',
				status: 'none',
			},
		],
		categories: ['workflows'],
		createAction: { category: 'workflows', label: 'Create workflow', testId: 'contract-create' },
		embedded: true,
		showConnectActions: true,
	} satisfies SlotToolsConnectionModalProps;
	const { getByTestId, emitted } = createComponentRenderer(N8nToolsConnectionModal)({
		props,
		slots: {
			'row-footer': `<template #row-footer="{ item }"><span data-test-id="contract-row-footer">{{ item.title }}</span></template>`,
		},
	});
	expect(getByTestId('contract-row-footer')).toHaveTextContent('Look up a customer');
	await fireEvent.click(getByTestId('tools-connection-row-connect'));
	expect(emitted().connect?.[0]).toEqual([props.items[0]]);
	await fireEvent.click(getByTestId('tools-connection-row-main'));
	expect(emitted()['open-detail']?.[0]).toEqual([props.items[0]]);
	await fireEvent.click(getByTestId('contract-create'));
	expect(emitted().create?.[0]).toEqual(['workflows']);
});
