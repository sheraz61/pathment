const Joi = require('joi');

/** The applicants export. `ids` is the page's filtered list; without it, everyone in the intake. */
const ids = Joi.array().items(Joi.string().uuid()).min(1).max(20000).unique()
  .messages({ 'array.min': 'Nobody matches. Choose at least one applicant' });
const columns = Joi.array().items(Joi.string().max(500)).max(1000);
const format = Joi.string().valid('xlsx', 'csv').default('xlsx');

module.exports = {
  cohortId: Joi.object({ id: Joi.string().uuid().required() }),
  exportPreview: Joi.object({ ids, columns, format }),
  exportFile: Joi.object({ ids, columns: columns.min(1).required().messages({ 'array.min': 'Choose at least one column' }), format }),
};
