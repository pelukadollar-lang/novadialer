const express = require('express');
const router = express.Router();
const { authUserMiddleware } = require('../middleware/authUser');
const { isAdminUsername } = require('../config');

// GET /api/tools/ - Lista las herramientas disponibles
router.get('/', authUserMiddleware, (req, res) => {
  res.json({
    ok: true,
    tools: [
      {
        name: 'Bombardeo GovDelivery',
        description: 'Suscribe un correo múltiples veces al servicio de notificaciones.',
        endpoint: 'POST /api/tools/run-task'
      },
      {
        name: 'Cambio de Voz',
        description: 'Próximamente.',
        endpoint: null
      },
      {
        name: 'Grabación de Llamadas',
        description: 'Próximamente.',
        endpoint: null
      }
    ]
  });
});

// POST /api/tools/run-task - Ejecuta el loop de suscripción (solo admin)
router.post('/run-task', authUserMiddleware, async (req, res) => {
  if (!isAdminUsername(req.user.username)) {
    return res.status(403).json({ ok: false, message: 'Solo los administradores pueden ejecutar esta herramienta.' });
  }
  const { target, iterations } = req.body || {};
  if (!target || typeof target !== 'string') {
    return res.status(400).json({ ok: false, message: 'Campo "target" requerido (string)' });
  }
  if (!iterations || typeof iterations !== 'number' || iterations < 1 || iterations > 1000) {
    return res.status(400).json({ ok: false, message: 'Campo "iterations" requerido (número entre 1 y 1000)' });
  }

  const taskId = `task_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  console.log(`[tools/run-task] Iniciando ${taskId}: target="${target}", iterations=${iterations}`);

  // Respondemos inmediatamente al cliente
  res.json({ ok: true, message: 'Tarea iniciada en segundo plano.', taskId });

  // Ejecutamos el loop en segundo plano para no bloquear la respuesta
  (async () => {
    let axios, cheerio;
    try {
      axios = require('axios');
      cheerio = require('cheerio');
    } catch (e) {
      console.error('[tools/run-task] No se pudo cargar axios o cheerio:', e.message);
      return;
    }

    for (let i = 1; i <= iterations; i++) {
      try {
        console.log(`[${taskId}] — iteración ${i}/${iterations} — Obteniendo token CSRF...`);

        const targetUrl = 'https://service.govdelivery.com/accounts/usstatebpa/subscriber/new';
        const getResponse = await axios.get(targetUrl, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
        });

        const $ = cheerio.load(getResponse.data);
        const csrfToken = $('input[name="authenticity_token"]').val();
        const utf8 = $('input[name="utf8"]').val();

        if (!csrfToken) {
          throw new Error('No se pudo encontrar el token CSRF.');
        }

        console.log(`[${taskId}] — iteración ${i}/${iterations} — Enviando POST...`);

        const postResponse = await axios.post(targetUrl, new URLSearchParams({
          utf8: utf8 || '✓',
          authenticity_token: csrfToken,
          'subscriber[email]': target,
          'subscriber[topic_id]': 'USSTATEBPA_2',
          commit: 'Subscribe'
        }), {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            'Cookie': getResponse.headers['set-cookie']?.join('; ')
          },
          maxRedirects: 0,
          validateStatus: (status) => status < 400
        });

        if (postResponse.status === 302) {
          console.log(`[${taskId}] — iteración ${i}/${iterations} — ✅ Éxito.`);
        } else {
          console.log(`[${taskId}] — iteración ${i}/${iterations} — ⚠️ Código inesperado: ${postResponse.status}`);
        }

      } catch (error) {
        console.error(`[${taskId}] — iteración ${i}/${iterations} — ❌ Error: ${error.message}`);
      }

      // Delay entre iteraciones
      const delay = Math.floor(Math.random() * 2000) + 500;
      console.log(`[${taskId}] — iteración ${i}/${iterations} — Esperando ${delay}ms...`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
    console.log(`[tools/run-task] ${taskId} completado.`);
  })();
});

module.exports = router;