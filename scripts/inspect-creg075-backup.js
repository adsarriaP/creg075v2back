const fs = require('fs');
const readline = require('readline');

const path =
  process.argv[2] ||
  'c:/Users/USUARIO/Documents/emcalicaes.com/proyectos/creg075_backup.sql/creg075_backup.sql';

const want = new Set(
  (process.argv[3] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

const allTables = want.size === 0;
const counts = {};
let currentTable = null;
let capturing = false;
let buffer = [];

const rl = readline.createInterface({
  input: fs.createReadStream(path, { encoding: 'utf8' }),
  crlfDelay: Infinity,
});

function flush() {
  if (!currentTable || !buffer.length) return;
  console.log(`===== ${currentTable} =====`);
  console.log(buffer.join('\n'));
  console.log('');
}

rl.on('line', (line) => {
  const create = line.match(/^CREATE TABLE `([^`]+)`/);
  if (create) {
    flush();
    currentTable = create[1];
    buffer = [line];
    capturing = allTables || want.has(currentTable);
    if (capturing && line.includes(') ENGINE=')) {
      const inc = line.match(/AUTO_INCREMENT=(\d+)/);
      if (inc) counts[currentTable] = Number(inc[1]) - 1;
      flush();
      capturing = false;
      buffer = [];
      currentTable = null;
    }
    return;
  }

  if (capturing) {
    buffer.push(line);
    if (line.startsWith(') ENGINE=')) {
      const inc = line.match(/AUTO_INCREMENT=(\d+)/);
      if (inc && currentTable) counts[currentTable] = Number(inc[1]) - 1;
      flush();
      capturing = false;
      buffer = [];
      currentTable = null;
    }
  }
});

rl.on('close', () => {
  flush();
  console.log('===== ROW_ESTIMATES (AUTO_INCREMENT-1) =====');
  for (const [t, n] of Object.entries(counts).sort((a, b) => a[0].localeCompare(b[0]))) {
    console.log(`${t}: ${n}`);
  }
});
