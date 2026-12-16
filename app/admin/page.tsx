'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import { createWorker } from 'tesseract.js';
import { AppShell } from '@/components/AppShell';
import { ProtectedPage } from '@/components/ProtectedPage';
import { useAuth } from '@/components/AuthContext';
import { supabase } from '@/lib/supabaseClient';
import type { Reservation } from '@/lib/types';
import type { FamilyPeriod, PlanningImport } from '@/lib/types';
import { ReservationCard } from '@/components/ReservationCard';
import { getPlanningYears } from '@/lib/planning';
import { formatDate, planningNameFamilies } from '@/lib/families';
import { authenticatedFetch } from '@/lib/authenticatedFetch';
import { normalizeReservationDates } from '@/lib/reservationDates';

type OcrPeriod = Omit<FamilyPeriod, 'id' | 'created_at' | 'updated_at'> & { id: string };

function getReservationPersonLabel(reservation: Reservation) {
  return [reservation.user_first_name ?? reservation.user_full_name ?? 'Famille', reservation.user_family]
    .filter(Boolean)
    .join(' · ');
}

function getWeekStartKey(dateKey: string) {
  const date = new Date(`${dateKey}T00:00:00`);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function getWeekLabel(weekStartKey: string) {
  const start = new Date(`${weekStartKey}T00:00:00`);
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  const dateOptions: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };
  return `Du ${start.toLocaleDateString('fr-FR', dateOptions)} au ${end.toLocaleDateString('fr-FR', dateOptions)}`;
}

