/**
 * Catálogo de roles del módulo (fuente de verdad en backend).
 * Los permisos adicionales sobre estos valores solo los define el administrador.
 */

export const PROYECTOS_ROLES_DB = [
  'administrador',
  'jefe',
  'factibilidad',
  'disenador',
  'liquidacion_diseno',
  'supervisor',
  'operacion',
  'mantenimiento',
  'laboratorio',
  'control_energia',
  /** Compatibilidad */
  'proyectos',
  'proyetos',
] as const;

export type ProyectosRolDb = (typeof PROYECTOS_ROLES_DB)[number];

/** Roles que reciben correos internos de jefe de unidad */
export const ROLES_CORREO_JEFE: ProyectosRolDb[] = ['jefe'];

/** Copia interna administrativa */
export const ROLES_CORREO_ADMIN: ProyectosRolDb[] = ['administrador'];

export function normalizeProyectosRolDb(rol: string): string {
  const r = String(rol || '')
    .toLowerCase()
    .trim()
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
  if (r.includes('admin')) return 'administrador';
  if (r === 'jefe' || r.includes('jefe de')) return 'jefe';
  if (r === 'factibilidad') return 'factibilidad';
  if (r === 'disenador' || r.includes('disen')) return 'disenador';
  if (r === 'liquidacion_diseno' || (r.includes('liquid') && r.includes('disen'))) {
    return 'liquidacion_diseno';
  }
  if (r === 'supervisor') return 'supervisor';
  if (r === 'operacion' || r === 'operación') return 'operacion';
  if (r === 'mantenimiento') return 'mantenimiento';
  if (r === 'laboratorio') return 'laboratorio';
  if (r.includes('control') && r.includes('energ')) return 'control_energia';
  if (r === 'control_energia') return 'control_energia';
  if (r === 'proyectos' || r === 'proyetos' || r.includes('proye')) return 'operacion';
  return r || 'operacion';
}

export function permisosCamposPorRolDb(rolDb: string): Record<string, string[]> {
  const rol = normalizeProyectosRolDb(rolDb);
  if (rol === 'administrador') {
    return {
      solicitud_servicio: ['*'],
      factibilidad_servicio: ['*'],
      revision_aprobacion: ['*'],
      ejecucion_obras: ['*'],
      puesta_servicio: ['*'],
    };
  }
  if (rol === 'factibilidad') {
    return {
      solicitud_servicio: [
        'revision_observaciones_solicitud',
        'documentos_solicitud',
        'acciones_aprobacion_solicitud',
        'revision_documental_factibilidad',
      ],
      factibilidad_servicio: ['revision_documental_factibilidad', 'gestion_documental'],
      revision_aprobacion: [],
      ejecucion_obras: [],
      puesta_servicio: [],
    };
  }
  if (rol === 'jefe') {
    return {
      solicitud_servicio: ['acciones_aprobacion_solicitud'],
      factibilidad_servicio: ['revision_documental_factibilidad', 'gestion_documental'],
      revision_aprobacion: [
        'decision_supervision',
        'documentos_supervision',
        'informe_avance_obra',
      ],
      ejecucion_obras: [],
      puesta_servicio: [],
    };
  }
  if (rol === 'disenador') {
    return {
      solicitud_servicio: [],
      factibilidad_servicio: ['*'],
      revision_aprobacion: [
        'plano_diseno',
        'presupuesto_diseno',
        'decision_revision_diseno',
        'matriz_diseno',
      ],
      ejecucion_obras: [],
      puesta_servicio: [],
    };
  }
  if (rol === 'liquidacion_diseno') {
    return {
      solicitud_servicio: [],
      factibilidad_servicio: ['liquidacion_diseno'],
      revision_aprobacion: [],
      ejecucion_obras: [],
      puesta_servicio: [],
    };
  }
  if (rol === 'supervisor') {
    return {
      solicitud_servicio: [],
      factibilidad_servicio: [],
      revision_aprobacion: ['*'],
      ejecucion_obras: ['documentos_ejecucion'],
      puesta_servicio: [],
    };
  }
  if (rol === 'operacion' || rol === 'mantenimiento') {
    return {
      solicitud_servicio: [],
      factibilidad_servicio: [],
      revision_aprobacion: [],
      ejecucion_obras: ['*'],
      puesta_servicio: [],
    };
  }
  if (rol === 'laboratorio') {
    return {
      solicitud_servicio: [],
      factibilidad_servicio: [],
      revision_aprobacion: [],
      ejecucion_obras: [],
      puesta_servicio: [],
    };
  }
  if (rol === 'control_energia') {
    return {
      solicitud_servicio: [],
      factibilidad_servicio: [],
      revision_aprobacion: [],
      ejecucion_obras: [],
      puesta_servicio: ['*'],
    };
  }
  return {
    solicitud_servicio: [],
    factibilidad_servicio: [],
    revision_aprobacion: [],
    ejecucion_obras: [],
    puesta_servicio: [],
  };
}

export function permisosFlagsPorRolDb(rolDb: string) {
  const rol = normalizeProyectosRolDb(rolDb);
  const admin = rol === 'administrador';
  return {
    puede_crear: admin,
    puede_ver_index_completo:
      admin ||
      [
        'jefe',
        'factibilidad',
        'disenador',
        'liquidacion_diseno',
        'supervisor',
        'operacion',
        'mantenimiento',
        'control_energia',
        'proyectos',
      ].includes(rol),
    puede_gestionar:
      admin ||
      [
        'jefe',
        'factibilidad',
        'disenador',
        'liquidacion_diseno',
        'supervisor',
        'operacion',
        'mantenimiento',
        'control_energia',
        'proyectos',
      ].includes(rol),
    puede_editar:
      admin ||
      [
        'jefe',
        'factibilidad',
        'disenador',
        'liquidacion_diseno',
        'supervisor',
        'operacion',
        'mantenimiento',
        'control_energia',
        'proyectos',
      ].includes(rol),
    puede_eliminar: admin,
    puede_configurar_permisos_adicionales: admin,
  };
}

export function permisosPayloadPorRol(rolDb: string) {
  const flags = permisosFlagsPorRolDb(rolDb);
  return {
    puede_crear: flags.puede_crear,
    puede_ver_index_completo: flags.puede_ver_index_completo,
    puede_gestionar: flags.puede_gestionar,
    puede_editar: flags.puede_editar,
    puede_eliminar: flags.puede_eliminar,
    permisos_campos_json: JSON.stringify(permisosCamposPorRolDb(rolDb)),
  };
}
