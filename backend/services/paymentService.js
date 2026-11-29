const AppError = require('./appError');
const { withTransaction } = require('../config/db');
const { BOOKING_STATUS } = require('../config/bookingStatus');
const { PAYABLE_STATUSES } = require('../config/bookingRules');
const paymentModel = require('../models/paymentModel');
const bookingManagementModel = require('../models/bookingManagementModel');
const { splitServices } = require('../models/bookingSql');
const receiptEmailService = require('./receiptEmailService');
const { toCents, fromCents, parseAmountToCents } = require('./money');
const { requiredDownpaymentCents, statusAfterPayment } = require('./paymentRules');
const { formatTimeRange, timeTextToMinutes, todayIso } = require('./timeHelper');
const voucherRedemptionService = require('./voucherRedemptionService');

const MIN_REASON_LENGTH = 5;
const MAX_REASON_LENGTH = 255;

const peso = (cents) =>
  `\u20B1${(cents / 100).toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

function parseId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new AppError('Payment not found.', 404);
  return id;
}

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

async function sendReceipt({ paymentId, bookingId, outcome }) {
  try {
    const [details, services, payments] = await Promise.all([
      bookingManagementModel.findDetails(bookingId),
      bookingManagementModel.findServices(bookingId),
      paymentModel.findByBooking(bookingId),
    ]);

    const payment = payments.find((entry) => entry.id === paymentId);
    const totalCents = toCents(details.totalAmount);
    const paidCents = toCents(details.amountPaid);

    const result = await receiptEmailService.sendPaymentReceipt({
      outcome,
      customerEmail: details.customerEmail,
      customerFirstName: details.customerName.split(' ')[0],
      reference: details.reference,
      eventDate: details.eventDate,
      timeLabel: formatTimeRange(timeTextToMinutes(details.startTime), timeTextToMinutes(details.endTime)),
      address: details.eventAddress,
      services: services.map((service) => ({ name: service.name, priceCents: toCents(service.price) })),
      subtotalCents: toCents(details.subtotal),
      discountCents: toCents(details.discountAmount),
      voucherCode: details.voucherCode,
      totalCents,
      paidCents,
      balanceCents: totalCents - paidCents,
      requiredDownpaymentCents: requiredDownpaymentCents(totalCents),
      payment: {
        type: payment.type,
        method: payment.method,
        referenceNumber: payment.referenceNumber,
        amountCents: toCents(payment.amount),
      },
    });

    if (result.status === 'sent') await paymentModel.markReceiptSent(paymentId);
    return result;
  } catch (error) {
    console.error(`Could not prepare the e-receipt: ${error.message}`);
    return { status: 'failed', to: null };
  }
}

async function verifyPayment(rawId) {
  const id = parseId(rawId);

  const result = await withTransaction(async (connection) => {
    const bookingId = await paymentModel.findBookingId(connection, id);
    if (!bookingId) throw new AppError('Payment not found.', 404);

    const booking = await bookingManagementModel.lockById(connection, bookingId);
    const payment = await paymentModel.findForUpdate(connection, id);

    if (payment.status !== 'Pending') {
      throw new AppError(`This payment was already ${payment.status.toLowerCase()}.`, 409);
    }
    if (!payment.proofUrl) {
      throw new AppError('A payment screenshot must be submitted before this payment can be verified.', 409);
    }
    if (!PAYABLE_STATUSES.includes(booking.status)) {
      throw new AppError('This booking has not been accepted, so its payment cannot be verified.', 409);
    }

    const totalCents = toCents(booking.totalAmount);
    const paidCents = toCents(booking.amountPaid);
    const amountCents = toCents(payment.amount);

    if (paidCents + amountCents > totalCents) {
      throw new AppError('This payment is more than the remaining balance of the booking. Reject it instead.', 409);
    }

    const paidAfter = paidCents + amountCents;
    const statusAfter = statusAfterPayment(booking.status, paidAfter, totalCents);

    await paymentModel.markVerified(connection, id);
    await bookingManagementModel.addToPaid(connection, bookingId, fromCents(amountCents));
    if (statusAfter !== booking.status) await bookingManagementModel.setStatus(connection, bookingId, statusAfter);

    let outcome = receiptEmailService.OUTCOME.RECEIVED;
    if (statusAfter !== booking.status) outcome = receiptEmailService.OUTCOME.CONFIRMED;
    else if (booking.status === BOOKING_STATUS.TO_PAY) outcome = receiptEmailService.OUTCOME.PARTIAL_DOWNPAYMENT;

    return { bookingId, outcome, bookingStatus: statusAfter, paidCents: paidAfter, totalCents };
  });

  const email = await sendReceipt({ paymentId: id, bookingId: result.bookingId, outcome: result.outcome });

  return {
    id,
    status: 'Verified',
    bookingStatus: result.bookingStatus,
    amountPaid: fromCents(result.paidCents),
    balance: fromCents(result.totalCents - result.paidCents),
    email,
  };
}

async function rejectPayment(rawId, rawReason) {
  const id = parseId(rawId);
  const reason = String(rawReason ?? '').trim();

  if (reason.length < MIN_REASON_LENGTH || reason.length > MAX_REASON_LENGTH) {
    const message = `Write a reason of ${MIN_REASON_LENGTH} to ${MAX_REASON_LENGTH} characters. The customer will see it.`;
    throw new AppError(message, 400, { reason: message });
  }

  await withTransaction(async (connection) => {
    const bookingId = await paymentModel.findBookingId(connection, id);
    if (!bookingId) throw new AppError('Payment not found.', 404);

    const booking = await bookingManagementModel.lockById(connection, bookingId);
    const payment = await paymentModel.findForUpdate(connection, id);

    if (payment.status !== 'Pending') {
      throw new AppError(`This payment was already ${payment.status.toLowerCase()}.`, 409);
    }

    await paymentModel.markRejected(connection, id, reason);
    await voucherRedemptionService.releaseIfNoActivePayment(connection, booking);
  });

  return { id, status: 'Rejected' };
}



module.exports = {
  getOverview,
  verifyPayment,
  rejectPayment,
  sendReceipt,
};