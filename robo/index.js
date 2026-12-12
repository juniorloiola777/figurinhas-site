// Robo de figurinhas: escuta grupos de origem e reenvia as figurinhas no grupo de destino.
// Uso:
//   node index.js            -> roda o robo
//   node index.js --grupos   -> lista os grupos (nome e ID) e sai

const fs = require('fs');
const path = require('path');
const pino = require('pino');
const qrcode = require('qrcode-terminal');
// A Baileys nova e ES Module: carrega com import() (funciona na versao antiga e na nova)
let makeWASocket, useMultiFileAuthState, DisconnectReason, downloadMediaMessage, fetchLatestBaileysVersion, Browsers;
async function carregarBaileys() {
  if (makeWASocket) return;
  const B = await import('@whiskeysockets/baileys');
  const pick = (nome) => B[nome] ?? B.default?.[nome];
  makeWASocket =
    B.makeWASocket ??
    (typeof B.default === 'function' ? B.default : null) ??
    B.default?.makeWASocket ??
    B.default?.default;
  useMultiFileAuthState = pick('useMultiFileAuthState');
  DisconnectReason = pick('DisconnectReason');
  downloadMediaMessage = pick('downloadMediaMessage');
  fetchLatestBaileysVersion = pick('fetchLatestBaileysVersion');
  Browsers = pick('Browsers');
  if (typeof makeWASocket !== 'function') throw new Error('Nao consegui carregar a Baileys.');
  instalarBruto(pick('proto'));
}

// ---------- mensagens de tipo novo (ex.: figurinha com som) ----------
// A biblioteca ainda nao conhece o formato novo e jogaria o conteudo fora.
// Guardamos os bytes originais de cada mensagem e, na hora de enviar,
// repassamos exatamente os mesmos bytes (igual ao "encaminhar" do celular).
const BRUTO = Symbol.for('fig.bruto');
const ENVIAR_BRUTO = Symbol.for('fig.enviarBruto');
// tira do pacote o que e so do remetente original (chaves de grupo, contexto)
function limparBruto(b) {
  const tirar = new Set([2, 15, 31, 35]);
  const partes = [];
  let i = 0;
  const varint = () => { let v = 0, mul = 1, x; do { x = b[i++]; v += (x & 0x7f) * mul; mul *= 128; } while (x & 0x80 && i < b.length); return v; };
  while (i < b.length) {
    const ini = i;
    const chave = varint();
    const campo = Math.floor(chave / 8), tipo = chave & 7;
    if (tipo === 0) varint();
    else if (tipo === 1) i += 8;
    else if (tipo === 2) { const n = varint(); i += n; }
    else if (tipo === 5) i += 4;
    else return null; // formato inesperado
    if (i > b.length) return null;
    if (!tirar.has(campo)) partes.push(b.subarray(ini, i));
  }
  const total = partes.reduce((t, p) => t + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of partes) { out.set(p, o); o += p.length; }
  return out;
}
// tira respostas/citacoes (contextInfo) que vem dentro da figurinha com som,
// para chegar so a figurinha, sem "respondendo a fulano" nem legenda de outra mensagem
function lerCampos(b) {
  const campos = [];
  let i = 0;
  const varint = () => { let v = 0, mul = 1, x; do { if (i >= b.length) throw 0; x = b[i++]; v += (x & 0x7f) * mul; mul *= 128; } while (x & 0x80); return v; };
  try {
    while (i < b.length) {
      const ini = i, chave = varint(), campo = Math.floor(chave / 8), tipo = chave & 7;
      if (campo < 1) return null;
      let dIni = -1, dFim = -1;
      if (tipo === 0) varint();
      else if (tipo === 1) i += 8;
      else if (tipo === 2) { const n = varint(); dIni = i; i += n; dFim = i; }
      else if (tipo === 5) i += 4;
      else return null;
      if (i > b.length) return null;
      campos.push({ campo, tipo, ini, fim: i, dIni, dFim });
    }
  } catch (_) { return null; }
  return campos;
}
function pareceContexto(b) {
  const c = lerCampos(b);
  if (!c || !c.length) return false;
  const txt = (f) => Buffer.from(b.subarray(f.dIni, f.dFim)).toString('latin1');
  return c.some((f) => (f.tipo === 2 && (f.campo === 1 || f.campo === 2 || f.campo === 4) && /@|^[0-9A-F]{16,}$/.test(txt(f))) || (f.tipo === 2 && f.campo === 3) || (f.tipo === 0 && (f.campo === 21 || f.campo === 22)));
}
function semContexto(b, prof = 0) {
  const campos = lerCampos(b);
  if (!campos || !campos.length || prof > 5) return b;
  let mudou = false;
  const partes = [];
  for (const f of campos) {
    if (f.tipo === 2 && f.campo === 17 && prof > 0 && pareceContexto(b.subarray(f.dIni, f.dFim))) { mudou = true; continue; }
    if (f.tipo === 2 && f.dFim > f.dIni) {
      const dentro = b.subarray(f.dIni, f.dFim);
      const novo = semContexto(dentro, prof + 1);
      if (novo !== dentro) {
        mudou = true;
        const cab = [];
        let k = f.campo * 8 + 2; do { let x = k & 0x7f; k = Math.floor(k / 128); if (k) x |= 0x80; cab.push(x); } while (k);
        let n = novo.length; do { let x = n & 0x7f; n = Math.floor(n / 128); if (n) x |= 0x80; cab.push(x); } while (n);
        partes.push(Uint8Array.from(cab), novo);
        continue;
      }
    }
    partes.push(b.subarray(f.ini, f.fim));
  }
  if (!mudou) return b;
  const out = new Uint8Array(partes.reduce((t, p) => t + p.length, 0));
  let o = 0; for (const p of partes) { out.set(p, o); o += p.length; }
  return out;
}
// mapa da estrutura de uma figurinha com som (so numeros de campo, tamanhos e textos curtos;
// sem chaves de criptografia) pra estudar como montar uma do zero
let amostraFigSom = null;
function mapaCampos(b, prof = 0) {
  const c = lerCampos(b);
  if (!c) return null;
  return c.map((f) => {
    const o = { f: f.campo, t: f.tipo };
    if (f.tipo === 0) { let i = f.ini; while (b[i] & 0x80) i++; i++; let v = 0, mul = 1, x; do { x = b[i++]; v += (x & 0x7f) * mul; mul *= 128; } while (x & 0x80); o.v = v; }
    if (f.tipo === 2) {
      const d = b.subarray(f.dIni, f.dFim);
      o.n = d.length;
      const txt = Buffer.from(d).toString('utf8');
      if (d.length && d.length <= 200 && /^[\x20-\x7e]+$/.test(txt)) o.s = /mmg\.whatsapp|\/v\/t62/.test(txt) ? txt.slice(0, 40) + '...' : txt;
      else if (prof < 6 && d.length < 4000) { const sub = mapaCampos(d, prof + 1); if (sub && sub.length) o.sub = sub; }
    }
    return o;
  });
}
function instalarBruto(proto) {
  const P = proto && proto.Message;
  if (!P || P.__brutoOk) return;
  const dec = P.decode, enc = P.encode;
  P.decode = function (r, l, e, n) {
    let bytes = null;
    try {
      if (r instanceof Uint8Array) bytes = Uint8Array.prototype.slice.call(r);
      else if (r && r.buf && typeof l === 'number') bytes = Uint8Array.prototype.slice.call(r.buf, r.pos, r.pos + l);
    } catch (_) {}
    const m = dec.apply(this, arguments);
    if (bytes && m && typeof m === 'object') m[BRUTO] = bytes;
    return m;
  };
  P.encode = function (m, w) {
    const bytes = m && m[ENVIAR_BRUTO] ? m[BRUTO] : null;
    if (!bytes) return enc.apply(this, arguments);
    if (!w) w = enc.call(this, {});
    w._push((val, buf, pos) => { for (let i = 0; i < val.length; i++) buf[pos + i] = val[i]; }, bytes.length, bytes);
    return w;
  };
  P.__brutoOk = true;
}

