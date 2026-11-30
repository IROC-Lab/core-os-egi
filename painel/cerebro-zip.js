// Core OS · baixar e enviar o cérebro inteiro em zip (Configurações › Cérebro). Vindo do EGI Brain, sem empresas.
//
// Este é o cérebro pessoal do dono, no servidor dele: sem limite de tamanho e sem deixar nada de fora.
// Baixar: TUDO da pasta do cérebro, inclusive credenciais (.env, chaves) e pastas de programa (node_modules, .git).
// Só links simbólicos não entram. Pastas vazias entram, para a estrutura voltar igual.
// Enviar: SUBSTITUI o cérebro pelo conteúdo do zip. Antes de tocar em qualquer coisa, valida o zip inteiro e
// descompacta numa pasta de trabalho; só então troca. Credencial ou pasta de programa que está no cérebro e NÃO veio
// no zip continua (zip feito em outro lugar não apaga o .env daqui). Se algo falhar na troca, o cérebro anterior volta.
// A pasta de trabalho fica DENTRO do cérebro (.cerebro-envio-xxxx): assim a troca é sempre no mesmo disco, mesmo
// quando o cérebro é um volume montado sozinho.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { extrairEntrada, listarZip, novoZip } from './zip.js';

// o que um envio nunca apaga quando o zip não traz
const PASTAS_FORA = new Set(['node_modules', '.git', '__pycache__', '.venv', '.ssh', '.gnupg', '.aws', '.cache']);
const CREDENCIAL = [
  /^\.env(\..*)?$/i, /^\.netrc$/i, /^\.npmrc$/i, /^\.pgpass$/i, /^auth\.json$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i, /\.(pem|key|p12|pfx|keystore)$/i,
];
// Nome sugestivo não basta quando o arquivo é documento: `memoria/tokens.md` e `marca/tokens.css` são conhecimento.
const NOME_SENSIVEL = [/^\.?credentials(\..*)?$/i, /^cookies?(\..*)?$/i, /^tokens?(\.[^.]+)?$/i];
const DOCUMENTO = /^[^.].*\.(md|css|scss)$/i;
const nomeSensivel = (nome) => !DOCUMENTO.test(nome) && NOME_SENSIVEL.some((r) => r.test(nome));
export const ehCredencial = (rel) => {
  const partes = String(rel).split(/[\\/]/);
  return partes.some((x) => PASTAS_FORA.has(x)) || CREDENCIAL.some((r) => r.test(partes[partes.length - 1])) || nomeSensivel(partes[partes.length - 1]);
};
// pasta de trabalho de um envio (some no fim; se sobrar de uma queda, não entra em zip nem é mexida)
const TRABALHO = /^\.cerebro-envio-[0-9a-f]{12}$/;
const NOFOLLOW = fs.constants.O_NOFOLLOW || 0; // não existe no Windows (só desenvolvimento)
const NONBLOCK = fs.constants.O_NONBLOCK || 0;

const erro = (msg, status = 400) => Object.assign(new Error(msg), { status });
const LIXO = /(^|\/)(__MACOSX(\/|$)|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i;
const proibido = (s) => { for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c < 32 || c === 127) return true; } return false; };

// nome relativo seguro (sem raiz, sem "..", sem controle) ou null
export function nomeSeguro(bruto) {
  const s = String(bruto ?? '').replace(/\\/g, '/');
  if (!s || s.length > 1024 || proibido(s) || s.startsWith('/') || /^[A-Za-z]:/.test(s)) return null;
  const partes = s.split('/').filter(Boolean);
  if (!partes.length || partes.some((p) => p === '.' || p === '..' || p.length > 255)) return null;
  return partes.join('/');
}

