const fs = require('fs');
const readline = require('readline');

const path =
  process.argv[2] ||
  'c:/Users/USUARIO/Documents/emcalicaes.com/proyectos/creg075_backup.sql/creg075_backup.sql';

const stages = {};
const statuses = {};
let inInsert = false;
let rows = 0;

const rl = readline.createInterface({
  input: fs.createReadStream(path, { encoding: 'utf8' }),
  crlfDelay: Infinity,
});

rl.on('line', (line) => {
  if (line.startsWith('INSERT INTO `request`')) {
    inInsert = true;
    return;
  }
  if (!inInsert) return;
  if (line.startsWith('UNLOCK TABLES') || line.startsWith('CREATE TABLE')) {
    rl.close();
    return;
  }

  const re =
    /,'(solicitud-servicio|factibilidad-servicio|aprobacion-disenos|ejecucion-obras|puesta-en-servicio|anulado|pendiente-disenos|pendiente-solicitud-supervision|finalizado|pendiente-asignacion-supervision)','(en proceso|rechazado|aprobado|finalizado|anulado)'/g;
  let m;
  while ((m = re.exec(line))) {
    stages[m[1]] = (stages[m[1]] || 0) + 1;
    statuses[m[2]] = (statuses[m[2]] || 0) + 1;
    rows++;
  }
});

rl.on('close', () => {
  console.log('request rows parsed:', rows);
  console.log('by stage:', stages);
  console.log('by status:', statuses);
});
