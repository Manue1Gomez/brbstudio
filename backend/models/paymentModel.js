const { pool } = require('../config/db');
const { findMissingColumnProblems } = require('../config/schemaCheck');
const {
  REFERENCE,
  CLIENT_NAME,
  START_MINUTES,
  END_MINUTES,
  SERVICES_SUBQUERY,
  PENDING_PAYMENTS_SUBQUERY,
} = require('./bookingSql');

const REQUIRED_COLUMNS = [
  'payment_id',
  'booking_id',
  'payment_type',
  'amount',
  'method',
  'reference_number',
  'proof_path',
  'status',
  'reject_reason',
  'note',
  'recorded_by',
  'submitted_at',
  'reviewed_at',
  'receipt_sent_at',
];

const PAYMENT_FIELDS = `p.payment_id AS id,
                        p.booking_id AS bookingId,
                        p.payment_type AS type,
                        p.amount AS amount,
                        p.method AS method,
                        p.reference_number AS referenceNumber,
                        p.proof_path AS proofUrl,
                        p.status AS status,
                        p.reject_reason AS rejectReason,
                        p.note AS note,
                        p.recorded_by AS recordedBy,
                        DATE_FORMAT(p.submitted_at, '%Y-%m-%d %H:%i:%s') AS submittedAt,
                        DATE_FORMAT(p.reviewed_at, '%Y-%m-%d %H:%i:%s') AS reviewedAt`;

async function findPendingForReview() {
  const [rows] = await pool.query(
    `SELECT ${PAYMENT_FIELDS},
            ${REFERENCE} AS reference,
            ${CLIENT_NAME} AS customerName,
            c.email AS customerEmail,
            ${SERVICES_SUBQUERY} AS services,
            b.total_amount AS totalAmount,
            b.amount_paid AS amountPaid
       FROM payment p
       JOIN booking b ON b.booking_id = p.booking_id
       JOIN customer c ON c.customer_id = b.customer_id
       WHERE p.status = 'Pending'
         AND p.proof_path IS NOT NULL
      ORDER BY p.submitted_at, p.payment_id`
  );
  return rows;
}

async function findBookingId(connection, id) {
  const [[row]] = await connection.query('SELECT booking_id AS bookingId FROM payment WHERE payment_id = ?', [id]);
  return row ? row.bookingId : null;
}

async function findForUpdate(connection, id) {
  const [[row]] = await connection.query(
    `SELECT ${PAYMENT_FIELDS} FROM payment p WHERE p.payment_id = ? FOR UPDATE`,
    [id]
  );
  return row || null;
}

async function markVerified(connection, id) {
  await connection.query("UPDATE payment SET status = 'Verified', reviewed_at = NOW() WHERE payment_id = ?", [id]);
}

async function markRejected(connection, id, reason) {
  await connection.query(
    "UPDATE payment SET status = 'Rejected', reject_reason = ?, reviewed_at = NOW() WHERE payment_id = ?",
    [reason, id]
  );
}

async function markReceiptSent(id) {
  await pool.query('UPDATE payment SET receipt_sent_at = NOW() WHERE payment_id = ?', [id]);
}

async function verifySchema() {
  const { problems } = await findMissingColumnProblems('payment', REQUIRED_COLUMNS);

  if (problems.length > 0) problems.push('Run database/payment_table.sql in phpMyAdmin to fix this.');
  return problems;
}

module.exports = {
  findPendingForReview,
  findBookingId,
  findForUpdate,
  markVerified,
  markRejected,
  markReceiptSent,
  verifySchema,
};