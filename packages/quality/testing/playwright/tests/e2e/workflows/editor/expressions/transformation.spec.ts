import { test, expect } from '../../../../../fixtures/base';

const TRANSFORMATIONS = [
	{
		title: '$json + native string methods',
		input: '{{$json.myDay.toLowerCase() + " is " + "today".toUpperCase()}}',
		output: 'monday is TODAY',
	},
	{
		title: '$json + n8n string methods',
		input: '{{$json.myText.extractEmail() + " " + $json.myText.isEmpty()}}',
		output: 'hello@n8n.io false',
	},
	{
		title: '$json + native numeric methods',
		input: '{{$json.myNum.toPrecision(3)}}',
		output: '9.12',
	},
	{
		title: '$json + n8n numeric methods',
		input: '{{$json.myNum.ceil() + " " + $json.myNum.floor()}}',
		output: '10 9',
	},
	{
		title: '$json + native array access',
		input: '{{$json.myArr.includes(1) + " " + $json.myArr[2]}}',
		output: 'true 3',
	},
	{
		title: '$json + n8n array methods',
		input: '{{$json.myArr.first() + " " + $json.myArr.last()}}',
		output: '1 3',
	},
];

test.describe(
	'Data transformation expressions',
	{
		annotation: [{ type: 'owner', description: 'Core Execution' }],
	},
	() => {
		test('preview and execution resolve native and n8n methods', async ({ n8n }) => {
			await n8n.start.fromImportedWorkflow('expression-transformations.json');
			await n8n.canvas.openNode('Edit Fields');
			await n8n.ndv.clickAssignmentExpressionToggle('assignments');

			for (const { title, input, output } of TRANSFORMATIONS) {
				await test.step(title, async () => {
					await n8n.ndv.fillExpressionEditor(input);
					await expect(n8n.ndv.getInlineExpressionEditorOutput()).toHaveText(output);
				});
			}

			await test.step('execution gives the same results as the preview', async () => {
				const allOutputs = TRANSFORMATIONS.map(({ output }) => output).join(' | ');

				await n8n.ndv.fillExpressionEditor(TRANSFORMATIONS.map(({ input }) => input).join(' | '));
				await expect(n8n.ndv.getInlineExpressionEditorOutput()).toHaveText(allOutputs);

				await n8n.ndv.execute();
				await expect(n8n.ndv.getOutputDataContainer()).toContainText(allOutputs);
			});
		});
	},
);
