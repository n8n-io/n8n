import { isBirthDateKey } from './sensitive-key';

describe('isBirthDateKey', () => {
	it.each([
		'birthday',
		'dateOfBirth',
		'birth_date',
		'dob',
		'dobDate',
		'DOBDate',
		'userDOB',
		'patient.dob',
		'bday',
		'Geburtsdatum',
		'date_de_naissance',
		'fecha_nacimiento',
		'data_di_nascita',
		'data_nascimento',
		'syntymäaika',
		'fødselsdato',
		'födelsedatum',
		'geboortedatum',
		'data_urodzenia',
	])('matches %s', (key) => {
		expect(isBirthDateKey(key)).toBe(true);
	});

	it.each(['adobe_id', 'date', 'createdAt', 'doberman', 'birdId'])('ignores %s', (key) => {
		expect(isBirthDateKey(key)).toBe(false);
	});
});