const PASTA = __dirname;
const ARQ_CONFIG = path.join(PASTA, 'config.json');
const ARQ_VISTAS = path.join(PASTA, 'dados', 'ja-enviadas.json');
const PASTA_LOGIN = path.join(PASTA, 'dados', 'login');
const MODO_LISTAR = process.argv.includes('--grupos');
const INICIO = Date.now();

const logger = pino({ level: 'silent' });

const estado = {
  contas: { principal: { status: 'iniciando' }, envio: { status: 'iniciando' } },
  grupos: { principal: [], envio: [] },
  log: [],
};
function log(...args) {
  const hora = new Date().toLocaleTimeString('pt-BR');
  console.log(`[${hora}]`, ...args);
  estado.log.push({ em: new Date().toISOString(), t: args.map(String).join(' ') });
  if (estado.log.length > 80) estado.log.splice(0, estado.log.length - 80);
}
const MODO_PAINEL_FORCADO = process.argv.includes('--painel');
const MODO_TERMINAL = process.argv.includes('--terminal') || process.argv.includes('--configurar');

function lerConfig() {
  const cfg = JSON.parse(fs.readFileSync(ARQ_CONFIG, 'utf8'));
  cfg.gruposOrigem = (cfg.gruposOrigem || []).filter((g) => g && !g.startsWith('COLE_AQUI'));
  if (cfg.grupoDestino && cfg.grupoDestino.startsWith('COLE_AQUI')) cfg.grupoDestino = '';
  cfg.tipos = Object.assign(
    { figurinha: true, figurinhaAnimada: true, video: true, gif: true, audio: false },
    cfg.tipos || {}
  );
  // figurinha com som (formato novo) agora tem chave propria, separada de video
  if (typeof cfg.tipos.figurinhaSom !== 'boolean') cfg.tipos.figurinhaSom = !!(cfg.tipos.video || cfg.tipos.gif);
  cfg.intervaloMinSegundos = Number(cfg.intervaloMinSegundos ?? 4);
  cfg.intervaloMaxSegundos = Math.max(cfg.intervaloMinSegundos, Number(cfg.intervaloMaxSegundos ?? 9));
  cfg.limitePorHora = Number(cfg.limitePorHora ?? 60);
  cfg.ignorarRepetidas = cfg.ignorarRepetidas !== false;
  cfg.duasContas = !!cfg.duasContas;
  cfg.porteiro = cfg.porteiro !== false;
  cfg.recusarQuemNaoComprou = cfg.recusarQuemNaoComprou !== false;
  cfg.enviarNoGrupo = cfg.enviarNoGrupo !== false;
  cfg.salvarNaPasta = !!cfg.salvarNaPasta;
  cfg.pastaFigurinhas = path.resolve(PASTA, cfg.pastaFigurinhas || 'figurinhas');
  return cfg;
}

function prontoPraRodar(cfg) {
  if (cfg.gruposOrigem.length === 0) return false;
  if (cfg.enviarNoGrupo && !cfg.grupoDestino) return false;
  return cfg.enviarNoGrupo || cfg.salvarNaPasta;
}

const EXTENSAO = { sticker: 'webp', gif: 'mp4', video: 'mp4', audio: 'ogg' };
function salvarArquivo(cfg, tipo, buffer, chave) {
  const sub = path.join(cfg.pastaFigurinhas, tipo === 'sticker' ? 'figurinhas' : tipo);
  fs.mkdirSync(sub, { recursive: true });
  const nome = (chave ? chave.replace(/[^A-Za-z0-9]/g, '').slice(0, 24) : String(Date.now())) + '.' + EXTENSAO[tipo];
  const arq = path.join(sub, nome);
  if (!fs.existsSync(arq)) fs.writeFileSync(arq, buffer);
  return arq;
}

// ---------- figurinhas ja enviadas (pra nao repetir) ----------
fs.mkdirSync(path.dirname(ARQ_VISTAS), { recursive: true });
let vistas = new Set();
try {
  vistas = new Set(JSON.parse(fs.readFileSync(ARQ_VISTAS, 'utf8')));
} catch (_) {}
let salvarTimer = null;
function salvarVistas() {
  clearTimeout(salvarTimer);
  salvarTimer = setTimeout(() => {
    fs.writeFileSync(ARQ_VISTAS, JSON.stringify([...vistas]));
  }, 1000);
}

// ---------- identifica o tipo de midia ----------
// Procura a midia em qualquer "embrulho" (temporaria, visualizacao unica, album,
// figurinha nova, encaminhada etc.), ate 6 niveis para dentro.
const TIPOS_MIDIA = ['stickerMessage', 'videoMessage', 'ptvMessage', 'audioMessage'];
function desembrulhar(message) {
  const visitar = (m, n) => {
    if (!m || typeof m !== 'object' || n > 6) return null;
    for (const t of TIPOS_MIDIA) if (m[t]) return m;
    for (const [k, v] of Object.entries(m)) {
      if (!v || typeof v !== 'object' || k === 'contextInfo' || k === 'messageContextInfo' || Buffer.isBuffer(v) || v instanceof Uint8Array) continue;
      if (!/message$/i.test(k)) continue;
      const achou = visitar(v.message && typeof v.message === 'object' ? v.message : v, n + 1);
      if (achou) return achou;
    }
    return null;
  };
  return visitar(message, 0) || message;
}

function classificar(m, tipos) {
  if (!m) return null;
  if (m.stickerMessage) {
    const animada = !!m.stickerMessage.isAnimated;
    if (animada && !tipos.figurinhaAnimada) return null;
    if (!animada && !tipos.figurinha) return null;
    return { tipo: 'sticker', midia: m.stickerMessage, animada };
  }
  const v = m.videoMessage || m.ptvMessage;
  if (v) {
    // "figurinha com som" = video em loop (gifPlayback) COM audio.
    // A opcao "Video / com som" do painel liga as duas coisas.
    const gif = !!v.gifPlayback;
    if (gif && (tipos.gif || tipos.video)) return { tipo: 'gif', midia: v };
    if (!gif && tipos.video) return { tipo: 'video', midia: v };
    return null;
  }
  if (m.audioMessage && tipos.audio) {
    return { tipo: 'audio', midia: m.audioMessage };
  }
  return null;
}

function chaveDaMidia(midia) {
  const h = midia.fileSha256;
  if (!h) return null;
  return Buffer.from(h).toString('base64');
}

// ---------- fila com intervalo e limite por hora ----------
const fila = [];
let processando = false;
let enviosNaHora = [];

