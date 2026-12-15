import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getFrenchPublicHolidays,
  getFrenchPublicHolidaysForMonth,
  PUBLIC_HOLIDAY_COUNTRY,
} from './publicHolidays.ts';

test('uses French national public holidays as the modifiable default', () => {
  assert.equal(PUBLIC_HOLIDAY_COUNTRY, 'FR');
  assert.deepEqual(getFrenchPublicHolidaysForMonth(2027, 4), [
    { date: '2027-05-01', name: 'Fête du Travail' },
    { date: '2027-05-06', name: 'Ascension' },
    { date: '2027-05-08', name: 'Victoire 1945' },
    { date: '2027-05-17', name: 'Lundi de Pentecôte' },
  ]);
});

test('returns no holidays for a month without a national holiday', () => {
  assert.deepEqual(getFrenchPublicHolidaysForMonth(2027, 5), []);
});

test('keeps multiple public-holiday names on one date without duplicating that date', () => {
  assert.deepEqual(getFrenchPublicHolidaysForMonth(2008, 4), [
    { date: '2008-05-01', name: 'Fête du Travail · Ascension' },
    { date: '2008-05-08', name: 'Victoire 1945' },
    { date: '2008-05-12', name: 'Lundi de Pentecôte' },
  ]);
});

test('updates dates when the viewed month or year changes', () => {
  assert.deepEqual(getFrenchPublicHolidaysForMonth(2027, 6), [
    { date: '2027-07-14', name: 'Fête nationale' },
  ]);
  assert.deepEqual(getFrenchPublicHolidaysForMonth(2028, 0), [
    { date: '2028-01-01', name: "Jour de l'an" },
  ]);
});

test('calculates holidays for older and future years without a year-specific table', () => {
  assert.deepEqual(getFrenchPublicHolidaysForMonth(1999, 11), [
    { date: '1999-12-25', name: 'Noël' },
  ]);
  assert.deepEqual(getFrenchPublicHolidaysForMonth(2100, 11), [
    { date: '2100-12-25', name: 'Noël' },
  ]);
});

test('does not classify summer school-vacation dates as public holidays', () => {
  assert.deepEqual(getFrenchPublicHolidaysForMonth(2027, 6).map(({ date }) => date), ['2027-07-14']);
});

test('provides unique, ordered calendar markers without changing reservation data', () => {
  const reservations = [
    { id: 'existing', start_date: '2027-05-01', end_date: '2027-05-03', status: 'confirmed' },
  ];
  const before = structuredClone(reservations);
  const holidays = getFrenchPublicHolidays(2027);

  assert.deepEqual(holidays.map(({ date }) => date), [...new Set(holidays.map(({ date }) => date))].sort());
  assert.ok(holidays.some(({ date }) => date === '2027-05-01'));
  assert.deepEqual(reservations, before);
});
