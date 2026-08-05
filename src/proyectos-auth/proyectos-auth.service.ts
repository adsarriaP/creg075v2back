import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import { randomBytes } from 'node:crypto';
import { LoginDto } from './dto/login.dto';
import { OlvidoClaveDto } from './dto/olvido-clave.dto';
import { RestablecerClaveDto } from './dto/restablecer-clave.dto';
import { UsuariosNotificacionesService } from '../mail/usuarios-notificaciones.service';
import { EmcaliDirectoryService } from './emcali-directory.service';

@Injectable()
export class ProyectosAuthService {
  private readonly logger = new Logger(ProyectosAuthService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly jwtService: JwtService,
    private readonly usuariosNotificaciones: UsuariosNotificacionesService,
    private readonly directoryService: EmcaliDirectoryService,
  ) {}

  private horasValidezRecuperacion(): number {
    const h = Number(process.env.PASSWORD_RESET_EXPIRES_HOURS || 2);
    return Number.isFinite(h) && h > 0 ? h : 2;
  }

  private async construirSesion(
    user: { id: number; usuario: string; nombre: string; id_cargo: number | null },
    authMetodo: 'directorio_activo' | 'local',
  ) {
    const usuario = String(user.usuario || '').trim();
    const roles = await this.dataSource.query(
      `SELECT rol
       FROM proyectos_roles_usuarios
       WHERE BINARY usuario = BINARY ?
       LIMIT 1`,
      [usuario],
    );

    const permisosRows = await this.dataSource.query(
      `SELECT puede_crear, puede_ver_index_completo, puede_gestionar, puede_editar, puede_eliminar, permisos_campos_json
       FROM proyectos_permisos_usuarios
       WHERE BINARY usuario = BINARY ?
       LIMIT 1`,
      [usuario],
    );

    let rol = roles?.[0]?.rol ?? null;
    // Cargo 1 = administrador del módulo aunque falte fila en proyectos_roles_usuarios
    if (!rol && Number(user.id_cargo) === 1) {
      rol = 'administrador';
    }
    const permisos = permisosRows?.[0] ?? null;
    const jwtPayload = { sub: user.id, usuario: user.usuario, rol, id_cargo: user.id_cargo };
    const token = await this.jwtService.signAsync(jwtPayload);

    return {
      token,
      usuario: user.usuario,
      nombre: user.nombre,
      id_cargo: user.id_cargo,
      rol,
      permisos,
      auth_metodo: authMetodo,
    };
  }

  private async buscarUsuarioModulo(usuario: string) {
    const users = await this.dataSource.query(
      `SELECT id, usuario, nombre, id_cargo
       FROM usuarios
       WHERE BINARY usuario = BINARY ?
       LIMIT 1`,
      [usuario],
    );
    return users?.[0] ?? null;
  }

  private async intentarLoginLocal(usuario: string, contraseña: string) {
    const users = await this.dataSource.query(
      `SELECT id, usuario, nombre, id_cargo
       FROM usuarios
       WHERE BINARY usuario = BINARY ?
         AND BINARY contraseña = BINARY ?
       LIMIT 1`,
      [usuario, contraseña],
    );
    const user = users?.[0];
    if (!user) return null;
    return this.construirSesion(user, 'local');
  }

  async login({ usuario, contraseña }: LoginDto) {
    const usuarioNorm = String(usuario || '').trim();
    const contraseñaNorm = String(contraseña || '');

    if (!usuarioNorm || !contraseñaNorm) {
      throw new UnauthorizedException('Usuario o contraseña inválidos.');
    }

    // 1) Directorio activo (principal)
    if (this.directoryService.isEnabled()) {
      const dir = await this.directoryService.autenticar(usuarioNorm, contraseñaNorm);
      if (dir.ok) {
        const userModulo = await this.buscarUsuarioModulo(usuarioNorm);
        if (userModulo) {
          return this.construirSesion(userModulo, 'directorio_activo');
        }
        const sesionLocalTrasAd = await this.intentarLoginLocal(usuarioNorm, contraseñaNorm);
        if (sesionLocalTrasAd) {
          return sesionLocalTrasAd;
        }
        this.logger.warn(`AD OK para ${usuarioNorm} pero no está habilitado en el módulo`);
        throw new UnauthorizedException(
          'Su usuario de red es válido, pero no está habilitado en el módulo de proyectos. Solicite acceso al administrador.',
        );
      }
    }

    // 2) Login interno (respaldo solo si falló el directorio activo)
    const sesionLocal = await this.intentarLoginLocal(usuarioNorm, contraseñaNorm);
    if (sesionLocal) {
      return sesionLocal;
    }

    this.logger.warn(`Login fallido: usuario=${usuarioNorm}, directorio_y_local_rechazados`);
    throw new UnauthorizedException('Usuario o contraseña inválidos.');
  }

