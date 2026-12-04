import {
	AlwaysOffSampler,
	AlwaysOnSampler,
	ParentBasedSampler,
	TraceIdRatioBasedSampler,
} from '@opentelemetry/sdk-trace-base';

import { tracesSamplerFromEnv } from '../traces-sampler';

const clearSamplerEnv = () => {
	delete process.env.OTEL_TRACES_SAMPLER;
	delete process.env.OTEL_TRACES_SAMPLER_ARG;
};

describe('tracesSamplerFromEnv', () => {
	beforeEach(clearSamplerEnv);
	afterEach(clearSamplerEnv);

	it.each([
		[
			undefined,
			'parentbased_traceidratio',
			true,
			new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(0.25) }),
		],
		['always_on', 'always_on', false, new AlwaysOnSampler()],
		['always_off', 'always_off', false, new AlwaysOffSampler()],
		['traceidratio', 'traceidratio', true, new TraceIdRatioBasedSampler(0.25)],
		[
			'parentbased_always_on',
			'parentbased_always_on',
			false,
			new ParentBasedSampler({ root: new AlwaysOnSampler() }),
		],
		[
			'parentbased_always_off',
			'parentbased_always_off',
			false,
			new ParentBasedSampler({ root: new AlwaysOffSampler() }),
		],
		[
			'parentbased_traceidratio',
			'parentbased_traceidratio',
			true,
			new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(0.25) }),
		],
	])('builds the sampler for the value %s', (value, name, usesSampleRate, expected) => {
		if (value !== undefined) process.env.OTEL_TRACES_SAMPLER = value;

		const tracesSampler = tracesSamplerFromEnv();

		expect(tracesSampler.name).toBe(name);
		expect(tracesSampler.usesSampleRate).toBe(usesSampleRate);
		expect(tracesSampler.samplerFor(0.25).toString()).toBe(expected.toString());
		expect(tracesSampler.unknownName).toBeUndefined();
	});

	it('reads a name in any case with spaces around it', () => {
		process.env.OTEL_TRACES_SAMPLER = ' Always_On ';

		const tracesSampler = tracesSamplerFromEnv();

		expect(tracesSampler.name).toBe('always_on');
		expect(tracesSampler.samplerFor(0.25).toString()).toBe(new AlwaysOnSampler().toString());
	});

	it('uses the default sampler for a value of only spaces', () => {
		process.env.OTEL_TRACES_SAMPLER = '   ';

		const tracesSampler = tracesSamplerFromEnv();

		expect(tracesSampler.name).toBe('parentbased_traceidratio');
		expect(tracesSampler.unknownName).toBeUndefined();
	});

	it.each(['jaeger_remote', 'parentbased_jaeger_remote', 'xray', 'always-on'])(
		'uses the default sampler for the value %s that n8n does not support',
		(value) => {
			process.env.OTEL_TRACES_SAMPLER = value;

			const tracesSampler = tracesSamplerFromEnv();

			expect(tracesSampler.name).toBe('parentbased_traceidratio');
			expect(tracesSampler.usesSampleRate).toBe(true);
			expect(tracesSampler.samplerFor(0.25).toString()).toBe(
				new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(0.25) }).toString(),
			);
			expect(tracesSampler.unknownName).toBe(value);
		},
	);

	it('reports OTEL_TRACES_SAMPLER_ARG and takes the ratio from the sample rate', () => {
		process.env.OTEL_TRACES_SAMPLER = 'traceidratio';
		process.env.OTEL_TRACES_SAMPLER_ARG = '0.1';

		const tracesSampler = tracesSamplerFromEnv();

		expect(tracesSampler.ignoredSamplerArg).toBe('0.1');
		expect(tracesSampler.samplerFor(0.25).toString()).toBe('TraceIdRatioBased{0.25}');
	});

	it('reports no OTEL_TRACES_SAMPLER_ARG when it is not set', () => {
		expect(tracesSamplerFromEnv().ignoredSamplerArg).toBeUndefined();
	});
});