function esperar(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function processarFila(getSock) {
  if (processando) return;
  processando = true;
  try {
    while (fila.length) {
      const cfg = lerConfig();
      const agora = Date.now();
      enviosNaHora = enviosNaHora.filter((t) => agora - t < 60 * 60 * 1000);
      if (cfg.limitePorHora > 0 && enviosNaHora.length >= cfg.limitePorHora) {
        const espera = 60 * 60 * 1000 - (agora - enviosNaHora[0]) + 1000;
        log(`Limite de ${cfg.limitePorHora}/hora atingido. Esperando ${Math.ceil(espera / 60000)} min...`);
        await esperar(espera);
        continue;
      }

      const item = fila.shift();
      const sock = getSock();
      if (!sock) {
        fila.unshift(item);
        await esperar(5000);
        continue;
      }

      try {
        await enviar(sock, cfg.grupoDestino, item);
        enviosNaHora.push(Date.now());
        if (item.chave) {
          vistas.add(item.chave);
          salvarVistas();
        }
        log(`Enviada (${item.tipo}) - na fila: ${fila.length}`);
      } catch (err) {
        log('Erro ao enviar:', err?.message || err);
      }

      const min = cfg.intervaloMinSegundos * 1000;
      const max = cfg.intervaloMaxSegundos * 1000;
      await esperar(min + Math.random() * (max - min));
    }
  } finally {
    processando = false;
  }
}

async function enviar(sock, destino, item) {
  if (item.tipo === 'bruto') {
    const m = {};
    m[BRUTO] = item.bytes;
    m[ENVIAR_BRUTO] = true;
    const id = '3EB0' + require('crypto').randomBytes(8).toString('hex').toUpperCase();
    await sock.relayMessage(destino, m, { messageId: id });
    return;
  }
  if (item.tipo === 'sticker') {
    await sock.sendMessage(destino, { sticker: item.buffer });
  } else if (item.tipo === 'gif') {
    await sock.sendMessage(destino, { video: item.buffer, gifPlayback: true });
  } else if (item.tipo === 'video') {
    await sock.sendMessage(destino, { video: item.buffer });
  } else if (item.tipo === 'audio') {
    await sock.sendMessage(destino, {
      audio: item.buffer,
      mimetype: item.mimetype || 'audio/ogg; codecs=opus',
      ptt: !!item.ptt,
    });
  }
}

// ---------- conexao ----------
// Modo duas contas (config "duasContas": true):
//   - conta "principal": so LE os grupos de origem (nunca envia nada)
//   - conta "envio": so ENVIA no grupo de destino
// Modo uma conta: a mesma conta le e envia.

const contas = {}; // nome -> { sock, rotulo, pasta }
let filaGetSock = () => null;

function configurarContas(cfg) {
  if (cfg.duasContas) {
    return [
      { nome: 'principal', rotulo: 'CONTA PRINCIPAL (so le e salva)', pasta: path.join(PASTA, 'dados', 'login-principal'), ler: true, enviar: false },
      { nome: 'envio', rotulo: 'CONTA DO ROBO (so envia)', pasta: path.join(PASTA, 'dados', 'login-envio'), ler: false, enviar: true },
    ];
  }
  return [{ nome: 'unica', rotulo: 'CONTA DO ROBO', pasta: PASTA_LOGIN, ler: true, enviar: true }];
}

async function conectar(conta, aoAbrir) {
  fs.mkdirSync(conta.pasta, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(conta.pasta);
  let version;
  try {
    ({ version } = await fetchLatestBaileysVersion());
  } catch (_) {}

  const sock = makeWASocket({
    auth: state,
    logger,
    version,
    browser: Browsers && Browsers.ubuntu ? Browsers.ubuntu('Chrome') : ['Ubuntu', 'Chrome', '22.04.4'],
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });
  contas[conta.nome] = { sock: null, conta };
  let abriuAntes = false;
  const aoAbrirPendente = aoAbrir;

  sock.ev.on('creds.update', saveCreds);
  // anota com quem o dono do numero ja conversou (mensagem dele, nao do robo) pra nao mandar aviso automatico em cima
  const anotarConversa = (msgs) => {
    for (const m of msgs || []) {
      const jid = String(m?.key?.remoteJid || '');
      if (!m?.key?.fromMe || !jid.endsWith('@s.whatsapp.net') || enviadasPeloRobo.has(m.key.id)) continue;
      marcarConversado(jid);
    }
  };
  sock.ev.on('messages.upsert', ({ messages }) => anotarConversa(messages));
  sock.ev.on('messaging-history.set', ({ messages }) => anotarConversa(messages));
  if (conta.enviar) {
    // guarda o nome que aparece no WhatsApp de cada pessoa (pra conferir pelo nome no porteiro)
    sock.ev.on('messages.upsert', ({ messages }) => {
      for (const m of messages || []) {
        if (!m.pushName) continue;
        const ids = [m.key?.participant, m.key?.participantAlt, m.key?.participantPn, m.participant];
        for (const p of m.messageStubParameters || []) { try { const o = JSON.parse(p); ids.push(o.id, o.phoneNumber, o.lid); } catch (_) { ids.push(p); } }
        ids.filter(Boolean).forEach((id) => guardarNome(id, m.pushName));
      }
    });
    sock.ev.on('contacts.upsert', (cs) => { for (const c of cs || []) { const n = c.notify || c.name || c.verifiedName; if (n) [c.id, c.lid, c.phoneNumber].filter(Boolean).forEach((id) => guardarNome(id, n)); } });
    sock.ev.on('contacts.update', (cs) => { for (const c of cs || []) { const n = c.notify || c.name; if (n) [c.id, c.lid, c.phoneNumber].filter(Boolean).forEach((id) => guardarNome(id, n)); } });
    sock.ev.on('group.join-request', () => { setTimeout(() => rodarPorteiro(sock).catch(() => {}), 1500); });
  }

  sock.ev.on('connection.update', async (u) => {
    const { connection, lastDisconnect, qr } = u;
    if (qr) {
      if (estado.contas[conta.nome]) estado.contas[conta.nome] = { status: 'qr', qr, em: new Date().toISOString() };
      if (modoPainel) { log(`${conta.rotulo}: QR Code novo no painel (/admin) esperando leitura`); pingAgora(); }
      console.log(`\n===== ${conta.rotulo} =====`);
      console.log('No celular desse numero: WhatsApp > Aparelhos conectados > Conectar aparelho, e escaneie:\n');
      qrcode.generate(qr, { small: true });
    }
    if (connection === 'open') {
      conta.falhas = 0;
      contas[conta.nome].sock = sock;
      if (estado.contas[conta.nome]) {
        const numero = String(sock.user?.id || '').split(':')[0].split('@')[0];
        estado.contas[conta.nome] = { status: 'conectado', numero, nome: sock.user?.name || '' };
        atualizarGrupos(conta.nome).then(pingAgora);
      }
      log(`${conta.rotulo}: conectada!`);
      if (!abriuAntes) {
        abriuAntes = true;
        if (aoAbrir) await aoAbrir(sock);
      }
    }
    if (connection === 'close') {
      contas[conta.nome].sock = null;
      if (estado.contas[conta.nome] && estado.contas[conta.nome].status !== 'qr') estado.contas[conta.nome] = { status: 'desconectado' };
      const codigo = lastDisconnect?.error?.output?.statusCode;
      const motivo = lastDisconnect?.error?.message || '';
      conta.falhas = (conta.falhas || 0) + 1;
      log(`${conta.rotulo}: desconectou (codigo ${codigo || '?'} ${motivo})`);
      // login incompleto/corrompido: limpa e gera QR novo
      if (!state.creds?.registered && (codigo === 405 || codigo === 401 || codigo === 403 || conta.falhas >= 3)) {
        log(`${conta.rotulo}: limpando login antigo pra gerar um QR Code novo...`);
        try { fs.rmSync(conta.pasta, { recursive: true, force: true }); } catch (_) {}
        conta.falhas = 0;
        setTimeout(() => conectar(conta, aoAbrirPendente), 3000);
        return;
      }
      if (codigo === DisconnectReason.loggedOut) {
        if (modoPainel || conta.trocando) {
          conta.trocando = false;
          log(`${conta.rotulo}: desconectado do WhatsApp. Gerando QR Code novo...`);
          try { fs.rmSync(conta.pasta, { recursive: true, force: true }); } catch (_) {}
          setTimeout(() => conectar(conta, null), 2000);
          return;
        }
        log(`${conta.rotulo}: o WhatsApp desconectou. Apague a pasta "${path.relative(PASTA, conta.pasta)}" e rode de novo pra escanear o QR.`);
        process.exit(1);
      }
      log(`${conta.rotulo}: reconectando em 5s...`);
      setTimeout(() => conectar(conta, abriuAntes ? null : aoAbrirPendente), 5000);
    }
  });

  if (conta.ler) {
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      const cfg = lerConfig();
      if (!prontoPraRodar(cfg)) return;
      if (type !== 'notify' && type !== 'append') {
        const n = messages.filter((m) => cfg.gruposOrigem.includes(m.key?.remoteJid)).length;
        if (n) log(`Chegaram ${n} mensagem(ns) do grupo de origem como "${type}" (ignoradas).`);
        return;
      }

      for (const msg of messages) {
        try {
          const de = msg.key?.remoteJid;
          if (!de || !cfg.gruposOrigem.includes(de)) continue;
          // ignora mensagens antigas (sincronizacao de historico ao conectar)
          const ts = Number(msg.messageTimestamp?.low ?? msg.messageTimestamp ?? 0) * 1000;
          // pega tambem o que chegou enquanto o robo estava desligado (ate 30 min antes)
          if (ts && ts < INICIO - 30 * 60000) continue;
          if (de === cfg.grupoDestino) continue;

          const conteudo = desembrulhar(msg.message);
          const achado = classificar(conteudo, cfg.tipos);
          if (!achado) {
            const chaves = conteudo ? Object.keys(conteudo).filter((k) => k !== 'messageContextInfo' && k !== 'senderKeyDistributionMessage') : [];
            try {
              const pastaD = path.join(PASTA, 'dados', 'desconhecidas');
              fs.mkdirSync(pastaD, { recursive: true });
              const limpo = JSON.stringify(msg, (k, v) => (v && (v.type === 'Buffer' || v instanceof Uint8Array) ? '[bytes]' : v), 2);
              fs.writeFileSync(path.join(pastaD, Date.now() + '.json'), limpo.slice(0, 20000));
            } catch (_) {}
            if (!msg.message) log(`Chegou uma mensagem que o robo nao conseguiu abrir (stub ${msg.messageStubType || '-'} ${(msg.messageStubParameters || []).join(' ')}).`);
            else if (!chaves.length && msg.message[BRUTO] && cfg.enviarNoGrupo && cfg.tipos.figurinhaSom) {
              const limpo = limparBruto(msg.message[BRUTO]);
              const bytes = limpo && semContexto(limpo);
              if (!bytes || !bytes.length) { log('Chegou uma mensagem de tipo novo, mas vazia.'); continue; }
              if (!amostraFigSom) { try { amostraFigSom = { em: new Date().toISOString(), campos: mapaCampos(bytes) }; } catch (_) {} }
              const chaveB = require('crypto').createHash('sha256').update(bytes).digest('base64');
              if (cfg.ignorarRepetidas && vistas.has(chaveB)) log('Repetida (figurinha com som), ignorando.');
              else if (!fila.some((f) => f.chave === chaveB)) {
                fila.push({ tipo: 'bruto', bytes, chave: chaveB });
                log(`Nova figurinha com som (formato novo) detectada. Fila: ${fila.length}`);
                processarFila(filaGetSock);
              }
            }
            else if (!chaves.length) log('Chegou uma mensagem de tipo novo do WhatsApp que o robo ainda nao entende.');
            else if (chaves.some((k) => /video|audio|sticker|ptv/i.test(k))) log(`Chegou ${chaves.join(', ')} no grupo de origem, mas esse tipo esta desligado no painel.`);
            else if (chaves.length && !chaves.every((k) => /^(conversation|extendedTextMessage|reactionMessage|protocolMessage|imageMessage|pollUpdateMessage)$/.test(k))) log(`Tipo de mensagem desconhecido no grupo de origem: ${chaves.join(', ')}`);
            continue;
          }

          const chave = chaveDaMidia(achado.midia);
          if (cfg.ignorarRepetidas && chave && vistas.has(chave)) {
            log(`Repetida (${achado.tipo}), ignorando - essa ja foi enviada antes.`);
            continue;
          }
          if (chave && fila.some((f) => f.chave === chave)) continue;

          const buffer = await downloadMediaMessage(
            msg,
            'buffer',
            {},
            { logger, reuploadRequest: sock.updateMediaMessage }
          );

          if (cfg.salvarNaPasta) {
            const arq = salvarArquivo(cfg, achado.tipo, buffer, chave);
            log(`Salva: ${path.relative(PASTA, arq)}`);
            if (!cfg.enviarNoGrupo && chave) {
              vistas.add(chave);
              salvarVistas();
            }
          }
          if (!cfg.enviarNoGrupo) continue;

          fila.push({
            tipo: achado.tipo,
            buffer,
            chave,
            mimetype: achado.midia.mimetype,
            ptt: achado.midia.ptt,
          });
          log(`Nova ${achado.tipo === 'sticker' ? (achado.animada ? 'figurinha animada' : 'figurinha') : achado.tipo} detectada. Fila: ${fila.length}`);
          processarFila(filaGetSock);
        } catch (err) {
          log('Erro ao pegar midia:', err?.message || err);
        }
      }
    });
  }
  return sock;
}


