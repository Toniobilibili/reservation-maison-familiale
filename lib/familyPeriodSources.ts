import type { FamilyPeriod, PlanningImport } from '@/lib/types';

type PeriodIdentity = Pick<FamilyPeriod, 'year' | 'family' | 'label' | 'start_date' | 'end_date'>;

export function getFamilyPeriodIdentity(period: PeriodIdentity) {
  return [
    period.year,
    period.family.trim().toUpperCase(),
    period.label.trim(),
    period.start_date,
    period.end_date,
  ].join('|');
}

export function classifyFamilyPeriods(periods: FamilyPeriod[], imports: PlanningImport[]) {
  const importedPeriodCounts = getImportedPeriodCounts(imports);

  return periods.map((period) => {
    const key = getFamilyPeriodIdentity(period);
    const matchesImport = (importedPeriodCounts.get(key) ?? 0) > 0;
    if (matchesImport) importedPeriodCounts.set(key, (importedPeriodCounts.get(key) ?? 1) - 1);
    return { ...period, source: matchesImport ? 'pdf' as const : 'manual' as const };
  });
}

export function getImportedFamilyPeriodIds(periods: FamilyPeriod[], imports: PlanningImport[]) {
  const importedPeriodCounts = getImportedPeriodCounts(imports);
  return periods.flatMap((period) => {
    const key = getFamilyPeriodIdentity(period);
    const matchesImport = (importedPeriodCounts.get(key) ?? 0) > 0;
    if (!matchesImport) return [];
    importedPeriodCounts.set(key, (importedPeriodCounts.get(key) ?? 1) - 1);
    return [period.id];
  });
}

function getImportedPeriodCounts(imports: PlanningImport[]) {
  const counts = new Map<string, number>();
  imports
    .filter((planningImport) => planningImport.status === 'validated')
    .flatMap((planningImport) => (planningImport.extracted_periods ?? []) as PeriodIdentity[])
    .map(getFamilyPeriodIdentity)
    .forEach((key) => counts.set(key, (counts.get(key) ?? 0) + 1));
  return counts;
}
