export const smartDecimal = (value: number, decimals = 2): number => {
	// Check if integer
	if (Number.isInteger(value)) {
		return value;
	}

	// Skip the short-circuit for exponential notation (e.g. `1e-7`, `1.5e-7`)
	// because `split('.')[1]` reflects mantissa+exponent length, not decimal places.
	const valueStr = value.toString();
	if (!valueStr.includes('e') && !valueStr.includes('E')) {
		const decimalPart = valueStr.split('.')[1];
		if (decimalPart !== undefined && decimalPart.length <= decimals) {
			return value;
		}
	}

	return Number(value.toFixed(decimals));
};
