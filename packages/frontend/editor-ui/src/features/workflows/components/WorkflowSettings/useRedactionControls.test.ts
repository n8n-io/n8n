import { ref } from 'vue';
import { useRedactionControls, type RedactionControlsOptions } from './useRedactionControls';

type DisabledState = {
	production: boolean;
	manual: boolean;
	caller: boolean;
};

type OptionFlags = { [K in keyof RedactionControlsOptions]?: boolean };

function getDisabledState(flags: OptionFlags): DisabledState {
	const options: RedactionControlsOptions = {
		isLicensed: ref(flags.isLicensed ?? true),
		isReadOnly: ref(flags.isReadOnly ?? false),
		isProductionLocked: ref(flags.isProductionLocked ?? false),
		isManualLocked: ref(flags.isManualLocked ?? false),
		isCallerLocked: ref(flags.isCallerLocked ?? false),
		hasDynamicCredentials: ref(flags.hasDynamicCredentials ?? false),
		isManualDisabledByProduction: ref(flags.isManualDisabledByProduction ?? false),
	};
	const { isProductionRedactionDisabled, isManualRedactionDisabled, isCallerRedactionDisabled } =
		useRedactionControls(options);

	return {
		production: isProductionRedactionDisabled.value,
		manual: isManualRedactionDisabled.value,
		caller: isCallerRedactionDisabled.value,
	};
}

describe('useRedactionControls', () => {
	it.each<{ reason: string; flags: OptionFlags; expected: DisabledState }>([
		{
			reason: 'there is no license',
			flags: { isLicensed: false },
			expected: { production: true, manual: true, caller: true },
		},
		{
			reason: 'the workflow settings are read-only',
			flags: { isReadOnly: true },
			expected: { production: true, manual: true, caller: true },
		},
		{
			reason: 'production redaction is locked',
			flags: { isProductionLocked: true },
			expected: { production: true, manual: false, caller: false },
		},
		{
			reason: 'manual redaction is locked',
			flags: { isManualLocked: true },
			expected: { production: false, manual: true, caller: false },
		},
		{
			reason: 'caller redaction is locked',
			flags: { isCallerLocked: true },
			expected: { production: false, manual: false, caller: true },
		},
		{
			reason: 'the workflow uses dynamic credentials',
			flags: { hasDynamicCredentials: true },
			expected: { production: true, manual: false, caller: false },
		},
		{
			reason: 'production data is not redacted',
			flags: { isManualDisabledByProduction: true },
			expected: { production: false, manual: true, caller: false },
		},
		{
			reason: 'nothing locks them',
			flags: {},
			expected: { production: false, manual: false, caller: false },
		},
	])('disables exactly the expected controls when $reason', ({ flags, expected }) => {
		expect(getDisabledState(flags)).toEqual(expected);
	});
});
