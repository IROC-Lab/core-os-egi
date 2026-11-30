// Core OS · baixar e enviar o cérebro em zip pelo painel (Configurações › Cérebro).
//
// Tudo anda em segundo plano, com uma tarefa por vez, e a tela pergunta como está (GET /api/cerebro):
// o painel fica atrás de um proxy (Cloudflare) que corta resposta demorada e corpo acima de ~100 MB.
//   Baixar: POST /api/cerebro/baixar prepara o zip; pronto, GET /api/cerebro/baixar/arquivo entrega.
//   Enviar: POST /api/cerebro/envio abre; PUT /api/cerebro/envio/:id?pos=N manda um pedaço por vez;
//           POST /api/cerebro/envio/:id/concluir confere o zip, guarda uma cópia do cérebro atual, pausa as
//           conversas e só então troca. Zip recusado: nada muda.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nomeTrabalho } from './cerebro-zip.js';

const OPERACAO = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cerebro-operacao.js');
const PEDACO = 16 * 1048576;          // tamanho que a tela usa em cada pedaço
const PEDACO_MAX = 64 * 1048576;      // o que o servidor aceita num pedaço
const COPIAS = 3;                     // cópias automáticas guardadas (uma antes de cada envio)
const VALIDADE_ZIP = 60 * 60_000;     // o zip preparado fica 1 h esperando o download
const NOME_COPIA = /^copia-\d{8}-\d{6}\.zip$/;

// roda a operação num processo filho e devolve o resultado dela
function operar(op, args, timeoutMs = 12 * 3600_000) {
  return new Promise((ok, falha) => {
    const p = spawn(process.execPath, [OPERACAO, op, JSON.stringify(args)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let saida = ''; let ruido = '';
    const prazo = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (d) => { saida += d; });
    p.stderr.on('data', (d) => { ruido = (ruido + d).slice(-2000); });
    p.on('error', (e) => { clearTimeout(prazo); falha(e); });
    p.on('close', () => {
      clearTimeout(prazo);
      let r = null; try { r = JSON.parse(saida); } catch { /* morreu sem responder */ }
      if (r?.ok) return ok(r.r);
      falha(Object.assign(new Error(r?.erro || ruido.trim().split('\n').pop() || 'A operação parou no meio.'), { status: r?.status || 500 }));
    });
  });
}

const carimbo = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
const hoje = () => { const c = carimbo(); return `${c.slice(0, 4)}-${c.slice(4, 6)}-${c.slice(6, 8)}`; };

// scripts das skills voltam executáveis (zip feito no Windows não guarda essa permissão)
function scriptsExecutaveis(cerebro) {
  const skills = path.join(cerebro, '.claude', 'skills');
  const andar = (dir, emMotor) => {
    let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      const p = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) andar(p, emMotor || ent.name === 'motor');
      else if (emMotor && /\.(sh|py)$/.test(ent.name)) { try { fs.chmodSync(p, 0o755); } catch { /* segue */ } }
    }
  };
  andar(skills, false);
}