  /** Solo desarrollo / EMCALI_DIRECTORY_AUTH_DEBUG=true — prueba AD sin emitir JWT. */
  async diagnosticarLoginDirectorio(usuario: string, contraseña: string) {
    const debug =
      String(process.env.EMCALI_DIRECTORY_AUTH_DEBUG || '').trim() === 'true' ||
      process.env.NODE_ENV !== 'production';
    if (!debug) {
      throw new ForbiddenException('Diagnóstico de directorio no disponible.');
    }

    const usuarioNorm = String(usuario || '').trim();
    const directorio = this.directoryService.isEnabled()
      ? await this.directoryService.autenticarConDetalle(usuarioNorm, contraseña)
      : {
          ok: false as const,
          motivo: 'servicio_no_disponible' as const,
          url: '',
          http_status: null,
          respuesta: { detalle: 'EMCALI_DIRECTORY_AUTH_ENABLED=false' },
        };
    const userModulo = usuarioNorm ? await this.buscarUsuarioModulo(usuarioNorm) : null;
    const sesionLocal = usuarioNorm
      ? await this.intentarLoginLocal(usuarioNorm, contraseña)
      : null;

    return {
      directorio_habilitado: this.directoryService.isEnabled(),
      directorio,
      usuario_en_modulo: Boolean(userModulo),
      login_local_valido: Boolean(sesionLocal),
      login_esperado:
        directorio.ok && userModulo
          ? 'directorio_activo'
          : directorio.ok && !userModulo && !sesionLocal
            ? 'sin_acceso_modulo'
            : sesionLocal
              ? 'local'
              : 'rechazado',
      mensaje_usuario:
        directorio.ok && !userModulo && !sesionLocal
          ? 'Su usuario de red es válido, pero no está habilitado en el módulo de proyectos. Solicite acceso al administrador.'
          : directorio.ok && userModulo
            ? 'Puede ingresar con directorio activo.'
            : sesionLocal
              ? 'Puede ingresar con login interno.'
              : 'Usuario o contraseña inválidos.',
      notas: [
        'Si directorio.ok es false, se intenta login local automáticamente.',
        'Si directorio.ok es true y usuario_en_modulo es false, debe dar de alta al usuario en la tabla usuarios.',
        'sin_acceso_modulo = credenciales de red correctas pero sin registro en el módulo.',
      ],
    };
  }

  /** Siempre responde igual para no revelar si el correo existe. */
  async solicitarRecuperacionClave({ correo }: OlvidoClaveDto) {
    const email = String(correo || '').trim().toLowerCase();
    const mensaje =
      'Si el correo está registrado, recibirá un enlace para restablecer su contraseña en los próximos minutos.';

    const rows = await this.dataSource.query(
      `SELECT id, usuario, nombre, correo
       FROM usuarios
       WHERE LOWER(correo) = LOWER(?)
       LIMIT 1`,
      [email],
    );
    const user = rows?.[0];
    if (!user) {
      return { ok: true, mensaje };
    }

    const token = randomBytes(32).toString('hex');
    const horas = this.horasValidezRecuperacion();

    await this.dataSource.query(
      `UPDATE usuarios_recuperacion_clave SET used_at = NOW()
       WHERE usuario_id = ? AND used_at IS NULL`,
      [user.id],
    );

    await this.dataSource.query(
      `INSERT INTO usuarios_recuperacion_clave (usuario_id, token, expires_at)
       VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? HOUR))`,
      [user.id, token, horas],
    );

    this.usuariosNotificaciones.notificarRecuperacionClave({
      to: String(user.correo || email),
      nombre: String(user.nombre || user.usuario),
      usuario: String(user.usuario),
      token,
      horasValidez: horas,
    });

    return { ok: true, mensaje };
  }

  async validarTokenRecuperacion(token: string) {
    const t = String(token || '').trim();
    if (!t) {
      return { valido: false, mensaje: 'Token no indicado.' };
    }
    const rows = await this.dataSource.query(
      `SELECT r.id, r.usuario_id, u.usuario, u.nombre
       FROM usuarios_recuperacion_clave r
       INNER JOIN usuarios u ON u.id = r.usuario_id
       WHERE r.token = ? AND r.used_at IS NULL AND r.expires_at > NOW()
       LIMIT 1`,
      [t],
    );
    if (!rows?.length) {
      return { valido: false, mensaje: 'El enlace no es válido o ya expiró.' };
    }
    return {
      valido: true,
      usuario: String(rows[0].usuario),
      nombre: String(rows[0].nombre || ''),
    };
  }

  async restablecerClave({ token, contraseña }: RestablecerClaveDto) {
    const t = String(token || '').trim();
    const nueva = String(contraseña || '').trim();
    if (!t) {
      throw new BadRequestException('Token de recuperación inválido.');
    }
    if (nueva.length < 6) {
      throw new BadRequestException('La contraseña debe tener al menos 6 caracteres.');
    }

    const rows = await this.dataSource.query(
      `SELECT r.id, r.usuario_id, u.usuario
       FROM usuarios_recuperacion_clave r
       INNER JOIN usuarios u ON u.id = r.usuario_id
       WHERE r.token = ? AND r.used_at IS NULL AND r.expires_at > NOW()
       LIMIT 1`,
      [t],
    );
    const row = rows?.[0];
    if (!row) {
      throw new BadRequestException('El enlace no es válido o ya expiró. Solicite uno nuevo.');
    }

    await this.dataSource.query(`UPDATE usuarios SET contraseña = ? WHERE id = ?`, [
      nueva,
      row.usuario_id,
    ]);
    await this.dataSource.query(
      `UPDATE usuarios_recuperacion_clave SET used_at = NOW() WHERE id = ?`,
      [row.id],
    );

    return {
      ok: true,
      mensaje: 'Contraseña actualizada correctamente. Ya puede iniciar sesión.',
      usuario: String(row.usuario),
    };
  }
}
