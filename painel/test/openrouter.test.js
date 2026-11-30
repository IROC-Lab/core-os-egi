// OpenRouter (openrouter.js e motores.js): chave e modelo guardados e validados, catálogo só com modelos que usam
// ferramentas, e o Codex chamado com o OpenRouter como provedor sem a chave na linha de comando.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { argsOpenRouter, baseDe, comandoTerminal, logado, MOTORES } from '../motores.js';
import { criarOpenRouter } from '../openrouter.js';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'core-os-openrouter-'));
after(() => { fs.rmSync(TMP, { recursive: true, force: true }); delete process.env.OPENROUTER_API_KEY; delete process.env.OPENROUTER_MODEL; });
const CHAVE = 'sk-or-v1-chave-de-teste-0123456789abcdef';

test('chave e modelo: validados, guardados em arquivo e lidos de novo na próxima subida', () => {
  const env = {};
  const or = criarOpenRouter({ dados: TMP, env });
  assert.deepEqual(or.estado(), { chave: false, final: '', modelo: '' });
  assert.throws(() => or.salvar({ chave: 'tem espaço e é curta' }), /chave/);
  assert.throws(() => or.salvar({ modelo: '../../etc/passwd; rm' }), /Modelo/);
  assert.deepEqual(or.salvar({ chave: CHAVE }), { chave: true, final: 'cdef', modelo: '' });
  assert.deepEqual(or.salvar({ modelo: 'anthropic/claude-sonnet-4.5' }), { chave: true, final: 'cdef', modelo: 'anthropic/claude-sonnet-4.5' });
  assert.equal(env.OPENROUTER_API_KEY, CHAVE);
  assert.ok(!JSON.stringify(or.estado()).includes(CHAVE), 'a chave inteira nunca volta para a tela');

  const env2 = {};
  const depois = criarOpenRouter({ dados: TMP, env: env2 });
  assert.deepEqual(depois.estado(), { chave: true, final: 'cdef', modelo: 'anthropic/claude-sonnet-4.5' });
  assert.deepEqual(depois.salvar({ chave: '' }), { chave: false, final: '', modelo: 'anthropic/claude-sonnet-4.5' });
  assert.ok(!('OPENROUTER_API_KEY' in env2));
});

test('catálogo: só modelos com ferramentas, preço por milhão, e a última lista boa fica se o OpenRouter cair', async () => {
  let chamadas = 0; let cair = false;
  const falso = async (url) => {
    chamadas++;
    assert.match(String(url), /openrouter\.ai\/api\/v1\/models\?supported_parameters=tools/);
    if (cair) throw new Error('fora do ar');
    return { ok: true, json: async () => ({ data: [
      { id: 'z/modelo-b', name: 'Zeta B', context_length: 200000, pricing: { prompt: '0.000003', completion: '0.000015' }, supported_parameters: ['tools'] },
      { id: 'a/modelo-a', name: 'Alfa A', context_length: 128000, pricing: { prompt: '0', completion: '0' } },
      { id: 'sem/ferramentas', name: 'Sem', supported_parameters: ['temperature'] },
      { id: 'id inválido com espaço', name: 'Ruim' },
    ] }) };
  };
  const or = criarOpenRouter({ dados: TMP, env: {}, fetch: falso, log: () => {} });
  const lista = await or.modelos();
  assert.deepEqual(lista.map((m) => m.id), ['a/modelo-a', 'z/modelo-b']);
  assert.deepEqual(lista[1], { id: 'z/modelo-b', nome: 'Zeta B', contexto: 200000, entrada: 3, saida: 15 });
  await or.modelos();
  assert.equal(chamadas, 1, 'cache de 1 hora');

  const semRede = criarOpenRouter({ dados: TMP, env: {}, fetch: async () => { throw new Error('fora do ar'); }, log: () => {} });
  assert.deepEqual(await semRede.modelos(), []);
  cair = true;
  assert.equal((await or.modelos()).length, 2);
});

test('motor: roda pelo Codex com o OpenRouter como provedor; a chave fica só no ambiente', () => {
  assert.equal(baseDe('openrouter'), 'codex');
  assert.equal(baseDe('claude'), 'claude');
  assert.ok(MOTORES.openrouter);
  delete process.env.OPENROUTER_API_KEY; delete process.env.OPENROUTER_MODEL;
  assert.equal(logado('openrouter'), false);
  const sem = comandoTerminal({ id: 'c1', motor: 'openrouter' }, { prompt: 'regra' });
  assert.equal(sem.bin, 'bash', 'sem chave: aviso no terminal em vez de abrir o Codex');

  process.env.OPENROUTER_API_KEY = CHAVE; process.env.OPENROUTER_MODEL = 'anthropic/claude-sonnet-4.5';
  assert.equal(logado('openrouter'), true);
  const args = argsOpenRouter();
  assert.ok(args.includes('model_provider="openrouter"') && args.includes('model="anthropic/claude-sonnet-4.5"'));
  assert.ok(args.includes('model_providers.openrouter.env_key="OPENROUTER_API_KEY"'));
  const com = comandoTerminal({ id: 'c1', motor: 'openrouter' }, { prompt: 'regra' });
  assert.ok(com.args.includes('model_provider="openrouter"'));
  assert.ok(!JSON.stringify(com).includes(CHAVE), 'a chave nunca vai na linha de comando');
  const retoma = comandoTerminal({ id: 'c1', motor: 'openrouter', sessaoMotor: 'sessao-123' }, { prompt: 'regra' });
  assert.equal(retoma.args[0], 'resume');
  assert.equal(retoma.args.at(-1), 'sessao-123');
});
