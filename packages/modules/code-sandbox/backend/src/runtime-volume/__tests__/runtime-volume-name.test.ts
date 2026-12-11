import { runtimeVolumeName } from '../runtime-volume-name';

describe('runtimeVolumeName', () => {
	it.each([
		['2.50.0', 'code-runtime-n8n-js-2.50.0'],
		['2.50.0-RC.1+Build.7', 'code-runtime-n8n-js-2.50.0-rc.1_build.7'],
		['2.50.0+a+b', 'code-runtime-n8n-js-2.50.0_a_b'],
	])('names the volume of n8n-js %s as %s', (runtimeVersion, name) => {
		expect(runtimeVolumeName({ runtime: 'n8n-js', runtimeVersion })).toBe(name);
	});
});
