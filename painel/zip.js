// Core OS · zip mínimo, sem dependência, para baixar e enviar o cérebro (cerebro-zip.js). Vindo do EGI Brain.
// Sem limite de tamanho: passando de 4 GB (num arquivo ou no total) ou de 65 mil entradas, grava e lê zip64, que o
// Windows, o macOS e o 7-Zip abrem. Lê zip feito por nós, pelo Windows (Enviar para › Pasta compactada), pelo macOS
// e pelo 7-Zip.
// Na leitura: só "armazenado" e "deflate", sem criptografia; o tamanho de cada arquivo é conferido enquanto descompacta
// (zip-bomba para no limite) e o CRC no fim. Os nomes são validados por quem chama (nomeSeguro).
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';

const erro = (msg, status = 400) => Object.assign(new Error(msg), { status });

const TABELA = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(buf, anterior = 0) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf, anterior) >>> 0;
  let c = (anterior ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i++) c = TABELA[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const LIMITE_32 = 0xffffffff;
const LIMITE_16 = 0xffff;
const MAX_CENTRAL = 1024 ** 3;     // índice do zip na leitura: 1 GB dá milhões de arquivos
const COMPRIMIR_ATE = 16 * 1048576; // acima disso vai sem compressão (mídia já vem comprimida) e sem carregar tudo na memória
const PEDACO = 1048576;

function dataDos(ms) {
  const d = new Date(ms);
  const ano = Math.max(1980, d.getFullYear());
  return { hora: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2), data: ((ano - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
}
// campo extra do zip64: os números de 8 bytes que não cabem nos campos de 4
function extra64(...valores) {
  const b = Buffer.alloc(4 + 8 * valores.length);
  b.writeUInt16LE(0x0001, 0); b.writeUInt16LE(8 * valores.length, 2);
  valores.forEach((v, i) => b.writeBigUInt64LE(BigInt(v), 4 + 8 * i));
  return b;
}

// grava em `fd` (aberto para escrita). Uso: const z = novoZip(fd); z.pasta('a/', st); z.arquivo('a/b.md', fdOrigem, st); z.fechar()
// `forcarZip64` existe para os testes: usa o formato grande mesmo em zip pequeno.
export function novoZip(fd, { forcarZip64 = false } = {}) {
  let pos = 0; const central = []; let tamCentral = 0;
  const escrever = (b) => { let feito = 0; while (feito < b.length) feito += fs.writeSync(fd, b, feito, b.length - feito); pos += b.length; };

  function cabecalho(nome, { metodo, crc, comp, tam, mtimeMs, modo, pasta }) {
    const n = Buffer.from(nome, 'utf8');
    if (n.length > LIMITE_16) throw erro(`Nome grande demais para o zip: ${nome.slice(0, 200)}`);
    const { hora, data } = dataDos(mtimeMs);
    const inicio = pos;
    const grande = forcarZip64 || tam >= LIMITE_32 || comp >= LIMITE_32;       // tamanhos em 8 bytes
    const longe = grande || inicio >= LIMITE_32;                               // posição em 8 bytes
    const versao = longe ? 45 : 20;
    const exLocal = grande ? extra64(tam, comp) : Buffer.alloc(0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(grande ? 45 : 20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(metodo, 8);
    local.writeUInt16LE(hora, 10); local.writeUInt16LE(data, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(grande ? LIMITE_32 : comp, 18); local.writeUInt32LE(grande ? LIMITE_32 : tam, 22);
    local.writeUInt16LE(n.length, 26); local.writeUInt16LE(exLocal.length, 28);
    const exCentral = longe ? extra64(tam, comp, inicio) : Buffer.alloc(0);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE((3 << 8) | versao, 4); c.writeUInt16LE(versao, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(metodo, 10);
    c.writeUInt16LE(hora, 12); c.writeUInt16LE(data, 14); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(longe ? LIMITE_32 : comp, 20); c.writeUInt32LE(longe ? LIMITE_32 : tam, 24);
    c.writeUInt16LE(n.length, 28); c.writeUInt16LE(exCentral.length, 30); c.writeUInt16LE(0, 32); c.writeUInt16LE(0, 34); c.writeUInt16LE(0, 36);
    c.writeUInt32LE((((pasta ? 0o040000 : 0o100000) | (modo & 0o777)) << 16 | (pasta ? 0x10 : 0)) >>> 0, 38); c.writeUInt32LE(longe ? LIMITE_32 : inicio, 42);
    const registro = Buffer.concat([c, n, exCentral]);
    central.push(registro); tamCentral += registro.length;
    escrever(Buffer.concat([local, n, exLocal]));
  }

  return {
    pasta(nome, st) { cabecalho(nome.endsWith('/') ? nome : `${nome}/`, { metodo: 0, crc: 0, comp: 0, tam: 0, mtimeMs: st.mtimeMs, modo: 0o755, pasta: true }); },
    // `origemFd`: descritor já aberto (sem seguir link) e o stat dele
    arquivo(nome, origemFd, st) {
      if (st.size <= COMPRIMIR_ATE) {
        const bruto = Buffer.alloc(st.size);
        let lido = 0; while (lido < bruto.length) { const k = fs.readSync(origemFd, bruto, lido, bruto.length - lido, lido); if (!k) break; lido += k; }
        const dados = bruto.subarray(0, lido);
        const comp = zlib.deflateRawSync(dados, { level: 6 });
        const usar = comp.length < dados.length ? comp : dados;
        cabecalho(nome, { metodo: usar === comp ? 8 : 0, crc: crc32(dados), comp: usar.length, tam: dados.length, mtimeMs: st.mtimeMs, modo: st.mode });
        escrever(usar);
        return;
      }
      // grande: uma passada para o CRC, outra para copiar (sem guardar o arquivo inteiro na memória)
      const buf = Buffer.allocUnsafe(PEDACO);
      let crc = 0; let tam = 0; let k;
      while ((k = fs.readSync(origemFd, buf, 0, PEDACO, tam)) > 0) { crc = crc32(buf.subarray(0, k), crc); tam += k; }
      cabecalho(nome, { metodo: 0, crc, comp: tam, tam, mtimeMs: st.mtimeMs, modo: st.mode });
      let copiado = 0;
      while (copiado < tam && (k = fs.readSync(origemFd, buf, 0, Math.min(PEDACO, tam - copiado), copiado)) > 0) { escrever(buf.subarray(0, k)); copiado += k; }
      // o arquivo encolheu entre as duas passadas (alguém gravou nele): completa com zeros para o zip não ficar torto;
      // o CRC não vai bater e a leitura acusa esse arquivo, sem estragar os outros
      while (copiado < tam) { const falta = Math.min(PEDACO, tam - copiado); escrever(Buffer.alloc(falta)); copiado += falta; }
    },
    fechar() {
      const inicio = pos; const qtd = central.length;
      for (const c of central) escrever(c);
      if (forcarZip64 || qtd >= LIMITE_16 || inicio >= LIMITE_32 || tamCentral >= LIMITE_32) {
        const fim64 = Buffer.alloc(56); const ondeFim64 = pos;
        fim64.writeUInt32LE(0x06064b50, 0); fim64.writeBigUInt64LE(44n, 4); fim64.writeUInt16LE((3 << 8) | 45, 12); fim64.writeUInt16LE(45, 14);
        fim64.writeBigUInt64LE(BigInt(qtd), 24); fim64.writeBigUInt64LE(BigInt(qtd), 32); fim64.writeBigUInt64LE(BigInt(tamCentral), 40); fim64.writeBigUInt64LE(BigInt(inicio), 48);
        const onde = Buffer.alloc(20);
        onde.writeUInt32LE(0x07064b50, 0); onde.writeBigUInt64LE(BigInt(ondeFim64), 8); onde.writeUInt32LE(1, 16);
        escrever(Buffer.concat([fim64, onde]));
      }
      const fim = Buffer.alloc(22);
      fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(Math.min(qtd, LIMITE_16), 8); fim.writeUInt16LE(Math.min(qtd, LIMITE_16), 10);
      fim.writeUInt32LE(Math.min(tamCentral, LIMITE_32), 12); fim.writeUInt32LE(Math.min(inicio, LIMITE_32), 16);
      if (forcarZip64) { fim.writeUInt16LE(LIMITE_16, 8); fim.writeUInt16LE(LIMITE_16, 10); fim.writeUInt32LE(LIMITE_32, 12); fim.writeUInt32LE(LIMITE_32, 16); }
      escrever(fim);
      return { entradas: qtd, bytes: pos };
    },
  };
}

function lerEm(fd, pos, n) {
  const b = Buffer.alloc(n);
  let lido = 0; while (lido < n) { const k = fs.readSync(fd, b, lido, n - lido, pos + lido); if (!k) break; lido += k; }
  if (lido < n) throw erro('O arquivo zip está incompleto ou corrompido.');
  return b;
}
function nomeDe(b, utf8) {
  if (!utf8) { try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return b.toString('latin1'); } }
  return b.toString('utf8');
}
const numero = (grande) => { if (grande > BigInt(Number.MAX_SAFE_INTEGER)) throw erro('O arquivo zip está corrompido.'); return Number(grande); };

// lista as entradas pelo diretório central: [{ nome, pasta, link, metodo, crc, comp, tam, local, modo }]
export function listarZip(fd) {
  const total = fs.fstatSync(fd).size;
  if (total < 22) throw erro('Este arquivo não é um zip.');
  const tamCauda = Math.min(total, 65_557);
  const cauda = lerEm(fd, total - tamCauda, tamCauda);
  let i = cauda.length - 22;
  while (i >= 0 && cauda.readUInt32LE(i) !== 0x06054b50) i--;
  if (i < 0) throw erro('Este arquivo não é um zip.');
  let qtd = cauda.readUInt16LE(i + 10); let tamCentral = cauda.readUInt32LE(i + 12); let iniCentral = cauda.readUInt32LE(i + 16);
  if (qtd === LIMITE_16 || iniCentral === LIMITE_32 || tamCentral === LIMITE_32) {
    // zip64: o localizador fica logo antes do fim e aponta para o registro com os números de 8 bytes
    const ondeFim = total - tamCauda + i;
    if (ondeFim < 20) throw erro('O arquivo zip está incompleto ou corrompido.');
    const onde = lerEm(fd, ondeFim - 20, 20);
    if (onde.readUInt32LE(0) !== 0x07064b50) throw erro('O arquivo zip está incompleto ou corrompido.');
    const pos64 = numero(onde.readBigUInt64LE(8));
    if (pos64 + 56 > total) throw erro('O arquivo zip está incompleto ou corrompido.');
    const fim64 = lerEm(fd, pos64, 56);
    if (fim64.readUInt32LE(0) !== 0x06064b50) throw erro('O arquivo zip está corrompido.');
    qtd = numero(fim64.readBigUInt64LE(32)); tamCentral = numero(fim64.readBigUInt64LE(40)); iniCentral = numero(fim64.readBigUInt64LE(48));
  }
  if (iniCentral + tamCentral > total) throw erro('O arquivo zip está incompleto ou corrompido.');
  if (tamCentral > MAX_CENTRAL || qtd * 46 > tamCentral) throw erro('O arquivo zip está corrompido.');
  const c = lerEm(fd, iniCentral, tamCentral);
  const out = []; let p = 0;
  for (let k = 0; k < qtd; k++) {
    if (p + 46 > c.length || c.readUInt32LE(p) !== 0x02014b50) throw erro('O arquivo zip está corrompido.');
    const feitoEm = c.readUInt16LE(p + 4) >> 8; const flags = c.readUInt16LE(p + 8); const metodo = c.readUInt16LE(p + 10);
    const nl = c.readUInt16LE(p + 28); const el = c.readUInt16LE(p + 30); const cl = c.readUInt16LE(p + 32);
    const externo = c.readUInt32LE(p + 38);
    if (p + 46 + nl + el + cl > c.length) throw erro('O arquivo zip está corrompido.');
    const nome = nomeDe(c.subarray(p + 46, p + 46 + nl), Boolean(flags & 0x800));
    let comp = c.readUInt32LE(p + 20); let tam = c.readUInt32LE(p + 24); let local = c.readUInt32LE(p + 42);
    if (tam === LIMITE_32 || comp === LIMITE_32 || local === LIMITE_32) {
      // zip64: os valores de verdade estão no campo extra 0x0001, na ordem tamanho, comprimido, posição (só os que estouraram)
      const ex = c.subarray(p + 46 + nl, p + 46 + nl + el);
      let q = 0; let achou = false;
      while (q + 4 <= ex.length) {
        const id = ex.readUInt16LE(q); const n = ex.readUInt16LE(q + 2);
        if (id === 0x0001) {
          let r = q + 4; const fimCampo = Math.min(ex.length, q + 4 + n);
          const proximo = () => { if (r + 8 > fimCampo) throw erro('O arquivo zip está corrompido.'); const v = numero(ex.readBigUInt64LE(r)); r += 8; return v; };
          if (tam === LIMITE_32) tam = proximo();
          if (comp === LIMITE_32) comp = proximo();
          if (local === LIMITE_32) local = proximo();
          achou = true; break;
        }
        q += 4 + n;
      }
      if (!achou) throw erro('O arquivo zip está corrompido.');
    }
    const modoUnix = feitoEm === 3 ? externo >>> 16 : 0;
    const tipo = modoUnix & 0o170000;
    out.push({
      nome, metodo, criptografado: Boolean(flags & 1), crc: c.readUInt32LE(p + 16), comp, tam, local,
      pasta: nome.endsWith('/') || nome.endsWith('\\') || tipo === 0o040000 || Boolean(externo & 0x10 && feitoEm !== 3),
      link: tipo === 0o120000, executavel: Boolean(modoUnix & 0o100),
    });
    p += 46 + nl + el + cl;
  }
  return out;
}

// descompacta UMA entrada (não pasta) para `destino` (criado aqui, exclusivo). Para no tamanho declarado e confere o CRC.
export async function extrairEntrada(fd, ent, destino, { modo = 0o644 } = {}) {
  if (ent.criptografado) throw erro(`Arquivo protegido por senha no zip: ${ent.nome}`);
  if (ent.metodo !== 0 && ent.metodo !== 8) throw erro(`Compressão não suportada no zip (${ent.metodo}): ${ent.nome}`);
  const lh = lerEm(fd, ent.local, 30);
  if (lh.readUInt32LE(0) !== 0x04034b50) throw erro('O arquivo zip está corrompido.');
  const inicio = ent.local + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
  const saidaFd = fs.openSync(destino, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), modo);
  let crc = 0; let tam = 0;
  try {
    const fonte = ent.comp ? fs.createReadStream(null, { fd, start: inicio, end: inicio + ent.comp - 1, autoClose: false }) : [];
    const etapas = [fonte];
    if (ent.metodo === 8) etapas.push(zlib.createInflateRaw());
    etapas.push(async function* (it) {
      for await (const b of it) { tam += b.length; if (tam > ent.tam) throw erro(`Arquivo maior do que o zip declara: ${ent.nome}`); crc = crc32(b, crc); yield b; }
    });
    etapas.push(fs.createWriteStream(null, { fd: saidaFd, autoClose: false }));
    await pipeline(...etapas);
  } finally { fs.closeSync(saidaFd); }
  if (tam !== ent.tam || crc !== ent.crc) throw erro(`Arquivo corrompido dentro do zip: ${ent.nome}`);
  return tam;
}
