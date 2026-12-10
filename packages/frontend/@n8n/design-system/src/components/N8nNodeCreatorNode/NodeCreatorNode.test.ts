import { render } from '@testing-library/vue';

import type { NodeCreatorTag } from '../../types/node-creator-node';
import NodeCreatorNode from './NodeCreatorNode.vue';

function renderNode(tag: NodeCreatorTag) {
	return render(NodeCreatorNode, {
		props: { title: 'OpenAI', tag },
		global: { stubs: ['N8nIcon'] },
	});
}

describe('N8nNodeCreatorNode', () => {
	it('shows the New badge for new nodes', () => {
		const { getByText } = render(NodeCreatorNode, {
			props: { title: 'Gmail', isNew: true },
			global: { stubs: ['N8nIcon'] },
		});

		expect(getByText('New').closest('.n8n-badge')?.className).toContain('primary');
	});

	it('hides the New badge for existing nodes', () => {
		const { queryByText } = render(NodeCreatorNode, {
			props: { title: 'Gmail' },
			global: { stubs: ['N8nIcon'] },
		});

		expect(queryByText('New')).not.toBeInTheDocument();
	});

	it('passes info type to the credits badge', () => {
		const { getByText } = renderNode({ text: 'n8n credits', pill: true, type: 'info' });
		expect(getByText('n8n credits').closest('.n8n-badge')?.className).toContain('info');
	});

	it('passes danger type to the credits badge', () => {
		const { getByText } = renderNode({ text: 'No credits', pill: true, type: 'danger' });
		expect(getByText('No credits').closest('.n8n-badge')?.className).toContain('danger');
	});

	it('uses the success badge when the tag type is not info or danger', () => {
		const { getByText } = renderNode({ text: 'Free credits', pill: true, type: 'success' });
		expect(getByText('Free credits').closest('.n8n-badge')?.className).toContain('success');
	});

	it('uses the badge variant of the tag over its type', () => {
		const { getByText } = renderNode({
			text: 'One-time',
			pill: true,
			type: 'info',
			variant: 'filled',
		});
		const className = getByText('One-time').closest('.n8n-badge')?.className;
		expect(className).toContain('filled');
		expect(className).not.toContain('info');
	});

	it('greys the row and renders the trailing slot when disabled', () => {
		const { container, getByText } = render(NodeCreatorNode, {
			props: { title: 'Gmail', description: 'Send email', disabled: true },
			slots: { trailing: '<span data-test-id="trailing">lock</span>' },
			global: { stubs: ['N8nIcon'] },
		});

		expect(container.firstElementChild?.className).toContain('disabled');
		expect(getByText('lock')).toBeInTheDocument();
	});

	it('shows the action arrow instead of the trailing slot when the row has actions', () => {
		const { container, queryByText } = render(NodeCreatorNode, {
			props: { title: 'Gmail', showActionArrow: true },
			slots: { trailing: '<span>lock</span>' },
			global: { stubs: ['N8nIcon'] },
		});

		expect(container.querySelector('button')).toBeInTheDocument();
		expect(queryByText('lock')).not.toBeInTheDocument();
	});
});
