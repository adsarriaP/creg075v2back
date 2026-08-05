import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly jwtService: JwtService) {}

  async canActivate(
    context: ExecutionContext,
  ): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const token = this.extractTokenFromHeader(request);

    if (!token) {
      throw new UnauthorizedException(
        'Token no enviado. Cierre sesión e inicie de nuevo.',
      );
    }

    try {
      const payload = await this.jwtService.verifyAsync(token, {
        secret: process.env.JWT_SECRET || 'proyectos-secret',
      });
      const roleNameRaw =
        (typeof payload?.rol === 'string' ? payload.rol : '') ||
        payload?.rol?.nombre ||
        payload?.rol?.descripcion ||
        payload?.role ||
        '';
      request.user = {
        usuario: payload.usuario,
        rol: String(roleNameRaw || '').toLowerCase().trim(),
        cargoId: String(payload?.id_cargo ?? payload?.idCargo ?? '').trim(),
        id_cargo: payload?.id_cargo ?? payload?.idCargo ?? null,
      };
    } catch (error) {
      throw new UnauthorizedException(
        'Token inválido o expirado. Cierre sesión e inicie de nuevo.',
      );
    }

    return true;
  }

  private extractTokenFromHeader(request: Request) {
    const [type, token] = request.headers.authorization?.split(" ") ?? [];
    return type === "Bearer" ? token : undefined;
  }
  
}
