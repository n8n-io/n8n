import { render } from '@testing-library/vue';
import { describe, expect, it } from 'vitest';

import WorkflowDiffPanels from './WorkflowDiffPanels.vue';

function renderPanels(props: { reverseLayout?: boolean } = {}) {
	return render(WorkflowDiffPanels, {
		props: { sourceLabel: 'Source', targetLabel: 'Target', ...props },
		slots: { source: '<div>source canvas</div>', target: '<div>target canvas</div>' },
	});
}

describe('WorkflowDiffPanels', () => {
	it('shows the source panel before the target panel', () => {
		const { getByTestId } = renderPanels();

		const source = getByTestId('workflow-diff-source-panel');
		const target = getByTestId('workflow-diff-target-panel');

		expect(source.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(source.parentElement?.className).not.toMatch(/reversed/);
	});

	it('shows the target panel above the source panel with a reverse layout', () => {
		const { getByTestId } = renderPanels({ reverseLayout: true });

		expect(getByTestId('workflow-diff-source-panel').parentElement?.className).toMatch(/reversed/);
	});

	it('labels each panel', () => {
		const { getByText } = renderPanels({ reverseLayout: true });

		expect(getByText('Source')).toBeVisible();
		expect(getByText('Target')).toBeVisible();
	});
});
