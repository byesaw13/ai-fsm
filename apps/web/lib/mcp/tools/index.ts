import type { AnyToolModule, PushToolModule, ToolModule, WriteToolModule } from "./types";
import searchClients from "./search-clients";
import getClientSummary from "./get-client-summary";
import getInvoiceStatus from "./get-invoice-status";
import listUnpaidInvoices from "./list-unpaid-invoices";
import listOpenEstimates from "./list-open-estimates";
import getJobSummary from "./get-job-summary";
import getRecentPayments from "./get-recent-payments";
import getDailyOperationsLog from "./get-daily-operations-log";
import getPropertyHistory from "./get-property-history";
import listVisits from "./list-visits";
import getVisit from "./get-visit";
import searchPriceBook from "./search-price-book";
import searchMaterialsPriceBook from "./search-materials-price-book";
import getPricingSettings from "./get-pricing-settings";
import getClientCommunications from "./get-client-communications";
import priceEstimate from "./price-estimate";
import eventsSince from "./events-since";
import searchJobOutcomes from "./search-job-outcomes";
import draftEstimate from "./draft-estimate";
import listApprovalRequests from "./list-approval-requests";
import getApprovalStatus from "./get-approval-status";
import listCommitments from "./list-commitments";
import listInvoices from "./list-invoices";
import listJobs from "./list-jobs";
import listPropertyNotes from "./list-property-notes";
import listBookingRequests from "./list-booking-requests";
import getBookingRequest from "./get-booking-request";
import getEstimate from "./get-estimate";
import createBookingRequest from "./write/create-booking-request";
import updateBookingRequest from "./write/update-booking-request";
import convertBookingRequest from "./write/convert-booking-request";
import quickBook from "./write/quick-book";
import updateEstimate from "./write/update-estimate";
import changeEstimateStatus from "./write/change-estimate-status";
import recordCustomerDecision from "./write/record-customer-decision";
import sendEstimate from "./write/send-estimate";
import createJobFromEstimate from "./write/create-job-from-estimate";
import setEstimateTravel from "./write/set-estimate-travel";
import deleteEstimate from "./write/delete-estimate";
import createCommitment from "./write/create-commitment";
import createClient from "./write/create-client";
import createProperty from "./write/create-property";
import updateClient from "./write/update-client";
import createJob from "./write/create-job";
import updateJob from "./write/update-job";
import changeJobStatus from "./write/change-job-status";
import archiveJob from "./write/archive-job";
import mergeJobs from "./write/merge-jobs";
import updateProperty from "./write/update-property";
import managePropertyContact from "./write/manage-property-contact";
import createDraftEstimate from "./write/create-draft-estimate";
import updateEstimateLines from "./write/update-estimate-lines";
import setOwnerAdjustment from "./write/set-owner-adjustment";
import bookVisit from "./write/book-visit";
import updatePricingSetting from "./write/update-pricing-setting";
import updatePriceBookItem from "./write/update-price-book-item";
import addNote from "./write/add-note";
import approveRequest from "./write/approve-request";
import denyRequest from "./write/deny-request";
import notifyOwner from "./write/notify-owner";
import createInvoice from "./write/create-invoice";
import createDepositInvoice from "./write/create-deposit-invoice";
import createProgressInvoice from "./write/create-progress-invoice";
import updateInvoice from "./write/update-invoice";
import manageInvoiceLines from "./write/manage-invoice-lines";
import addLaborFromTime from "./write/add-labor-from-time";
import addMaterialsFromExpenses from "./write/add-materials-from-expenses";
import linkExpensesToInvoice from "./write/link-expenses-to-invoice";
import setInvoiceLaborRate from "./write/set-invoice-labor-rate";
import changeInvoiceStatus from "./write/change-invoice-status";
import createSquarePaymentLink from "./write/create-square-payment-link";
import recordPayment from "./write/record-payment";
import sendInvoice from "./write/send-invoice";
import deleteInvoice from "./write/delete-invoice";
import deletePayment from "./write/delete-payment";
import listExpenses from "./list-expenses";
import getExpense from "./get-expense";
import createExpense from "./write/create-expense";
import updateExpense from "./write/update-expense";
import setExpenseLines from "./write/set-expense-lines";
import deleteExpense from "./write/delete-expense";
import listWorkOrders from "./list-work-orders";
import getWorkOrder from "./get-work-order";
import listChangeOrders from "./list-change-orders";
import searchEverything from "./search-everything";
import createWorkOrder from "./write/create-work-order";
import updateWorkOrder from "./write/update-work-order";
import completeWorkOrder from "./write/complete-work-order";
import splitWorkOrder from "./write/split-work-order";
import deleteWorkOrder from "./write/delete-work-order";
import setWorkOrderTaskOutcome from "./write/set-work-order-task-outcome";
import createChangeOrder from "./write/create-change-order";
import updateChangeOrder from "./write/update-change-order";
import manageJobMaterials from "./write/manage-job-materials";
import linkExpensesToJob from "./write/link-expenses-to-job";
import sendCustomerReport from "./write/send-customer-report";
import deleteJob from "./write/delete-job";
import deleteClient from "./write/delete-client";
import getVehicleHistory from "./get-vehicle-history";
import reassignVisit from "./write/reassign-visit";
import replyToCustomer from "./write/reply-to-customer";
import sendBillingText from "./write/send-billing-text";

