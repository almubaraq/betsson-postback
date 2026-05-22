const express = require('express');
const axios = require('axios');
const crypto = require('crypto');
const app = express();

app.use(express.json());

const PORT = process.env.PORT || 3000;
const META_PIXEL_ID = process.env.META_PIXEL_ID || '';
const META_ACCESS_TOKEN = process.env.META_ACCESS_TOKEN || '';
const BEMOB_POSTBACK_URL = process.env.BEMOB_POSTBACK_URL || '';
const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'changeme';

// In-memory store (persists until server restarts)
const conversions = [];
const stats = { registrations: 0, deposits: 0, totalPayout: 0 };

// ─── POSTBACK ENDPOINT ────────────────────────────────────────────────────────
// Betsson will call:
//   /postback?clickid=%%payload%%&event=registration
//   /postback?clickid=%%payload%%&event=deposit&payout=50
app.get('/postback', async (req, res) => {
  const { clickid, event, payout = 0 } = req.query;

  if (!clickid || !event) {
    return res.status(400).send('Missing required parameters: clickid, event');
  }

  const conversion = {
    id: crypto.randomUUID(),
    clickid,
    event,
    payout: parseFloat(payout),
    timestamp: new Date().toISOString(),
    bemob_status: 'pending',
    meta_status: 'pending',
  };

  conversions.unshift(conversion); // newest first
  if (conversions.length > 500) conversions.pop(); // keep last 500

  // Update stats
  if (event === 'registration') stats.registrations++;
  if (event === 'deposit') {
    stats.deposits++;
    stats.totalPayout += parseFloat(payout);
  }

  console.log(`[POSTBACK] ${new Date().toISOString()} | Event: ${event} | ClickID: ${clickid} | Payout: ${payout}`);

  // ── Forward to BeMob ────────────────────────────────────────────────────────
  if (BEMOB_POSTBACK_URL) {
    try {
      const bemobUrl = BEMOB_POSTBACK_URL
        .replace('{clickid}', encodeURIComponent(clickid))
        .replace('{cid}', encodeURIComponent(clickid))
        .replace('{payout}', payout);
      await axios.get(bemobUrl, { timeout: 5000 });
      conversion.bemob_status = 'sent';
      console.log(`[BEMOB] Forwarded successfully`);
    } catch (err) {
      conversion.bemob_status = 'failed';
      console.error(`[BEMOB] Error: ${err.message}`);
    }
  } else {
    conversion.bemob_status = 'not configured';
  }

  // ── Forward to Meta CAPI ────────────────────────────────────────────────────
  if (META_PIXEL_ID && META_ACCESS_TOKEN) {
    try {
      const metaEventName = event === 'registration' ? 'CompleteRegistration' : 'Purchase';
      const payload = {
        data: [{
          event_name: metaEventName,
          event_time: Math.floor(Date.now() / 1000),
          action_source: 'website',
          custom_data: {
            currency: 'USD',
            value: parseFloat(payout),
          },
          user_data: {
            fbc: clickid.startsWith('fb') ? clickid : undefined,
          },
        }],
        access_token: META_ACCESS_TOKEN,
      };

      await axios.post(
        `https://graph.facebook.com/v18.0/${META_PIXEL_ID}/events`,
        payload,
        { timeout: 8000 }
      );
      conversion.meta_status = 'sent';
      console.log(`[META CAPI] Event "${metaEventName}" sent successfully`);
    } catch (err) {
      conversion.meta_status = 'failed';
      console.error(`[META CAPI] Error: ${err.response?.data?.error?.message || err.message}`);
    }
  } else {
    conversion.meta_status = 'not configured';
  }

  res.status(200).send('OK');
});

