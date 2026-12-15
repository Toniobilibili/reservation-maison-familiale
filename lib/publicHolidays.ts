/**
 * Public holidays are national French dates. This is the single place to change
 * the country if the application later gains a configured calendar region.
 */
export const PUBLIC_HOLIDAY_COUNTRY = 'FR';

export type PublicHoliday = {
  date: string;
  name: string;
};

function dateKey(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function getEasterSunday(year: number) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31) - 1;
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month, day);
}

export function getFrenchPublicHolidays(year: number): PublicHoliday[] {
  const easterSunday = getEasterSunday(year);
  const holidays: PublicHoliday[] = [
    { date: `${year}-01-01`, name: "Jour de l'an" },
    { date: dateKey(addDays(easterSunday, 1)), name: 'Lundi de Pâques' },
    { date: `${year}-05-01`, name: 'Fête du Travail' },
    { date: `${year}-05-08`, name: 'Victoire 1945' },
    { date: dateKey(addDays(easterSunday, 39)), name: 'Ascension' },
    { date: dateKey(addDays(easterSunday, 50)), name: 'Lundi de Pentecôte' },
    { date: `${year}-07-14`, name: 'Fête nationale' },
    { date: `${year}-08-15`, name: 'Assomption' },
    { date: `${year}-11-01`, name: 'Toussaint' },
    { date: `${year}-11-11`, name: 'Armistice' },
    { date: `${year}-12-25`, name: 'Noël' },
  ];

  const holidaysByDate = new Map<string, PublicHoliday>();
  holidays.forEach((holiday) => {
    const sameDate = holidaysByDate.get(holiday.date);
    holidaysByDate.set(holiday.date, {
      date: holiday.date,
      name: sameDate ? `${sameDate.name} · ${holiday.name}` : holiday.name,
    });
  });

  return [...holidaysByDate.values()].sort((first, second) => first.date.localeCompare(second.date));
}

export function getFrenchPublicHolidaysForMonth(year: number, monthIndex: number): PublicHoliday[] {
  const month = String(monthIndex + 1).padStart(2, '0');
  const prefix = `${year}-${month}-`;
  return getFrenchPublicHolidays(year).filter((holiday) => holiday.date.startsWith(prefix));
}
