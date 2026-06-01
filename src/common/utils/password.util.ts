import { randomBytes } from 'node:crypto';

/** Contraseña temporal legible (12+ caracteres) para usuarios nuevos o recuperación. */
export function generarContraseñaTemporal(): string {
  const raw = randomBytes(9).toString('base64url');
  return `Prj${raw}!`;
}
