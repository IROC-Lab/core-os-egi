// Core OS · motores de IA. Cada conversa roda num motor: Claude Code, Codex (OpenAI), Antigravity (Google) ou
// OpenRouter (o modelo que o dono escolher, rodando pelo Codex).
// Aqui fica o que muda de um pro outro: como abrir o terminal, como rodar sem tela (WhatsApp),
// e como ler o registro da conversa pra mostrar status e histórico no painel.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const casa = os.homedir();

export const MOTORES = {
  claude: {
    nome: 'Claude Code',
    bin: process.env.CLAUDE_BIN || 'claude',
    login: 'Entra sozinho na primeira conversa (conta Anthropic ou chave ANTHROPIC_API_KEY).',
  },
  codex: {
    nome: 'Codex',
    bin: process.env.CODEX_BIN || 'codex',
    login: 'Na primeira conversa o painel abre o login por código (conta ChatGPT), ou use OPENAI_API_KEY no Coolify.',
  },
  antigravity: {
    nome: 'Antigravity',
    bin: process.env.AGY_BIN || 'agy',
    login: 'Na primeira conversa o painel mostra o link de login da conta Google; cole o código no terminal.',
  },
  // OpenRouter roda pelo Codex com o OpenRouter como provedor (qualquer modelo do catálogo com ferramentas). Pelo Claude
  // Code, o OpenRouter só garante modelos da Anthropic: por isso a base é o Codex. A chave vai só pelo ambiente.
  openrouter: {
    nome: 'OpenRouter',
    bin: process.env.CODEX_BIN || 'codex',
    login: 'Coloque a chave do OpenRouter e escolha o modelo em Configurações › OpenRouter.',
  },
};
export const OPENROUTER_URL = 'https://openrouter.ai/api/v1';
// programa por baixo de cada motor (o OpenRouter usa o Codex)
export const baseDe = (id) => (id === 'openrouter' ? 'codex' : id);
export const motorDe = (conv) => (MOTORES[conv?.motor] ? conv.motor : 'claude');

// acha o executável no PATH (ou caminho absoluto); ~/.local/bin entra mesmo se o serviço não tiver no PATH
const PASTAS = [...new Set([...(process.env.PATH || '').split(':'), path.join(casa, '.local', 'bin'), '/usr/local/bin', '/usr/bin'])];
export function caminhoBin(id) {
  const bin = MOTORES[id].bin;
  if (bin.includes('/')) return fs.existsSync(bin) ? bin : null;
  for (const p of PASTAS) { const f = path.join(p, bin); try { fs.accessSync(f, fs.constants.X_OK); return f; } catch { /* */ } }
  return null;
}
export const disponiveis = () => Object.fromEntries(Object.entries(MOTORES).map(([id, m]) => [id, { nome: m.nome, instalado: Boolean(caminhoBin(id)), logado: logado(id), login: m.login }]));

// texto vira string TOML (o Codex lê -c chave=valor como TOML)
const toml = (s) => JSON.stringify(String(s));

