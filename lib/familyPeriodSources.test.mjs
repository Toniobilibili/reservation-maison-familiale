import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyFamilyPeriods, getImportedFamilyPeriodIds } from './familyPeriodSources.ts';

const pdfPeriod = {
  id: 'pdf-period',
  year: 2027,
  family: 'PLAGNOL',
  label: 'Ascension — Laurent',
  start_date: '2027-05-06',
  end_date: '2027-05-09',
  created_at: '',
  updated_at: '',
};

const manualPeriod = {
  ...pdfPeriod,
  id: 'manual-period',
  family: 'PUGNET',
  label: 'Séjour saisi manuellement',
  start_date: '2027-05-15',
  end_date: '2027-05-17',
};

const validatedImport = {
  id: 'import-1',
  year: 2027,
  file_name: 'planning-2027.pdf',
  status: 'validated',
  extracted_periods: [{ ...pdfPeriod, id: undefined, created_at: undefined, updated_at: undefined }],
  created_by: 'admin',
  created_at: '',
};

test('keeps PDF periods and manual family periods separate', () => {
  const periods = classifyFamilyPeriods([pdfPeriod, manualPeriod], [validatedImport]);

  assert.deepEqual(periods.map((period) => period.source), ['pdf', 'manual']);
  assert.deepEqual(getImportedFamilyPeriodIds([pdfPeriod, manualPeriod], [validatedImport]), ['pdf-period']);
});

test('does not classify a draft import as a PDF period', () => {
  const draftImport = { ...validatedImport, status: 'draft' };

  assert.equal(classifyFamilyPeriods([pdfPeriod], [draftImport])[0].source, 'manual');
  assert.deepEqual(getImportedFamilyPeriodIds([pdfPeriod], [draftImport]), []);
});

test('replacing a PDF removes only the imported copy when a manual duplicate exists', () => {
  const duplicateManual = { ...pdfPeriod, id: 'manual-duplicate' };

  assert.deepEqual(getImportedFamilyPeriodIds([pdfPeriod, duplicateManual], [validatedImport]), ['pdf-period']);
});
