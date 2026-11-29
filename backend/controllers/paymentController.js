const paymentService = require('../services/paymentService');
const sendError = require('./errorResponse');

async function getOverview(req, res, next) {
  try {
    res.json(await paymentService.getOverview());
  } catch (error) {
    next(error);
  }
}

async function verify(req, res, next) {
  try {
    res.json(await paymentService.verifyPayment(req.params.id));
  } catch (error) {
    sendError(error, res, next);
  }
}

module.exports = { getOverview, verify };