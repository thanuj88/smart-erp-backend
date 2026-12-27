const { buildExport } = require('../services/exportService');

const downloadExport = async (req, res) => {
  try {
    const { filename, csv } = await buildExport(req.params.type, {
      tenantId: req.user.tenantId,
      user: req.user,
      query: req.query,
    });
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    });
    res.send(csv);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Export error:', error);
    res.status(500).json({ error: 'Server error' });
  }
};

module.exports = { downloadExport };
