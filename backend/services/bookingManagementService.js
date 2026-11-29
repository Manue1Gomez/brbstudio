const AppError = require('./appError');
const { pool, withTransaction } = require('../config/db');
const { BOOKING_STATUS } = require('../config/bookingStatus');
const {
  ONGOING_STATUSES,
  STATUS_TRANSITIONS,
  GROUP_BY_STATUS,
} = require('../config/bookingRules');
const bookingManagementModel = require('../models/bookingManagementModel');
const paymentModel = require('../models/paymentModel');
const { splitServices } = require('../models/bookingSql');
const { toCents, fromCents } = require('./money');
const { describePayment } = require('./paymentRules');
const { formatMinutes, formatTimeRange, isValidIsoDate, timeTextToMinutes, todayIso } = require('./timeHelper');
const { getScheduleDetails, canAdminEditSchedule } = require('./serviceScheduleRules');

const DEFAULT_PAGE_SIZE = 10;
const MAX_PAGE_SIZE = 50;
const MAX_SEARCH_LENGTH = 100;
const ALL_STATUSES = Object.values(BOOKING_STATUS);

const asText = (value) => String(value ?? '').trim();

function parseId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new AppError('Booking not found.', 404);
  return id;
}

function parsePositiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

function readListQuery(query) {
  const status = asText(query.status);
  const date = asText(query.date);
  const search = asText(query.search).slice(0, MAX_SEARCH_LENGTH);

  if (status && status !== 'all' && !ALL_STATUSES.includes(status)) {
    throw new AppError('Unknown booking status.', 400, { status: 'Unknown booking status.' });
  }
  if (date && !isValidIsoDate(date)) {
    throw new AppError('Date must be a valid YYYY-MM-DD value.', 400, { date: 'Enter a valid date.' });
  }

  return {
    filters: {
      search: search || null,
      serviceId: parsePositiveInteger(query.serviceId, null),
      date: date || null,
    },
    status: status && status !== 'all' ? status : null,
    page: parsePositiveInteger(query.page, 1),
    pageSize: Math.min(parsePositiveInteger(query.pageSize, DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE),
  };
}

function toListEntry(row) {
  const totalCents = toCents(row.totalAmount);
  const paidCents = toCents(row.amountPaid);

  return {
    id: row.id,
    reference: row.reference,
    customerName: row.customerName,
    customerEmail: row.customerEmail,
    services: splitServices(row.services),
    eventDate: row.eventDate,
    timeLabel: formatTimeRange(row.startMinutes, row.endMinutes),
    status: row.status,
    group: GROUP_BY_STATUS[row.status],
    totalAmount: fromCents(totalCents),
    amountPaid: fromCents(paidCents),
    paymentLabel: describePayment(totalCents, paidCents),
    pendingPayments: row.pendingPayments,
  };
}

async function listBookings(query = {}) {
  const { filters, status, page, pageSize } = readListQuery(query);

  const [rows, total, statusCounts] = await Promise.all([
    bookingManagementModel.findPage(filters, status, pageSize, (page - 1) * pageSize),
    bookingManagementModel.countFiltered(filters, status),
    bookingManagementModel.countByStatus(filters),
  ]);

  const counts = Object.fromEntries(ALL_STATUSES.map((name) => [name, 0]));
  statusCounts.forEach((row) => {
    counts[row.status] = row.total;
  });
  counts.all = Object.values(counts).reduce((sum, value) => sum + value, 0);

  return { bookings: rows.map(toListEntry), page, pageSize, total, counts };
}

function allowedStatusesFor(booking, today) {
  const paidCents = toCents(booking.amountPaid);

  return STATUS_TRANSITIONS[booking.status].filter((next) => {
    if (next === BOOKING_STATUS.PENDING || next === BOOKING_STATUS.REJECTED) return paidCents === 0;
    if (next === BOOKING_STATUS.COMPLETED) return booking.eventDate <= today;
    return true;
  });
}

function toPaymentEntry(row) {
  return {
    id: row.id,
    type: row.type,
    method: row.method,
    amount: Number(row.amount),
    status: row.status,
    referenceNumber: row.referenceNumber,
    proofUrl: row.proofUrl,
    rejectReason: row.rejectReason,
    note: row.note,
    recordedBy: row.recordedBy,
    submittedAt: row.submittedAt,
    reviewedAt: row.reviewedAt,
  };
}

async function getBookingDetails(rawId) {
  const id = parseId(rawId);
  const details = await bookingManagementModel.findDetails(id);
  if (!details) throw new AppError('Booking not found.', 404);

  const [services, payments] = await Promise.all([
    bookingManagementModel.findServices(id),
    paymentModel.findByBooking(id),
  ]);
  const { isWorkshop } = getScheduleDetails(services);

  const totalCents = toCents(details.totalAmount);
  const paidCents = toCents(details.amountPaid);

  return {
    id: details.id,
    reference: details.reference,
    status: details.status,
    group: GROUP_BY_STATUS[details.status],
    customer: {
      id: details.customerId,
      name: details.customerName,
      email: details.customerEmail,
      contactNumber: details.customerContact,
    },
    eventDate: details.eventDate,
    startTime: details.startTime,
    endTime: details.endTime,
    timeLabel: formatTimeRange(timeTextToMinutes(details.startTime), timeTextToMinutes(details.endTime)),
    eventAddress: details.eventAddress,
    services: services.map((service) => ({
      id: service.id,
      name: service.name,
      price: Number(service.price),
      durationHours: service.durationHours === null ? null : Number(service.durationHours),
    })),
    wholeDay: isWorkshop,
    voucherCode: details.voucherCode,
    subtotal: Number(details.subtotal),
    discountAmount: Number(details.discountAmount),
    totalAmount: fromCents(totalCents),
    amountPaid: fromCents(paidCents),
    balance: fromCents(totalCents - paidCents),
    paymentLabel: describePayment(totalCents, paidCents),
    createdAt: details.createdAt,
    canReschedule: canAdminEditSchedule(details.status, services),
    allowedStatuses: allowedStatusesFor(details, todayIso()),
    payments: payments.map(toPaymentEntry),
  };
}

module.exports = {
  listBookings,
  getBookingDetails
};
