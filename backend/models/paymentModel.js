const { pool } = require('../config/db');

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

async function findByBooking(bookingId) {
  const [rows] = await pool.query(
    `SELECT ${PAYMENT_FIELDS} FROM payment p WHERE p.booking_id = ? ORDER BY p.submitted_at, p.payment_id`,
    [bookingId]
  );
  return rows;
}

module.exports = {
  findByBooking
};