const AppError = require('./appError');
const { PAYABLE_STATUSES } = require('../config/bookingRules');
const paymentModel = require('../models/paymentModel');
const { splitServices } = require('../models/bookingSql');
const { toCents, fromCents, parseAmountToCents } = require('./money');
const { requiredDownpaymentCents, statusAfterPayment } = require('./paymentRules');

function toReviewEntry(row) {
  const totalCents = toCents(row.totalAmount);
  const paidCents = toCents(row.amountPaid);
  const amountCents = toCents(row.amount);
  const requiredCents = requiredDownpaymentCents(totalCents);

  return {
    id: row.id,
    bookingId: row.bookingId,
    reference: row.reference,
    customerName: row.customerName,
    customerEmail: row.customerEmail,
    services: splitServices(row.services),
    type: row.type,
    method: row.method,
    referenceNumber: row.referenceNumber,
    proofUrl: row.proofUrl,
    submittedAt: row.submittedAt,
    totalAmount: fromCents(totalCents),
    amount: fromCents(amountCents),
    balanceAfter: fromCents(totalCents - paidCents - amountCents),
    requiredDownpayment: fromCents(requiredCents),
    belowRequiredDownpayment: row.type === 'Downpayment' && paidCents + amountCents < requiredCents,
  };
}

async function getOverview() {
  const [pending, outstanding] = await Promise.all([
    paymentModel.findPendingForReview(),
    paymentModel.findOutstandingBookings(PAYABLE_STATUSES),
  ]);

  const today = todayIso();
  const outstandingEntries = outstanding.map((row) => toOutstandingEntry(row, today));
  const outstandingCents = outstandingEntries.reduce((sum, entry) => sum + toCents(entry.balance), 0);

  return {
    toReview: pending.map(toReviewEntry),
    outstanding: outstandingEntries,
    outstandingTotal: fromCents(outstandingCents),
  };
}

module.exports = {
  getOverview
};