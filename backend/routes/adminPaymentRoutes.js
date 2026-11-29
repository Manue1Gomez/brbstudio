const express = require('express');
const paymentController = require('../controllers/paymentController');

const router = express.Router();

router.get('/overview', paymentController.getOverview);
router.post('/:id/verify', paymentController.verify);

module.exports = router;
