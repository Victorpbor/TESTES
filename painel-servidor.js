// Painel WIN · servidor
// Fica ligado à API WebSocket da Cedro/Bleu o pregão inteiro, roda o mesmo motor de cálculo da página
// e entrega o estado completo + o fluxo ao vivo para quem abrir o painel (celular ou computador).
// Node 22 ou mais novo, sem dependências.
//
// Variáveis de ambiente:
//   PAINEL_SENHA  (opcional) senha que o painel pede para entrar (mínimo 8 caracteres);
//                 vazia ou ausente = painel aberto, sem senha: qualquer pessoa com o link vê e altera
//   CEDRO_KEY     (opcional) chave da Cedro; se não vier, digite no painel (fica só na memória)
//   PORT          porta HTTP (padrão 8080)
//   DATA_DIR      pasta para parâmetros e histórico de calibração (padrão ./dados)
//   CEDRO_URL     endereço WebSocket (padrão wss://cedro-api.bleu.com.br/v1/ws)
//   PAINEL_HTML   caminho do painel-win-tempo-real.html (padrão: ao lado deste arquivo, ou na pasta acima)
'use strict';
const http = require('http'), crypto = require('crypto'), fs = require('fs'), path = require('path'), vm = require('vm');

const PORT = +process.env.PORT || 8080;
const SENHA = process.env.PAINEL_SENHA || '';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'dados'));
const SEM_SENHA = !SENHA;
if (!SEM_SENHA && SENHA.length < 8) { console.error('PAINEL_SENHA precisa de pelo menos 8 caracteres (ou deixe vazia para abrir sem senha).'); process.exit(1); }
if (typeof WebSocket !== 'function') { console.error('Precisa do Node 22 ou mais novo (WebSocket nativo).'); process.exit(1); }
fs.mkdirSync(DATA_DIR, {recursive: true});

const htmlPath = process.env.PAINEL_HTML || [path.join(__dirname, 'painel-win-tempo-real.html'), path.join(__dirname, '..', 'painel-win-tempo-real.html')].find(p => fs.existsSync(p));
if (!htmlPath) { console.error('Não achei painel-win-tempo-real.html. Defina PAINEL_HTML.'); process.exit(1); }
const HTML = fs.readFileSync(htmlPath, 'utf8');
const SCRIPT = HTML.slice(HTML.indexOf('<script>') + 8, HTML.lastIndexOf('</script>'));
const PAGE = HTML.replace('<script>', `<script>window.__RELAY = true; window.__SEM_SENHA = ${SEM_SENHA};</script>\n<script>`);
const log = (...a) => console.log(new Date().toISOString(), ...a);

/* ---------- motor: o mesmo script da página, sem tela ---------- */
const storeFile = path.join(DATA_DIR, 'armazenamento.json');
let store = {}; try { store = JSON.parse(fs.readFileSync(storeFile, 'utf8')); } catch (e) {}
const localStorage = {
  getItem: k => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); try { fs.writeFileSync(storeFile + '.tmp', JSON.stringify(store)); fs.renameSync(storeFile + '.tmp', storeFile); } catch (e) { log('erro ao gravar', e.message); } },
  removeItem: k => { delete store[k]; localStorage.setItem('_', ''); },
};
const win = {__HEADLESS: true};
const ctx = vm.createContext({
  window: win, localStorage, document: {getElementById: () => null, addEventListener() {}, body: {classList: {toggle() {}}}},
  WebSocket, URL, Intl, Date, Math, JSON, console, setTimeout, clearTimeout, setInterval, clearInterval,
  location: {href: 'http://localhost/'},
});
vm.runInContext(SCRIPT, ctx, {filename: 'painel-win-tempo-real.html'});
const E = win.__painel;
if (process.env.CEDRO_URL) E.setCfg({url: process.env.CEDRO_URL});
const startKey = process.env.CEDRO_KEY || '';
if (startKey) E.setKey(startKey);

