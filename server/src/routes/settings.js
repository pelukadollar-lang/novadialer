const express = require('express');
const router = express.Router();
const { DEFAULT_SIP_SERVER } = require('../config');
const { authUserMiddleware } = require('../middleware/authUser');

router.use(authUserMiddleware);

// MVP: settings “mock” (luego lo guardamos en DB)
router.get('/', (req, res) => {
  res.json({
    ok: true,
    settings: {
      sip: {
        host: DEFAULT_SIP_SERVER || 'sip.tu-dominio.com',
        defaultServer: DEFAULT_SIP_SERVER || '',
        username: req.user.username,
        password: '••••••••',
      },
      dialer: { timezone: 'America/Santo_Domingo', language: 'es' },
      security: { twoFactor: false },
    },
  });
});

module.exports = router;