// opcoes: { vault, dados, maxMb (0 = sem limite), ocupado(): texto|'' , pausar(): quantas conversas pausou }
export function rotasCerebro(app, { vault, dados, maxMb = 0, ocupado = () => '', pausar = () => 0 }) {
  const TMP = path.join(dados, 'cerebro-tmp');
  const DIR_COPIAS = path.join(dados, 'copias-cerebro');
  fs.rmSync(TMP, { recursive: true, force: true }); // sobras de uma execução anterior
  fs.mkdirSync(TMP, { recursive: true, mode: 0o700 });
  const limite = maxMb > 0 ? maxMb * 1048576 : Infinity; // por padrão não há limite: o que manda é o espaço em disco

  let tarefa = null;  // { tipo: 'baixar'|'enviar', estado: 'andando'|'pronto'|'erro', etapa, inicio, fim, resultado, erro, arquivo, nome }
  let envio = null;   // { id, arquivo, tamanho, recebido, gravando }
  let limpeza = null;
  const andando = () => tarefa?.estado === 'andando';
  const apagar = (arq) => { if (arq) fs.rmSync(arq, { force: true }); };
  const soltarZip = () => { clearTimeout(limpeza); if (tarefa?.arquivo) { apagar(tarefa.arquivo); tarefa.arquivo = null; if (tarefa.tipo === 'baixar' && tarefa.estado === 'pronto') tarefa = null; } };
  const largarEnvio = () => { if (envio) { apagar(envio.arquivo); envio = null; } };

  const copias = () => {
    let nomes = []; try { nomes = fs.readdirSync(DIR_COPIAS).filter((n) => NOME_COPIA.test(n)).sort().reverse(); } catch { /* nenhuma ainda */ }
    return nomes.map((nome) => { const st = fs.statSync(path.join(DIR_COPIAS, nome)); return { nome, bytes: st.size, quando: st.mtimeMs }; });
  };
  const publica = () => (tarefa ? {
    tipo: tarefa.tipo, estado: tarefa.estado, etapa: tarefa.etapa, inicio: tarefa.inicio, fim: tarefa.fim || null,
    resultado: tarefa.resultado || null, erro: tarefa.erro || null, baixavel: Boolean(tarefa.tipo === 'baixar' && tarefa.estado === 'pronto' && tarefa.arquivo),
  } : null);
  const resumo = (r) => ({ arquivos: r.arquivos, pastas: r.pastas, bytes: r.bytes, deFora: (r.ignorados || []).length, exemplos: (r.ignorados || []).slice(0, 12) });

  app.get('/api/cerebro', (req, res) => res.json({
    tarefa: publica(), copias: copias(), limiteMb: Number.isFinite(limite) ? Math.round(limite / 1048576) : null, pedaco: PEDACO,
    envio: envio ? { id: envio.id, tamanho: envio.tamanho, recebido: envio.recebido } : null,
  }));

  // ---------- baixar ----------
  app.post('/api/cerebro/baixar', (req, res) => {
    if (andando()) return res.status(409).json({ erro: 'Já tem uma operação do cérebro em andamento. Espere terminar.' });
    soltarZip();
    const arquivo = path.join(TMP, `baixar-${crypto.randomBytes(6).toString('hex')}.zip`);
    const t = tarefa = { tipo: 'baixar', estado: 'andando', etapa: 'Compactando o cérebro', inicio: Date.now(), nome: `cerebro-${hoje()}.zip`, arquivo: null };
    operar('zipar', { cerebro: vault, arquivo }).then((r) => {
      Object.assign(t, { estado: 'pronto', etapa: 'Pronto para baixar', fim: Date.now(), resultado: resumo(r), arquivo });
      limpeza = setTimeout(() => { if (tarefa === t) soltarZip(); }, VALIDADE_ZIP);
      limpeza.unref(); // não segura o processo aberto
    }).catch((e) => {
      apagar(arquivo);
      Object.assign(t, { estado: 'erro', fim: Date.now(), erro: e.message });
    });
    res.json({ ok: true });
  });
  app.get('/api/cerebro/baixar/arquivo', (req, res) => {
    if (!(tarefa?.tipo === 'baixar' && tarefa.estado === 'pronto' && tarefa.arquivo && fs.existsSync(tarefa.arquivo))) return res.status(404).json({ erro: 'O zip não está mais aqui. Prepare de novo.' });
    res.set('Cache-Control', 'no-store').download(tarefa.arquivo, tarefa.nome, { dotfiles: 'allow' });
  });

  // ---------- cópias automáticas (feitas antes de cada envio) ----------
  app.get('/api/cerebro/copias/:nome', (req, res) => {
    const arq = path.join(DIR_COPIAS, req.params.nome);
    if (!NOME_COPIA.test(req.params.nome) || !fs.existsSync(arq)) return res.status(404).json({ erro: 'Cópia não encontrada.' });
    res.set('Cache-Control', 'no-store').download(arq, `cerebro-${req.params.nome}`, { dotfiles: 'allow' });
  });

  // ---------- enviar (em pedaços) ----------
  app.post('/api/cerebro/envio', (req, res) => {
    if (andando()) return res.status(409).json({ erro: 'Já tem uma operação do cérebro em andamento. Espere terminar.' });
    const tamanho = Number(req.body?.tamanho);
    if (!Number.isSafeInteger(tamanho) || tamanho < 22) return res.status(400).json({ erro: 'Este arquivo não é um zip.' });
    if (tamanho > limite) return res.status(413).json({ erro: `O zip passa de ${Math.round(limite / 1048576)} MB.` });
    largarEnvio();
    const id = crypto.randomBytes(12).toString('hex');
    envio = { id, arquivo: path.join(TMP, `envio-${id}.zip`), tamanho, recebido: 0, gravando: false };
    fs.writeFileSync(envio.arquivo, '', { mode: 0o600 });
    res.json({ id, pedaco: PEDACO });
  });
  app.put('/api/cerebro/envio/:id', (req, res) => {
    const e = envio;
    if (!e || e.id !== req.params.id) return res.status(404).json({ erro: 'Este envio não existe mais. Comece de novo.' });
    if (e.gravando) return res.status(409).json({ erro: 'Um pedaço ainda está sendo gravado.' });
    const pos = Number(req.query.pos);
    if (pos !== e.recebido) return res.status(409).json({ erro: 'Pedaço fora de ordem.', recebido: e.recebido });
    const cabe = Math.min(PEDACO_MAX, e.tamanho - e.recebido);
    e.gravando = true;
    const out = fs.createWriteStream(e.arquivo, { flags: 'r+', start: pos });
    let n = 0; let fim = false;
    const desfazer = (status, erro) => {
      if (fim) return; fim = true;
      req.unpipe(out); out.destroy();
      try { fs.truncateSync(e.arquivo, pos); } catch { /* o envio já foi largado */ }
      e.gravando = false;
      if (!res.headersSent) res.status(status).json({ erro, recebido: e.recebido });
    };
    req.on('data', (d) => { n += d.length; if (n > cabe) desfazer(413, 'Pedaço maior do que o combinado.'); });
    req.on('close', () => { if (!req.complete) desfazer(400, 'O envio foi interrompido.'); });
    out.on('error', (x) => desfazer(x.code === 'ENOSPC' ? 507 : 500, x.code === 'ENOSPC' ? 'O espaço do servidor acabou.' : 'Não consegui gravar o pedaço.'));
    out.on('finish', () => {
      if (fim) return; fim = true;
      e.gravando = false;
      if (!n) return res.status(400).json({ erro: 'Pedaço vazio.', recebido: e.recebido });
      e.recebido += n;
      res.json({ recebido: e.recebido });
    });
    req.pipe(out);
  });
  app.delete('/api/cerebro/envio/:id', (req, res) => {
    if (envio?.id === req.params.id && !envio.gravando && !andando()) largarEnvio();
    res.json({ ok: true });
  });
  app.post('/api/cerebro/envio/:id/concluir', (req, res) => {
    const e = envio;
    if (!e || e.id !== req.params.id) return res.status(404).json({ erro: 'Este envio não existe mais. Comece de novo.' });
    if (andando()) return res.status(409).json({ erro: 'Já tem uma operação do cérebro em andamento. Espere terminar.' });
    if (e.gravando || e.recebido !== e.tamanho) return res.status(400).json({ erro: 'O arquivo não chegou inteiro. Envie de novo.' });
    const motivo = ocupado();
    if (motivo) return res.status(409).json({ erro: motivo });
    envio = null; soltarZip();
    const t = tarefa = { tipo: 'enviar', estado: 'andando', etapa: 'Conferindo o zip', inicio: Date.now() };
    (async () => {
      let copia = null;
      try {
        // 1) confere tudo antes de tocar em qualquer coisa
        const visto = await operar('conferir', { zip: e.arquivo });
        // 2) cópia do cérebro atual, fora da pasta do cérebro
        t.etapa = 'Guardando uma cópia do cérebro atual';
        fs.mkdirSync(DIR_COPIAS, { recursive: true, mode: 0o700 });
        copia = `copia-${carimbo()}.zip`;
        const feita = path.join(DIR_COPIAS, copia);
        apagar(feita);
        await operar('zipar', { cerebro: vault, arquivo: feita });
        for (const velha of copias().slice(COPIAS)) apagar(path.join(DIR_COPIAS, velha.nome));
        // 3) ninguém grava no cérebro durante a troca
        const motivo2 = ocupado();
        if (motivo2) throw Object.assign(new Error(motivo2), { status: 409 });
        t.etapa = 'Pausando as conversas abertas';
        const pausadas = pausar();
        if (pausadas) await new Promise((r) => setTimeout(r, 1500));
        // 4) troca
        t.etapa = `Trocando o cérebro (${visto.arquivos} arquivos)`;
        const r = await operar('restaurar', { cerebro: vault, zip: e.arquivo, trabalho: nomeTrabalho(vault) });
        scriptsExecutaveis(vault);
        Object.assign(t, { estado: 'pronto', etapa: 'Cérebro trocado', fim: Date.now(), resultado: { ...resumo(r), preservados: r.preservados.length, pausadas, copia } });
      } catch (x) {
        Object.assign(t, { estado: 'erro', fim: Date.now(), erro: `O cérebro não foi trocado. ${x.message}`, resultado: copia && fs.existsSync(path.join(DIR_COPIAS, copia)) ? { copia } : null });
      } finally { apagar(e.arquivo); }
    })();
    res.json({ ok: true });
  });
}