/* ---------- espectadores ---------- */
const viewers = new Set();
function frame(str) { const b = Buffer.from(str); let h; if (b.length < 126) h = Buffer.from([0x81, b.length]); else if (b.length < 65536) { h = Buffer.alloc(4); h[0] = 0x81; h[1] = 126; h.writeUInt16BE(b.length, 2); } else { h = Buffer.alloc(10); h[0] = 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(b.length), 2); } return Buffer.concat([h, b]); }
function send(v, str) {
  if (v.dead) return;
  if (v.sock.writableLength > 32 * 1024 * 1024) { log('espectador lento, desconectando'); kill(v, 4002); return; } // ele pega o estado de novo ao voltar
  v.sock.write(frame(str));
}
function kill(v, code) { if (v.dead) return; v.dead = true; viewers.delete(v); try { const c = Buffer.alloc(2); c.writeUInt16BE(code || 1000); v.sock.write(Buffer.concat([Buffer.from([0x88, 2]), c])); v.sock.end(); } catch (e) {} setTimeout(() => v.sock.destroy(), 1000); }
const sameSecret = (a, b) => { const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest(); return crypto.timingSafeEqual(x, y); };
let fails = 0, failUntil = 0;

function onViewerMsg(v, m) {
  if (!v.auth) {
    if (m.kind !== 'relay.auth') return kill(v, 4001);
    if (!SEM_SENHA && (Date.now() < failUntil || !sameSecret(m.senha || '', SENHA))) { fails++; if (fails >= 5) { failUntil = Date.now() + 60000; fails = 0; } log('senha recusada'); return kill(v, 4001); }
    fails = 0; v.auth = true; viewers.add(v); log('espectador entrou', viewers.size);
    send(v, E.snapshot()); // estado inteiro do pregão; daqui em diante, as mensagens ao vivo
    return;
  }
  if (m.kind === 'relay.key') {
    const k = String(m.key || '').trim(); if (!k) return;
    E.setKey(k); log('chave da Cedro recebida pelo painel; reconectando');
    { const p = spParts(); dayOpened = `${p.year}-${p.month}-${p.day}`; }
    E.connect(); broadcastState();
  } else if (m.kind === 'relay.cfg' && m.cfg && typeof m.cfg === 'object') {
    const c = m.cfg, old = E.CFG, keys = ['main', 'next', 'ind', 'basket', 'mode'];
    const clean = {names: String(c.names ?? old.names), varejo: String(c.varejo ?? old.varejo), p: {}};
    for (const k of keys) clean[k] = String(c[k] ?? old[k]).slice(0, 300);
    for (const [k, v] of Object.entries(c.p || {})) if (k in old.p && Number.isFinite(+v)) clean.p[k] = +v;
    const changed = keys.some(k => clean[k] !== old[k]);
    E.setCfg(clean); log('parâmetros alterados pelo painel', changed ? '(ativos mudaram: reconectando)' : '');
    if (changed && E.hasKey()) { E.saveHist(); E.connect(); }
    broadcastState();
  }
}
function broadcastState() { const s = E.snapshot(); for (const v of viewers) send(v, s); }

// cada mensagem da Cedro: o motor já processou; repassa igual para os espectadores
win.__tap = (c, m, ts) => {
  if (m && m.kind === 'pong') return;
  if (!viewers.size) return;
  const s = E.enc({kind: 'relay.msg', c, ts, m});
  for (const v of viewers) send(v, s);
};
setInterval(() => { if (!viewers.size) return; const s = E.statusMsg(); for (const v of viewers) send(v, s); }, 1000);

