// Payload builder for the quick Income / Expense entry form.
//
// Income and Expense are the same transaction shape with two differences: the
// category field means "income source" for one and "expense category" for the
// other, and only an expense carries a vendor. Building the payload here keeps
// the form component about presentation and lets the exact shape be unit
// tested without React.

// V2: category lists come exclusively from the database registry via the API.
// No static business categories are bundled in the frontend.

export function buildTransactionEntryPayload(variant, values) {
  if (variant !== "income" && variant !== "expense") {
    throw new Error(`Unknown transaction entry variant: ${variant}`);
  }

  const expense = variant === "expense";
  const payload = {
    type: expense ? "Expense" : "Income",
    walletId: values.walletId,
    currency: values.currency,
    account: values.account,
    // The backend stores both under SourceCategory; only the UI label differs.
    sourceCategory: values.category,
  };
  if (expense) payload.whereVendor = values.whereVendor || "";
  payload.description = values.description;
  payload.amount = values.amount;
  payload.date = values.date;
  payload.note = values.note;
  payload.clientId = values.clientId;
  return payload;
}