/** Read-only tools: run in a read-only, RLS-scoped transaction (or, with `routes`, through GET /api/v1). */
export const readTools: ToolModule[] = [
  searchClients,
  getClientSummary,
  getInvoiceStatus,
  listUnpaidInvoices,
  listOpenEstimates,
  getJobSummary,
  getRecentPayments,
  getDailyOperationsLog,
  getPropertyHistory,
  listVisits,
  getVisit,
  searchPriceBook,
  searchMaterialsPriceBook,
  getPricingSettings,
  getClientCommunications,
  priceEstimate,
  eventsSince,
  searchJobOutcomes,
  draftEstimate,
  listApprovalRequests,
  getApprovalStatus,
  listCommitments,
  listInvoices,
  listJobs,
  listPropertyNotes,
  listBookingRequests,
  getBookingRequest,
  getEstimate,
  listExpenses,
  getExpense,
  listWorkOrders,
  getWorkOrder,
  listChangeOrders,
  searchEverything,
  getVehicleHistory,
];

/** Write tools: call /api/v1 routes only (never SQL), destructiveHint: true. */
export const writeTools: WriteToolModule[] = [
  createDraftEstimate,
  updateEstimateLines,
  setOwnerAdjustment,
  bookVisit,
  updatePricingSetting,
  updatePriceBookItem,
  addNote,
  approveRequest,
  denyRequest,
  createCommitment,
  createClient,
  createProperty,
  updateClient,
  createJob,
  updateJob,
  changeJobStatus,
  archiveJob,
  mergeJobs,
  createBookingRequest,
  updateBookingRequest,
  convertBookingRequest,
  quickBook,
  updateEstimate,
  changeEstimateStatus,
  recordCustomerDecision,
  sendEstimate,
  createJobFromEstimate,
  setEstimateTravel,
  deleteEstimate,
  updateProperty,
  managePropertyContact,
  createInvoice,
  createDepositInvoice,
  createProgressInvoice,
  updateInvoice,
  manageInvoiceLines,
  addLaborFromTime,
  addMaterialsFromExpenses,
  linkExpensesToInvoice,
  setInvoiceLaborRate,
  changeInvoiceStatus,
  createSquarePaymentLink,
  recordPayment,
  sendInvoice,
  deleteInvoice,
  deletePayment,
  createExpense,
  updateExpense,
  setExpenseLines,
  deleteExpense,
  createWorkOrder,
  updateWorkOrder,
  completeWorkOrder,
  splitWorkOrder,
  deleteWorkOrder,
  setWorkOrderTaskOutcome,
  createChangeOrder,
  updateChangeOrder,
  manageJobMaterials,
  linkExpensesToJob,
  sendCustomerReport,
  deleteJob,
  deleteClient,
  reassignVisit,
  replyToCustomer,
  sendBillingText,
];

/** Push tools: reach owner users only (never a customer); DovetailsOS only. */
export const pushTools: PushToolModule[] = [notifyOwner];

/** The write tool with this name, if any (the approval executor resolves by name). */
export function findWriteTool(name: string): WriteToolModule | undefined {
  return writeTools.find((t) => t.name === name);
}

/** Every tool exposed by the server, in a stable order. */
export const tools: AnyToolModule[] = [...readTools, ...writeTools, ...pushTools];

export type { AnyToolModule, PushToolModule, ToolModule, WriteToolModule };
