const service = require("../../services/tools/pengajuanSistemService");

const getMeta = async (req, res, next) => {
  try {
    const data = await service.getMeta(req.user);
    res.json(data);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    next(error);
  }
};

const getBrowseList = async (req, res, next) => {
  try {
    const data = await service.getBrowseList(req.query, req.user);
    res.json(data);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    next(error);
  }
};

const getExportDetail = async (req, res, next) => {
  try {
    const data = await service.getExportDetail(req.query, req.user);
    res.json(data);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    next(error);
  }
};

const getDetail = async (req, res, next) => {
  try {
    const data = await service.getDetail(req.params.nomor, req.user);
    res.json(data);
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    next(error);
  }
};

module.exports = {
  getMeta,
  getBrowseList,
  getExportDetail,
  getDetail,
};