// ---------- PORTEIRO: so entra no grupo quem comprou ----------
// Lista de compradores: arquivo compradores.txt (um numero por linha, com DDD).
const ARQ_COMPRADORES = path.join(PASTA, 'compradores.txt');
if (!fs.existsSync(ARQ_COMPRADORES)) {
  fs.writeFileSync(ARQ_COMPRADORES, '# Um numero por linha, com DDD. Ex: 11912345678\n');
}

function soDigitos(v) {
  return String(v || '').replace(/\D/g, '');
}
// Gera as formas possiveis de um numero BR (com/sem 55, com/sem o 9 extra)
function variantes(numero) {
  let d = soDigitos(numero);
  if (!d) return [];
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2);
  const out = new Set([d]);
  if (d.length === 11 && d[2] === '9') out.add(d.slice(0, 2) + d.slice(3));
  if (d.length === 10) out.add(d.slice(0, 2) + '9' + d.slice(2));
  return [...out];
}
function lerCompradores() {
  const set = new Set();
  try {
    fs.readFileSync(ARQ_COMPRADORES, 'utf8').split(/\r?\n/).forEach((linha) => {
      if (linha.trim().startsWith('#')) return;
      variantes(linha).forEach((v) => set.add(v));
    });
  } catch (_) {}
  return set;
}
function comprou(numero, compradores) {
  return variantes(numero).some((v) => compradores.has(v) || compradoresServidor.has(v));
}

