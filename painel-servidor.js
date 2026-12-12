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
//   CEDRO_SEM_CHAVE  1 = a API aceita conexão sem chave (servidor dela sem WS_AUTH_KEY); liga sem pedir chave
//   PREGAO_ABRE / PREGAO_FECHA  horário em que o servidor fica ligado à Cedro, hora de Brasília (padrão 08:40 e 18:50);
//                 fora disso, em fim de semana e nos feriados, desliga da Cedro e o painel mostra "pregão fechado"
//   PREGAO_FERIADOS  datas sem pregão além das que já vêm no arquivo (calendário B3 dez/2026 e 2027), formato 2026-12-24
//   CONTRATO_AUTO    1 (padrão) = escolhe sozinho o WIN e o IND vigentes e o próximo, e rola depois do vencimento; 0 = usa o que estiver salvo
//   ROLAGEM_DIAS     quantos dias úteis antes do vencimento passar para o próximo contrato (padrão 0: troca no dia seguinte ao vencimento)
//   PAINEL_TRAVADO   1 = ninguém muda parâmetros, contratos nem chave pelo painel; 0 = muda. Padrão: travado quando não há senha
//   PAINEL_CFG       JSON aplicado ao ligar, ex.: {"basket":"PETR4, VALE3","p":{"gapMaxPct":2}} (é assim que se muda parâmetro com o painel travado)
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
const SEM_CHAVE = process.env.CEDRO_SEM_CHAVE === '1';
E.setSemChave(SEM_CHAVE);
const pronto = () => E.hasKey() || SEM_CHAVE;
const TRAVADO = process.env.PAINEL_TRAVADO ? process.env.PAINEL_TRAVADO === '1' : SEM_SENHA;

// limpa e aplica uma configuração (do painel ou de PAINEL_CFG); devolve true se os ativos mudaram
const CFG_KEYS = ['main', 'next', 'ind', 'basket', 'mode'];
function aplicaCfg(c) {
  const old = E.CFG, clean = {names: String(c.names ?? old.names), varejo: String(c.varejo ?? old.varejo), p: {}};
  for (const k of CFG_KEYS) clean[k] = String(c[k] ?? old[k]).slice(0, 300);
  for (const k of ['main', 'next', 'ind']) clean[k] = clean[k].trim().toUpperCase();
  for (const [k, v] of Object.entries(c.p || {})) if (k in old.p && Number.isFinite(+v)) clean.p[k] = +v;
  const changed = CFG_KEYS.some(k => clean[k] !== old[k]);
  E.setCfg(clean); return changed;
}
if (process.env.PAINEL_CFG) { try { aplicaCfg(JSON.parse(process.env.PAINEL_CFG)); log('PAINEL_CFG aplicado'); } catch (e) { log('PAINEL_CFG inválido, ignorado:', e.message); } }

