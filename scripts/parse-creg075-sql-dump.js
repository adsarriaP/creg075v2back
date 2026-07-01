/**
 * Lee tablas del dump creg075_backup.sql sin restaurar MySQL.
 * Parsea INSERT ... VALUES saltando BLOB (0x...) por streaming.
 */

const fs = require('fs');
const readline = require('readline');

function parseString(s, start) {
  let i = start + 1;
  let out = '';
  while (i < s.length) {
    const ch = s[i];
    if (ch === "'") {
      if (s[i + 1] === "'") {
        out += "'";
        i += 2;
        continue;
      }
      return { value: out, next: i + 1 };
    }
    if (ch === '\\') {
      const esc = s[i + 1];
      const map = { n: '\n', r: '\r', t: '\t', b: '\b', Z: '\x1a', '\\': '\\', "'": "'", '"': '"' };
      out += map[esc] ?? esc ?? '';
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  throw new Error('Cadena SQL sin cerrar');
}

function parseNumber(s, start) {
  let i = start;
  while (i < s.length && /[0-9.eE+-]/.test(s[i])) i++;
  const raw = s.slice(start, i);
  if (raw.includes('.') || /[eE]/.test(raw)) return { value: Number(raw), next: i };
  return { value: Number(raw), next: i };
}

function parseValue(s, start) {
  let i = start;
  while (i < s.length && /\s/.test(s[i])) i++;
  if (s.startsWith('NULL', i)) return { value: null, next: i + 4 };
  if (s[i] === "'") return parseString(s, i);
  if (s[i] === '0' && (s[i + 1] === 'x' || s[i + 1] === 'X')) {
    i += 2;
    while (i < s.length && /[0-9A-Fa-f]/.test(s[i])) i++;
    return { value: null, next: i };
  }
  if (s[i] === '-' || (s[i] >= '0' && s[i] <= '9')) return parseNumber(s, i);
  throw new Error(`Valor SQL no reconocido cerca de: ${s.slice(i, i + 40)}`);
}

function parseTuple(s, start) {
  const values = [];
  let i = start + 1;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i] === ')') return { tuple: values, next: i + 1 };
    if (s[i] === ',') {
      i++;
      continue;
    }
    const { value, next } = parseValue(s, i);
    values.push(value);
    i = next;
  }
  throw new Error('Tupla SQL sin cerrar');
}

function parseTupleList(valuesStr) {
  const rows = [];
  let i = 0;
  while (i < valuesStr.length) {
    while (i < valuesStr.length && valuesStr[i] !== '(') i++;
    if (i >= valuesStr.length) break;
    const { tuple, next } = parseTuple(valuesStr, i);
    rows.push(tuple);
    i = next;
  }
  return rows;
}