async function numeroDoPedido(sock, item) {
  const cands = [item.phone_number, item.pn, item.phoneNumber, item.jid];
  for (const c of cands) {
    if (c && String(c).includes('@s.whatsapp.net')) return soDigitos(String(c).split('@')[0]);
  }
  if (item.jid && String(item.jid).endsWith('@lid')) {
    try {
      const map = sock.signalRepository?.lidMapping;
      const pn = map && (await (map.getPNForLID ? map.getPNForLID(item.jid) : null));
      if (pn) return soDigitos(String(pn).split('@')[0].split(':')[0]);
    } catch (_) {}
  }
  return null;
}

const nomesVistos = new Map(); // jid/numero -> nome do WhatsApp
function guardarNome(id, nome) {
  const s = String(id); nomesVistos.set(s, nome);
  if (s.includes('@s.whatsapp.net')) variantes(s.split('@')[0].split(':')[0]).forEach((v) => nomesVistos.set(v, nome));
}
function palavras(t) {
  return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 2);
}
// procura uma compra recente (ainda sem entrar no grupo) com o mesmo nome do WhatsApp
function compraPeloNome(nomeWa) {
  const w = palavras(nomeWa);
  if (!w.length) return null;
  const agora = Date.now();
  const recentes = compradoresLista.filter((c) => !c.entrou_grupo && c.pago_em && agora - new Date(c.pago_em).getTime() < 48 * 3600000);
  const casa = (c, n) => { const p = palavras(c.nome); return w.slice(0, n).every((x) => p.includes(x)); };
  // nome + sobrenome iguais
  if (w.length >= 2) { const a = recentes.filter((c) => casa(c, 2)); if (a.length === 1) return a[0]; }
  // so o primeiro nome, se for o unico comprador recente com esse nome
  const b = recentes.filter((c) => palavras(c.nome)[0] === w[0]);
  return b.length === 1 ? b[0] : null;
}
const avisados = new Set();
const pedidoDesde = new Map(); // quem pediu pra entrar e ainda nao tinha compra -> desde quando
async function rodarPorteiro(sock) {
  const cfg = lerConfig();
  if (!cfg.porteiro || !cfg.grupoDestino) return;
  const alvos = new Set([cfg.grupoDestino]);
  let mae = null;
  try {
    const meta = await sock.groupMetadata(cfg.grupoDestino);
    mae = meta?.linkedParent || null;
    if (mae) alvos.add(mae); // a comunidade "mae"
  } catch (_) {}
  // todos os grupos da mesma comunidade que pedem aprovacao pra entrar
  try {
    const todos = await sock.groupFetchAllParticipating();
    for (const g of Object.values(todos || {})) {
      const daComunidade = mae && (g.linkedParent === mae || g.id === mae);
      if ((daComunidade || g.id === cfg.grupoDestino) && (g.joinApprovalMode || g.memberAddMode !== undefined)) alvos.add(g.id);
    }
  } catch (_) {}
  const compradores = lerCompradores();

  for (const alvo of alvos) {
    let pedidos = [];
    try {
      pedidos = (await sock.groupRequestParticipantsList(alvo)) || [];
    } catch (err) {
      const chave = 'erro:' + alvo;
      if (!avisados.has(chave)) {
        avisados.add(chave);
        const nome = (await sock.groupMetadata(alvo).catch(() => null))?.subject || alvo;
        log(`PORTEIRO: nao consigo ver os pedidos de entrada de "${nome}". O numero do robo precisa ser ADMIN desse grupo. (${err?.message || err})`);
      }
      continue;
    }
    for (const item of pedidos) {
      const quem = item.jid;
      if (!quem) continue;
      const numero = await numeroDoPedido(sock, item);
      try {
        if (!numero) {
          if (!avisados.has(quem)) {
            avisados.add(quem);
            log(`PORTEIRO: pedido de entrada sem numero visivel (${quem}). Aprove ou recuse na mao no WhatsApp.`);
          }
          continue;
        }
        if (comprou(numero, compradores)) {
          await sock.groupRequestParticipantsUpdate(alvo, [quem], 'approve');
          log(`PORTEIRO: APROVADO ${numero} (comprou)`);
          chamarServidor('robo_marcar', { entraram: [compradorDe(numero) || numero] }).catch(() => {});
        } else if (compraPeloNome(nomesVistos.get(quem) || nomesVistos.get(numero))) {
          const c = compraPeloNome(nomesVistos.get(quem) || nomesVistos.get(numero));
          await sock.groupRequestParticipantsUpdate(alvo, [quem], 'approve');
          log(`PORTEIRO: APROVADO ${numero} pelo NOME ("${nomesVistos.get(quem) || nomesVistos.get(numero)}" = compra de ${c.nome}, que digitou o WhatsApp ${c.whatsapp})`);
          c.entrou_grupo = true;
          chamarServidor('robo_marcar', { entraram: [c.whatsapp] }).catch(() => {});
        } else if (cfg.recusarQuemNaoComprou) {
          // espera um pouco antes de recusar: o pagamento pode estar caindo agora
          if (!pedidoDesde.has(quem)) { pedidoDesde.set(quem, Date.now()); log(`PORTEIRO: ${numero} pediu pra entrar e ainda nao achei a compra. Esperando ate 20 min...`); }
          if (Date.now() - pedidoDesde.get(quem) < 20 * 60000) continue;
          pedidoDesde.delete(quem);
          await sock.groupRequestParticipantsUpdate(alvo, [quem], 'reject');
          log(`PORTEIRO: RECUSADO ${numero} (nao comprou ou o WhatsApp da compra e outro)`);
        } else if (!avisados.has(quem)) {
          avisados.add(quem);
          log(`PORTEIRO: ${numero} pediu pra entrar mas nao esta em compradores.txt (deixei pendente).`);
        }
      } catch (err) {
        log('PORTEIRO: erro ao responder pedido:', err?.message || err);
      }
      await esperar(1500);
    }
  }
}


