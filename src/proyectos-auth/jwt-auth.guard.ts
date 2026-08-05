import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwtService: JwtService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const authHeader = String(req.headers.authorization || req.headers.Authorization || '');
    const [type, token] = authHeader.split(' ');

    if (type !== 'Bearer' || !token) {
      throw new UnauthorizedException(
        'Token no enviado. Cierre sesión e inicie de nuevo.',
      );
    }

    try {
      req.user = this.jwtService.verify(token, {
        secret: process.env.JWT_SECRET || 'proyectos-secret',
      });
      return true;
    } catch {
      throw new UnauthorizedException(
        'Token inválido o expirado. Cierre sesión e inicie de nuevo.',
      );
    }
  }
}
