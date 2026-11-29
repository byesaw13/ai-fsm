import type { ToolModule } from "./types";
import searchClients from "./search-clients";
import getClientSummary from "./get-client-summary";
import getInvoiceStatus from "./get-invoice-status";
import listUnpaidInvoices from "./list-unpaid-invoices";
import listOpenEstimates from "./list-open-estimates";
import getJobSummary from "./get-job-summary";
import getRecentPayments from "./get-recent-payments";
import getDailyOperationsLog from "./get-daily-operations-log";

/** All read-only tools exposed by the server, in a stable order. */
export const tools: ToolModule[] = [
  searchClients,
  getClientSummary,
  getInvoiceStatus,
  listUnpaidInvoices,
  listOpenEstimates,
  getJobSummary,
  getRecentPayments,
  getDailyOperationsLog,
];

export type { ToolModule };
