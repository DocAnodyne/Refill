import type { Band } from "@/lib/crt-engine";
 
export type SavedReading = {
  id: string;
  patientId: string;
  seconds: number;
  band: Band;
  confidence: "high" | "low";
  manual: boolean;
  at: number;
};
 
const KEY = "refill.history.v1";
const PATIENT_KEY = "refill.patientId";
const LIMIT = 200;
 
export function loadHistory(): SavedReading[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isReading).map(withPatient).slice(0, LIMIT);
  } catch {
    return [];
  }
}
 
export function loadPatientId(): string {
  try {
    return localStorage.getItem(PATIENT_KEY) ?? "";
  } catch {
    return "";
  }
}
 
export function storePatientId(patientId: string): void {
  try {
    localStorage.setItem(PATIENT_KEY, patientId.slice(0, 64));
  } catch {}
}
 
function isReading(value: unknown): value is SavedReading {
  if (!value || typeof value !== "object") return false;
  const reading = value as Partial<SavedReading>;
  return (
    typeof reading.id === "string" &&
    typeof reading.seconds === "number" &&
    (reading.band === "usual" || reading.band === "slow" || reading.band === "delayed") &&
    (reading.confidence === "high" || reading.confidence === "low") &&
    typeof reading.manual === "boolean" &&
    typeof reading.at === "number"
  );
}
 
function withPatient(reading: SavedReading): SavedReading {
  return { ...reading, patientId: typeof reading.patientId === "string" ? reading.patientId : "" };
}
 
function write(rows: SavedReading[]): SavedReading[] {
  const next = rows.slice(0, LIMIT);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {}
  return next;
}
 
export function saveReading(reading: SavedReading): SavedReading[] {
  return write([withPatient(reading), ...loadHistory()]);
}
 
export function updatePatientId(id: string, patientId: string): SavedReading[] {
  const nextId = patientId.slice(0, 64);
  return write(loadHistory().map((row) => (row.id === id ? { ...row, patientId: nextId } : row)));
}
 
export function clearHistory(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {}
}