function compradorDe(numero) {
  for (const v of variantes(numero)) if (compradorPorVariante.has(v)) return compradorPorVariante.get(v);
  return null;
}
// olha quem ja esta no grupo VIP (e nos grupos da mesma comunidade) e marca no painel
async function sincronizarMembros() {
  const cfg = lerConfig();
  const sock = contas.envio?.sock || contas.principal?.sock || contas.unica?.sock;
  if (!sock || !cfg.grupoDestino || !faltaMarcar.size) return;
  try {
    const ids = new Set([cfg.grupoDestino]);
    let mae = null;
    try { mae = (await sock.groupMetadata(cfg.grupoDestino))?.linkedParent || null; } catch (_) {}
    try {
      const todos = await sock.groupFetchAllParticipating();
      for (const g of Object.values(todos || {})) if (mae && (g.linkedParent === mae || g.id === mae)) ids.add(g.id);
    } catch (_) {}
    const achados = new Set();
    for (const id of ids) {
      let meta = null;
      try { meta = await sock.groupMetadata(id); } catch (_) { continue; }
      for (const p of meta?.participants || []) {
        let num = null;
        for (const c of [p.phoneNumber, p.pn, p.id, p.jid]) {
          if (c && String(c).includes('@s.whatsapp.net')) { num = soDigitos(String(c).split('@')[0].split(':')[0]); break; }
        }
        if (!num && String(p.id || '').endsWith('@lid')) {
          try {
            const map = sock.signalRepository?.lidMapping;
            const pn = map && map.getPNForLID ? await map.getPNForLID(p.id) : null;
            if (pn) num = soDigitos(String(pn).split('@')[0].split(':')[0]);
          } catch (_) {}
        }
        const w = num && compradorDe(num);
        if (w && faltaMarcar.has(w)) achados.add(w);
      }
    }
    if (achados.size) {
      await chamarServidor('robo_marcar', { entraram: [...achados] });
      achados.forEach((w) => faltaMarcar.delete(w));
      log(`SITE: ${achados.size} comprador(es) marcados como "no grupo".`);
    }
  } catch (err) {
    log('SITE: erro ao conferir quem esta no grupo:', err?.message || err);
  }
}

// ---------- LIGACAO COM O SITE/PAINEL ----------
const SERVIDOR_PADRAO = 'https://qnksxpzrzeniwpawgkvc.supabase.co/functions/v1/api';
let compradoresServidor = new Set();
let compradoresLista = [];
let compradorPorVariante = new Map(); // variante do numero -> whatsapp como esta no pedido
let faltaMarcar = new Set();           // whatsapp de compradores ainda sem 'entrou no grupo'
let liberadosEnviados = new Set();
async function chamarServidor(acao, corpo) {
  const cfg = lerConfig();
  if (!cfg.roboKey) return null;
  const url = (cfg.servidor || SERVIDOR_PADRAO) + '?acao=' + acao;
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-robo-key': cfg.roboKey }, body: JSON.stringify(corpo || {}) });
  if (r.status === 401) { log('SITE: chave do robo invalida. Copie a chave no painel (/admin) e rode: node index.js --chave SUA_CHAVE'); return null; }
  return r.json();
}
async function sincronizarCompradores() {
  try {
    const r = await chamarServidor('robo_pendentes');
    if (!r || !Array.isArray(r.compradores)) return;
    const novo = new Set();
    const novosIds = [];
    const mapa = new Map(), falta = new Set();
    for (const c of r.compradores) {
      variantes(c.whatsapp).forEach((v) => { novo.add(v); mapa.set(v, c.whatsapp); });
      if (!c.entrou_grupo) falta.add(c.whatsapp);
      if (!liberadosEnviados.has(c.id)) { novosIds.push(c.id); liberadosEnviados.add(c.id); log(`SITE: nova compra liberada -> ${c.nome} (${c.whatsapp})`); }
    }
    compradoresServidor = novo; compradorPorVariante = mapa; faltaMarcar = falta; compradoresLista = r.compradores;
    if (novosIds.length) await chamarServidor('robo_marcar', { liberados: novosIds });
  } catch (err) {
    log('SITE: sem conexao com o servidor agora (' + (err?.message || err) + ')');
  }
}
async function pingServidor() {
  try {
    await chamarServidor('robo_ping', { info: { principal: !!contas.principal?.sock, envio: !!(contas.envio?.sock || contas.unica?.sock), versao: 3 } });
  } catch (_) {}
}
function iniciarSite() {
  const cfg = lerConfig();
  if (!cfg.roboKey) { log('SITE: robo sem chave do painel. Pra ligar as vendas automaticas: node index.js --chave SUA_CHAVE'); return; }
  sincronizarCompradores();
  setInterval(sincronizarCompradores, 30000);
  setTimeout(sincronizarMembros, 20000);
  setInterval(sincronizarMembros, 3 * 60 * 1000);
  if (!modoPainel) { pingServidor(); setInterval(pingServidor, 60000); }
  setTimeout(rodarRecuperacao, 30000);
  setInterval(rodarRecuperacao, 60000);
  setTimeout(rodarAvisoGrupo, 45000);
  setInterval(rodarAvisoGrupo, 60000);
  log('SITE: conectado ao painel. Compras aprovadas sao liberadas sozinhas.');
}

// ---------- recuperacao: quem gerou o pedido e nao pagou em 5 min recebe uma mensagem ----------
// Sai SO do WhatsApp 61 99411-9996 (o numero do Junior). Uma mensagem por pessoa, com intervalo entre elas.
const NUMERO_RECUPERACAO = '94119996'; // ultimos 8 digitos de 61 99411-9996
const LINK_RECUPERACAO = { '599': 'https://figurinhasvip.vercel.app/?abrir=checkout', '999': 'https://figurinhasdesom.vercel.app/?abrir=checkout' };
let recuperando = false;
function sockRecuperacao() {
  for (const c of Object.values(contas)) {
    const id = soDigitos(String(c?.sock?.user?.id || '').split(':')[0].split('@')[0]);
    if (c?.sock && id.endsWith(NUMERO_RECUPERACAO)) return c.sock;
  }
  return null;
}
function textoRecuperacao(p) {
  const nome = p.nome ? ' ' + p.nome.charAt(0).toUpperCase() + p.nome.slice(1).toLowerCase() : '';
  return `Oi${nome}! Vi que você se interessou pelo Pack das Melhores Figurinhas com Áudio 😄 Ficou alguma dúvida?`;
}
async function rodarRecuperacao() {
  if (recuperando) return;
  const sock = sockRecuperacao();
  if (!sock) return;
  recuperando = true;
  try {
    const r = await chamarServidor('robo_recuperar');
    for (const p of (r && r.pedidos) || []) {
      let d = soDigitos(p.whatsapp);
      if (d.length === 10 || d.length === 11) d = '55' + d;
      if (d.length < 12) { await chamarServidor('robo_recuperou', { ids: [p.id] }); continue; }
      let jid = d + '@s.whatsapp.net';
      try {
        const [existe] = await sock.onWhatsApp(jid);
        if (!existe?.exists) { log(`RECUPERACAO: ${p.nome} (${p.whatsapp}) nao tem WhatsApp, pulei`); await chamarServidor('robo_recuperou', { ids: [p.id], numeros: [d] }); continue; }
        jid = existe.jid || jid;
      } catch (_) { /* segue com o jid montado */ }
      await chamarServidor('robo_recuperou', { ids: [p.id], numeros: [d] }); // marca antes, pra nunca mandar duas vezes
      if (conversados.has(d.slice(-8))) { log(`RECUPERACAO: ${p.nome} (${p.whatsapp}) ja conversou com voce, nao mandei`); continue; }
      await enviarDoRobo(sock, jid, { text: textoRecuperacao(p) });
      log(`RECUPERACAO: mensagem enviada pra ${p.nome} (${p.whatsapp})`);
      await esperar(20000 + Math.random() * 20000);
    }
  } catch (err) {
    log('RECUPERACAO: erro (' + (err?.message || err) + ')');
  } finally { recuperando = false; }
}