// ---------- baixar ----------
export function zipar({ cerebro, arquivo }) {
  const raiz = fs.lstatSync(cerebro);
  if (!raiz.isDirectory()) throw erro('A pasta do cérebro não existe.', 404);
  const fd = fs.openSync(arquivo, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW, 0o600);
  const ignorados = []; let arquivos = 0; let pastas = 0;
  try {
    const z = novoZip(fd);
    const andar = (dir) => {
      const ents = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
      for (const ent of ents) {
        const p = path.join(dir, ent.name);
        const rel = path.relative(cerebro, p).split(path.sep).join('/');
        if (ent.isSymbolicLink() || ent.name.endsWith('.enviando') || (dir === cerebro && TRABALHO.test(ent.name))) continue;
        if (ent.isDirectory()) {
          let st; try { st = fs.lstatSync(p); } catch { continue; }
          z.pasta(rel, st); pastas++; andar(p); continue;
        }
        if (!ent.isFile()) continue;
        let f;
        try { f = fs.openSync(p, fs.constants.O_RDONLY | NOFOLLOW | NONBLOCK); } catch { if (ignorados.length < 200) ignorados.push(rel); continue; }
        try { const st = fs.fstatSync(f); if (st.isFile()) { z.arquivo(rel, f, st); arquivos++; } } finally { fs.closeSync(f); }
      }
    };
    andar(cerebro);
    const r = z.fechar();
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    return { arquivos, pastas, bytes: r.bytes, ignorados };
  } catch (e) {
    try { fs.closeSync(fd); } catch { /* já fechado */ }
    fs.rmSync(arquivo, { force: true });
    throw e;
  }
}

// ---------- enviar ----------
// confere o zip inteiro e devolve o plano: [{ rel, ent }] e as pastas. Nada é gravado aqui.
export function planejar(fd, { maxBytes = Infinity } = {}) {
  const ents = listarZip(fd);
  const validos = []; const ignorados = [];
  for (const ent of ents) {
    const rel = nomeSeguro(ent.nome);
    if (!rel) throw erro(`Nome inválido dentro do zip: ${String(ent.nome).slice(0, 200)}`);
    if (LIXO.test(rel)) continue;
    if (ent.link) { ignorados.push(rel); continue; }
    validos.push({ rel, ent });
  }
  // zip feito da pasta (Windows: "Enviar para › Pasta compactada"): tudo dentro de uma pasta só, sem CLAUDE.md na raiz
  const temNaRaiz = validos.some((v) => v.rel === 'CLAUDE.md' && !v.ent.pasta);
  const primeiras = new Set(validos.map((v) => v.rel.split('/')[0]));
  let prefixo = '';
  if (!temNaRaiz && primeiras.size === 1) {
    const unica = [...primeiras][0];
    if (validos.some((v) => v.rel === `${unica}/CLAUDE.md` && !v.ent.pasta)) prefixo = `${unica}/`;
  }
  const arquivos = new Map(); const pastas = new Set();
  let total = 0;
  for (const v of validos) {
    if (prefixo && v.rel === prefixo.slice(0, -1)) continue;
    const rel = prefixo ? v.rel.slice(prefixo.length) : v.rel;
    if (!rel) continue;
    if (TRABALHO.test(rel.split('/')[0])) { ignorados.push(rel); continue; }
    const partes = rel.split('/');
    for (let i = 1; i < partes.length; i++) pastas.add(partes.slice(0, i).join('/'));
    if (v.ent.pasta) { pastas.add(rel); continue; }
    if (arquivos.has(rel)) throw erro(`Arquivo repetido dentro do zip: ${rel}`);
    total += v.ent.tam;
    if (total > maxBytes) throw erro(`O conteúdo do zip passa de ${Math.round(maxBytes / 1024 ** 3)} GB descompactado.`, 413);
    arquivos.set(rel, v.ent);
  }
  for (const rel of arquivos.keys()) if (pastas.has(rel)) throw erro(`O zip tem um arquivo e uma pasta com o mesmo nome: ${rel}`);
  if (!arquivos.has('CLAUDE.md')) throw erro('Este zip não parece um cérebro: falta o CLAUDE.md na raiz (ou numa única pasta).');
  return { arquivos, pastas, ignorados, total };
}

// só confere (antes de guardar a cópia e pausar as conversas): o mesmo plano que a restauração vai seguir
export function conferirZip({ zip, maxBytes }) {
  const fd = fs.openSync(zip, fs.constants.O_RDONLY | NOFOLLOW);
  try { const p = planejar(fd, { maxBytes }); return { arquivos: p.arquivos.size, pastas: p.pastas.size, bytes: p.total }; } finally { fs.closeSync(fd); }
}

const existe = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };

// credenciais e pastas de programa do cérebro atual: o caminho mais alto de cada uma (não desce em pasta preservada)
function preservaveis(cerebro) {
  const out = [];
  const andar = (dir) => {
    let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      const p = path.join(dir, ent.name);
      const rel = path.relative(cerebro, p).split(path.sep).join('/');
      if (ent.isSymbolicLink() || (dir === cerebro && TRABALHO.test(ent.name))) continue;
      if (ehCredencial(rel)) { out.push(rel); continue; }
      if (ent.isDirectory()) andar(p);
    }
  };
  andar(cerebro);
  return out;
}

export async function restaurar({ cerebro, zip, trabalho, maxBytes }) {
  const raiz = fs.lstatSync(cerebro);
  if (!raiz.isDirectory()) throw erro('A pasta do cérebro não existe.', 404);
  const fd = fs.openSync(zip, fs.constants.O_RDONLY | NOFOLLOW);
  try { fs.mkdirSync(trabalho, { recursive: false, mode: 0o700 }); } catch (e) { fs.closeSync(fd); throw e; }
  const novo = path.join(trabalho, 'novo'); const antigo = path.join(trabalho, 'antigo');
  const preservados = []; let trocado = false;
  try {
    const plano = planejar(fd, { maxBytes });
    // 1) descompacta tudo na pasta de trabalho
    fs.mkdirSync(novo, { mode: 0o755 });
    for (const rel of [...plano.pastas].sort()) fs.mkdirSync(path.join(novo, rel), { recursive: true, mode: 0o755 });
    for (const [rel, ent] of plano.arquivos) {
      const destino = path.join(novo, rel);
      fs.mkdirSync(path.dirname(destino), { recursive: true, mode: 0o755 });
      await extrairEntrada(fd, ent, destino, { modo: ent.executavel ? 0o755 : 0o644 });
    }
    // 2) o que fica do cérebro atual (credenciais, pastas de programa) passa para o novo, se o zip não trouxe
    for (const rel of preservaveis(cerebro)) {
      const alvo = path.join(novo, rel);
      if (existe(alvo)) continue;
      fs.mkdirSync(path.dirname(alvo), { recursive: true, mode: 0o755 });
      fs.renameSync(path.join(cerebro, rel), alvo);
      preservados.push(rel);
    }
    // 3) troca: o atual vai para "antigo", o novo entra. Falhou no meio: desfaz.
    fs.mkdirSync(antigo, { mode: 0o700 });
    const saiu = []; const entrou = [];
    try {
      for (const nome of fs.readdirSync(cerebro)) { if (TRABALHO.test(nome)) continue; fs.renameSync(path.join(cerebro, nome), path.join(antigo, nome)); saiu.push(nome); }
      for (const nome of fs.readdirSync(novo)) { fs.renameSync(path.join(novo, nome), path.join(cerebro, nome)); entrou.push(nome); }
    } catch (e) {
      for (const nome of entrou) { try { fs.renameSync(path.join(cerebro, nome), path.join(novo, nome)); } catch { /* segue desfazendo */ } }
      for (const nome of saiu) { try { fs.renameSync(path.join(antigo, nome), path.join(cerebro, nome)); } catch { /* segue desfazendo */ } }
      throw e;
    }
    trocado = true;
    return { arquivos: plano.arquivos.size, pastas: plano.pastas.size, bytes: plano.total, preservados, ignorados: plano.ignorados.slice(0, 200) };
  } catch (e) {
    // não trocou: as credenciais que já tinham ido para o novo voltam para o cérebro antes de a pasta de trabalho sumir
    if (!trocado) {
      for (const rel of preservados) {
        try { fs.mkdirSync(path.dirname(path.join(cerebro, rel)), { recursive: true }); fs.renameSync(path.join(novo, rel), path.join(cerebro, rel)); } catch { /* segue */ }
      }
    }
    throw e;
  } finally {
    fs.closeSync(fd);
    fs.rmSync(trabalho, { recursive: true, force: true });
  }
}

// dentro do próprio cérebro: mesma partição, sempre
export const nomeTrabalho = (cerebro) => path.join(cerebro, `.cerebro-envio-${crypto.randomBytes(6).toString('hex')}`);
