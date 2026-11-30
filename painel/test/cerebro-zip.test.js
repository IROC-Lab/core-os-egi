// Baixar e enviar o cérebro em zip (zip.js e cerebro-zip.js): ida e volta byte a byte com tudo dentro (credenciais
// também), links de fora, nomes perigosos recusados, zip adulterado não troca nada, e o formato grande (zip64).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { conferirZip, nomeSeguro, nomeTrabalho, restaurar, zipar } from '../cerebro-zip.js';
import { listarZip, novoZip } from '../zip.js';

const WINDOWS = process.platform === 'win32'; // sem link simbólico nem bit de execução: só desenvolvimento

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'core-os-cerebro-zip-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
let n = 0;
const pasta = () => { const p = path.join(TMP, `p${n++}`); fs.mkdirSync(p, { recursive: true }); return p; };
function gravar(raiz, arquivos) {
  for (const [rel, c] of Object.entries(arquivos)) { const p = path.join(raiz, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); }
}
function ler(raiz) {
  const out = {};
  (function andar(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) andar(p); else if (e.isFile()) out[path.relative(raiz, p).split(path.sep).join('/')] = fs.readFileSync(p).toString('base64');
    }
  })(raiz);
  return out;
}
const nomes = (zip) => { const fd = fs.openSync(zip, 'r'); try { return listarZip(fd).map((e) => e.nome); } finally { fs.closeSync(fd); } };
function zipDe(entradas, opcoes) {
  const dir = pasta(); const arq = path.join(dir, 'z.zip'); const fd = fs.openSync(arq, 'w'); const z = novoZip(fd, opcoes);
  let i = 0;
  for (const [nome, c] of Object.entries(entradas)) {
    const f = path.join(dir, `f${i++}`); fs.writeFileSync(f, c);
    const ff = fs.openSync(f, 'r'); z.arquivo(nome, ff, fs.fstatSync(ff)); fs.closeSync(ff);
  }
  z.fechar(); fs.closeSync(fd); return arq;
}
// muda um campo do diretório central da entrada `nome`
function adulterar(zip, nome, deslocamento, valor) {
  const b = fs.readFileSync(zip);
  for (let i = b.length - 22; i >= 0; i--) {
    if (b.readUInt32LE(i) !== 0x02014b50) continue;
    const nl = b.readUInt16LE(i + 28);
    if (b.subarray(i + 46, i + 46 + nl).toString() === nome) { b.writeUInt32LE(valor >>> 0, i + deslocamento); fs.writeFileSync(zip, b); return; }
  }
  throw new Error('entrada não achada');
}

test('nomes: sem raiz, sem "..", sem controle; barra invertida vira barra', () => {
  assert.equal(nomeSeguro('memoria/a.md'), 'memoria/a.md');
  assert.equal(nomeSeguro('memoria\\a.md'), 'memoria/a.md');
  assert.equal(nomeSeguro('pasta/'), 'pasta');
  for (const ruim of ['../x', 'a/../../x', '/etc/passwd', 'C:/x', 'a/./b', 'a\u0000b', 'a\nb', '', '..']) assert.equal(nomeSeguro(ruim), null, ruim);
});