// ---------- aviso do grupo: pagou e em 5 min nao entrou -> manda o link (uma vez), do 61 99411-9996 ----------
const enviadasPeloRobo = new Set(); // ids das mensagens que o proprio robo mandou
const ARQ_CONVERSAS = path.join(__dirname, 'conversados.json');
let conversados = new Set();
try { conversados = new Set(JSON.parse(fs.readFileSync(ARQ_CONVERSAS, 'utf8'))); } catch (_) {}
function marcarConversado(jid) {
  const fim = soDigitos(jid.split('@')[0].split(':')[0]).slice(-8);
  if (!fim || conversados.has(fim)) return;
  conversados.add(fim);
  try { fs.writeFileSync(ARQ_CONVERSAS, JSON.stringify([...conversados])); } catch (_) {}
}
async function enviarDoRobo(sock, jid, conteudo) {
  const r = await sock.sendMessage(jid, conteudo);
  if (r?.key?.id) enviadasPeloRobo.add(r.key.id);
  return r;
}
let avisando = false;
async function rodarAvisoGrupo() {
  if (avisando) return;
  const sock = sockRecuperacao();
  if (!sock) return;
  avisando = true;
  try {
    const r = await chamarServidor('robo_avisar_grupo');
    const link = r && r.grupo_url;
    if (!link) return;
    for (const p of (r && r.pedidos) || []) {
      let d = soDigitos(p.whatsapp);
      if (d.length === 10 || d.length === 11) d = '55' + d;
      await chamarServidor('robo_avisou', { ids: [p.id] }); // marca antes, pra nunca mandar duas vezes
      if (conversados.has(d.slice(-8))) { log(`AVISO GRUPO: ${p.nome} (${p.whatsapp}) ja conversou com voce, nao mandei`); continue; }
      let jid = d + '@s.whatsapp.net';
      try {
        const [existe] = await sock.onWhatsApp(jid);
        if (!existe?.exists) { log(`AVISO GRUPO: ${p.nome} (${p.whatsapp}) nao tem WhatsApp, pulei`); continue; }
        jid = existe.jid || jid;
      } catch (_) {}
      const nome = p.nome ? ' ' + p.nome.charAt(0).toUpperCase() + p.nome.slice(1).toLowerCase() : '';
      await enviarDoRobo(sock, jid, { text: `Oi${nome}! Notei que você fez o pagamento do Pack de Figurinhas com Áudio, mas ainda não entrou no grupo 😊\n\nToca aqui pra acessar: ${link}\n\nSe pedir aprovação, é só aguardar que libera rapidinho!` });
      log(`AVISO GRUPO: link enviado pra ${p.nome} (${p.whatsapp})`);
      await esperar(20000 + Math.random() * 20000);
    }
  } catch (err) {
    log('AVISO GRUPO: erro (' + (err?.message || err) + ')');
  } finally { avisando = false; }
}

let porteiroTimer = null;
function iniciarPorteiro() {
  clearInterval(porteiroTimer);
  const rodar = () => {
    const s = contas.envio?.sock || contas.unica?.sock;
    if (s) rodarPorteiro(s).catch(() => {});
  };
  rodar();
  porteiroTimer = setInterval(rodar, 20000);
}


// ---------- MODO PAINEL: tudo controlado pelo /admin ----------
let modoPainel = false;
let ultimoComando = null;
let pingTimer = null;
async function atualizarGrupos(nome) {
  const s = contas[nome]?.sock;
  if (!s) return;
  try {
    const g = await s.groupFetchAllParticipating();
    estado.grupos[nome] = Object.values(g)
      .map((x) => ({ id: x.id, nome: x.subject || '(sem nome)', membros: (x.participants || []).length, avisos: !!x.isCommunityAnnounce }))
      .sort((a, b) => a.nome.localeCompare(b.nome));
  } catch (err) {
    log('Erro ao listar grupos:', err?.message || err);
  }
}
function pingAgora() {
  clearTimeout(pingTimer);
  pingTimer = setTimeout(sincronizarPainel, 300);
}
async function sincronizarPainel() {
  try {
    const atual = lerConfig();
    await chamarServidor('robo_ping', { info: { versao: 17, amostra: amostraFigSom, contas: estado.contas, grupos: estado.grupos, log: estado.log.slice(-40), comando_feito: ultimoComando, config: { origem: atual.gruposOrigem, destino: atual.grupoDestino, tipos: atual.tipos, ritmo: { min: atual.intervaloMinSegundos, max: atual.intervaloMaxSegundos, porHora: atual.limitePorHora }, fila: fila.length } } });
    const c = await chamarServidor('robo_config');
    if (c) {
      const mud = {};
      if (Array.isArray(c.origem)) mud.gruposOrigem = c.origem;
      if (typeof c.destino === 'string') mud.grupoDestino = c.destino;
      if (c.tipos && typeof c.tipos === 'object') {
        const { ritmo, ...soTipos } = c.tipos;
        mud.tipos = soTipos;
        // ritmo de envio escolhido no painel: segundos entre envios e limite por hora
        if (ritmo && typeof ritmo === 'object') {
          const mn = Number(ritmo.min), mx = Number(ritmo.max), ph = Number(ritmo.porHora);
          if (mn >= 1) mud.intervaloMinSegundos = mn;
          if (mx >= 1) mud.intervaloMaxSegundos = Math.max(mn || 1, mx);
          if (ph >= 1) mud.limitePorHora = ph;
          const a = lerConfig();
          if (a.intervaloMinSegundos !== mud.intervaloMinSegundos || a.limitePorHora !== mud.limitePorHora) log(`Ritmo de envio: 1 a cada ${Math.round(mud.intervaloMinSegundos)}-${Math.round(mud.intervaloMaxSegundos)}s, no maximo ${mud.limitePorHora} por hora.`);
        }
      }
      const antes = JSON.stringify(lerConfig().gruposOrigem) + lerConfig().grupoDestino;
      salvarConfig(mud);
      const depois = JSON.stringify(lerConfig().gruposOrigem) + lerConfig().grupoDestino;
      if (antes !== depois) log(`Grupos atualizados pelo painel: ${lerConfig().gruposOrigem.length} de origem, destino ${lerConfig().grupoDestino ? 'definido' : 'nao definido'}`);
      if (c.comando && c.comando.id && c.comando.id !== ultimoComando) {
        ultimoComando = c.comando.id;
        await executarComando(c.comando.cmd);
      }
    }
  } catch (err) {
    // sem internet: tenta de novo no proximo ciclo
  }
}
async function executarComando(cmd) {
  const mapa = { trocar_principal: 'principal', trocar_robo: 'envio' };
  if (mapa[cmd]) {
    const nome = mapa[cmd];
    const c = contas[nome];
    log(`Painel pediu pra trocar o numero da conta ${nome === 'principal' ? 'PRINCIPAL' : 'DO ROBO'}...`);
    if (c) c.conta.trocando = true;
    try { if (c?.sock) await c.sock.logout(); } catch (_) {}
    if (c && !c.sock) {
      try { fs.rmSync(c.conta.pasta, { recursive: true, force: true }); } catch (_) {}
      setTimeout(() => conectar(c.conta, null), 1000);
    }
  } else if (cmd === 'atualizar_grupos') {
    await atualizarGrupos('principal'); await atualizarGrupos('envio');
    log('Lista de grupos atualizada.');
  }
  pingAgora();
}
async function iniciarPainel() {
  modoPainel = true;
  await carregarBaileys();
  salvarConfig({ duasContas: true, enviarNoGrupo: true, salvarNaPasta: true });
  const cfg = lerConfig();
  const [principal, envio] = configurarContas(cfg);
  filaGetSock = () => (contas.envio ? contas.envio.sock : null);
  console.log('\n==================================================');
  console.log('  ROBO LIGADO NO MODO PAINEL');
  console.log('  Abra o painel (/admin) pra conectar os WhatsApps,');
  console.log('  ler os QR Codes e escolher os grupos.');
  console.log('  Pode minimizar esta janela. Pra desligar: Ctrl + C');
  console.log('==================================================\n');
  log('Robo ligado. Conectando os WhatsApps...');
  conectar(principal, null);
  conectar(envio, null);
  iniciarSite();
  if (cfg.porteiro) iniciarPorteiro();
  sincronizarPainel();
  setInterval(sincronizarPainel, 8000);
  setInterval(() => { atualizarGrupos('principal'); atualizarGrupos('envio'); }, 10 * 60 * 1000);
}

