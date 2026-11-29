const express = require('express');
const paymentController = require('../controllers/paymentController');

const router = express.Router();

router.get('/overview', paymentController.getOverview);

module.exports = router;
