// Phase 4b (unification roadmap) — status -> label/variant maps for the
// sales-invoice/receipt/credit-note UI, following this repo's badges.ts
// convention (procurement/badges.ts, production/badges.ts, ...): a plain
// module, never exported from a "use client" file, shared by server and
// client components.

export const INVOICE_STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  DRAFT: "secondary",
  POSTED: "default",
  PARTIALLY_PAID: "outline",
  PAID: "default",
  CANCELLED: "destructive",
};

export const RECEIPT_STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  POSTED: "default",
  CANCELLED: "destructive",
};

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH: "Cash",
  BANK_TRANSFER: "Bank Transfer",
  UPI: "UPI",
  CHEQUE: "Cheque",
  CARD: "Card",
  OTHER: "Other",
};

export const CREDIT_NOTE_REASON_LABELS: Record<string, string> = {
  SALES_RETURN: "Sales Return",
  RATE_DIFFERENCE: "Rate Difference",
  SHORTAGE: "Shortage",
  POST_SALE_DISCOUNT: "Post-Sale Discount",
  CANCELLATION: "Cancellation",
  OTHER: "Other",
};

// Phase 4d (unification roadmap) — expenses, other income, cheques.

export const APPROVAL_STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  DRAFT: "secondary",
  SUBMITTED: "outline",
  APPROVED: "default",
  REJECTED: "destructive",
  CANCELLED: "destructive",
};

export const CHEQUE_STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  OPEN: "outline",
  DEPOSITED: "default",
  CLEARED: "default",
  CANCELLED: "destructive",
};

export const CASH_BANK_TYPE_LABELS: Record<string, string> = {
  DEPOSIT: "Deposit",
  WITHDRAWAL: "Withdrawal",
  TRANSFER: "Transfer",
  BANK_CHARGE: "Bank Charge",
  INTEREST_INCOME: "Interest Income",
  CASH_ADJUSTMENT: "Cash Adjustment",
  BANK_ADJ_INCREASE: "Bank Adjustment (Increase)",
  BANK_ADJ_DECREASE: "Bank Adjustment (Decrease)",
};

// Phase 4e (unification roadmap) — loans, fixed assets, stock valuation.

export const LOAN_STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  ACTIVE: "default",
  CLOSED: "secondary",
  CANCELLED: "destructive",
};

export const FIXED_ASSET_STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  ACTIVE: "default",
  DISPOSED: "secondary",
  CANCELLED: "destructive",
};

export const STOCK_VALUATION_STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  DRAFT: "secondary",
  POSTED: "default",
  CANCELLED: "destructive",
};

export const LOAN_TRANSACTION_TYPE_LABELS: Record<string, string> = {
  PROCESSING_FEE: "Processing Fee",
  CHARGES: "Charges",
  TOP_UP: "Top-up",
};