let rlInterface = null;
const linhas = [];
let esperandoLinha = null;
function abrirTeclado() {
  if (rlInterface) return;
  rlInterface = require('readline').createInterface({ input: process.stdin, output: process.stdout });
  rlInterface.on('line', (l) => {
    if (esperandoLinha) { const r = esperandoLinha; esperandoLinha = null; r(l.trim()); }
    else linhas.push(l.trim());
  });
  rlInterface.on('SIGINT', () => process.emit('SIGINT'));
}
function fecharTeclado() {
  if (rlInterface) { rlInterface.close(); rlInterface = null; }
}
function perguntar(texto) {
  abrirTeclado();
  process.stdout.write(texto);
  if (linhas.length) return Promise.resolve(linhas.shift());
  return new Promise((resolve) => { esperandoLinha = resolve; });
}

async function pegarGrupos(sock) {
  for (let i = 0; i < 3; i++) {
    try {
      const g = await sock.groupFetchAllParticipating();
      return Object.values(g).sort((a, b) => (a.subject || '').localeCompare(b.subject || ''));
    } catch (_) {
      await esperar(2000);
    }
  }
  return [];
}

async function escolherGrupos(sock, titulo, varios) {
  const lista = await pegarGrupos(sock);
  if (!lista.length) {
    console.log('\nEsse numero nao esta em nenhum grupo.');
    return [];
  }
  console.log(`\n===== ${titulo} =====`);
  lista.forEach((g, i) => console.log(`  ${String(i + 1).padStart(2)}  ${g.subject}`));
  while (true) {
    const r = await perguntar(varios
      ? '\nDigite o NUMERO do grupo (mais de um: separe por virgula, ex: 1,4) e aperte Enter: '
      : '\nDigite o NUMERO do grupo e aperte Enter: ');
    const nums = r.split(',').map((x) => parseInt(x.trim(), 10)).filter((n) => n >= 1 && n <= lista.length);
    if (nums.length && (varios || nums.length === 1)) {
      const escolhidos = [...new Set(nums)].map((n) => lista[n - 1]);
      escolhidos.forEach((g) => console.log(`  [OK] ${g.subject}`));
      return escolhidos.map((g) => g.id);
    }
    console.log('Numero invalido, tente de novo.');
  }
}

function salvarConfig(mudancas) {
  let atual = {};
  try { atual = JSON.parse(fs.readFileSync(ARQ_CONFIG, 'utf8')); } catch (_) {}
  fs.writeFileSync(ARQ_CONFIG, JSON.stringify(Object.assign(atual, mudancas), null, 2));
}

function conectarEsperando(conta) {
  return new Promise((resolve) => {
    conectar(conta, async (sock) => resolve(sock));
  });
}

async function iniciar() {
  const iChave = process.argv.indexOf('--chave');
  if (iChave > 0 && process.argv[iChave + 1]) {
    salvarConfig({ roboKey: process.argv[iChave + 1].trim() });
    console.log('Chave do painel salva!');
  }
  await carregarBaileys();
  if (!fs.existsSync(ARQ_CONFIG)) salvarConfig({});
  salvarConfig({ duasContas: true, enviarNoGrupo: true, salvarNaPasta: true });
  let cfg = lerConfig();
  const configurar = process.argv.includes('--configurar') || cfg.gruposOrigem.length === 0 || !cfg.grupoDestino;

  const [principal, envio] = configurarContas(cfg);
  filaGetSock = () => (contas.envio ? contas.envio.sock : null);

  console.log('\n>>> PASSO 1: conectar o WhatsApp PRINCIPAL (de onde vem as figurinhas)');
  const sockP = await conectarEsperando(principal);
  console.log('\n  ********************************************');
  console.log('  *  SUCESSO! WhatsApp PRINCIPAL conectado   *');
  console.log('  ********************************************');
  if (configurar) {
    const origem = await escolherGrupos(sockP, 'GRUPOS DO PRINCIPAL - de onde PEGAR as figurinhas', true);
    salvarConfig({ gruposOrigem: origem });
  }

  console.log('\n>>> PASSO 2: conectar o WhatsApp do ROBO (que vai ENVIAR)');
  const sockE = await conectarEsperando(envio);
  console.log('\n  ********************************************');
  console.log('  *  SUCESSO! WhatsApp do ROBO conectado     *');
  console.log('  ********************************************');
  if (configurar) {
    const [destino] = await escolherGrupos(sockE, 'GRUPOS DO ROBO - para onde ENVIAR', false);
    if (destino) salvarConfig({ grupoDestino: destino });
  }

  fecharTeclado();
  cfg = lerConfig();
  if (!prontoPraRodar(cfg)) {
    log('Falta escolher os grupos. Rode de novo: node index.js --configurar');
    return;
  }
  console.log('\n==================================================');
  console.log('  ROBO FUNCIONANDO! Salvando e enviando figurinhas.');
  console.log('  Figurinhas salvas em: ' + cfg.pastaFigurinhas);
  if (cfg.porteiro) console.log('  PORTEIRO LIGADO: so entra quem esta em compradores.txt');
  console.log('  Pra desligar: Ctrl + C');
  console.log('==================================================\n');
  iniciarSite();
  if (cfg.porteiro) iniciarPorteiro();
}

process.on('SIGINT', () => {
  if (vistas.size) fs.writeFileSync(ARQ_VISTAS, JSON.stringify([...vistas]));
  log('Robo desligado.');
  process.exit(0);
});

(async () => {
  const iChave = process.argv.indexOf('--chave');
  if (iChave > 0 && process.argv[iChave + 1]) {
    salvarConfig({ roboKey: process.argv[iChave + 1].trim() });
    console.log('Chave do painel salva!');
  }
  const temChave = !!lerConfig().roboKey;
  if ((temChave && !MODO_TERMINAL) || MODO_PAINEL_FORCADO) return iniciarPainel();
  return iniciar();
})().catch((e) => {
  console.error('Falha ao iniciar:', e);
  process.exit(1);
});
