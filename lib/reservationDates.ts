export function normalizeReservationDates<T extends { start_date: string; end_date: string }>(reservation: T): T {
  if (reservation.start_date <= reservation.end_date) return reservation;
  return {
    ...reservation,
    start_date: reservation.end_date,
    end_date: reservation.start_date,
  };
}
