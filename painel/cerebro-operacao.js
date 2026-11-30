// Core OS · roda UMA operação do zip do cérebro num processo separado (cerebro-rotas.js), para o painel não travar
// enquanto compacta ou troca: as conversas abertas seguem respondendo.
// Uso: node cerebro-operacao.js <zipar|conferir|restaurar> '<json>'. Sai um JSON: { ok, r } ou { erro, status }.
import { conferirZip, restaurar, zipar } from './cerebro-zip.js';

const [op, bruto] = process.argv.slice(2);
try {
  const a = JSON.parse(bruto || '{}');
  let r;
  if (op === 'zipar') r = zipar(a);
  else if (op === 'conferir') r = conferirZip(a);
  else if (op === 'restaurar') r = await restaurar(a);
  else throw new Error(`operação desconhecida: ${op}`);
  process.stdout.write(JSON.stringify({ ok: true, r }));
} catch (e) {
  process.stdout.write(JSON.stringify({ erro: e.message, status: e.status || 500 }));
  process.exitCode = 1;
}