// ─── DASHBOARD ────────────────────────────────────────────────────────────────
app.get('/dashboard', (req, res) => {
  const { password } = req.query;
  if (password !== DASHBOARD_PASSWORD) {
    return res.status(401).send(`
      <html><body style="font-family:sans-serif;padding:40px;background:#0f0f0f;color:#fff">
        <h2>🔒 Dashboard Login</h2>
        <form>
          <input type="password" name="password" placeholder="Enter password" 
            style="padding:10px;border-radius:6px;border:1px solid #333;background:#1a1a1a;color:#fff;width:250px"/>
          <button type="submit" 
            style="margin-left:10px;padding:10px 20px;background:#4f46e5;color:#fff;border:none;border-radius:6px;cursor:pointer">
            Login
          </button>
        </form>
      </body></html>
    `);
  }

  const rows = conversions.map(c => `
    <tr>
      <td>${new Date(c.timestamp).toLocaleString()}</td>
      <td><span class="badge ${c.event === 'deposit' ? 'badge-green' : 'badge-blue'}">${c.event}</span></td>
      <td>${c.clickid}</td>
      <td>$${c.payout.toFixed(2)}</td>
      <td><span class="badge ${c.bemob_status === 'sent' ? 'badge-green' : c.bemob_status === 'failed' ? 'badge-red' : 'badge-gray'}">${c.bemob_status}</span></td>
      <td><span class="badge ${c.meta_status === 'sent' ? 'badge-green' : c.meta_status === 'failed' ? 'badge-red' : 'badge-gray'}">${c.meta_status}</span></td>
    </tr>
  `).join('');

  res.send(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>Betsson Postback Dashboard</title>
      <meta charset="UTF-8"/>
      <meta name="viewport" content="width=device-width, initial-scale=1"/>
      <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #0f0f0f; color: #e5e5e5; padding: 24px; }
        h1 { font-size: 22px; margin-bottom: 24px; color: #fff; }
        .stats { display: flex; gap: 16px; margin-bottom: 28px; flex-wrap: wrap; }
        .card { background: #1a1a1a; border: 1px solid #2a2a2a; border-radius: 10px; padding: 20px 28px; min-width: 160px; }
        .card .label { font-size: 12px; color: #888; text-transform: uppercase; letter-spacing: 0.5px; }
        .card .value { font-size: 28px; font-weight: 700; margin-top: 6px; color: #fff; }
        .card .value.green { color: #34d399; }
        .card .value.blue { color: #60a5fa; }
        .card .value.purple { color: #a78bfa; }
        table { width: 100%; border-collapse: collapse; background: #1a1a1a; border-radius: 10px; overflow: hidden; }
        th { background: #222; color: #888; font-size: 12px; text-transform: uppercase; letter-spacing: 0.5px; padding: 12px 16px; text-align: left; }
        td { padding: 12px 16px; border-top: 1px solid #2a2a2a; font-size: 13px; }
        tr:hover td { background: #222; }
        .badge { padding: 3px 10px; border-radius: 999px; font-size: 11px; font-weight: 600; text-transform: uppercase; }
        .badge-green { background: #064e3b; color: #34d399; }
        .badge-blue { background: #1e3a5f; color: #60a5fa; }
        .badge-red { background: #450a0a; color: #f87171; }
        .badge-gray { background: #2a2a2a; color: #888; }
        .empty { text-align: center; padding: 48px; color: #555; }
        .refresh { margin-bottom: 16px; }
        .refresh a { color: #4f46e5; text-decoration: none; font-size: 13px; }
      </style>
    </head>
    <body>
      <h1>🎯 Betsson Postback Dashboard</h1>

      <div class="stats">
        <div class="card">
          <div class="label">Total Events</div>
          <div class="value">${conversions.length}</div>
        </div>
        <div class="card">
          <div class="label">Registrations</div>
          <div class="value blue">${stats.registrations}</div>
        </div>
        <div class="card">
          <div class="label">Deposits (FTD)</div>
          <div class="value green">${stats.deposits}</div>
        </div>
        <div class="card">
          <div class="label">Total Payout</div>
          <div class="value purple">$${stats.totalPayout.toFixed(2)}</div>
        </div>
      </div>

      <div class="refresh"><a href="?password=${password}">↻ Refresh</a></div>

      <table>
        <thead>
          <tr>
            <th>Time</th>
            <th>Event</th>
            <th>Click ID</th>
            <th>Payout</th>
            <th>BeMob</th>
            <th>Meta CAPI</th>
          </tr>
        </thead>
        <tbody>
          ${rows || `<tr><td colspan="6" class="empty">No conversions yet. Waiting for Betsson postbacks...</td></tr>`}
        </tbody>
      </table>
    </body>
    </html>
  `);
});

// ─── HEALTH CHECK ─────────────────────────────────────────────────────────────
app.get('/', (req, res) => {
  res.json({ status: 'running', uptime: process.uptime().toFixed(0) + 's' });
});

app.listen(PORT, () => {
  console.log(`✅ Betsson Postback Server running on port ${PORT}`);
  console.log(`📊 Dashboard: /dashboard?password=${DASHBOARD_PASSWORD}`);
});
