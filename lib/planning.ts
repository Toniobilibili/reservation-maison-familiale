import type { FamilyPeriod } from '@/lib/types';

export function getPlanningYears(startYear = new Date().getFullYear(), yearsAhead = 1) {
  return Array.from({ length: yearsAhead + 1 }, (_, index) => startYear + index);
}

export function getPeriodForDate(periods: FamilyPeriod[], dateKey: string) {
  return periods.find((period) => period.start_date <= dateKey && period.end_date >= dateKey);
}

export function isPeriodStart(period: FamilyPeriod | undefined, dateKey: string) {
  return Boolean(period && period.start_date === dateKey);
}

export function isPeriodEnd(period: FamilyPeriod | undefined, dateKey: string) {
  return Boolean(period && period.end_date === dateKey);
}

