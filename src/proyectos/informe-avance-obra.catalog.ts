export const INFORME_AVANCE_OBRA_TIPO_PREFIX = 'ejecucion_doc_informe_avance_obra_';

export function esTipoInformeAvanceObra(tipo: string): boolean {
  const safe = String(tipo || '')
    .replace(/[^a-z0-9_]/gi, '')
    .toLowerCase();
  return safe.startsWith(INFORME_AVANCE_OBRA_TIPO_PREFIX);
}

export function buildTipoInformeAvanceObra(filaId: string): string {
  const safeId = String(filaId || '')
    .replace(/[^a-z0-9_]/gi, '')
    .toLowerCase()
    .slice(0, 48);
  return `${INFORME_AVANCE_OBRA_TIPO_PREFIX}${safeId || Date.now()}`;
}

export const EXTENSIONES_INFORME_AVANCE_OBRA = ['pdf', 'png', 'jpg', 'jpeg', 'awd', 'xls', 'xlsx', 'doc', 'docx'];