const PAGE = HTML.replace('<script>', `<script>window.__RELAY = true; window.__SEM_SENHA = ${SEM_SENHA}; window.__TRAVADO = ${TRAVADO};</script>\n<script>`);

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
  if (TRAVADO && (m.kind === 'relay.key' || m.kind === 'relay.cfg')) { log('painel travado: alteração recusada'); return send(v, E.enc({kind: 'relay.err', message: 'painel travado: parâmetros, contratos e chave só mudam no servidor'})); }
  if (m.kind === 'relay.key') {
    const k = String(m.key || '').trim(); if (!k) return;
    E.setKey(k); log('chave da Cedro recebida pelo painel; reconectando');
    agenda(true); broadcastState();
  } else if (m.kind === 'relay.cfg' && m.cfg && typeof m.cfg === 'object') {
    const changed = aplicaCfg(m.cfg); log('parâmetros alterados pelo painel', changed ? '(ativos mudaram: reconectando)' : '');
    if (changed && ligado) { E.saveHist(); E.connect(); }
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

/* ---------- horário do pregão: liga à Cedro só em dia útil, entre PREGAO_ABRE e PREGAO_FECHA ---------- */
const hm = (v, d) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || '').trim()); return m ? (+m[1]) * 60 + (+m[2]) : d; };
const ABRE = hm(process.env.PREGAO_ABRE, 8 * 60 + 40), FECHA = hm(process.env.PREGAO_FECHA, 18 * 60 + 50);
// dias úteis sem pregão, do calendário da B3 (notícia de 02/12/2026 e Ofício Circular 057/2026-VNC)
const FERIADOS_B3 = ['2026-12-24', '2026-12-25', '2026-12-31', '2027-01-01', '2027-02-08', '2027-02-09', '2027-03-26', '2027-04-21', '2027-05-27', '2027-09-07', '2027-10-12', '2027-11-02', '2027-11-15', '2027-12-24', '2027-12-31'];
const FERIADOS = new Set([...FERIADOS_B3, ...String(process.env.PREGAO_FERIADOS || '').split(/[,;\s]+/).filter(Boolean)]);
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const spParts = (d = new Date()) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23'}).formatToParts(d).map(p => [p.type, p.value]));
const diaUtil = p => !['Sat', 'Sun'].includes(p.weekday) && !FERIADOS.has(`${p.year}-${p.month}-${p.day}`);
function dentroDoPregao(d = new Date()) { const p = spParts(d), m = (+p.hour) * 60 + (+p.minute); return diaUtil(p) && m >= ABRE && m < FECHA; }
function proximaAbertura(now = new Date()) {
  const p0 = spParts(now), m0 = (+p0.hour) * 60 + (+p0.minute);
  if (diaUtil(p0) && m0 < ABRE) return `reabre hoje às ${hhmm(ABRE)}`;
  const dias = ['dom.', 'seg.', 'ter.', 'qua.', 'qui.', 'sex.', 'sáb.'];
  for (let i = 1; i <= 15; i++) {
    const d = new Date(now.getTime() + i * 86400000), p = spParts(d);
    if (diaUtil(p)) return `reabre ${i === 1 ? 'amanhã' : dias[['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday)] + ` ${p.day}/${p.month}`} às ${hhmm(ABRE)}`;
  }
  return 'fora do horário do pregão';
}
/* ---------- contratos vigentes: WIN e IND vencem na quarta mais próxima do dia 15 dos meses pares ---------- */
const CONTRATO_AUTO = process.env.CONTRATO_AUTO !== '0';
const ROLAGEM_DIAS = Math.max(0, +process.env.ROLAGEM_DIAS || 0);
const LETRA = {2: 'G', 4: 'J', 6: 'M', 8: 'Q', 10: 'V', 12: 'Z'};
const iso = ms => new Date(ms).toISOString().slice(0, 10);
const utilIso = d => { const w = new Date(d + 'T12:00:00Z').getUTCDay(); return w !== 0 && w !== 6 && !FERIADOS.has(d); };
function vencimento(y, m) {
  const d15 = Date.UTC(y, m - 1, 15, 12), wd = new Date(d15).getUTCDay();
  let diff = 3 - wd; if (diff > 3) diff -= 7; if (diff < -3) diff += 7;
  let d = iso(d15 + diff * 86400000);
  while (!utilIso(d)) d = iso(Date.parse(d + 'T12:00:00Z') + 86400000);
  return d;
}
function diasUteisAntes(d, n) { let x = d; while (n > 0) { x = iso(Date.parse(x + 'T12:00:00Z') - 86400000); if (utilIso(x)) n--; } return x; }
function contratosDe(hoje) {
  let y = +hoje.slice(0, 4), m = +hoje.slice(5, 7); if (m % 2) m++;
  const lista = [];
  for (let i = 0; i < 4; i++) { if (m > 12) { m -= 12; y++; } lista.push({y, m, venc: vencimento(y, m)}); m += 2; }
  const k = lista.findIndex(c => hoje < diasUteisAntes(c.venc, ROLAGEM_DIAS) || (ROLAGEM_DIAS === 0 && hoje <= c.venc));
  const cod = (pre, c) => `${pre}${LETRA[c.m]}${String(c.y).slice(2)}`;
  const a = lista[k], b = lista[k + 1];
  return {main: cod('WIN', a), next: cod('WIN', b), ind: cod('IND', a), venc: a.venc};
}
function ajustaContratos() {
  if (!CONTRATO_AUTO) return false;
  const p = spParts(), c = contratosDe(`${p.year}-${p.month}-${p.day}`), o = E.CFG;
  if (c.main === o.main && c.next === o.next && c.ind === o.ind) return false;
  log(`contratos: ${o.main}/${o.next}/${o.ind} → ${c.main}/${c.next}/${c.ind} (vencimento do vigente: ${c.venc})`);
  aplicaCfg({main: c.main, next: c.next, ind: c.ind}); return true;
}

