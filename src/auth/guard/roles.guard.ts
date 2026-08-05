import { ROLES_KEY } from '../decorators/rol.decorator';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '../../common/enums/rol.enum';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!roles) {
      return true;
    }

    const { user } = context.switchToHttp().getRequest();

    if (!user) {
      throw new ForbiddenException('No hay datos de sesión en la petición.');
    }

    const cargoId = Number(
      String(user?.cargoId ?? user?.id_cargo ?? '').trim() || 0,
    );
    if (cargoId === 1) {
      return true;
    }

    if (!user.rol) {
      throw new ForbiddenException(
        'Su usuario no tiene rol asignado en el módulo. Solicite acceso al administrador.',
      );
    }

    const roleHierarchy = {
      [Role.Trabajador]: 1,
      [Role.Jefe_a_cargo]: 2,
      [Role.Jefe_sub_gerente]: 3,
      [Role.Gerente]: 4,
      [Role.Administrador]: 5,
    };

    const normalizedUserRole = String(user.rol).toLowerCase().trim();
    const normalizedUserRoleKey = normalizedUserRole.includes('admin')
      ? Role.Administrador
      : (normalizedUserRole as Role);

    if (normalizedUserRoleKey === Role.Administrador) {
      return true;
    }

    const hasRole = roles.some((role) => {
      const expectedRole = String(role).toLowerCase().trim() as Role;
      return (
        roleHierarchy[normalizedUserRoleKey] !== undefined &&
        roleHierarchy[expectedRole] !== undefined &&
        roleHierarchy[normalizedUserRoleKey] >= roleHierarchy[expectedRole]
      );
    });

    if (!hasRole) {
      throw new ForbiddenException(
        'No tiene permisos suficientes para esta acción.',
      );
    }

    return true;
  }
}