function parseScheduleOcrPeriods(text: string, year: number, families: string[]): OcrPeriod[] {
  const months: Record<string, number> = { janvier: 1, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, aout: 8, septembre: 9, octobre: 10, novembre: 11, decembre: 12 };
  const monthPattern = Object.keys(months).join('|');
  const datePattern = new RegExp(`(\\d{1,2})\\s*(?:[./-]\\s*(\\d{1,2})(?:[./-]\\s*(\\d{2,4}))?|\\s*(${monthPattern})\\s*(\\d{2,4})?)`, 'gi');
  const officialSchoolHolidayDates: Record<number, Record<string, { start: string; end: string }>> = {
    // Dates officielles 2026-2027 pour la zone C du planning familial.
    2027: {
      noel: { start: '2026-12-19', end: '2027-01-04' },
      hiver: { start: '2027-02-06', end: '2027-02-22' },
      printemps: { start: '2027-04-03', end: '2027-04-19' },
    },
  };
  const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const rosterPeople = Object.entries(planningNameFamilies).map(([key, person]) => ({ key, ...person }));
  const normalizedFamilies = families.map((family) => ({ original: family, normalized: normalize(family).toUpperCase() }));
  const periods: OcrPeriod[] = [];
  let currentSection = 'Période importée';
  const normalizedDocument = normalize(text);
  const makeDate = (dayText: string, month: number, yearText?: string) => {
    const printedYear = yearText ? Number(yearText.length === 2 ? `20${yearText}` : yearText) : year;
    const dateYear = year;
    const date = new Date(Date.UTC(dateYear, month - 1, Number(dayText)));
    if (date.getUTCFullYear() !== dateYear || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== Number(dayText)) return null;
    return { value: `${dateYear}-${String(month).padStart(2, '0')}-${String(Number(dayText)).padStart(2, '0')}`, printedYear };
  };

  // Les week-ends d'automne sont souvent reconnus comme une phrase continue avec plusieurs dates et prénoms.
  const personAlternation = rosterPeople.map(({ key }) => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const autumnAssignments = new RegExp(`\\b(\\d{1,2})\\/(\\d{1,2})\\/(\\d{4})\\s*:\\s*(${personAlternation})\\b`, 'gi');
  for (const match of normalizedDocument.matchAll(autumnAssignments)) {
    const [, day, monthText, printedYearText, personName] = match;
    const person = rosterPeople.find(({ key }) => key === personName.toLowerCase());
    if (!person) continue;
    const start = makeDate(day, Number(monthText), printedYearText);
    if (!start) continue;
    const checkout = new Date(`${start.value}T00:00:00Z`);
    checkout.setUTCDate(checkout.getUTCDate() + 7);
    const yearNote = start.printedYear !== year ? ` — année lue ${start.printedYear}, corrigée à ${year}, à vérifier` : '';
    periods.push({
      id: `ocr-autumn-${periods.length}`,
      year,
      family: person.family,
      label: `Week-end d'automne — ${person.display}${yearNote}`,
      start_date: start.value,
      end_date: checkout.toISOString().slice(0, 10),
    });
  }

  text.split(/\r?\n/).forEach((line, index) => {
    const normalized = normalize(line);
    if (normalized.includes('week-end') && normalized.includes('automne')) currentSection = "Week-end d'automne";
    else if (normalized.includes('vacances') && normalized.includes('ete')) currentSection = "Vacances d'été";
    else if (normalized.includes('paques')) currentSection = 'Week-end de Pâques';
    else if (normalized.includes('ascension')) currentSection = 'Ascension';
    else if (normalized.includes('pentecote')) currentSection = 'Pentecôte';
    else if (normalized.includes('vacances') && normalized.includes('noel')) currentSection = 'Vacances de Noël';
    else if (normalized.includes('vacances') && normalized.includes('hiver')) currentSection = "Vacances d'hiver";
    else if (normalized.includes('vacances') && normalized.includes('printemps')) currentSection = 'Vacances de printemps';

    if (currentSection === "Week-end d'automne") return;

    const person = rosterPeople.find(({ key }) => new RegExp(`\\b${key}\\b`, 'i').test(normalized));
    const knownFamily = normalizedFamilies.find(({ normalized: family }) => normalized.toUpperCase().includes(family));
    if (!person && !knownFamily) return;

    const groupedDays = normalized.match(new RegExp(`((?:\\d{1,2}\\s*\\/\\s*)+\\d{1,2})\\s*(${monthPattern})\\s*(\\d{4})?`, 'i'));
    let start: ReturnType<typeof makeDate> = null;
    let end: ReturnType<typeof makeDate> = null;
    if (groupedDays) {
      const days = groupedDays[1].split('/').map((day) => day.trim());
      const month = months[groupedDays[2]];
      start = makeDate(days[0], month, groupedDays[3]);
      end = makeDate(days[days.length - 1], month, groupedDays[3]);
    } else {
      const matches = [...line.matchAll(datePattern)];
      if (matches.length >= 2) {
        const toDate = (match: RegExpMatchArray, inheritedMonth?: number) => {
          const month = match[2] ? Number(match[2]) : match[4] ? months[normalize(match[4])] : inheritedMonth;
          return month ? makeDate(match[1], month, match[3] ?? match[5]) : null;
        };
        start = toDate(matches[0]);
        end = toDate(matches[1], start ? Number(start.value.slice(5, 7)) : undefined);
      } else if (matches.length === 1 && (/week[- ]?end/.test(normalized) || currentSection === "Week-end d'automne")) {
        const match = matches[0];
        const month = match[2] ? Number(match[2]) : match[4] ? months[normalize(match[4])] : undefined;
        start = month ? makeDate(match[1], month, match[3] ?? match[5]) : null;
        if (start) {
          const checkout = new Date(`${start.value}T00:00:00Z`);
          checkout.setUTCDate(checkout.getUTCDate() + 7);
          end = { value: checkout.toISOString().slice(0, 10), printedYear: year };
        }
      }
    }
    if (!start || !end) {
      const section = normalize(currentSection);
      const holidayKey = section.includes('noel') ? 'noel'
        : section.includes('hiver') ? 'hiver'
          : section.includes('printemps') ? 'printemps'
            : null;
      const dates = holidayKey ? officialSchoolHolidayDates[year]?.[holidayKey] : undefined;
      if (dates) {
        start = { value: dates.start, printedYear: year };
        end = { value: dates.end, printedYear: year };
      }
    }
    if (!start || !end || start.value > end.value) return;

    const family = person?.family ?? knownFamily?.original ?? person?.display ?? '';
    const personLabel = person?.display ?? family;
    const yearNote = start.printedYear !== year ? ` — année lue ${start.printedYear}, corrigée à ${year}, à vérifier` : '';
    periods.push({
      id: `ocr-${index}-${periods.length}`,
      year,
      family,
      label: `${currentSection} — ${personLabel}${yearNote}`,
      start_date: start.value,
      end_date: end.value,
    });
  });
  return periods.sort((first, second) => first.start_date.localeCompare(second.start_date));
}

export default function AdminPage() {
  const { user } = useAuth();
  const [activeAdminTab, setActiveAdminTab] = useState<'import' | 'periods' | 'reservations'>('import');
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [editingReservationId, setEditingReservationId] = useState<string | null>(null);
  const [reservationDraft, setReservationDraft] = useState({ start_date: '', end_date: '', guests: 1, comment: '', status: 'pending' as Reservation['status'] });
  const [reservationError, setReservationError] = useState<string | null>(null);
  const [reservationMessage, setReservationMessage] = useState<string | null>(null);
  const [periods, setPeriods] = useState<FamilyPeriod[]>([]);
  const [periodForm, setPeriodForm] = useState({ id: '', year: String(new Date().getFullYear()), family: 'PUGNET', label: '', start_date: '', end_date: '' });
  const [periodFormOpen, setPeriodFormOpen] = useState(false);
  const [periodMessage, setPeriodMessage] = useState<string | null>(null);
  const [editingPeriodId, setEditingPeriodId] = useState<string | null>(null);
  const [editingPeriodDraft, setEditingPeriodDraft] = useState<Omit<FamilyPeriod, 'id' | 'created_at' | 'updated_at'> | null>(null);
  const [periodEditError, setPeriodEditError] = useState<string | null>(null);
  const [planningImage, setPlanningImage] = useState<string | null>(null);
  const [planningFileName, setPlanningFileName] = useState('');
  const [planningYear, setPlanningYear] = useState(() => String(new Date().getFullYear() + 1));
  const [planningImports, setPlanningImports] = useState<PlanningImport[]>([]);
  const [ocrPeriods, setOcrPeriods] = useState<OcrPeriod[]>([]);
  const [ocrText, setOcrText] = useState('');
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrProgress, setOcrProgress] = useState(0);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [planningSaveLoading, setPlanningSaveLoading] = useState(false);
  const [planningSaveMessage, setPlanningSaveMessage] = useState<string | null>(null);
  const [planningSaveError, setPlanningSaveError] = useState<string | null>(null);

  useEffect(() => {
    async function loadAll() {
      const { data, error } = await supabase
        .from('reservations')
        .select('id, start_date, end_date, status, guests, comment, user_id, created_at, updated_at, profiles(full_name, first_name, family)')
        .order('created_at', { ascending: false });
      if (data) {
        setReservations(
          data.map((item: any) => normalizeReservationDates({
            ...item,
            user_full_name: item.profiles?.full_name ?? 'Famille',
            user_first_name: item.profiles?.first_name ?? undefined,
            user_family: item.profiles?.family ?? undefined,
          }))
        );
      }
      if (error) {
        console.error(error.message);
      }
      try {
        const response = await authenticatedFetch('/api/family-periods');
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error ?? 'Le planning enregistré n’a pas pu être chargé.');
        setPeriods((result.periods ?? []) as FamilyPeriod[]);
      } catch (error) {
        setPeriodMessage(error instanceof Error ? error.message : 'Le planning enregistré n’a pas pu être chargé.');
      }
      const { data: importData } = await supabase.from('planning_imports').select('id, year, file_name, image_url, status, extracted_periods, created_by, created_at').order('created_at', { ascending: false });
      if (importData) setPlanningImports(importData as PlanningImport[]);
      setLoading(false);
    }
    loadAll();
  }, []);

  async function savePeriod(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPeriodMessage(null);
    const payload = { year: Number(periodForm.year), family: periodForm.family, label: periodForm.label, start_date: periodForm.start_date, end_date: periodForm.end_date };
    try {
      const response = await authenticatedFetch('/api/admin/family-periods', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save', ...(periodForm.id ? { id: periodForm.id } : {}), ...payload }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error ?? 'Impossible d’enregistrer la période.');
      const saved = result.period as FamilyPeriod;
      setPeriods((current) => [
        ...current.filter((period) => period.id !== periodForm.id),
        { ...saved, source: saved.source ?? periods.find((period) => period.id === periodForm.id)?.source ?? 'manual' },
      ]);
      setPeriodForm({ id: '', year: periodForm.year, family: periodForm.family, label: '', start_date: '', end_date: '' });
      setPeriodFormOpen(false);
      setPeriodMessage('Période enregistrée.');
    } catch (error) {
      setPeriodMessage(error instanceof Error ? error.message : 'Impossible d’enregistrer la période.');
    }
  }

  function applyPeriodDateShortcut(kind: 'week' | 'month') {
    const now = new Date();
    const start = kind === 'week' ? new Date(now) : new Date(now.getFullYear(), now.getMonth(), 1);
    if (kind === 'week') start.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    const end = kind === 'week' ? new Date(start) : new Date(now.getFullYear(), now.getMonth() + 1, 0);
    if (kind === 'week') end.setDate(start.getDate() + 6);
    const toDateKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    setPeriodForm({ ...periodForm, year: String(start.getFullYear()), start_date: toDateKey(start), end_date: toDateKey(end) });
  }

  async function deletePeriod(id: string) {
    if (!window.confirm('Supprimer cette période ?')) return;
    try {
      const response = await authenticatedFetch('/api/admin/family-periods', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', id }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error ?? 'Impossible de supprimer la période.');
      setPeriods((current) => current.filter((period) => period.id !== id));
    } catch (error) {
      setPeriodMessage(error instanceof Error ? error.message : 'Impossible de supprimer la période.');
    }
  }

  function startEditingPeriod(period: FamilyPeriod) {
    setEditingPeriodId(period.id);
    setEditingPeriodDraft({ year: period.year, family: period.family, label: period.label, start_date: period.start_date, end_date: period.end_date });
    setPeriodEditError(null);
  }

  async function saveEditedPeriod() {
    if (!editingPeriodId || !editingPeriodDraft) return;
    setPeriodEditError(null);
    try {
      const response = await authenticatedFetch('/api/admin/family-periods', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save', id: editingPeriodId, ...editingPeriodDraft }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error ?? 'Impossible d’enregistrer les modifications.');
      const saved = result.period as FamilyPeriod;
      setPeriods((current) => {
        const existing = current.find((period) => period.id === editingPeriodId);
        return [
          ...current.filter((period) => period.id !== editingPeriodId),
          { ...saved, source: saved.source ?? existing?.source ?? 'manual' },
        ];
      });
      setEditingPeriodId(null);
      setEditingPeriodDraft(null);
      setPeriodMessage('Modifications enregistrées.');
    } catch (error) {
      setPeriodEditError(error instanceof Error ? error.message : 'Impossible d’enregistrer les modifications.');
    }
  }

  async function handlePlanningImage(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setPlanningFileName(file.name);
    setOcrPeriods([]);
    setOcrText('');
    setOcrError(null);
    setPlanningSaveMessage(null);
    setPlanningSaveError(null);
    setOcrLoading(true);
    setOcrProgress(0);
    try {
      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
      if (isPdf) {
        const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
        const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
        const pageCanvases: HTMLCanvasElement[] = [];
        const pageTexts: string[] = [];
        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
          const page = await pdf.getPage(pageNumber);
          const viewport = page.getViewport({ scale: 2 });
          const canvas = document.createElement('canvas');
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          const context = canvas.getContext('2d');
          if (!context) throw new Error('Impossible de préparer une page du PDF.');
          await page.render({ canvasContext: context, viewport }).promise;
          pageCanvases.push(canvas);
          const content = await page.getTextContent();
          const lines = new Map<number, string[]>();
          content.items.forEach((item) => {
            if (!('str' in item) || !('transform' in item) || !item.str.trim()) return;
            const y = Math.round(item.transform[5]);
            lines.set(y, [...(lines.get(y) ?? []), item.str.trim()]);
          });
          pageTexts.push([...lines.entries()].sort(([a], [b]) => b - a).map(([, words]) => words.join(' ')).join('\n'));
          setOcrProgress(Math.round((pageNumber / pdf.numPages) * 30));
        }
        setPlanningImage(pageCanvases[0]?.toDataURL('image/jpeg', 0.85) ?? null);
        let activePageIndex = 0;
        const worker = await createWorker('fra', 1, {
          logger: (message) => {
            const pageProgress = message.progress ?? 0;
            setOcrProgress(30 + Math.round(((activePageIndex + pageProgress) / pageCanvases.length) * 70));
          },
        });
        const results: string[] = [];
        for (let index = 0; index < pageCanvases.length; index += 1) {
          activePageIndex = index;
          const embeddedText = pageTexts[index].trim();
          const result = embeddedText.length > 30
            ? embeddedText
            : (await worker.recognize(pageCanvases[index])).data.text;
          results.push(`Page ${index + 1}\n${result}`);
          setOcrProgress(30 + Math.round(((index + 1) / pageCanvases.length) * 70));
        }
        await worker.terminate();
        const text = results.join('\n\n');
        setOcrText(text);
        const families = [...new Set(periods.map((item) => item.family).filter(Boolean))];
        setOcrPeriods(parseScheduleOcrPeriods(text, Number(planningYear), families));
      } else {
        setPlanningImage(await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error('Impossible de lire le fichier image.'));
          reader.readAsDataURL(file);
        }));
        const worker = await createWorker('fra', 1, { logger: (message) => setOcrProgress(Math.round((message.progress ?? 0) * 100)) });
        const result = await worker.recognize(file);
        await worker.terminate();
        setOcrText(result.data.text);
        const families = [...new Set(periods.map((item) => item.family).filter(Boolean))];
        setOcrPeriods(parseScheduleOcrPeriods(result.data.text, Number(planningYear), families));
      }
    } catch (error) {
      setOcrError(error instanceof Error ? error.message : 'La lecture OCR a échoué.');
    } finally {
      setOcrLoading(false);
    }
  }

  async function savePlanningImport() {
    setPlanningSaveMessage(null);
    setPlanningSaveError(null);
    if (!planningImage || !planningFileName) {
      setPlanningSaveError('Choisissez un document et attendez la fin de sa lecture.');
      return;
    }
    if (!user) {
      setPlanningSaveError('La session administrateur est introuvable. Reconnectez-vous puis réessayez.');
      return;
    }

    setPlanningSaveLoading(true);
    try {
      const extractedPeriods = ocrPeriods.map(({ id, ...period }) => period);
      if (extractedPeriods.length === 0) {
        setPlanningSaveError('Aucune période n’a été détectée. Vérifiez le PDF et lancez à nouveau sa lecture avant de l’enregistrer.');
        return;
      }
      const invalidPeriod = extractedPeriods.find((period) => !period.family || !period.start_date || !period.end_date || period.end_date < period.start_date);
      if (invalidPeriod) {
        setPlanningSaveError(`Vérifiez la famille et les dates de « ${invalidPeriod.label} » avant l’enregistrement.`);
        return;
      }

      const response = await authenticatedFetch('/api/admin/planning-import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          year: Number(planningYear),
          fileName: planningFileName,
          imageUrl: planningImage,
          extractedPeriods,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error ?? `Le serveur a refusé l’enregistrement (${response.status}).`);
      if (extractedPeriods.length > 0 && (!Array.isArray(result.periods) || result.periods.length !== extractedPeriods.length)) {
        throw new Error('Le serveur a accepté l’import, mais toutes les périodes ne sont pas confirmées en base. Réessayez avant de quitter cette page.');
      }

      if (result.planningImport) setPlanningImports((current) => [result.planningImport as PlanningImport, ...current]);
      if (Array.isArray(result.periods) && result.periods.length > 0) {
        setPeriods((current) => [...current.filter((period) => period.year !== Number(planningYear) || period.source !== 'pdf'), ...(result.periods as FamilyPeriod[]).map((period: FamilyPeriod) => ({ ...period, source: 'pdf' as const }))]);
      }
      setPlanningSaveMessage(extractedPeriods.length > 0
        ? `Planning enregistré : ${result.periods.length} période${result.periods.length > 1 ? 's' : ''} synchronisée${result.periods.length > 1 ? 's' : ''}.`
        : 'Import enregistré en brouillon. Ajoutez les périodes dans le planning avant de synchroniser.');
    } catch (error) {
      console.error('Échec de l’enregistrement du planning', error);
      setPlanningSaveError(error instanceof Error ? error.message : 'Une erreur inattendue a empêché l’enregistrement.');
    } finally {
      setPlanningSaveLoading(false);
    }
  }

  async function removeReservation(id: string) {
    if (!window.confirm('Supprimer cette réservation ?')) {
      return;
    }

    setReservationError(null);
    setReservationMessage(null);
    setActionLoading(id);
    const { data, error } = await supabase.from('reservations').delete().eq('id', id).select('id');
    if (error) {
      setReservationError(error.message);
    } else if (!data?.length) {
      setReservationError('La réservation est introuvable ou déjà supprimée.');
    } else {
      setReservations((current) => current.filter((reservation) => reservation.id !== id));
    }
    setActionLoading(null);
  }

  function startEditingReservation(reservation: Reservation) {
    const dates = normalizeReservationDates(reservation);
    setEditingReservationId(reservation.id);
    setReservationDraft({
      start_date: dates.start_date,
      end_date: dates.end_date,
      guests: reservation.guests,
      comment: reservation.comment ?? '',
      status: reservation.status,
    });
    setReservationError(null);
    setReservationMessage(null);
  }

  async function saveReservationChanges(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingReservationId) return;
    setReservationError(null);
    setReservationMessage(null);
    if (reservationDraft.status !== 'rejected' && reservationDraft.end_date <= reservationDraft.start_date) {
      setReservationError('La date de départ doit être postérieure à la date d’arrivée.');
      return;
    }

    setActionLoading(editingReservationId);
    const { data, error } = await supabase
      .from('reservations')
      .update(reservationDraft)
      .eq('id', editingReservationId)
      .select('updated_at')
      .single();

    if (error) {
      setReservationError(error.message);
    } else {
      setReservations((current) => current.map((reservation) => reservation.id === editingReservationId
        ? { ...reservation, ...reservationDraft, comment: reservationDraft.comment || null, updated_at: data.updated_at }
        : reservation));
      setEditingReservationId(null);
      setReservationMessage('Demande mise à jour.');
    }
    setActionLoading(null);
  }

  const periodYears = [...new Set(periods.map((period) => Number(period.start_date.slice(0, 4))))]
    .filter(Number.isFinite)
    .sort((first, second) => second - first);
  const reservationYears = [...new Set(reservations.map((reservation) => Number(reservation.start_date.slice(0, 4))))]
    .filter(Number.isFinite)
    .sort((first, second) => second - first);
  const importYears = getPlanningYears();
  const importedYears = [...new Set([
    ...planningImports.map((planningImport) => planningImport.year),
    ...periods.filter((period) => period.source === 'pdf').map((period) => period.year),
  ])]
    .sort((first, second) => second - first);

  return (
    <ProtectedPage adminOnly>
      <AppShell title="Espace admin">
        <div className="space-y-5 sm:space-y-6">
          <nav aria-label="Onglets administrateur" role="tablist" className="grid grid-cols-3 gap-1 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-soft sm:gap-2 sm:rounded-3xl sm:p-2">
            {([
              { id: 'import', label: 'Importer un planning', count: planningImports.length },
              { id: 'periods', label: 'Périodes familiales', count: periods.length },
              { id: 'reservations', label: 'Toutes réservations', count: reservations.length },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                id={`tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={activeAdminTab === tab.id}
                aria-controls={`admin-panel-${tab.id}`}
                onClick={() => setActiveAdminTab(tab.id)}
                className={`flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl px-2 py-2 text-center text-[11px] font-semibold leading-tight transition sm:min-h-12 sm:flex-row sm:gap-2 sm:rounded-2xl sm:px-4 sm:text-sm ${activeAdminTab === tab.id ? 'bg-brand-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'}`}
              >
                <span>{tab.label}</span>
                <span className={`rounded-full px-1.5 py-0.5 text-[10px] sm:text-xs ${activeAdminTab === tab.id ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'}`}>{tab.count}</span>
              </button>
            ))}
          </nav>



          <section id="admin-panel-periods" role="tabpanel" aria-labelledby="tab-periods" hidden={activeAdminTab !== 'periods'} className="rounded-3xl border border-slate-200 bg-white p-4 shadow-soft sm:p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">Périodes familiales</h2>
                <p className="mt-1 text-sm text-slate-600">Les périodes PDF et manuelles sont classées par année, mois et semaine.</p>
              </div>
              <button type="button" onClick={() => { setPeriodFormOpen((open) => !open); setPeriodMessage(null); }} className="min-h-11 rounded-2xl bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-700">
                {periodFormOpen ? 'Fermer' : '＋ Ajouter une période'}
              </button>
            </div>

            {periodFormOpen ? (
              <form onSubmit={savePeriod} className="mt-4 grid gap-3 rounded-2xl border border-brand-100 bg-brand-50 p-3 sm:grid-cols-2 lg:grid-cols-3">
                <h3 className="text-sm font-semibold text-slate-900 sm:col-span-2 lg:col-span-3">Ajouter une période manuellement</h3>
                <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-3">
                  <button type="button" onClick={() => applyPeriodDateShortcut('week')} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700">Semaine actuelle</button>
                  <button type="button" onClick={() => applyPeriodDateShortcut('month')} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700">Mois actuel</button>
                </div>
                <label className="text-sm font-medium text-slate-700">Année<input type="number" min={2000} max={2200} value={periodForm.year} onChange={(event) => setPeriodForm({ ...periodForm, year: event.target.value })} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2" required /></label>
                <label className="text-sm font-medium text-slate-700">Famille<select value={periodForm.family} onChange={(event) => setPeriodForm({ ...periodForm, family: event.target.value })} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2"><option>PUGNET</option><option>PLAGNOL</option><option>NGUYEN</option><option>BRETEAU</option></select></label>
                <label className="text-sm font-medium text-slate-700">Libellé<input required value={periodForm.label} onChange={(event) => setPeriodForm({ ...periodForm, label: event.target.value })} placeholder="Vacances d’été, week-end…" className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2" /></label>
                <label className="text-sm font-medium text-slate-700">Début<input required type="date" value={periodForm.start_date} onChange={(event) => setPeriodForm({ ...periodForm, start_date: event.target.value })} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2" /></label>
                <label className="text-sm font-medium text-slate-700">Fin<input required type="date" value={periodForm.end_date} onChange={(event) => setPeriodForm({ ...periodForm, end_date: event.target.value })} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2" /></label>
                <div className="flex items-end gap-2">
                  <button type="submit" className="min-h-10 rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white">Ajouter</button>
                  <button type="button" onClick={() => setPeriodFormOpen(false)} className="min-h-10 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700">Annuler</button>
                </div>
              </form>
            ) : null}
            {periodMessage ? <p role="status" className="mt-3 text-sm text-slate-600">{periodMessage}</p> : null}

            {periodYears.length === 0 ? (
              <p className="mt-4 rounded-2xl border border-dashed border-slate-300 p-4 text-sm text-slate-600">Aucune période enregistrée. Importez un planning PDF ou ajoutez une période manuellement.</p>
            ) : (
              <div className="mt-4 space-y-2">
                {periodYears.map((year) => {
                  const yearPeriods = periods.filter((period) => Number(period.start_date.slice(0, 4)) === year);
                  const months = [...new Set(yearPeriods.map((period) => period.start_date.slice(5, 7)))].sort((first, second) => second.localeCompare(first));
                  const importedCount = yearPeriods.filter((period) => period.source === 'pdf').length;
                  const manualCount = yearPeriods.length - importedCount;
                  return (
                    <details key={year} className="overflow-hidden rounded-2xl border border-brand-200 bg-white">
                      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 bg-brand-50 px-4 py-4">
                        <span className="text-lg font-bold text-slate-900">{year}</span>
                        <span className="flex flex-wrap justify-end gap-2 text-xs font-semibold">
                          {importedCount > 0 ? <span className="rounded-full bg-white px-2.5 py-1 text-slate-600">PDF · {importedCount}</span> : null}
                          {manualCount > 0 ? <span className="rounded-full bg-white px-2.5 py-1 text-slate-600">Manuelles · {manualCount}</span> : null}
                        </span>
                      </summary>
                      <div className="space-y-2 border-t border-slate-200 bg-slate-50 p-3">
                        {months.map((month) => {
                          const monthPeriods = yearPeriods.filter((period) => period.start_date.slice(5, 7) === month);
                          const monthName = new Date(Number(year), Number(month) - 1, 1).toLocaleDateString('fr-FR', { month: 'long' });
                          const weeks = [...new Set(monthPeriods.map((period) => getWeekStartKey(period.start_date)))].sort((first, second) => second.localeCompare(first));
                          return (
                            <details key={`${year}-${month}`} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-3 text-sm font-semibold capitalize text-slate-800">
                                <span>{monthName}</span>
                                <span className="text-xs font-medium text-slate-500">{monthPeriods.length} période{monthPeriods.length > 1 ? 's' : ''}</span>
                              </summary>
                              <div className="space-y-4 border-t border-slate-200 p-3">
                                {weeks.map((weekStart) => {
                                  const weekPeriods = monthPeriods.filter((period) => getWeekStartKey(period.start_date) === weekStart);
                                  return (
                                    <details key={weekStart} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                                      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-3 text-xs font-semibold text-slate-700">
                                        <span>{getWeekLabel(weekStart)}</span>
                                        <span className="font-medium text-slate-500">{weekPeriods.length}</span>
                                      </summary>
                                      <div className="space-y-2 border-t border-slate-200 p-3">
                                        {weekPeriods.map((period) => editingPeriodId === period.id && editingPeriodDraft ? (
                                          <form key={period.id} onSubmit={(event) => { event.preventDefault(); saveEditedPeriod(); }} className="grid gap-3 rounded-2xl border border-brand-200 bg-brand-50 p-3 sm:grid-cols-2">
                                            <label className="text-xs font-semibold text-slate-700">Année<select value={editingPeriodDraft.year} onChange={(event) => setEditingPeriodDraft({ ...editingPeriodDraft, year: Number(event.target.value) })} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm">{[...new Set([...getPlanningYears(), ...periods.map((period) => period.year)])].sort((first, second) => second - first).map((optionYear) => <option key={optionYear} value={optionYear}>{optionYear}</option>)}</select></label>
                                            <label className="text-xs font-semibold text-slate-700">Famille<select value={editingPeriodDraft.family} onChange={(event) => setEditingPeriodDraft({ ...editingPeriodDraft, family: event.target.value })} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm">{['PUGNET', 'PLAGNOL', 'NGUYEN', 'BRETEAU'].map((family) => <option key={family} value={family}>{family}</option>)}</select></label>
                                            <label className="text-xs font-semibold text-slate-700 sm:col-span-2">Libellé<input required value={editingPeriodDraft.label} onChange={(event) => setEditingPeriodDraft({ ...editingPeriodDraft, label: event.target.value })} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm" /></label>
                                            <label className="text-xs font-semibold text-slate-700">Début<input required type="date" value={editingPeriodDraft.start_date} onChange={(event) => setEditingPeriodDraft({ ...editingPeriodDraft, start_date: event.target.value })} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm" /></label>
                                            <label className="text-xs font-semibold text-slate-700">Fin<input required type="date" value={editingPeriodDraft.end_date} onChange={(event) => setEditingPeriodDraft({ ...editingPeriodDraft, end_date: event.target.value })} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm" /></label>
                                            <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                                              <button type="submit" className="rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white">Enregistrer</button>
                                              <button type="button" onClick={() => { setEditingPeriodId(null); setEditingPeriodDraft(null); setPeriodEditError(null); }} className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700">Annuler</button>
                                              {periodEditError ? <p role="alert" className="w-full text-sm text-rose-700">{periodEditError}</p> : null}
                                            </div>
                                          </form>
                                        ) : (
                                          <div key={period.id} className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-3 sm:flex-row sm:items-center sm:justify-between">
                                            <div className="min-w-0">
                                              <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-800"><span>{period.family}</span><span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">{period.source === 'pdf' ? 'PDF' : 'Manuelle'}</span></div>
                                              <p className="mt-1 text-sm text-slate-600">{period.label} · {formatDate(period.start_date)} → {formatDate(period.end_date)}</p>
                                            </div>
                                            <div className="flex shrink-0 gap-2">
                                              <button type="button" onClick={() => startEditingPeriod(period)} className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold">Modifier</button>
                                              <button type="button" onClick={() => deletePeriod(period.id)} className="rounded-xl border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700">Supprimer</button>
                                            </div>
                                          </div>
                                        ))}
                                      </div>
                                    </details>
                                  );
                                })}
                              </div>
                            </details>
                          );
                        })}
                      </div>
                    </details>
                  );
                })}
              </div>
            )}
          </section>
          <section id="admin-panel-import" role="tabpanel" aria-labelledby="tab-import" hidden={activeAdminTab !== 'import'} className="rounded-3xl border border-slate-200 bg-white p-4 shadow-soft sm:p-5">
            <h2 className="text-lg font-semibold text-slate-900">Importer un planning</h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">Importez une image JPEG ou un PDF du programme familial. Le texte est reconnu localement, puis les périodes datées restent modifiables avant leur synchronisation.</p>
            <div className="mt-4 grid gap-4 sm:grid-cols-[1fr_2fr]">
              <label className="block text-sm font-medium text-slate-700">Année du planning<select value={planningYear} onChange={(event) => setPlanningYear(event.target.value)} className="mt-2 w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">{importYears.map((year) => <option key={year} value={year}>{year}</option>)}</select></label>
              <label className="block text-sm font-medium text-slate-700">Document (JPEG ou PDF)<input type="file" accept="image/jpeg,image/jpg,application/pdf,.pdf" onChange={handlePlanningImage} className="mt-2 block w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm" /></label>
            </div>
            {planningImage ? <Image src={planningImage} alt={`Aperçu du planning ${planningYear}`} width={1200} height={800} unoptimized className="mt-4 max-h-80 w-full rounded-2xl border border-slate-200 object-contain" /> : null}
            {ocrLoading ? <p className="mt-4 text-sm text-slate-600">Lecture OCR en cours... {ocrProgress}%</p> : null}
            {ocrError ? <p className="mt-4 text-sm text-rose-600">{ocrError}</p> : null}
            {ocrText ? <details className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-3"><summary className="cursor-pointer text-sm font-semibold text-slate-700">Afficher le texte détecté</summary><pre className="mt-3 max-h-40 overflow-auto whitespace-pre-wrap text-xs text-slate-600">{ocrText}</pre></details> : null}
            {ocrPeriods.length > 0 ? <div className="mt-4 space-y-3"><h3 className="text-sm font-semibold text-slate-900">Périodes détectées à vérifier</h3><p className="text-xs leading-5 text-slate-600">Les prénoms identifiés sont associés à leur famille selon la liste enregistrée des occupants. Vérifiez ou corrigez cette proposition avant l’enregistrement. Pour 2027, Noël, l’hiver et le printemps sont complétés selon le calendrier officiel de la zone C ; les autres périodes sans dates restent exclues.</p>{ocrPeriods.map((period, index) => <div key={period.id} className="grid gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-3 sm:grid-cols-4"><select aria-label="Famille détectée" value={period.family} onChange={(event) => setOcrPeriods((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, family: event.target.value } : item))} className="rounded-xl border border-amber-200 bg-white px-3 py-2 text-sm">{['PUGNET', 'PLAGNOL', 'NGUYEN', 'BRETEAU'].map((family) => <option key={family} value={family}>{family}</option>)}</select><input aria-label="Libellé détecté" value={period.label} onChange={(event) => setOcrPeriods((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, label: event.target.value } : item))} className="rounded-xl border border-amber-200 bg-white px-3 py-2 text-sm" placeholder="Libellé" /><input aria-label="Date de début détectée" type="date" value={period.start_date} onChange={(event) => setOcrPeriods((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, start_date: event.target.value } : item))} className="rounded-xl border border-amber-200 bg-white px-3 py-2 text-sm" /><input aria-label="Date de fin détectée" type="date" value={period.end_date} onChange={(event) => setOcrPeriods((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, end_date: event.target.value } : item))} className="rounded-xl border border-amber-200 bg-white px-3 py-2 text-sm" /></div>)}</div> : null}
            <button type="button" onClick={savePlanningImport} disabled={!planningImage || ocrLoading || planningSaveLoading} className="mt-4 min-h-11 rounded-2xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">{planningSaveLoading ? 'Enregistrement en cours…' : 'Enregistrer le planning détecté'}</button>
            {planningSaveError ? <p role="alert" className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{planningSaveError}</p> : null}
            {planningSaveMessage ? <p role="status" className="mt-3 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{planningSaveMessage}</p> : null}
            <div className="mt-5 space-y-2">
              <h3 className="text-sm font-semibold text-slate-900">Plannings incorporés par année</h3>
              {importedYears.length === 0 ? <p className="rounded-xl border border-dashed border-slate-300 p-3 text-sm text-slate-600">Aucun planning importé pour le moment.</p> : importedYears.map((year) => {
                const yearImports = planningImports.filter((planningImport) => planningImport.year === year);
                const yearPeriods = periods.filter((period) => period.source === 'pdf' && period.year === year);
                return (
                  <details key={year} className="overflow-hidden rounded-xl border border-brand-200 bg-white">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-3 bg-brand-50 px-4 py-3">
                      <span className="font-bold text-slate-900">{year}</span>
                      <span className="text-xs font-medium text-slate-600">{yearImports.length} fichier{yearImports.length > 1 ? 's' : ''} · {yearPeriods.length} période{yearPeriods.length > 1 ? 's' : ''}</span>
                    </summary>
                    <div className="space-y-2 border-t border-slate-200 bg-slate-50 p-3">
                      {yearImports.map((planningImport) => (
                        <div key={planningImport.id} className="flex flex-col gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 sm:flex-row sm:items-center sm:justify-between">
                          <span className="break-all">{planningImport.file_name}</span>
                          <span className="shrink-0 text-xs font-semibold text-slate-500">{planningImport.status === 'validated' ? 'Incorporé' : 'Brouillon'} · {planningImport.extracted_periods?.length ?? 0} éléments détectés</span>
                        </div>
                      ))}
                    </div>
                  </details>
                );
              })}
            </div>
          </section>

          <section id="admin-panel-reservations" role="tabpanel" aria-labelledby="tab-reservations" hidden={activeAdminTab !== 'reservations'} className="rounded-3xl border border-slate-200 bg-white p-4 shadow-soft sm:p-5">
            <h2 className="text-lg font-semibold text-slate-900">Demandes de réservation</h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">Ouvrez une année, un mois puis une semaine pour consulter, modifier ou supprimer les demandes regroupées par nom.</p>
            {reservationError ? <p role="alert" className="mt-3 text-sm text-rose-600">{reservationError}</p> : null}
            {reservationMessage ? <p role="status" className="mt-3 text-sm text-emerald-700">{reservationMessage}</p> : null}
            {!loading && reservations.length === 0 ? <p className="mt-4 rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-600">Aucune réservation enregistrée par les membres.</p> : null}
          </section>

          {loading ? null : reservations.length === 0 ? null : (
            <div hidden={activeAdminTab !== 'reservations'} className="space-y-3">
              {reservationYears.map((year) => {
                const yearReservations = reservations.filter((reservation) => Number(reservation.start_date.slice(0, 4)) === year);
                const months = [...new Set(yearReservations.map((reservation) => reservation.start_date.slice(5, 7)))].sort((first, second) => second.localeCompare(first));
                return (
                  <details key={year} className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-soft">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-3 bg-brand-50 px-4 py-4 sm:px-5">
                      <span className="text-lg font-bold text-slate-900">{year}</span>
                      <span className="text-xs font-semibold text-slate-500">{yearReservations.length} demande{yearReservations.length > 1 ? 's' : ''}</span>
                    </summary>
                    <div className="space-y-2 border-t border-slate-200 bg-slate-50 p-3">
                      {months.map((month) => {
                        const monthReservations = yearReservations.filter((reservation) => reservation.start_date.slice(5, 7) === month);
                        const monthLabel = new Date(Number(year), Number(month) - 1, 1).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
                        const weeks = [...new Set(monthReservations.map((reservation) => getWeekStartKey(reservation.start_date)))]
                          .sort((first, second) => second.localeCompare(first));
                        return (
                          <details key={`${year}-${month}`} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-3 text-sm font-semibold text-slate-800">
                              <span className="capitalize">{monthLabel}</span>
                              <span className="text-xs font-medium text-slate-500">{monthReservations.length} demande{monthReservations.length > 1 ? 's' : ''}</span>
                            </summary>
                            <div className="space-y-2 border-t border-slate-200 bg-slate-50 p-3">
                              {weeks.map((weekStart) => {
                                const weekReservations = monthReservations.filter((reservation) => getWeekStartKey(reservation.start_date) === weekStart);
                                const people = [...new Set(weekReservations.map(getReservationPersonLabel))]
                                  .sort((first, second) => first.localeCompare(second, 'fr'));
                                return (
                                  <details key={weekStart} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                                    <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-3 text-sm font-semibold text-slate-700">
                                      <span>{getWeekLabel(weekStart)}</span>
                                      <span className="text-xs font-medium text-slate-500">{weekReservations.length} demande{weekReservations.length > 1 ? 's' : ''}</span>
                                    </summary>
                                    <div className="space-y-4 border-t border-slate-200 p-3">
                                      {people.map((person) => (
                                        <div key={`${year}-${month}-${weekStart}-${person}`}>
                                          <h3 className="mb-2 text-sm font-semibold text-slate-700">{person}</h3>
                                          <div className="space-y-3">
                                            {weekReservations.filter((reservation) => getReservationPersonLabel(reservation) === person).map((reservation) => (
                                      <div key={reservation.id}>
                                        {editingReservationId === reservation.id ? (
                                          <form onSubmit={saveReservationChanges} className="grid gap-3 rounded-2xl border border-brand-200 bg-brand-50 p-3 sm:grid-cols-2">
                                            <label className="text-xs font-semibold text-slate-700">Départ<input type="date" value={reservationDraft.end_date} onChange={(event) => setReservationDraft({ ...reservationDraft, end_date: event.target.value })} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm" required /></label>
                                            <label className="text-xs font-semibold text-slate-700">Arrivée<input type="date" value={reservationDraft.start_date} onChange={(event) => setReservationDraft({ ...reservationDraft, start_date: event.target.value })} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm" required /></label>
                                            <label className="text-xs font-semibold text-slate-700">Nombre de personnes<input type="number" min={1} max={99} value={reservationDraft.guests} onChange={(event) => setReservationDraft({ ...reservationDraft, guests: Number(event.target.value) })} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm" required /></label>
                                            <label className="text-xs font-semibold text-slate-700">Statut<select value={reservationDraft.status} onChange={(event) => setReservationDraft({ ...reservationDraft, status: event.target.value as Reservation['status'] })} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"><option value="pending">En attente</option><option value="approved">Validée</option><option value="rejected">Refusée</option></select></label>
                                            <label className="text-xs font-semibold text-slate-700 sm:col-span-2">Commentaire<textarea value={reservationDraft.comment} onChange={(event) => setReservationDraft({ ...reservationDraft, comment: event.target.value })} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm" rows={2} /></label>
                                            <div className="flex flex-wrap gap-2 sm:col-span-2">
                                              <button type="submit" disabled={actionLoading === reservation.id} className="rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">{actionLoading === reservation.id ? 'Enregistrement...' : 'Enregistrer'}</button>
                                              <button type="button" onClick={() => setEditingReservationId(null)} disabled={actionLoading === reservation.id} className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700">Annuler</button>
                                            </div>
                                          </form>
                                        ) : (
                                          <ReservationCard
                                            reservation={reservation}
                                            actions={(
                                              <>
                                                <button type="button" onClick={() => startEditingReservation(reservation)} disabled={actionLoading === reservation.id} className="rounded-2xl border border-brand-200 px-4 py-3 text-sm font-semibold text-brand-700 transition hover:bg-brand-50 disabled:opacity-60">Modifier</button>
                                                <button type="button" onClick={() => removeReservation(reservation.id)} disabled={actionLoading === reservation.id} className="rounded-2xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white transition hover:bg-slate-700 disabled:opacity-60">Supprimer</button>
                                              </>
                                            )}
                                          />
                                        )}
                                      </div>
                                            ))}
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  </details>
                                );
                              })}
                            </div>
                          </details>
                        );
                      })}
                    </div>
                  </details>
                );
              })}
            </div>
          )}
        </div>
      </AppShell>
    </ProtectedPage>
  );
}