/* ---------- dia novo: estado zerado antes da abertura ---------- */
const spParts = () => Object.fromEntries(new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'}).formatToParts(new Date()).map(p => [p.type, p.value]));
let dayOpened = '';
setInterval(() => {
  const p = spParts(), day = `${p.year}-${p.month}-${p.day}`;
  if (!E.hasKey()) return;
  if (+p.hour >= 8 && day !== dayOpened) { dayOpened = day; log('novo pregão', day, ': zerando e reconectando'); E.saveHist(); E.connect(); broadcastState(); }
}, 30000);
if (startKey) { const p = spParts(); dayOpened = `${p.year}-${p.month}-${p.day}`; E.connect(); }

/* ---------- HTTP ---------- */
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/' || u.pathname === '/index.html') {
    res.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer'});
    return res.end(PAGE);
  }
  if (u.pathname === '/saude') {
    const S = E.S, main = S.conns.main;
    res.writeHead(200, {'content-type': 'application/json'});
    return res.end(JSON.stringify({ok: true, temChave: E.hasKey(), conexaoPrincipal: main ? main.state : 'nenhuma', ultimoNegocio: S.lastTradeAt ? new Date(S.lastTradeAt).toISOString() : null, espectadores: viewers.size}));
  }
  res.writeHead(404); res.end();
});
srv.on('upgrade', (req, sock) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname !== '/ws' || !req.headers['sec-websocket-key']) { sock.end('HTTP/1.1 404 Not Found\r\n\r\n'); return; }
  const acc = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acc}\r\n\r\n`);
  sock.setNoDelay(true);
  const v = {sock, buf: Buffer.alloc(0), auth: false, dead: false, frag: []};
  const authTimer = setTimeout(() => { if (!v.auth) kill(v, 4001); }, 10000);
  sock.on('data', d => {
    v.buf = Buffer.concat([v.buf, d]);
    if (v.buf.length > 1 << 20) return kill(v, 1009);
    while (v.buf.length >= 2) {
      const fin = v.buf[0] & 128, op = v.buf[0] & 15; let len = v.buf[1] & 127, off = 2;
      if (len === 126) { if (v.buf.length < 4) return; len = v.buf.readUInt16BE(2); off = 4; } else if (len === 127) { if (v.buf.length < 10) return; len = Number(v.buf.readBigUInt64BE(2)); off = 10; }
      const masked = v.buf[1] & 128; if (v.buf.length < off + (masked ? 4 : 0) + len) return;
      const mask = masked ? v.buf.subarray(off, off + 4) : null; off += masked ? 4 : 0;
      const p = Buffer.from(v.buf.subarray(off, off + len)); if (mask) for (let i = 0; i < p.length; i++) p[i] ^= mask[i & 3];
      v.buf = v.buf.subarray(off + len);
      if (op === 8) { clearTimeout(authTimer); return kill(v, 1000); }
      if (op === 9) { sock.write(Buffer.concat([Buffer.from([0x8A, p.length]), p])); continue; }
      if (op === 1 || op === 0) {
        v.frag.push(p); if (!fin) continue;
        const txt = Buffer.concat(v.frag).toString(); v.frag = [];
        let m; try { m = JSON.parse(txt); } catch (e) { continue; }
        if (m && m.kind === 'ping') { send(v, '{"kind":"pong"}'); continue; }
        try { onViewerMsg(v, m); } catch (e) { log('erro', e.message); }
      }
    }
  });
  const gone = () => { clearTimeout(authTimer); if (!v.dead) { v.dead = true; viewers.delete(v); } };
  sock.on('close', gone); sock.on('error', gone);
});
srv.listen(PORT, () => log(`Painel WIN servidor na porta ${PORT}. Dados em ${DATA_DIR}. ${SEM_SENHA ? 'SEM SENHA: qualquer pessoa com o link entra. ' : ''}${startKey ? 'Chave da Cedro pela variável de ambiente.' : 'Sem chave: digite no painel.'}`));
process.on('SIGTERM', () => { try { E.saveHist(); } catch (e) {} process.exit(0); });
process.on('SIGINT', () => { try { E.saveHist(); } catch (e) {} process.exit(0); });
