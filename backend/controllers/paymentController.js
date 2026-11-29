const paymentService = require('../services/paymentService');
const sendError = require('./errorResponse');

async function getOverview(req, res, next) {
  try {
    res.json(await paymentService.getOverview());
  } catch (error) {
    next(error);
  }
}

module.exports = { getOverview };