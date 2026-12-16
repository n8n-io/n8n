import { getStringFromEnv } from '@opentelemetry/core';
import {
	AlwaysOffSampler,
	AlwaysOnSampler,
	ParentBasedSampler,
	TraceIdRatioBasedSampler,
	type Sampler,
} from '@opentelemetry/sdk-trace-base';

type SamplerEntry = { usesSampleRate: boolean; samplerFor: (sampleRate: number) => Sampler };

export type TracesSampler = SamplerEntry & {
	name: string;
	unknownName?: string;
	ignoredSamplerArg?: string;
};

const DEFAULT_NAME = 'parentbased_traceidratio';

const DEFAULT_ENTRY: SamplerEntry = {
	usesSampleRate: true,
	samplerFor: (sampleRate) =>
		new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(sampleRate) }),
};

const SAMPLERS_BY_NAME = new Map<string, SamplerEntry>([
	['always_on', { usesSampleRate: false, samplerFor: () => new AlwaysOnSampler() }],
	['always_off', { usesSampleRate: false, samplerFor: () => new AlwaysOffSampler() }],
	[
		'traceidratio',
		{ usesSampleRate: true, samplerFor: (sampleRate) => new TraceIdRatioBasedSampler(sampleRate) },
	],
	[
		'parentbased_always_on',
		{
			usesSampleRate: false,
			samplerFor: () => new ParentBasedSampler({ root: new AlwaysOnSampler() }),
		},
	],
	[
		'parentbased_always_off',
		{
			usesSampleRate: false,
			samplerFor: () => new ParentBasedSampler({ root: new AlwaysOffSampler() }),
		},
	],
	[DEFAULT_NAME, DEFAULT_ENTRY],
]);

function tracesSamplerFor(value: string | undefined): TracesSampler {
	// The OTel SDK reads the same variable for the @n8n/agents providers and matches the name exactly.
	const name = value ?? DEFAULT_NAME;
	const entry = SAMPLERS_BY_NAME.get(name);
	if (entry) return { name, ...entry };

	return { name: DEFAULT_NAME, ...DEFAULT_ENTRY, unknownName: value };
}

export function tracesSamplerFromEnv(): TracesSampler {
	return {
		...tracesSamplerFor(getStringFromEnv('OTEL_TRACES_SAMPLER')),
		ignoredSamplerArg: getStringFromEnv('OTEL_TRACES_SAMPLER_ARG'),
	};
}
