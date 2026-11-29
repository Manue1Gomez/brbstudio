const express = require('express');
const ctrl = require('../controllers/customerDashboardController');
const requireCustomer = require('../middleware/requireCustomer');
const { uploadSingleImage } = require('../config/upload');

const router = express.Router();

router.use(requireCustomer);
router.get('/bookings', ctrl.listBookings);
router.get('/bookings/:id/reschedule-availability', ctrl.getRescheduleAvailability);
router.get('/bookings/:id', ctrl.getBookingDetails);
router.delete('/bookings/:id', ctrl.cancelBooking);
router.post('/bookings/:id/payment', uploadSingleImage('proof'), ctrl.submitPayment);
router.post('/bookings/:id/quickpay', ctrl.startQuickPayPayment);
router.post('/bookings/:id/voucher', ctrl.applyVoucher);
router.post('/bookings/:id/reschedule', ctrl.requestReschedule);
router.get('/profile', ctrl.getProfile);
router.put('/profile', ctrl.updateProfile);
router.post('/profile/password', ctrl.changePassword);

module.exports = router;
