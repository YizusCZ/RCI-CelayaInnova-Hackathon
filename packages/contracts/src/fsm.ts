import { z } from "./z.ts";

/**
 * Transactional Postgres FSM states governing the 4-second autonomous commit window,
 * human correction hold, SIAC lifecycle, and ambiguous network timeout reconciliation (§5.2, §5.6).
 */
export const ReportStateSchema = z.enum([
  "PENDING_COMMIT",
  "COMMITTING",
  "HALTED_FOR_CORRECTION",
  "CORRECTED_READY",
  "RECIBIDO",
  "PENDIENTE_CANALIZACION",
  "EN_PROCESO",
  "RESUELTO",
  "NO_PROCEDE",
  "NEEDS_RECONCILIATION",
]);
export type ReportState = z.infer<typeof ReportStateSchema>;

/**
 * Routing outcome status (§2.3 H2, §5.2, §5.4).
 */
export const RoutingStatusSchema = z.enum([
  "ROUTED",
  "ROUTING_PENDING",
  "REDIRECT_EXTERNAL",
  "REJECTED",
]);
export type RoutingStatus = z.infer<typeof RoutingStatusSchema>;

/**
 * Allowed atomic Compare-And-Swap transitions in the server-side FSM (§5.2).
 */
export const ALLOWED_FSM_TRANSITIONS: Readonly<Record<ReportState, readonly ReportState[]>> = {
  PENDING_COMMIT: ["COMMITTING", "HALTED_FOR_CORRECTION"],
  HALTED_FOR_CORRECTION: ["CORRECTED_READY"],
  CORRECTED_READY: ["COMMITTING"],
  COMMITTING: ["RECIBIDO", "PENDIENTE_CANALIZACION", "NEEDS_RECONCILIATION"],
  PENDIENTE_CANALIZACION: ["COMMITTING", "RECIBIDO", "NO_PROCEDE"],
  NEEDS_RECONCILIATION: ["RECIBIDO", "PENDIENTE_CANALIZACION", "NO_PROCEDE"],
  RECIBIDO: ["EN_PROCESO", "RESUELTO", "NO_PROCEDE"],
  EN_PROCESO: ["RESUELTO", "NO_PROCEDE"],
  RESUELTO: [],
  NO_PROCEDE: [],
};

export function canTransitionReportState(from: ReportState, to: ReportState): boolean {
  if (from === to) return true;
  return ALLOWED_FSM_TRANSITIONS[from].includes(to);
}
