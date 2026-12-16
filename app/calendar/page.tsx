'use client';

import { useEffect, useMemo, useState } from 'react';
import { AppShell } from '@/components/AppShell';
import { ProtectedPage } from '@/components/ProtectedPage';
import { useAuth } from '@/components/AuthContext';
import { supabase } from '@/lib/supabaseClient';
import type { Reservation } from '@/lib/types';
import { families, formatDate, getFamilyStyle, getFamilyVisualStyle } from '@/lib/families';
import { ReservationCard } from '@/components/ReservationCard';
import { getPeriodForDate, isPeriodEnd, isPeriodStart } from '@/lib/planning';
import { getFrenchPublicHolidaysForMonth, getFrenchPublicHolidays } from '@/lib/publicHolidays';
import { authenticatedFetch } from '@/lib/authenticatedFetch';
import type { FamilyPeriod } from '@/lib/types';

const weekdayNames = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];

function parseDateKey(dateKey: string) {
  const [year, month, day] = dateKey.split('-').map(Number);
  return new Date(year, month - 1, day);
}

function getDateKey(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getCalendarGrid(year: number, month: number) {
  const first = new Date(year, month, 1);
  const firstDay = first.getDay();
  const start = new Date(first);
  start.setDate(first.getDate() - ((firstDay + 6) % 7));

  const weeks: Date[][] = [];
  const current = new Date(start);

  for (let week = 0; week < 6; week += 1) {
    const days: Date[] = [];
    for (let day = 0; day < 7; day += 1) {
      days.push(new Date(current));
      current.setDate(current.getDate() + 1);
    }
    weeks.push(days);
  }

  return weeks;
}

function daysBetween(start: Date, end: Date) {
  return Math.round((end.getTime() - start.getTime()) / 86400000);
}

function getBarPosition(startDate: string, endDate: string, week: Date[]) {
  const weekStart = week[0];
  const weekEnd = week[6];
  const start = parseDateKey(startDate) < weekStart ? weekStart : parseDateKey(startDate);
  const end = parseDateKey(endDate) > weekEnd ? weekEnd : parseDateKey(endDate);
  const offset = daysBetween(weekStart, start);
  const span = daysBetween(start, end) + 1;

  return {
    left: `calc(${offset} * 14.2857% + 2px)`,
    width: `calc(${span} * 14.2857% - 4px)`,
  };
}

const zoneCVacations: Array<{ start: string; end?: string; label: string }> = [
  { start: '2025-10-18', end: '2025-11-03', label: 'Vacances de la Toussaint · Zone C' },
  { start: '2025-12-20', end: '2026-01-05', label: 'Vacances de Noël · Zone C' },
  { start: '2026-02-21', end: '2026-03-09', label: "Vacances d'hiver · Zone C" },
  { start: '2026-04-18', end: '2026-05-04', label: 'Vacances de printemps · Zone C' },
  { start: '2026-07-04', end: '2026-09-01', label: "Vacances d'été · Zone C" },
  { start: '2026-10-17', end: '2026-11-02', label: 'Vacances de la Toussaint · Zone C' },
  { start: '2026-12-19', end: '2027-01-04', label: 'Vacances de Noël · Zone C' },
  { start: '2027-02-06', end: '2027-02-22', label: "Vacances d'hiver · Zone C" },
  { start: '2027-04-03', end: '2027-04-19', label: 'Vacances de printemps · Zone C' },
  { start: '2027-07-03', end: '2027-09-01', label: "Vacances d'été · Zone C" },
  { start: '2027-10-23', end: '2027-11-08', label: 'Vacances de la Toussaint · Zone C' },
  { start: '2027-12-18', end: '2028-01-03', label: 'Vacances de Noël · Zone C' },
  { start: '2028-02-12', end: '2028-02-28', label: "Vacances d'hiver · Zone C" },
  { start: '2028-04-15', end: '2028-05-02', label: 'Vacances de printemps · Zone C' },
  { start: '2028-07-04', label: "Début des vacances d'été · Zone C" },
];

function schoolVacationsForYear(year: number) {
  const vacations: Record<string, string> = {};

  zoneCVacations.forEach(({ start, end, label }) => {
    const current = parseDateKey(start);
    const last = parseDateKey(end ?? start);

    while (current <= last) {
      if (current.getFullYear() === year) vacations[getDateKey(current)] = label;
      current.setDate(current.getDate() + 1);
    }
  });

  return vacations;
}

export default function CalendarPage() {
  const { user } = useAuth();
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingReservationId, setEditingReservationId] = useState<string | null>(null);
  const [editReservationForm, setEditReservationForm] = useState({ start_date: '', end_date: '', guests: 2, comment: '' });
  const [savingReservation, setSavingReservation] = useState(false);
  const [deletingReservationId, setDeletingReservationId] = useState<string | null>(null);
  const [reservationError, setReservationError] = useState<string | null>(null);
  const [reservationSuccess, setReservationSuccess] = useState<string | null>(null);
  const [reservationLoadError, setReservationLoadError] = useState<string | null>(null);
  const [monthIndex, setMonthIndex] = useState(new Date().getMonth());
  const [year, setYear] = useState(new Date().getFullYear());
  const [familyPeriods, setFamilyPeriods] = useState<FamilyPeriod[]>([]);
  const [familyPeriodsError, setFamilyPeriodsError] = useState<string | null>(null);

  useEffect(() => {
    async function loadReservations() {
      const { data, error } = await supabase
        .from('reservations')
        .select('id, start_date, end_date, status, guests, comment, user_id, created_at, updated_at, profiles(full_name, first_name, family)')
        .order('start_date', { ascending: true });

      if (data) {
        setReservations(
          data.map((item: any) => {
            const profile = Array.isArray(item.profiles) ? item.profiles[0] : item.profiles;

            return {
              ...item,
              user_full_name: profile?.full_name ?? 'Famille',
              user_first_name: profile?.first_name ?? undefined,
              user_family: profile?.family ?? undefined,
            };
          })
        );
      }
      if (error) {
        console.error(error.message);
        setReservationLoadError(error.message);
      } else {
        setReservationLoadError(null);
      }

      try {
        const response = await authenticatedFetch('/api/family-periods', {
          cache: 'no-store',
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error ?? 'Le planning enregistré n’a pas pu être chargé.');
        setFamilyPeriods((result.periods ?? []) as FamilyPeriod[]);
        setFamilyPeriodsError(null);
      } catch (error) {
        setFamilyPeriodsError(error instanceof Error ? error.message : 'Le planning enregistré n’a pas pu être chargé.');
      }
      setLoading(false);
    }
    loadReservations();
  }, []);

  const holidaysByDate = useMemo(
    () => new Map([year - 1, year, year + 1].flatMap((holidayYear) => getFrenchPublicHolidays(holidayYear).map((holiday) => [holiday.date, holiday] as const))),
    [year]
  );
  const schoolVacationsByDate = useMemo(
    () => new Map([year - 1, year, year + 1].flatMap((vacationYear) => Object.entries(schoolVacationsForYear(vacationYear)))),
    [year]
  );

  const reservedMap = useMemo(() => {
    const map: Record<string, Reservation[]> = {};

    reservations.forEach((reservation) => {
      if (reservation.status === 'rejected') {
        return;
      }

      const current = parseDateKey(reservation.start_date);
      const end = parseDateKey(reservation.end_date);

      while (current <= end) {
        const key = getDateKey(current);
        map[key] = map[key] || [];
        map[key].push(reservation);
        current.setDate(current.getDate() + 1);
      }
    });

    return map;
  }, [reservations]);

  const grid = useMemo(() => getCalendarGrid(year, monthIndex), [monthIndex, year]);
  function goPreviousMonth() {
    if (monthIndex === 0) {
      setMonthIndex(11);
      setYear((prev) => prev - 1);
    } else {
      setMonthIndex((prev) => prev - 1);
    }
  }

  function goNextMonth() {
    if (monthIndex === 11) {
      setMonthIndex(0);
      setYear((prev) => prev + 1);
    } else {
      setMonthIndex((prev) => prev + 1);
    }
  }

  const monthLabel = new Date(year, monthIndex, 1).toLocaleDateString('fr-FR', {
    month: 'long',
    year: 'numeric',
  });
  const monthStartKey = `${year}-${String(monthIndex + 1).padStart(2, '0')}-01`;
  const monthEndKey = getDateKey(new Date(year, monthIndex + 1, 0));
  const monthHolidays = getFrenchPublicHolidaysForMonth(year, monthIndex);
  const monthSchoolVacations = zoneCVacations
    .filter((vacation) => vacation.start <= monthEndKey && (vacation.end ?? vacation.start) >= monthStartKey)
    .sort((first, second) => first.start.localeCompare(second.start));
  const monthPdfPeriods = familyPeriods
    .filter((period) => period.source === 'pdf' && period.start_date <= monthEndKey && period.end_date >= monthStartKey)
    .sort((first, second) => first.start_date.localeCompare(second.start_date));
  const monthManualPeriods = familyPeriods
    .filter((period) => period.source !== 'pdf' && period.start_date <= monthEndKey && period.end_date >= monthStartKey)
    .sort((first, second) => first.start_date.localeCompare(second.start_date));
  const monthReservations = reservations
    .filter((reservation) => reservation.status !== 'rejected' && reservation.start_date <= monthEndKey && reservation.end_date >= monthStartKey)
    .sort((first, second) => first.start_date.localeCompare(second.start_date));

  function startEditingReservation(reservation: Reservation) {
    setEditingReservationId(reservation.id);
    setEditReservationForm({
      start_date: reservation.start_date,
      end_date: reservation.end_date,
      guests: reservation.guests,
      comment: reservation.comment ?? '',
    });
    setReservationError(null);
    setReservationSuccess(null);
  }

  async function saveReservation(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingReservationId || !user) return;

    setReservationError(null);
    setReservationSuccess(null);
    if (editReservationForm.end_date <= editReservationForm.start_date) {
      setReservationError("La date de départ doit être après la date d'arrivée.");
      return;
    }

    setSavingReservation(true);
    const { data: conflicts, error: conflictError } = await supabase
      .from('reservations')
      .select('id')
      .neq('id', editingReservationId)
      .neq('status', 'rejected')
      .lte('start_date', editReservationForm.end_date)
      .gte('end_date', editReservationForm.start_date);

    if (conflictError) {
      setReservationError(conflictError.message);
    } else if (conflicts?.length) {
      setReservationError('Cette période chevauche une réservation existante. Choisissez d’autres dates.');
    } else {
      const { data, error } = await supabase
        .from('reservations')
        .update({
          start_date: editReservationForm.start_date,
          end_date: editReservationForm.end_date,
          guests: editReservationForm.guests,
          comment: editReservationForm.comment,
        })
        .eq('id', editingReservationId)
        .eq('user_id', user.id)
        .select('id, start_date, end_date, status, guests, comment, user_id, created_at, updated_at')
        .single();

      if (error) {
        setReservationError(error.message);
      } else if (data) {
        setReservations((current) => current.map((reservation) => reservation.id === editingReservationId ? { ...reservation, ...data } : reservation));
        setEditingReservationId(null);
        setReservationSuccess('Réservation modifiée.');
      }
    }
    setSavingReservation(false);
  }

  async function deleteReservation(reservation: Reservation) {
    if (!user || reservation.user_id !== user.id || !window.confirm('Supprimer cette réservation ?')) return;

    setDeletingReservationId(reservation.id);
    setReservationError(null);
    setReservationSuccess(null);
    const { data, error } = await supabase
      .from('reservations')
      .delete()
      .eq('id', reservation.id)
      .eq('user_id', user.id)
      .select('id');

    if (error) {
      setReservationError(error.code === '42501' ? 'La base de données bloque la suppression de cette réservation.' : error.message);
    } else if (!data?.length) {
      setReservationError('Vous ne pouvez supprimer que vos propres réservations.');
    } else {
      setReservations((current) => current.filter((item) => item.id !== reservation.id));
      if (editingReservationId === reservation.id) setEditingReservationId(null);
      setReservationSuccess('Réservation supprimée.');
    }
    setDeletingReservationId(null);
  }

  return (
    <ProtectedPage>
      <AppShell title="Calendrier">
        <div className="space-y-5 sm:space-y-6">
          <div className="rounded-3xl border border-brand-100 bg-gradient-to-br from-white via-brand-50/70 to-emerald-50/70 px-4 py-3 shadow-sm">
            <h2 className="text-center text-lg font-semibold capitalize text-slate-900 sm:text-xl">{monthLabel}</h2>
            <div className="mt-3 flex justify-center">
              <div className="inline-flex items-center gap-1 rounded-full border border-brand-200 bg-white p-1.5 shadow-sm">
                <button type="button" onClick={goPreviousMonth} aria-label="Afficher le mois précédent" title="Mois précédent" className="grid h-11 w-11 place-items-center rounded-full bg-brand-600 text-white shadow-sm transition hover:bg-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2">
                  <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true"><path d="m15 18-6-6 6-6" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" /></svg>
                </button>
                <span aria-hidden="true" className="px-2 text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500">Mois</span>
                <button type="button" onClick={goNextMonth} aria-label="Afficher le mois suivant" title="Mois suivant" className="grid h-11 w-11 place-items-center rounded-full bg-brand-600 text-white shadow-sm transition hover:bg-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2">
                  <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true"><path d="m9 18 6-6-6-6" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" /></svg>
                </button>
              </div>
            </div>
            <p className="mt-2 text-center text-xs font-medium text-slate-600">Parcourir les mois du calendrier</p>
          </div>
          <div className="flex justify-center">
            <span aria-label={`Année affichée : ${year}`} className="rounded-xl border border-slate-200 bg-white px-5 py-2 text-sm font-semibold text-slate-700 shadow-sm">
              {year}
            </span>
          </div>
          <section className="-mx-1 rounded-3xl border border-slate-200 bg-white p-1 shadow-soft sm:mx-0 sm:p-3">
            <div className="mb-4 flex flex-col gap-3">
              {familyPeriodsError ? <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{familyPeriodsError}</p> : null}
              {reservationLoadError ? <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">Impossible de charger les réservations : {reservationLoadError}</p> : null}
              <h3 className="text-lg font-semibold capitalize text-slate-900 sm:text-xl">{monthLabel}</h3>
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 sm:p-4">
                <h4 className="text-sm font-semibold text-slate-900">Légende du calendrier</h4>
                <p className="mt-1 text-xs leading-5 text-slate-600 sm:text-sm">
                  Les couleurs indiquent la famille concernée.
                </p>
                <p className="text-xs leading-5 text-slate-600 sm:text-sm">
                  Les encadrés indiquent les périodes du planning familial.
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2 text-xs font-semibold text-emerald-700">
                  <span className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-slate-700">
                    <span aria-hidden="true" className="h-1 w-2 rounded-full bg-emerald-600" />
                    Vacances scolaires - zone C
                  </span>
                  <span className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-slate-700">
                    <span aria-hidden="true" className="h-2 w-2 rounded-full bg-emerald-600" />
                    Jours fériés
                  </span>
                  <span className="text-slate-500">Le trait vert indique les vacances scolaires ; le point vert indique un jour férié.</span>
                </div>
                <div className="mt-3 flex flex-wrap gap-2 text-sm text-slate-600">
                  {families.map((family) => {
                    const familyStyle = getFamilyStyle(family);
                    const visualStyle = { backgroundColor: familyStyle.background, borderColor: familyStyle.border, color: familyStyle.text };
                    return (
                      <span key={family} className="rounded-xl border-2 px-3 py-1.5 text-xs font-semibold" style={visualStyle}>
                        {familyStyle.label}
                      </span>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-7 gap-px text-center text-[10px] font-semibold uppercase text-slate-500 sm:gap-1 sm:text-xs">
              {weekdayNames.map((name) => (
                <div key={name} className="py-1 sm:py-2">
                  {name}
                </div>
              ))}
            </div>

            <div className="space-y-px sm:space-y-1">
              {grid.map((week, weekIndex) => {
                const weekStart = week[0];
                const weekEnd = week[6];
                const weekPeriods = familyPeriods.filter((period) => parseDateKey(period.start_date) <= weekEnd && parseDateKey(period.end_date) >= weekStart);
                const weekReservations = reservations.filter((reservation) => reservation.status !== 'rejected' && parseDateKey(reservation.start_date) <= weekEnd && parseDateKey(reservation.end_date) >= weekStart);

                return <div key={`week-${weekIndex}`} className="relative grid grid-cols-7 gap-px sm:gap-1">
                {week.map((day) => {
                  const key = getDateKey(day);
                  const isCurrentMonth = day.getMonth() === monthIndex;
                  const holiday = holidaysByDate.get(key);
                  const schoolVacationLabel = schoolVacationsByDate.get(key);
                  const dayReservations = reservedMap[key];
                  const isReserved = Boolean(dayReservations?.length);
                  const familyPeriod = getPeriodForDate(familyPeriods, key);
                  const periodStyle = getFamilyStyle(familyPeriod?.family);
                  const periodStart = isPeriodStart(familyPeriod, key);
                  const periodEnd = isPeriodEnd(familyPeriod, key);

                  return (
                    <div
                      key={`${weekIndex}-${key}`}
                      className={`min-h-[81px] border p-1 text-left transition sm:min-h-[102px] sm:p-1.5 ${
                        familyPeriod
                          ? `${periodStyle.cell} ${periodStart ? 'rounded-l-2xl border-l-4' : 'border-l-0'} ${periodEnd ? 'rounded-r-2xl border-r-4' : 'border-r-0'}`
                          : 'rounded-xl border border-slate-200 bg-white text-slate-700'
                      } ${isCurrentMonth ? '' : 'opacity-40'}`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-semibold sm:text-sm">{day.getDate()}</span>
                        <div className="flex shrink-0 items-center gap-1">
                          {schoolVacationLabel ? <span role="img" aria-label={schoolVacationLabel} title={schoolVacationLabel} className="h-1 w-2 rounded-full bg-emerald-600" /> : null}
                          {holiday ? <span role="img" aria-label={`${holiday.name}, ${formatDate(key)}`} title={holiday.name} className="h-2 w-2 rounded-full bg-emerald-600" /> : null}
                        </div>
                      </div>
                      <div className="mt-0.5 min-w-0 space-y-0.5 text-[10px] leading-3 sm:mt-1 sm:text-xs sm:leading-4">
                        {!familyPeriod && !holiday && !schoolVacationLabel ? <p className="text-slate-500">Libre</p> : null}
                      </div>
                    </div>
                  );
                })}
                {weekPeriods.map((period, periodIndex) => {
                  const style = getFamilyStyle(period.family);
                  const position = getBarPosition(period.start_date, period.end_date, week);
                  return <div key={`period-bar-${weekIndex}-${period.id}`} className="pointer-events-none absolute z-10 overflow-hidden rounded-lg px-1 py-0.5 text-[9px] font-semibold leading-3 shadow-sm sm:text-[10px]" style={{ ...position, top: `calc(1.6rem + ${periodIndex} * 1.25rem)`, backgroundColor: style.background, color: style.text }} title={`${period.family} · ${period.label}`} aria-label={`${period.family} · ${period.label}`}><span className="block truncate">{period.family} · {period.label}</span></div>;
                })}
                {weekReservations.map((reservation, reservationIndex) => {
                  const style = getFamilyStyle(reservation.user_family);
                  const position = getBarPosition(reservation.start_date, reservation.end_date, week);
                  const person = reservation.user_first_name ?? reservation.user_full_name ?? 'Famille';
                  return <div key={`reservation-bar-${weekIndex}-${reservation.id}`} className="pointer-events-none absolute z-10 overflow-hidden rounded-lg border-2 px-1 py-0.5 text-[9px] font-bold leading-3 shadow-sm sm:px-1.5 sm:text-[11px] sm:leading-4" style={{ ...position, top: `calc(3.75rem + ${reservationIndex} * 1.25rem)`, backgroundColor: style.background, borderColor: style.border, color: style.text }} title={`Réservation personnelle sur le site · ${person} · ${formatDate(reservation.start_date)} → ${formatDate(reservation.end_date)}`} aria-label={`Réservation personnelle sur le site par ${person}, du ${formatDate(reservation.start_date)} au ${formatDate(reservation.end_date)}`}><span className="block truncate">Réservation · {person}</span></div>;
                })}
                </div>;
              })}
            </div>
          </section>

          {(monthPdfPeriods.length > 0 || monthManualPeriods.length > 0 || monthReservations.length > 0 || monthHolidays.length > 0 || monthSchoolVacations.length > 0) ? (
          <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-soft sm:p-5">
            <h3 className="text-base font-semibold text-slate-900">Périodes du planning · {monthLabel}</h3>
            {monthPdfPeriods.length > 0 ? <>
              <h4 className="mt-4 text-sm font-semibold text-slate-900">Intégrations PDF de Laurent</h4>
              <ul className="mt-3 space-y-2">
                {monthPdfPeriods.map((period) => {
                  const style = getFamilyStyle(period.family);
                  return (
                    <li key={`month-period-${period.id}`} className="flex flex-col gap-1 rounded-2xl border px-3 py-2 sm:flex-row sm:items-center sm:justify-between" style={{ backgroundColor: style.background, borderColor: style.border, color: style.text }}>
                      <span className="text-sm font-semibold">{period.family} · {period.label}</span>
                      <span className="text-sm">{formatDate(period.start_date)} → {formatDate(period.end_date)}</span>
                    </li>
                  );
                })}
              </ul>
            </> : null}
            {monthManualPeriods.length > 0 ? <div className="mt-4 border-t border-slate-200 pt-4">
              <h4 className="text-sm font-semibold text-slate-900">Périodes saisies manuellement · {monthLabel}</h4>
                <ul className="mt-3 space-y-2">
                  {monthManualPeriods.map((period) => {
                    const style = getFamilyStyle(period.family);
                    return (
                      <li key={`manual-month-period-${period.id}`} className="flex flex-col gap-1 rounded-2xl border px-3 py-2 sm:flex-row sm:items-center sm:justify-between" style={{ backgroundColor: style.background, borderColor: style.border, color: style.text }}>
                        <span className="text-sm font-semibold">{period.family} · {period.label}</span>
                        <span className="text-sm">{formatDate(period.start_date)} → {formatDate(period.end_date)}</span>
                      </li>
                    );
                  })}
                </ul>
            </div> : null}
            {monthHolidays.length > 0 ? <div className="mt-4 border-t border-slate-200 pt-4">
              <h4 className="inline-flex items-center gap-2 text-sm font-semibold text-slate-900">
                <span aria-hidden="true" className="h-2 w-2 rounded-full bg-emerald-600" />
                Jours fériés
              </h4>
              <ul className="mt-2 space-y-1">
                {monthHolidays.map(({ date, name }) => (
                  <li key={`month-holiday-${date}`} className="flex flex-col justify-between gap-1 py-1 text-sm text-slate-700 sm:flex-row sm:items-center">
                    <span>{name}</span>
                    <span className="text-slate-500">{formatDate(date)}</span>
                  </li>
                ))}
              </ul>
            </div> : null}
            {monthSchoolVacations.length > 0 ? <div className="mt-4 border-t border-slate-200 pt-4">
              <h4 className="inline-flex items-center gap-2 text-sm font-semibold text-slate-900">
                <span aria-hidden="true" className="h-1 w-2 rounded-full bg-emerald-600" />
                Vacances scolaires · Zone C
              </h4>
              <ul className="mt-2 space-y-1">
                {monthSchoolVacations.map(({ start, end, label }) => (
                  <li key={`month-school-vacation-${start}-${end ?? 'ongoing'}`} className="flex flex-col justify-between gap-1 py-1 text-sm text-slate-700 sm:flex-row sm:items-center">
                    <span>{label}</span>
                    <span className="text-slate-500">{end ? `${formatDate(start)} → ${formatDate(end)}` : `À partir du ${formatDate(start)}`}</span>
                  </li>
                ))}
              </ul>
            </div> : null}
            {monthReservations.length > 0 ? <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-3 sm:p-4">
              <h4 className="text-sm font-semibold text-slate-900">Réservations saisies personnellement · {monthLabel}</h4>
              <p className="mt-1 text-xs leading-5 text-slate-600">Vous pouvez modifier ou supprimer vos réservations.</p>
              {reservationError ? <p role="alert" className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{reservationError}</p> : null}
              {reservationSuccess ? <p role="status" className="mt-3 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{reservationSuccess}</p> : null}
              {monthReservations.length > 0 ? (
                <ul aria-label={`Réservations du site en ${monthLabel}`} className="mt-3 space-y-3">
                  {monthReservations.map((reservation) => {
                    const canManage = reservation.user_id === user?.id;
                    const actions = canManage
                      ? editingReservationId === reservation.id
                        ? (
                          <form onSubmit={saveReservation} className="grid w-full gap-3 sm:grid-cols-2">
                            <label className="text-xs font-semibold text-slate-600">
                              Arrivée
                              <input type="date" value={editReservationForm.start_date} onChange={(event) => setEditReservationForm({ ...editReservationForm, start_date: event.target.value })} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900" required />
                            </label>
                            <label className="text-xs font-semibold text-slate-600">
                              Départ
                              <input type="date" value={editReservationForm.end_date} onChange={(event) => setEditReservationForm({ ...editReservationForm, end_date: event.target.value })} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900" required />
                            </label>
                            <label className="text-xs font-semibold text-slate-600">
                              Nombre de personnes
                              <input type="number" min={1} max={99} value={editReservationForm.guests} onChange={(event) => setEditReservationForm({ ...editReservationForm, guests: Number(event.target.value) })} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900" required />
                            </label>
                            <label className="text-xs font-semibold text-slate-600">
                              Commentaire
                              <input value={editReservationForm.comment} onChange={(event) => setEditReservationForm({ ...editReservationForm, comment: event.target.value })} placeholder="Commentaire (facultatif)" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900" />
                            </label>
                            <div className="flex flex-wrap gap-2 sm:col-span-2">
                              <button type="submit" disabled={savingReservation} className="rounded-xl bg-brand-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60">{savingReservation ? 'Enregistrement…' : 'Enregistrer'}</button>
                              <button type="button" onClick={() => setEditingReservationId(null)} className="rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700">Annuler</button>
                            </div>
                          </form>
                        ) : (
                          <>
                            <button type="button" onClick={() => startEditingReservation(reservation)} className="rounded-xl border border-brand-200 px-3 py-2 text-sm font-semibold text-brand-700">Modifier</button>
                            <button type="button" onClick={() => deleteReservation(reservation)} disabled={deletingReservationId === reservation.id} className="rounded-xl border border-rose-200 px-3 py-2 text-sm font-semibold text-rose-700 disabled:opacity-60">{deletingReservationId === reservation.id ? 'Suppression…' : 'Supprimer'}</button>
                          </>
                        )
                      : <p className="text-xs text-slate-500">Réservation d’un autre membre</p>;

                    return (
                      <li key={`site-reservation-${reservation.id}`}>
                        <ReservationCard reservation={reservation} actions={actions} />
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div> : null}
          </section>
          ) : null}

        </div>
      </AppShell>
    </ProtectedPage>
  );
}
