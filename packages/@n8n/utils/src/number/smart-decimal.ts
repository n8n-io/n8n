export const smartDecimal = (value: number, decimals = 2): number => {
	// Check if integer
	if (Number.isInteger(value)) {
		return value;
	}

	// Return the value if it has at most `decimals` decimal places. Skip this
	// check for exponential notation (e.g. `"1.5e-7"`), because the part after
	// `.` also contains the exponent and its length is not the decimal count.
	const stringValue = value.toString();
	if (!stringValue.includes('e')) {
		const decimalPart = stringValue.split('.')[1];
		if (decimalPart !== undefined && decimalPart.length <= decimals) {
			return value;
		}
	}

	return Number(value.toFixed(decimals));
};
