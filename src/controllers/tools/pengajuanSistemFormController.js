const service = require("../../services/tools/pengajuanSistemFormService");

const handle = (fn) => async (req, res, next) => {
  try {
    const data = await fn(req);
    res.json(data);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    next(error);
  }
};

module.exports = {
  searchMenus: handle((req) => service.searchMenus(req.query)),
  getPicEdpList: handle(() => service.getPicEdpList()),
  getFormData: handle((req) => service.getFormData(req.params.nomor, req.user)),
  createDraft: async (req, res, next) => {
    try {
      const data = await service.createDraft(req.body, req.user);
      res.status(201).json(data);
    } catch (error) {
      if (error.statusCode) {
        return res.status(error.statusCode).json({ message: error.message });
      }
      next(error);
    }
  },
  updateDraft: handle((req) =>
    service.updateDraft(req.params.nomor, req.body, req.user),
  ),
  submitDraft: handle((req) =>
    service.submitDraft(req.params.nomor, req.body, req.user),
  ),
  cancelItem: handle((req) =>
    service.cancelItem(req.params.nomor, req.params.dtlId, req.body, req.user),
  ),
  auditDecisions: handle((req) =>
    service.auditDecisions(req.params.nomor, req.body, req.user),
  ),
  updateEdp: handle((req) =>
    service.updateEdp(req.params.nomor, req.params.dtlId, req.body, req.user),
  ),
  uploadLampiran: handle((req) =>
    service.uploadLampiran(
      req.params.nomor,
      req.params.dtlId,
      req.body?.tipe,
      req.files,
      req.user,
    ),
  ),
  deleteLampiran: handle((req) =>
    service.deleteLampiran(req.params.nomor, req.params.lampiranId, req.user),
  ),
  duplicateToDraft: async (req, res, next) => {
    try {
      const data = await service.duplicateToDraft(req.params.nomor, req.user);
      res.status(201).json(data);
    } catch (error) {
      if (error.statusCode) {
        return res.status(error.statusCode).json({ message: error.message });
      }
      next(error);
    }
  },
};
