// Baixar e enviar o cérebro pelas rotas do painel (cerebro-rotas.js), de ponta a ponta, num servidor de teste:
// prepara e baixa o zip, envia em pedaços, troca o cérebro, guarda a cópia do anterior e recusa o que não presta.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import express from 'express';
import { rotasCerebro } from '../cerebro-rotas.js';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'core-os-cerebro-rotas-'));
const vault = path.join(TMP, 'cerebro'); const dados = path.join(TMP, 'dados');
const estado = { ocupado: '', pausas: 0 };
let servidor; let base;

function gravar(raiz, arquivos) {
  for (const [rel, c] of Object.entries(arquivos)) { const p = path.join(raiz, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); }
}
function ler(raiz) {
  const out = {};
  (function andar(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) andar(p); else if (e.isFile()) out[path.relative(raiz, p).split(path.sep).join('/')] = fs.readFileSync(p, 'utf8');
    }
  })(raiz);
  return out;
}
const json = async (caminho, opcoes = {}) => { const r = await fetch(base + caminho, opcoes); return { status: r.status, corpo: await r.json() }; };
const post = (caminho, corpo) => json(caminho, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo ?? {}) });
async function esperar() {
  for (let i = 0; i < 400; i++) {
    const { corpo } = await json('/api/cerebro');
    if (corpo.tarefa && corpo.tarefa.estado !== 'andando') return corpo;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('a tarefa não terminou');
}
async function baixar() {
  assert.equal((await post('/api/cerebro/baixar')).status, 200);
  const fim = await esperar();
  assert.equal(fim.tarefa.estado, 'pronto', fim.tarefa.erro);
  const r = await fetch(`${base}/api/cerebro/baixar/arquivo`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition'), /cerebro-\d{4}-\d{2}-\d{2}\.zip/);
  return { zip: Buffer.from(await r.arrayBuffer()), tarefa: fim.tarefa };
}
// envia em pedaços de `pedaco` bytes e conclui; devolve o estado final
async function enviar(zip, pedaco = 700) {
  const ini = await post('/api/cerebro/envio', { tamanho: zip.length });
  assert.equal(ini.status, 200, JSON.stringify(ini.corpo));
  for (let pos = 0; pos < zip.length; pos += pedaco) {
    const r = await json(`/api/cerebro/envio/${ini.corpo.id}?pos=${pos}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: zip.subarray(pos, pos + pedaco) });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
  }
  const c = await post(`/api/cerebro/envio/${ini.corpo.id}/concluir`);
  if (c.status !== 200) return c;
  return { status: 200, corpo: await esperar() };
}

before(async () => {
  gravar(vault, { 'CLAUDE.md': '# Meu cérebro', 'memoria/a.md': 'primeira versão', 'conteudo/ideias/b.md': 'x'.repeat(3000), '.env': 'SEGREDO=1', '.claude/skills/zap/motor/rodar.sh': '#!/bin/sh\necho oi' });
  const app = express();
  app.use(express.json());
  rotasCerebro(app, { vault, dados, ocupado: () => estado.ocupado, pausar: () => { estado.pausas++; return 0; } });
  await new Promise((ok) => { servidor = app.listen(0, '127.0.0.1', ok); });
  base = `http://127.0.0.1:${servidor.address().port}`;
});
after(() => { servidor?.close(); servidor?.closeAllConnections(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('baixar, mexer no cérebro e enviar de volta: volta ao que era, com a cópia do que estava', async () => {
  const { zip, tarefa } = await baixar();
  assert.equal(tarefa.resultado.arquivos, 5, 'tudo entra, inclusive o .env');
  assert.equal(tarefa.resultado.deFora, 0);
  const original = ler(vault);

  gravar(vault, { 'memoria/a.md': 'mudou depois do download', 'tasks/nova.md': 'criada depois', '.env': 'SEGREDO=2' });
  fs.rmSync(path.join(vault, 'conteudo'), { recursive: true });

  const fim = await enviar(zip);
  assert.equal(fim.corpo.tarefa.estado, 'pronto', fim.corpo.tarefa.erro);
  assert.equal(fim.corpo.tarefa.resultado.preservados, 0);
  assert.equal(estado.pausas, 1, 'as conversas pausam antes da troca');
  assert.deepEqual(ler(vault), original, 'cérebro igual ao que foi baixado, .env inclusive');
  assert.equal(fim.corpo.copias.length, 1);

  // a cópia automática guarda o que estava no cérebro na hora do envio
  const copia = await fetch(`${base}/api/cerebro/copias/${fim.corpo.copias[0].nome}`);
  assert.equal(copia.status, 200);
  const volta = await enviar(Buffer.from(await copia.arrayBuffer()), 5000);
  assert.equal(volta.corpo.tarefa.estado, 'pronto', volta.corpo.tarefa.erro);
  const agora = ler(vault);
  assert.equal(agora['memoria/a.md'], 'mudou depois do download');
  assert.equal(agora['tasks/nova.md'], 'criada depois');
  assert.ok(!('conteudo/ideias/b.md' in agora));
  assert.equal(agora['.env'], 'SEGREDO=2', 'a cópia automática leva o .env da hora');
  assert.deepEqual(fs.readdirSync(path.join(dados, 'cerebro-tmp')), [], 'nada fica para trás na pasta temporária');
});

test('zip que não presta: recusado, e o cérebro fica como estava', async () => {
  const antes = ler(vault);
  const lixo = Buffer.from('isto não é um zip, mas tem mais de vinte e dois bytes');
  const fim = await enviar(lixo);
  assert.equal(fim.corpo.tarefa.estado, 'erro');
  assert.match(fim.corpo.tarefa.erro, /não foi trocado/);
  assert.deepEqual(ler(vault), antes);
});

test('pedaço fora de ordem, envio incompleto e cérebro ocupado: recusados sem trocar nada', async () => {
  const { zip } = await baixar();
  const antes = ler(vault);
  const ini = await post('/api/cerebro/envio', { tamanho: zip.length });
  const put = (pos, corpo) => json(`/api/cerebro/envio/${ini.corpo.id}?pos=${pos}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: corpo });
  assert.equal((await put(10, zip.subarray(10, 20))).status, 409, 'fora de ordem');
  assert.equal((await put(0, zip.subarray(0, 100))).status, 200);
  assert.equal((await put(0, zip.subarray(0, 100))).status, 409, 'pedaço repetido');
  assert.equal((await post(`/api/cerebro/envio/${ini.corpo.id}/concluir`)).status, 400, 'incompleto');
  assert.equal((await put(100, Buffer.alloc(zip.length))).status, 413, 'maior do que o declarado');
  assert.equal((await put(100, zip.subarray(100))).status, 200, 'depois da recusa, segue de onde estava');

  estado.ocupado = 'O cérebro está respondendo uma mensagem agora.';
  const ocupado = await post(`/api/cerebro/envio/${ini.corpo.id}/concluir`);
  assert.equal(ocupado.status, 409);
  estado.ocupado = '';
  assert.deepEqual(ler(vault), antes);

  assert.equal((await post('/api/cerebro/envio', { tamanho: 5 })).status, 400);
  const semLimite = await post('/api/cerebro/envio', { tamanho: 50 * 1024 ** 3 });
  assert.equal(semLimite.status, 200, 'zip de 50 GB é aceito: não há limite de tamanho');
  await json(`/api/cerebro/envio/${semLimite.corpo.id}`, { method: 'DELETE' });
  assert.equal((await fetch(`${base}/api/cerebro/copias/..%2F..%2Fsegredo`)).status, 404);
});
