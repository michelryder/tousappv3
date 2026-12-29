import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COUNTRY_CALLING_CODES } from '../../frontend/web/src/data/countryCallingCodes.ts';

test('los selectores incluyen códigos para países y territorios con números internacionales', () => {
  assert.equal(COUNTRY_CALLING_CODES.length, 250);
  assert.equal(new Set(COUNTRY_CALLING_CODES.map(([code]) => code)).size, 250);
  assert.ok(COUNTRY_CALLING_CODES.every(([, , callingCode]) => /^\d+$/.test(callingCode)));
  assert.deepEqual(COUNTRY_CALLING_CODES.find(([code]) => code === 'AR')?.slice(0, 3), ['AR', 'Argentina', '54']);
  assert.deepEqual(COUNTRY_CALLING_CODES.find(([code]) => code === 'JP')?.slice(0, 3), ['JP', 'Japón', '81']);
});
