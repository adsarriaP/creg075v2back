import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';

/**
 * Solo administrador del módulo proyectos (rol administrador o id_cargo = 1).
 * Debe usarse después de JwtAuthGuard.
 */
@Injectable()
export class ProyectosAdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const user = req.user || {};

    const cargoId = Number(
      String(user?.id_cargo ?? user?.idCargo ?? user?.cargoId ?? '').trim() || 0,
    );
    if (cargoId === 1) {
      return true;
    }

    const rolRaw =
      (typeof user?.rol === 'string' ? user.rol : '') ||
      user?.rol?.nombre ||
      user?.rol?.descripcion ||
      user?.role ||
      '';
    const rol = String(rolRaw || '')
      .toLowerCase()
      .trim();

    if (rol.includes('admin')) {
      return true;
    }

    throw new ForbiddenException(
      'Solo un administrador del módulo puede gestionar usuarios. Su sesión no tiene rol administrador; cierre sesión, vuelva a entrar o solicite el rol al administrador.',
    );
  }
}