// ---------- login (fica salvo nos volumes ~/.codex e ~/.gemini) ----------
const CODEX_HOME = process.env.CODEX_HOME || path.join(casa, '.codex');
const temArquivo = (f) => { try { return fs.statSync(f).size > 0; } catch { return false; } };
export function logado(id) {
  if (id === 'codex') return temArquivo(path.join(CODEX_HOME, 'auth.json'));
  if (id === 'antigravity') return temArquivo(path.join(casa, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'));
  if (id === 'openrouter') return Boolean(process.env.OPENROUTER_API_KEY && process.env.OPENROUTER_MODEL);
  return true; // o Claude Code faz o próprio login na tela
}
const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// Codex com o OpenRouter como provedor (por -c, sem mexer no config.toml). A chave fica só no ambiente (env_key);
// na linha de comando vão o endereço e o modelo escolhido no painel, nunca a chave.
export function argsOpenRouter() {
  return ['-c', 'model_provider="openrouter"', '-c', 'model_providers.openrouter.name="OpenRouter"',
    '-c', `model_providers.openrouter.base_url=${toml(OPENROUTER_URL)}`, '-c', 'model_providers.openrouter.env_key="OPENROUTER_API_KEY"',
    '-c', 'model_providers.openrouter.wire_api="responses"', '-c', `model=${toml(process.env.OPENROUTER_MODEL || '')}`];
}

// ---------- terminal (uma conversa interativa) ----------
export function comandoTerminal(conv, { prompt, jaTemClaude }) {
  const id = motorDe(conv);
  const bin = caminhoBin(id) || MOTORES[id].bin;
  if (id === 'openrouter') {
    const base = [...argsOpenRouter(), '-c', `developer_instructions=${toml(prompt)}`, '--sandbox', 'workspace-write', '--ask-for-approval', 'on-request'];
    if (logado('openrouter')) return { bin, args: conv.sessaoMotor ? ['resume', ...base, conv.sessaoMotor] : base };
    return { bin: 'bash', args: ['-c', "echo; echo '  OpenRouter sem chave ou sem modelo: configure em Configurações › OpenRouter no painel e abra outra conversa.'; sleep 3600"] };
  }
  if (id === 'codex') {
    const base = ['-c', `developer_instructions=${toml(prompt)}`, '--sandbox', 'workspace-write', '--ask-for-approval', 'on-request'];
    const args = conv.sessaoMotor ? ['resume', ...base, conv.sessaoMotor] : base;
    if (logado('codex')) return { bin, args };
    // sem login: o "Sign in with ChatGPT" do Codex abre um localhost que não existe no servidor.
    // Usa chave (se houver) ou o login por código (device auth), e só depois abre o Codex.
    const entrar = process.env.OPENAI_API_KEY
      ? `printenv OPENAI_API_KEY | ${sh(bin)} login --with-api-key`
      : `echo; echo '  Login do Codex: abra o link abaixo no seu navegador, entre com a conta ChatGPT e digite o código.'; echo; ${sh(bin)} login --device-auth`;
    return { bin: 'bash', args: ['-c', `${entrar} && exec ${sh(bin)} ${args.map(sh).join(' ')} || { echo; echo '  Login não concluído. Feche esta conversa e abra outra pra tentar de novo.'; sleep 3600; }`] };
  }
  if (id === 'antigravity') {
    // o agy não tem flag de prompt de sistema: a regra vem do AGENTS.md + variável CORE_OS_SESSAO
    const args = conv.sessaoMotor ? ['--conversation', conv.sessaoMotor] : conv.iniciouTerminal ? ['--continue'] : [];
    if (logado('antigravity')) return { bin, args };
    // sem login: o agy não tem "login"; o 1º pedido mostra um link e espera o código colado (~30s)
    return { bin: 'bash', args: ['-c', `echo; echo '  Login do Antigravity: abra o link que vai aparecer, entre com a conta Google e cole o código aqui (tem uns 30 segundos).'; echo; ${sh(bin)} -p 'Responda só: ok' && exec ${sh(bin)} ${args.map(sh).join(' ')} || { echo; echo '  Login não concluído. Feche esta conversa e abra outra pra tentar de novo.'; sleep 3600; }`] };
  }
  return { bin, args: [jaTemClaude ? '--resume' : '--session-id', conv.id, '--append-system-prompt', prompt] };
}

// ---------- sem tela (WhatsApp): devolve { resposta, sessao } ----------
export function rodarSemTela(conv, texto, { prompt, env, cwd, jaTemClaude }) {
  const id = motorDe(conv);
  const bin = caminhoBin(id) || MOTORES[id].bin;
  let args; let saidaArq = null;
  if (baseDe(id) === 'codex') {
    saidaArq = path.join(os.tmpdir(), `core-os-codex-${conv.id}-${Date.now()}.txt`);
    const base = [...(id === 'openrouter' ? argsOpenRouter() : []), '-c', `developer_instructions=${toml(prompt)}`, '-c', 'sandbox_mode="danger-full-access"', '-c', 'approval_policy="never"',
      '--skip-git-repo-check', '--json', '-o', saidaArq];
    args = conv.sessaoMotor ? ['exec', 'resume', ...base, '--', conv.sessaoMotor, texto] : ['exec', ...base, '--', texto];
  } else if (id === 'antigravity') {
    const primeira = !conv.sessaoMotor;
    const pedido = primeira ? `[Instruções do Core OS: ${prompt}]\n\n${texto}` : texto;
    args = ['-p', pedido, '--output-format', 'json', '--dangerously-skip-permissions', '--print-timeout', '20m',
      ...(conv.sessaoMotor ? ['--conversation', conv.sessaoMotor] : [])];
  } else {
    args = ['-p', texto, jaTemClaude ? '--resume' : '--session-id', conv.id,
      '--append-system-prompt', prompt, '--output-format', 'text', '--permission-mode', 'acceptEdits',
      '--allowedTools', 'Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'Skill', 'Task', 'WebFetch', 'WebSearch'];
  }
  return new Promise((pronto) => {
    const proc = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { err += d; });
    const limite = setTimeout(() => proc.kill('SIGTERM'), 20 * 60_000);
    proc.on('error', (e) => { clearTimeout(limite); pronto({ resposta: `Não consegui abrir o ${MOTORES[id].nome}: ${e.message}` }); });
    proc.on('close', () => {
      clearTimeout(limite);
      if (baseDe(id) === 'codex') {
        let sessao = null;
        for (const l of out.split('\n')) { try { const o = JSON.parse(l); sessao = o.thread_id || o.session_id || o.payload?.id || sessao; } catch { /* */ } }
        let resposta = '';
        try { resposta = fs.readFileSync(saidaArq, 'utf8').trim(); fs.renameSync(saidaArq, `${saidaArq}.lido`); } catch { /* */ }
        pronto({ resposta: resposta || err.trim().split('\n').slice(-5).join('\n'), sessao });
      } else if (id === 'antigravity') {
        try {
          const o = JSON.parse(out);
          pronto({ resposta: String(o.response ?? o.result ?? o.text ?? out).trim(), sessao: o.conversation_id || o.conversationId || o.session_id || o.sessionId || null });
        } catch { pronto({ resposta: (out || err).trim() }); }
      } else pronto({ resposta: (out + err).trim() });
    });
  });
}

// ---------- registro do Codex (~/.codex/sessions/AAAA/MM/DD/rollout-*.jsonl) ----------
const SESSOES_CODEX = path.join(process.env.CODEX_HOME || path.join(casa, '.codex'), 'sessions');
function rolloutsRecentes(dias = 3) {
  const saida = [];
  for (let d = 0; d < dias; d++) {
    const t = new Date(Date.now() - d * 86400_000);
    const dir = path.join(SESSOES_CODEX, String(t.getFullYear()), String(t.getMonth() + 1).padStart(2, '0'), String(t.getDate()).padStart(2, '0'));
    try { for (const f of fs.readdirSync(dir)) if (f.endsWith('.jsonl')) saida.push(path.join(dir, f)); } catch { /* */ }
  }
  return saida;
}
const cacheArquivo = new Map();
export function arquivoCodex(sessao) {
  if (!sessao) return null;
  const c = cacheArquivo.get(sessao);
  if (c && fs.existsSync(c)) return c;
  const achar = (dir) => {
    let itens = []; try { itens = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
    for (const i of itens) {
      const p = path.join(dir, i.name);
      if (i.isDirectory()) { const r = achar(p); if (r) return r; } else if (i.name.includes(sessao)) return p;
    }
    return null;
  };
  const f = rolloutsRecentes(7).find((x) => x.includes(sessao)) || achar(SESSOES_CODEX);
  if (f) cacheArquivo.set(sessao, f);
  return f;
}

// conversa de Codex aberta no terminal ainda sem id: liga ao rollout novo com a mesma pasta
export function vincularCodex(conversas, vault) {
  const soltas = conversas.filter((c) => baseDe(c.motor) === 'codex' && !c.sessaoMotor && c.iniciouTerminal && !c.arquivada);
  if (!soltas.length) return false;
  const usados = new Set(conversas.map((c) => c.sessaoMotor).filter(Boolean));
  let mudou = false;
  for (const f of rolloutsRecentes(2)) {
    let meta; try { meta = JSON.parse(fs.readFileSync(f, 'utf8').split('\n')[0]).payload; } catch { continue; }
    if (!meta?.id || usados.has(meta.id) || path.resolve(meta.cwd || '') !== vault) continue;
    const criado = Date.parse(meta.timestamp) || fs.statSync(f).mtimeMs;
    const dona = soltas.filter((c) => !c.sessaoMotor && criado >= c.iniciouTerminal - 5000).sort((a, b) => b.iniciouTerminal - a.iniciouTerminal)[0];
    if (dona) { dona.sessaoMotor = meta.id; usados.add(meta.id); mudou = true; }
  }
  return mudou;
}

function descreverCodex(p) {
  let a = {}; try { a = typeof p.arguments === 'string' ? JSON.parse(p.arguments) : p.arguments || p.input || {}; } catch { /* */ }
  const cmd = Array.isArray(a.command) ? a.command.join(' ') : a.command || a.cmd || '';
  if (/sessoes\/[0-9a-f-]{36}\.md/.test(cmd + JSON.stringify(a))) return 'Atualizando a nota de status';
  const curto = (s) => String(s).replace(/\s+/g, ' ').slice(0, 90);
  return cmd ? `${p.name || 'shell'}: ${curto(cmd)}` : p.name || 'Ação';
}

// mesmo formato que o painel usa pro Claude: { ultimaAcao, terminou, mtime } e itens de histórico
export function lerCodex(sessao) {
  const f = arquivoCodex(sessao);
  if (!f) return { reg: null, itens: [] };
  let st; try { st = fs.statSync(f); } catch { return { reg: null, itens: [] }; }
  const itens = []; let ultimaAcao = null; let terminou = false;
  for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
    if (!l) continue;
    let o; try { o = JSON.parse(l); } catch { continue; }
    const p = o.payload || {}; const quando = o.timestamp ? Date.parse(o.timestamp) : null;
    if (o.type === 'event_msg' && p.type === 'user_message' && p.message) { itens.push({ papel: 'voce', texto: p.message, quando }); terminou = false; }
    if (o.type === 'event_msg' && p.type === 'agent_message' && p.message) itens.push({ papel: 'claude', texto: p.message, quando });
    if (o.type === 'event_msg' && p.type === 'task_complete') terminou = true;
    if (o.type === 'response_item' && /call$/.test(p.type || '') && p.type !== 'function_call_output') {
      ultimaAcao = descreverCodex(p); terminou = false;
      itens.push({ papel: 'acao', texto: ultimaAcao, quando });
    }
  }
  return { reg: { ultimaAcao, terminou, escritos: [], mtime: st.mtimeMs }, itens };
}