test('baixar e enviar: ida e volta igual, com credenciais e pastas de programa; link fica de fora; o que o zip não traz continua', async () => {
  const origem = pasta();
  const grande = crypto.randomBytes(17 * 1048576); // acima do limite de compressão: vai armazenado
  gravar(origem, { 'CLAUDE.md': '# Empresa', 'memória/ação.md': 'acentos', 'motor/rodar.sh': '#!/bin/sh\necho oi', 'conteudo/video.bin': grande, '.env': 'X=1', 'node_modules/p/index.js': 'x', '.claude/.credentials.json': '{}' });
  fs.chmodSync(path.join(origem, 'motor/rodar.sh'), 0o755);
  fs.mkdirSync(path.join(origem, 'marca'));
  if (!WINDOWS) fs.symlinkSync('/etc/passwd', path.join(origem, 'link-perigoso'));
  const zip = path.join(pasta(), 'c.zip');
  const r = zipar({ cerebro: origem, arquivo: zip });
  const ns = nomes(zip);
  assert.ok(ns.includes('CLAUDE.md') && ns.includes('memória/ação.md') && ns.includes('marca/'));
  for (const dentro of ['.env', '.claude/.credentials.json', 'node_modules/p/index.js']) assert.ok(ns.includes(dentro), dentro);
  assert.ok(!ns.includes('link-perigoso'));
  assert.deepEqual(r.ignorados, []);

  const destino = pasta();
  gravar(destino, { 'CLAUDE.md': 'velho', 'memoria/velha.md': 'sai', '.env': 'DESTINO=1', 'privado/.env': 'SO_AQUI=1', 'tasks/t.md': 'sai' });
  const trabalho = path.join(pasta(), 'trab');
  const res = await restaurar({ cerebro: destino, zip, trabalho });
  assert.ok(!fs.existsSync(trabalho), 'pasta de trabalho apagada');
  const lido = ler(destino);
  const esperado = ler(origem);
  esperado['privado/.env'] = Buffer.from('SO_AQUI=1').toString('base64');
  assert.deepEqual(lido, esperado, 'conteúdo igual ao baixado (o .env do zip vence), mais a credencial que só existia no destino');
  assert.ok(fs.statSync(path.join(destino, 'marca')).isDirectory(), 'pasta vazia volta');
  if (!WINDOWS) assert.ok(fs.statSync(path.join(destino, 'motor/rodar.sh')).mode & 0o100, 'script continua executável');
  assert.deepEqual(res.preservados, ['privado/.env']);
});

test('zip adulterado (tamanho falso, link, sem CLAUDE.md, repetido): recusado e o cérebro fica como estava', async () => {
  const destino = pasta();
  gravar(destino, { 'CLAUDE.md': 'intacto', '.env': 'A=1' });
  const antes = ler(destino);
  const tentar = async (zip) => { await assert.rejects(restaurar({ cerebro: destino, zip, trabalho: path.join(pasta(), 't') })); assert.deepEqual(ler(destino), antes); };

  const bomba = zipDe({ 'CLAUDE.md': 'a'.repeat(100_000) });
  adulterar(bomba, 'CLAUDE.md', 24, 10); // declara 10 bytes, descompacta 100 mil
  await tentar(bomba);
  const crc = zipDe({ 'CLAUDE.md': 'conteúdo' });
  adulterar(crc, 'CLAUDE.md', 16, 12345);
  await tentar(crc);
  await tentar(zipDe({ 'memoria/a.md': 'sem CLAUDE.md' }));
  await tentar(zipDe({ 'CLAUDE.md': 'x', '../../fora.md': 'fuga' }));
  await tentar(zipDe({ 'CLAUDE.md': 'x', 'a/b.md': '1', 'a\\b.md': '2' }));
  const naoZip = path.join(pasta(), 'nao-zip.zip'); fs.writeFileSync(naoZip, 'isto não é um zip');
  await tentar(naoZip);

  // link dentro do zip: ignorado (não vira link no cérebro)
  const comLink = zipDe({ 'CLAUDE.md': 'x', 'atalho': '/etc/passwd' });
  adulterar(comLink, 'atalho', 38, (0o120777 << 16) >>> 0);
  const b = fs.readFileSync(comLink); b.writeUInt16LE((3 << 8) | 20, b.lastIndexOf(Buffer.from('atalho')) - 46 + 4); fs.writeFileSync(comLink, b);
  const r = await restaurar({ cerebro: destino, zip: comLink, trabalho: path.join(pasta(), 't') });
  assert.ok(r.ignorados.includes('atalho'));
  assert.ok(!fs.existsSync(path.join(destino, 'atalho')));
  assert.equal(fs.readFileSync(path.join(destino, '.env'), 'utf8'), 'A=1');
});

