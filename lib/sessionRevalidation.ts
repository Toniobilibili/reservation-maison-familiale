export const SESSION_REVALIDATION_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000;

export function isSessionRevalidationDue(lastRevalidation: number, now = Date.now()) {
  return !Number.isFinite(lastRevalidation) || lastRevalidation <= 0 || now - lastRevalidation >= SESSION_REVALIDATION_INTERVAL_MS;
}
