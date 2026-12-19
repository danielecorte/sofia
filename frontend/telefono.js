// Chiosco: scrivere un campo dal telefono. Sul touch le chiavi e i token (100 e più caratteri) non si copiano a mano:
// sullo schermo compare un codice QR, il telefono apre una paginetta sulla rete di casa, ci incolla il testo e lo manda.
//  - un solo campo alla volta, un indirizzo con un codice a caso (128 bit) che vale una volta sola;
//  - il server ascolta solo finché la finestra col QR è aperta (al massimo 10 minuti), poi si chiude;
//  - è HTTP semplice sulla rete di casa: il testo passa in chiaro sul Wi-Fi di casa (come quando lo si scrive a un PC).
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const QRCode = require('qrcode');

const MAX_BODY = 16 * 1024;
const TIMEOUT_MS = 10 * 60 * 1000;

let session = null; // { server, token, timer, onValue }

// L'indirizzo IPv4 della rete di casa (Wi-Fi o cavo); il nome .local il telefono spesso non lo risolve.
function lanAddress() {
  const all = Object.entries(os.networkInterfaces())
    .flatMap(([name, addrs]) => (addrs || []).map((a) => ({ name, ...a })))
    .filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'));
  const real = all.filter((a) => !/^(docker|br-|veth|virbr|tun|tap|wg)/.test(a.name));
  return (real[0] || all[0])?.address || null;
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function page(label, secret, body) {
  return `<!DOCTYPE html><html lang="it"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'self'">
<meta name="referrer" content="no-referrer">
<title>sofIA</title>
<style>
body{margin:0;font:17px/1.45 system-ui,sans-serif;background:#fbf7fa;color:#2b2330}
header{background:#e0457b;color:#fff;padding:16px 20px}header h1{margin:0;font-size:20px}
main{padding:20px}label{display:block;font-weight:600;margin-bottom:8px}
textarea{box-sizing:border-box;width:100%;min-height:120px;font:16px ui-monospace,monospace;padding:10px;
border:1px solid #cdbfc8;border-radius:8px;word-break:break-all}
button{margin-top:14px;width:100%;font:inherit;font-weight:600;padding:12px;border:0;border-radius:10px;background:#e0457b;color:#fff}
p{color:#6b5d66}.ok{font-size:20px;color:#2b7a3d}
</style></head><body><header><h1>sofIA</h1></header><main>${body || `
<form method="post" autocomplete="off">
<label for="v">${esc(label)}</label>
<textarea id="v" name="v" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="8000"
 placeholder="Incolla qui"></textarea>
<button type="submit">Manda a sofIA</button>
</form>
<p>${secret ? 'Il testo va solo al chiosco, sulla rete di casa.' : 'Il testo compare nel campo sullo schermo di sofIA.'}</p>`}
</main></body></html>`;
}

function stop() {
  if (!session) return;
  clearTimeout(session.timer);
  session.server.close();
  session.server.closeAllConnections?.();
  const { onClose } = session;
  session = null;
  onClose?.();
}

// Apre la pagina per un campo. onValue(testo) quando arriva, onClose() quando la sessione finisce (anche per tempo).
async function start({ label, secret }, onValue, onClose) {
  stop();
  const host = lanAddress();
  if (!host) throw new Error('Il chiosco non è collegato alla rete di casa.');
  const token = crypto.randomBytes(16).toString('hex');
  const path = `/${token}`;
  const title = String(label || 'Testo').slice(0, 80);

  const server = http.createServer((req, res) => {
    const send = (code, html) => {
      res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
    };
    if (req.url !== path) return send(404, page('', false, '<p>Questa pagina non c\'è più. Inquadra di nuovo il codice sullo schermo.</p>'));
    if (req.method === 'GET') return send(200, page(title, !!secret));
    if (req.method !== 'POST') return send(405, '');
    let body = '';
    let tooBig = false;
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > MAX_BODY) { tooBig = true; req.destroy(); }
    });
    req.on('end', () => {
      if (tooBig || !session || session.token !== token) return;
      const value = (new URLSearchParams(body).get('v') || '').trim();
      if (!value) return send(200, page(title, !!secret));
      send(200, page('', false, '<p class="ok">Fatto ✓</p><p>sofIA l\'ha ricevuto: puoi chiudere questa pagina.</p>'));
      const cb = session.onValue;
      setTimeout(stop, 500); // lascia partire la risposta
      cb(value);
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '0.0.0.0', resolve);
  });
  session = { server, token, onValue, onClose, timer: setTimeout(stop, TIMEOUT_MS) };
  const url = `http://${host}:${server.address().port}${path}`;
  const qr = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  return { url, qr };
}

// ------------------------------------------------------------------ file da scaricare sul telefono
// Un documento creato da sofIA: il QR porta a una paginetta con il pulsante per scaricarlo. Un file alla volta,
// indirizzo con un codice a caso, valido 15 minuti (anche per più telefoni), poi il server si chiude.
const fs = require('fs');
const pathMod = require('path');
const MIME = {
  '.pdf': 'application/pdf', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.csv': 'text/csv; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.html': 'text/html; charset=utf-8', '.ics': 'text/calendar; charset=utf-8', '.json': 'application/json',
};
let offer = null; // { server, timer }

function stopOffer() {
  if (!offer) return;
  clearTimeout(offer.timer);
  offer.server.close();
  offer.server.closeAllConnections?.();
  offer = null;
}

async function offerFile(file) {
  stopOffer();
  const host = lanAddress();
  if (!host) throw new Error('Il chiosco non è collegato alla rete di casa.');
  const token = crypto.randomBytes(16).toString('hex');
  const name = pathMod.basename(file);
  const ext = pathMod.extname(name).toLowerCase();
  const server = http.createServer((req, res) => {
    if (req.url === `/${token}`) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(page('', false, `<p style="font-size:19px;color:#2b2330;word-break:break-all"><b>${esc(name)}</b></p>
<a href="/${token}/${encodeURIComponent(name)}" download style="display:block;text-align:center;text-decoration:none;
font-weight:600;padding:14px;border-radius:10px;background:#e0457b;color:#fff">Scarica</a>
<p>Il file arriva dal chiosco di sofIA, sulla rete di casa.</p>`));
    }
    if (req.url === `/${token}/${encodeURIComponent(name)}`) {
      fs.stat(file, (err, st) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-store',
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        });
        fs.createReadStream(file).pipe(res);
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(page('', false, '<p>Questo link non vale più. Chiedi di nuovo il file a sofIA.</p>'));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '0.0.0.0', resolve);
  });
  offer = { server, timer: setTimeout(stopOffer, 15 * 60 * 1000) };
  const url = `http://${host}:${server.address().port}/${token}`;
  const qr = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  return { url, qr, name };
}

module.exports = { start, stop, offerFile, stopOffer };
