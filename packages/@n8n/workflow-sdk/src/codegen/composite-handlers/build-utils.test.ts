import { hasErrorOutput, getErrorOutputTargets } from './build-utils';
import type { OnError } from '../../types/base';
import type { SemanticNode } from '../types';

function createSemanticNode(
	outputs: SemanticNode['outputs'] = new Map(),
	onError?: OnError,
): SemanticNode {
	return {
		name: 'Node',
		type: 'n8n-nodes-base.noOp',
		json: {
			id: 'Node',
			name: 'Node',
			type: 'n8n-nodes-base.noOp',
			typeVersion: 1,
			position: [0, 0],
			onError,
		},
		outputs,
		inputSources: new Map(),
		subnodes: [],
		annotations: {
			isTrigger: false,
			isCycleTarget: false,
			isConvergencePoint: false,
		},
	};
}

describe('hasErrorOutput', () => {
	it('returns true when node has onError: continueErrorOutput', () => {
		expect(hasErrorOutput(createSemanticNode(new Map(), 'continueErrorOutput'))).toBe(true);
	});

	it('returns false when node has different onError value', () => {
		expect(hasErrorOutput(createSemanticNode(new Map(), 'stopWorkflow'))).toBe(false);
	});

	it('returns false when node has no onError', () => {
		expect(hasErrorOutput(createSemanticNode())).toBe(false);
	});

	it('returns true when node has error output connections without continueErrorOutput setting', () => {
		const node = createSemanticNode(
			new Map([['error', [{ target: 'ErrorHandler', targetInputSlot: 'input0' }]]]),
		);
		expect(hasErrorOutput(node)).toBe(true);
	});

	it('returns false when node has empty error output connections', () => {
		const node = createSemanticNode(new Map([['error', []]]));
		expect(hasErrorOutput(node)).toBe(false);
	});
});

describe('getErrorOutputTargets', () => {
	it('returns error output targets', () => {
		const node = createSemanticNode(
			new Map([
				['output0', [{ target: 'Next', targetInputSlot: 'input' }]],
				['error', [{ target: 'ErrorHandler', targetInputSlot: 'input' }]],
			]),
		);
		expect(getErrorOutputTargets(node)).toEqual(['ErrorHandler']);
	});

	it('returns empty array when no error output', () => {
		const node = createSemanticNode(
			new Map([['output0', [{ target: 'Next', targetInputSlot: 'input' }]]]),
		);
		expect(getErrorOutputTargets(node)).toEqual([]);
	});

	it('returns multiple targets when error output has multiple connections', () => {
		const node = createSemanticNode(
			new Map([
				[
					'error',
					[
						{ target: 'ErrorHandler1', targetInputSlot: 'input' },
						{ target: 'ErrorHandler2', targetInputSlot: 'input' },
					],
				],
			]),
		);
		expect(getErrorOutputTargets(node)).toEqual(['ErrorHandler1', 'ErrorHandler2']);
	});
});