async function streamTableRows(sqlPath, tableName, onRow, options = {}) {
  const { filterIds, idIndex = 0, onProgress } = options;
  const prefix = `INSERT INTO \`${tableName}\` VALUES `;
  const rl = readline.createInterface({
    input: fs.createReadStream(sqlPath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  let matched = 0;
  let kept = 0;
  for await (const line of rl) {
    if (!line.startsWith(prefix)) continue;
    matched++;
    const valuesPart = line.slice(prefix.length).replace(/;\s*$/, '');
    const tuples = parseTupleList(valuesPart);
    for (const tuple of tuples) {
      if (filterIds && !filterIds.has(Number(tuple[idIndex]))) continue;
      onRow(tuple);
      kept++;
    }
    if (onProgress && matched % 5 === 0) onProgress(tableName, matched, kept);
  }
  return kept;
}

/** Una sola lectura del dump para varias tablas con filtro por id. */
async function streamMultipleTables(sqlPath, tableHandlers) {
  const prefixes = Object.keys(tableHandlers).map((t) => ({
    table: t,
    prefix: `INSERT INTO \`${t}\` VALUES `,
  }));
  const rl = readline.createInterface({
    input: fs.createReadStream(sqlPath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  const counts = Object.fromEntries(Object.keys(tableHandlers).map((t) => [t, 0]));
  for await (const line of rl) {
    for (const { table, prefix } of prefixes) {
      if (!line.startsWith(prefix)) continue;
      const { filterIds, idIndex = 0, onRow } = tableHandlers[table];
      const valuesPart = line.slice(prefix.length).replace(/;\s*$/, '');
      const tuples = parseTupleList(valuesPart);
      for (const tuple of tuples) {
        if (filterIds && !filterIds.has(Number(tuple[idIndex]))) continue;
        onRow(tuple);
        counts[table]++;
      }
      break;
    }
  }
  return counts;
}

function mapRequest(t) {
  return {
    id: t[0],
    proyect_name: t[1],
    conection_type: t[2],
    id_applicant_info: t[3],
    id_subscriptor_info: t[4],
    id_estate_info: t[5],
    id_types_use_economic_activity: t[6],
    id_electric_infrastructure: t[7],
    id_service_detail: t[8],
    observactions: t[9],
    stage: t[10],
    status: t[11],
    created_date: t[12],
    edited_date: t[13],
    medio_solicitud: t[14],
    oficina_radicacion: t[15],
    fecha_operacion: t[16],
    vigencia: t[17],
  };
}

function mapApplicant(t) {
  return {
    id: t[0],
    name: t[1],
    person_type: t[2],
    juridic_type: t[3],
    document_type: t[4],
    document_number: t[5],
    id_address: t[6],
    commune: t[7],
    municipality: t[8],
    department: t[9],
    celphone_number: t[10],
    phone: t[11],
    email: t[12],
    mail_notifications_auth: t[13],
    solicitant_same_subscriptor: t[14],
  };
}

function mapSubscriptor(t) {
  return {
    id: t[0],
    name: t[1],
    person_type: t[2],
    juridic_type: t[3],
    document_type: t[4],
    document_number: t[5],
    id_address: t[6],
    commune: t[7],
    municipality: t[8],
    department: t[9],
    celphone_number: t[10],
    phone: t[11],
    email: t[12],
  };
}

function mapEstate(t) {
  return {
    id: t[0],
    zone_type: t[1],
    predio_number: t[2],
    latitud: t[4],
    longitud: t[5],
    indications: t[6],
    id_address: t[7],
    commune: t[8],
    municipality: t[9],
    department: t[10],
    height: t[17],
  };
}

function mapTypesUse(t) {
  return { id: t[0], type_use: t[1], socio_economic: t[3] };
}

function mapElec(t) {
  return { id: t[0], close_electric_red: t[1], red_distance: t[2] };
}

function mapServiceDetail(t) {
  return {
    id: t[0],
    nodo: t[1],
    id_requested_service: t[2],
    numbe_users: t[4],
    nodo_reference: t[5],
    capacity_kva_solicited: t[6],
    substation_type: t[11],
    tension_requiere: t[17],
    nodo_reference_1: t[18],
    nodo_reference_2: t[19],
    tension_requested: t[27],
  };
}

function mapAddress(t) {
  return {
    id: t[0],
    street_type: t[1],
    road_1: t[2],
    road_1_direction: t[3],
    road_2: t[4],
    road_2_direction: t[5],
    street_number: t[6],
    description: t[7],
  };
}

function mapRequestedService(t) {
  return { id: t[0], description: t[2] };
}

function joinRequestRow(r, maps) {
  const sd = maps.service_detail[r.id_service_detail] || {};
  const rs = maps.requested_service[sd.id_requested_service] || {};
  const ai = maps.applicant[r.id_applicant_info] || {};
  const sub = maps.subscriptor[r.id_subscriptor_info] || {};
  const ei = maps.estate[r.id_estate_info] || {};
  const tuea = maps.types_use[r.id_types_use_economic_activity] || {};
  const elec = maps.electric[r.id_electric_infrastructure] || {};
  const pred = maps.address[ei.id_address] || {};
  const sol = maps.address[ai.id_address] || {};

  return {
    ...r,
    requested_service_desc: rs.description,
    nodo: sd.nodo,
    numbe_users: sd.numbe_users,
    nodo_reference: sd.nodo_reference,
    nodo_reference_1: sd.nodo_reference_1,
    nodo_reference_2: sd.nodo_reference_2,
    capacity_kva_solicited: sd.capacity_kva_solicited,
    substation_type: sd.substation_type,
    tension_requiere: sd.tension_requiere,
    tension_requested: sd.tension_requested,
    ai_name: ai.name,
    ai_person_type: ai.person_type,
    ai_juridic_type: ai.juridic_type,
    ai_document_type: ai.document_type,
    ai_document_number: ai.document_number,
    ai_municipality: ai.municipality,
    ai_department: ai.department,
    ai_commune: ai.commune,
    ai_celphone_number: ai.celphone_number,
    ai_phone: ai.phone,
    ai_email: ai.email,
    ai_mail_notifications_auth: ai.mail_notifications_auth,
    solicitant_same_subscriptor: ai.solicitant_same_subscriptor,
    sub_name: sub.name,
    sub_person_type: sub.person_type,
    sub_juridic_type: sub.juridic_type,
    sub_document_type: sub.document_type,
    sub_document_number: sub.document_number,
    sub_municipality: sub.municipality,
    sub_department: sub.department,
    sub_commune: sub.commune,
    sub_cel: sub.celphone_number,
    sub_phone: sub.phone,
    sub_email: sub.email,
    zone_type: ei.zone_type,
    predio_number: ei.predio_number,
    latitud: ei.latitud,
    longitud: ei.longitud,
    height: ei.height,
    ei_indications: ei.indications,
    ei_municipality: ei.municipality,
    ei_department: ei.department,
    ei_commune: ei.commune,
    type_use: tuea.type_use,
    socio_economic: tuea.socio_economic,
    close_electric_red: elec.close_electric_red,
    red_distance: elec.red_distance,
    pred_addr_id: pred.id,
    pred_street_type: pred.street_type,
    pred_road_1: pred.road_1,
    pred_road_1_direction: pred.road_1_direction,
    pred_road_2: pred.road_2,
    pred_road_2_direction: pred.road_2_direction,
    pred_street_number: pred.street_number,
    pred_description: pred.description,
    sol_addr_id: sol.id,
    sol_street_type: sol.street_type,
    sol_road_1: sol.road_1,
    sol_road_1_direction: sol.road_1_direction,
    sol_road_2: sol.road_2,
    sol_road_2_direction: sol.road_2_direction,
    sol_street_number: sol.street_number,
    sol_description: sol.description,
  };
}

async function loadActiveRequestsFromSqlDump(sqlPath, limit = 50) {
  const requests = [];
  process.stdout.write(`[sql] Leyendo request... `);
  const nReq = await streamTableRows(sqlPath, 'request', (t) => {
    const r = mapRequest(t);
    if (r.status === 'anulado' || r.status === 'finalizado') return;
    if (r.stage === 'anulado' || r.stage === 'finalizado') return;
    requests.push(r);
  });
  console.log(`${nReq} activos encontrados en dump.`);

  requests.sort((a, b) => new Date(b.edited_date) - new Date(a.edited_date));
  const selected = requests.slice(0, limit);

  const applicantIds = new Set();
  const subscriptorIds = new Set();
  const estateIds = new Set();
  const typesUseIds = new Set();
  const electricIds = new Set();
  const serviceDetailIds = new Set();

  const maps = {
    applicant: {},
    subscriptor: {},
    estate: {},
    types_use: {},
    electric: {},
    service_detail: {},
    address: {},
    requested_service: {},
  };

  for (const r of selected) {
    applicantIds.add(Number(r.id_applicant_info));
    subscriptorIds.add(Number(r.id_subscriptor_info));
    estateIds.add(Number(r.id_estate_info));
    typesUseIds.add(Number(r.id_types_use_economic_activity));
    electricIds.add(Number(r.id_electric_infrastructure));
    serviceDetailIds.add(Number(r.id_service_detail));
  }

  process.stdout.write('[sql] Tablas relacionadas (1 pasada)... ');
  const addressIdsPass = new Set();
  const counts = await streamMultipleTables(sqlPath, {
    service_detail: {
      filterIds: serviceDetailIds,
      onRow: (t) => {
        const row = mapServiceDetail(t);
        maps.service_detail[row.id] = row;
      },
    },
    requested_service: {
      onRow: (t) => {
        const row = mapRequestedService(t);
        maps.requested_service[row.id] = row;
      },
    },
    applicant_info: {
      filterIds: applicantIds,
      onRow: (t) => {
        const row = mapApplicant(t);
        maps.applicant[row.id] = row;
        if (row.id_address) addressIdsPass.add(Number(row.id_address));
      },
    },
    subscriptor_info: {
      filterIds: subscriptorIds,
      onRow: (t) => {
        const row = mapSubscriptor(t);
        maps.subscriptor[row.id] = row;
      },
    },
    estate_info: {
      filterIds: estateIds,
      onRow: (t) => {
        const row = mapEstate(t);
        maps.estate[row.id] = row;
        if (row.id_address) addressIdsPass.add(Number(row.id_address));
      },
    },
    types_use_economic_activity: {
      filterIds: typesUseIds,
      onRow: (t) => {
        const row = mapTypesUse(t);
        maps.types_use[row.id] = row;
      },
    },
    electric_infrastructure: {
      filterIds: electricIds,
      onRow: (t) => {
        const row = mapElec(t);
        maps.electric[row.id] = row;
      },
    },
  });
  console.log(counts);

  if (addressIdsPass.size) {
    process.stdout.write('[sql] address... ');
    const nAddr = await streamTableRows(sqlPath, 'address', (t) => {
      const row = mapAddress(t);
      maps.address[row.id] = row;
    }, { filterIds: addressIdsPass });
    console.log(`${nAddr} filas.`);
  }

  const joined = selected.map((r) => joinRequestRow(r, maps));
  const incomplete = joined.filter((r) => !r.ai_name && !r.sub_name);
  if (incomplete.length) {
    console.warn(`[sql] Advertencia: ${incomplete.length} fila(s) sin datos de solicitante completos.`);
  }
  return joined;
}

module.exports = {
  loadActiveRequestsFromSqlDump,
  parseTupleList,
  streamMultipleTables,
};