test('conferir: zip de pasta única (Windows) é aceito e o limite descompactado vale', () => {
  const z = zipDe({ 'Cerebro/CLAUDE.md': 'x', 'Cerebro/memoria/a.md': 'y' });
  assert.deepEqual(conferirZip({ zip: z }), { arquivos: 2, pastas: 1, bytes: 2 });
  assert.throws(() => conferirZip({ zip: z, maxBytes: 1 }), /passa de/);
  assert.throws(() => conferirZip({ zip: zipDe({ 'A/CLAUDE.md': 'x', 'B/y.md': 'y' }) }), /CLAUDE\.md/);
});

test('pasta de trabalho dentro do próprio cérebro: troca, some no fim e sobra antiga não entra em zip', async () => {
  const origem = pasta();
  gravar(origem, { 'CLAUDE.md': 'novo', 'memoria/a.md': 'a', '.cerebro-envio-0123456789ab/antigo/lixo.md': 'sobra de uma queda' });
  const zip = path.join(pasta(), 'c.zip');
  zipar({ cerebro: origem, arquivo: zip });
  assert.ok(!nomes(zip).some((x) => x.startsWith('.cerebro-envio-')), 'sobra de envio fica fora do zip');

  const destino = pasta();
  gravar(destino, { 'CLAUDE.md': 'velho', 'tasks/t.md': 'sai', '.env': 'FICA=1', 'node_modules/p/index.js': 'fica' });
  const trabalho = nomeTrabalho(destino);
  assert.equal(path.dirname(trabalho), destino);
  await restaurar({ cerebro: destino, zip, trabalho });
  assert.deepEqual(ler(destino), {
    'CLAUDE.md': Buffer.from('novo').toString('base64'), 'memoria/a.md': Buffer.from('a').toString('base64'),
    '.env': Buffer.from('FICA=1').toString('base64'), 'node_modules/p/index.js': Buffer.from('fica').toString('base64'),
  });
  assert.deepEqual(fs.readdirSync(destino).filter((x) => x.startsWith('.cerebro-envio-')), [], 'pasta de trabalho apagada');

  // zip recusado com a pasta de trabalho dentro do cérebro: nada muda e nada sobra
  const antes = ler(destino);
  await assert.rejects(restaurar({ cerebro: destino, zip: zipDe({ 'memoria/a.md': 'sem CLAUDE.md' }), trabalho: nomeTrabalho(destino) }));
  assert.deepEqual(ler(destino), antes);
  assert.deepEqual(fs.readdirSync(destino).filter((x) => x.startsWith('.cerebro-envio-')), []);
});

test('formato grande (zip64, o de mais de 4 GB): grava, lista e restaura igual; índice cortado é recusado', async () => {
  const conteudo = { 'CLAUDE.md': '# grande', 'memoria/a.md': 'a'.repeat(50_000), 'conteudo/video.bin': crypto.randomBytes(200_000).toString('latin1') };
  const zip = zipDe(conteudo, { forcarZip64: true });
  const bruto = fs.readFileSync(zip);
  assert.ok(bruto.includes(Buffer.from([0x50, 0x4b, 0x06, 0x06])) && bruto.includes(Buffer.from([0x50, 0x4b, 0x06, 0x07])), 'tem o fim e o localizador do zip64');
  const fd = fs.openSync(zip, 'r');
  const ents = listarZip(fd); fs.closeSync(fd);
  assert.deepEqual(ents.map((e) => [e.nome, e.tam]), Object.entries(conteudo).map(([n, c]) => [n, Buffer.byteLength(c)]));

  const destino = pasta();
  gravar(destino, { 'CLAUDE.md': 'velho' });
  await restaurar({ cerebro: destino, zip, trabalho: nomeTrabalho(destino) });
  const lido = ler(destino);
  for (const [n, c] of Object.entries(conteudo)) assert.equal(lido[n], Buffer.from(c).toString('base64'), n);

  // sem o registro do zip64 (arquivo cortado e remendado): recusa em vez de ler posições erradas
  const cortado = path.join(pasta(), 'cortado.zip');
  const i64 = bruto.indexOf(Buffer.from([0x50, 0x4b, 0x06, 0x06]));
  fs.writeFileSync(cortado, Buffer.concat([bruto.subarray(0, i64), bruto.subarray(bruto.length - 22)]));
  assert.throws(() => conferirZip({ zip: cortado }), /incompleto|corrompido/);
});
