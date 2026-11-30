// Core OS · OpenRouter: a chave e o modelo escolhidos no painel (Configurações › OpenRouter) e o catálogo de modelos.
// Vindo do EGI Brain. O OpenRouter roda pelo Codex deste servidor (motores.js), com o modelo que o dono escolher.
//
// Chave e modelo ficam em <dados>/openrouter.json (só o dono lê) e entram no ambiente do painel
// (OPENROUTER_API_KEY, OPENROUTER_MODEL): é de lá que o Codex lê a chave. Ela nunca vai na linha de comando.
// Catálogo: lista pública (sem chave) em https://openrouter.ai/api/v1/models. Só entram modelos com chamada de
// ferramentas: um agente que não usa ferramentas não lê nem grava arquivo. Cache de 1 hora; se o OpenRouter não
// responder, fica a última lista boa.
import fs from 'node:fs';
import path from 'node:path';
import { OPENROUTER_URL } from './motores.js';

export const MODELO_VALIDO = /^[A-Za-z0-9~][A-Za-z0-9._:~/-]{2,120}$/;
const CHAVE_VALIDA = /^[A-Za-z0-9._-]{16,300}$/;

export function criarOpenRouter({ dados, env = process.env, fetch: f = fetch, log = console.log }) {
  const arquivo = path.join(dados, 'openrouter.json');
  const ler = () => { try { return JSON.parse(fs.readFileSync(arquivo, 'utf8')); } catch { return {}; } };
  const aplicar = (c) => {
    if (c.chave) env.OPENROUTER_API_KEY = c.chave; else delete env.OPENROUTER_API_KEY;
    if (c.modelo) env.OPENROUTER_MODEL = c.modelo; else delete env.OPENROUTER_MODEL;
  };
  // o que já veio do ambiente do servidor (variáveis do container) vale enquanto o painel não gravar outro
  const guardado = ler();
  aplicar({ chave: guardado.chave || env.OPENROUTER_API_KEY || '', modelo: guardado.modelo || env.OPENROUTER_MODEL || '' });

  const estado = () => ({ chave: Boolean(env.OPENROUTER_API_KEY), final: env.OPENROUTER_API_KEY ? env.OPENROUTER_API_KEY.slice(-4) : '', modelo: env.OPENROUTER_MODEL || '' });
  function salvar({ chave, modelo } = {}) {
    const c = { chave: env.OPENROUTER_API_KEY || '', modelo: env.OPENROUTER_MODEL || '' };
    if (chave !== undefined) {
      const v = String(chave).trim();
      if (v && !CHAVE_VALIDA.test(v)) throw Object.assign(new Error('Esta não parece uma chave do OpenRouter (começa com sk-or-).'), { status: 400 });
      c.chave = v;
    }
    if (modelo !== undefined) {
      const v = String(modelo).trim();
      if (v && !MODELO_VALIDO.test(v)) throw Object.assign(new Error('Modelo inválido.'), { status: 400 });
      c.modelo = v;
    }
    fs.writeFileSync(arquivo, JSON.stringify(c, null, 2), { mode: 0o600 });
    try { fs.chmodSync(arquivo, 0o600); } catch { /* Windows */ }
    aplicar(c);
    return estado();
  }

  let cache = { em: 0, modelos: [] };
  async function modelos() {
    if (cache.modelos.length && Date.now() - cache.em < 3600_000) return cache.modelos;
    try {
      const r = await f(`${OPENROUTER_URL}/models?supported_parameters=tools`, { signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`OpenRouter respondeu ${r.status}`);
      const j = await r.json();
      const lista = (Array.isArray(j?.data) ? j.data : [])
        .filter((m) => typeof m?.id === 'string' && MODELO_VALIDO.test(m.id))
        .filter((m) => !Array.isArray(m.supported_parameters) || m.supported_parameters.includes('tools'))
        .map((m) => ({
          id: m.id, nome: String(m.name || m.id).slice(0, 120), contexto: Number(m.context_length) || null,
          // preço por milhão de tokens (o OpenRouter devolve por token, em dólar)
          entrada: Number(m.pricing?.prompt) >= 0 ? Math.round(Number(m.pricing.prompt) * 1e6 * 100) / 100 : null,
          saida: Number(m.pricing?.completion) >= 0 ? Math.round(Number(m.pricing.completion) * 1e6 * 100) / 100 : null,
        }))
        .sort((a, b) => a.nome.localeCompare(b.nome));
      if (lista.length) cache = { em: Date.now(), modelos: lista };
    } catch (e) { log(`[openrouter] catálogo de modelos: ${e.message}`); }
    return cache.modelos;
  }
  return { estado, salvar, modelos };
}