let ligado = false, dayOpened = '';
function agenda(forcar) {
  const dentro = dentroDoPregao();
  if (!dentro) {
    E.setFora(proximaAbertura());
    if (ligado) { ligado = false; log('fim do pregão: desligando da Cedro'); E.saveHist(); E.disconnect(true); broadcastState(); }
    return;
  }
  E.setFora('');
  if (!pronto()) return;
  const p = spParts(), day = `${p.year}-${p.month}-${p.day}`;
  if (ajustaContratos() && ligado) forcar = true;
  if (!ligado || forcar || day !== dayOpened) {
    log(day !== dayOpened ? `pregão de ${day}: zerando e ligando à Cedro` : 'ligando à Cedro');
    if (ligado) E.saveHist();
    dayOpened = day; ligado = true; E.connect(); broadcastState();
  }
}
ajustaContratos();
setInterval(() => agenda(false), 30000);
agenda(false);
log(`horário do pregão: dias úteis, ${hhmm(ABRE)} às ${hhmm(FECHA)} (Brasília); ${FERIADOS.size} dias úteis sem pregão no calendário${SEM_CHAVE ? '; API sem chave' : ''}; contratos ${CONTRATO_AUTO ? 'automáticos' : 'fixos'}: ${E.CFG.main}/${E.CFG.next}/${E.CFG.ind}${TRAVADO ? '; painel travado' : ''}`);

/* ---------- HTTP ---------- */
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/' || u.pathname === '/index.html') {
    res.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer'});
    return res.end(PAGE);
  }
  if (u.pathname === '/saude') {
    const S = E.S, main = S.conns.main, agora = Date.now();
    let motivos = []; try { motivos = E.integrity(agora).reasons; } catch (e) {}
    res.writeHead(200, {'content-type': 'application/json'});
    return res.end(JSON.stringify({ok: true, temChave: E.hasKey(), semChave: SEM_CHAVE, travado: TRAVADO, pregaoAberto: dentroDoPregao(), ligadoCedro: ligado,
      contrato: E.CFG.main, proximo: E.CFG.next, ind: E.CFG.ind, conexaoPrincipal: main ? main.state : 'nenhuma',
      ultimoNegocio: S.lastTradeAt ? new Date(S.lastTradeAt).toISOString() : null, segundosSemNegocio: S.lastTradeAt ? Math.round((agora - S.lastTradeAt) / 1000) : null,
      semSinal: motivos, espectadores: viewers.size}));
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
srv.listen(PORT, () => log(`Painel WIN servidor na porta ${PORT}. Dados em ${DATA_DIR}. ${SEM_SENHA ? 'SEM SENHA: qualquer pessoa com o link entra. ' : ''}${startKey ? 'Chave da Cedro pela variável de ambiente.' : SEM_CHAVE ? 'API da Cedro sem chave.' : 'Sem chave: digite no painel.'}`));
process.on('SIGTERM', () => { try { E.saveHist(); } catch (e) {} process.exit(0); });
process.on('SIGINT', () => { try { E.saveHist(); } catch (e) {} process.exit(0); });
