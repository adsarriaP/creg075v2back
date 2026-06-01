import { BadRequestException, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { CreateUsuarioDto } from './dto/create-usuario.dto';
import { UpdateUsuarioDto } from './dto/update-usuario.dto';
import { InjectRepository } from '@nestjs/typeorm';
import { Usuario } from './entities/usuario.entity';
import { DataSource, Repository } from 'typeorm';
import { Log } from 'src/log/entities/log.entity';
import { UsuariosNotificacionesService } from '../mail/usuarios-notificaciones.service';
import { generarContraseñaTemporal } from '../common/utils/password.util';
import {
  normalizeProyectosRolDb,
  permisosPayloadPorRol,
} from '../proyectos/proyectos-roles.catalog';

const ROLES_MODULO = new Set([
  'administrador',
  'jefe',
  'factibilidad',
  'disenador',
  'supervisor',
  'operacion',
  'mantenimiento',
  'laboratorio',
  'control_energia',
]);

const CARGO_ID_POR_ROL: Record<string, number> = {
  administrador: 1,
  jefe: 20,
  factibilidad: 19,
  disenador: 21,
  supervisor: 22,
  operacion: 23,
  mantenimiento: 24,
  laboratorio: 25,
  control_energia: 26,
  proyectos: 2,
  proyetos: 18,
};

@Injectable()
export class UsuariosService {
  private readonly projectModuleCargoIds = [1, 2, 18, 19, 20, 21, 22, 23, 24, 25, 26];

  constructor(
    private readonly dataSource: DataSource,

    @InjectRepository(Usuario)
    private readonly usuarioRepository: Repository<Usuario>,

    @InjectRepository(Log)
    private readonly logRepository: Repository<Log>,

    private readonly usuariosNotificaciones: UsuariosNotificacionesService,
  ) {}

  private boolToInt(value: any) {
    if (value === true || value === 1 || value === '1' || String(value).toLowerCase() === 'true') return 1;
    return 0;
  }

  private rolDbParaModulo(rol: string): string {
    return normalizeProyectosRolDb(rol);
  }

  private rolPermitido(rol: string): boolean {
    return ROLES_MODULO.has(this.rolDbParaModulo(rol));
  }

  private normalizePermisosCamposJson(raw: any) {
    if (!raw) return '{}';
    if (typeof raw === 'string') {
      try {
        JSON.parse(raw);
        return raw;
      } catch {
        return '{}';
      }
    }
    try {
      return JSON.stringify(raw);
    } catch {
      return '{}';
    }
  }

  private async usuarioEditorEsAdmin(usuarioCreador?: string): Promise<boolean> {
    const u = String(usuarioCreador || '').trim();
    if (!u) return false;
    const rows = await this.dataSource.query(
      `SELECT LOWER(TRIM(r.rol)) AS rol
       FROM proyectos_roles_usuarios r
       WHERE BINARY r.usuario = BINARY ?
       LIMIT 1`,
      [u],
    );
    const rol = normalizeProyectosRolDb(String(rows?.[0]?.rol || ''));
    if (rol === 'administrador') return true;
    const cargoRows = await this.dataSource.query(
      `SELECT id_cargo FROM usuarios WHERE BINARY usuario = BINARY ? LIMIT 1`,
      [u],
    );
    return Number(cargoRows?.[0]?.id_cargo || 0) === 1;
  }

  private permisosParaGuardar(
    rolDb: string,
    payload: {
      puede_crear?: any;
      puede_ver_index_completo?: any;
      puede_gestionar?: any;
      puede_editar?: any;
      puede_eliminar?: any;
      permisos_campos_json?: any;
    },
    editorEsAdmin: boolean,
  ) {
    const base = permisosPayloadPorRol(rolDb);
    if (!editorEsAdmin) return base;
    return {
      puede_crear: payload?.puede_crear !== undefined ? payload.puede_crear : base.puede_crear,
      puede_ver_index_completo:
        payload?.puede_ver_index_completo !== undefined
          ? payload.puede_ver_index_completo
          : base.puede_ver_index_completo,
      puede_gestionar:
        payload?.puede_gestionar !== undefined ? payload.puede_gestionar : base.puede_gestionar,
      puede_editar: payload?.puede_editar !== undefined ? payload.puede_editar : base.puede_editar,
      puede_eliminar: payload?.puede_eliminar !== undefined ? payload.puede_eliminar : base.puede_eliminar,
      permisos_campos_json:
        payload?.permisos_campos_json !== undefined
          ? payload.permisos_campos_json
          : base.permisos_campos_json,
    };
  }

  private async upsertProjectPermissions(
    usuario: string,
    rol: string,
    payload: {
      puede_crear?: any;
      puede_ver_index_completo?: any;
      puede_gestionar?: any;
      puede_editar?: any;
      puede_eliminar?: any;
      permisos_campos_json?: any;
    },
    editorEsAdmin: boolean,
  ) {
    const rolDb = this.rolDbParaModulo(rol);
    const permisos = this.permisosParaGuardar(rolDb, payload, editorEsAdmin);

    await this.dataSource.query(`DELETE FROM proyectos_roles_usuarios WHERE BINARY usuario = BINARY ?`, [usuario]);
    await this.dataSource.query(`INSERT INTO proyectos_roles_usuarios (usuario, rol) VALUES (?, ?)`, [usuario, rolDb]);

    await this.dataSource.query(`DELETE FROM proyectos_permisos_usuarios WHERE BINARY usuario = BINARY ?`, [usuario]);
    await this.dataSource.query(
      `INSERT INTO proyectos_permisos_usuarios
        (usuario, puede_crear, puede_ver_index_completo, puede_gestionar, puede_editar, puede_eliminar, permisos_campos_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        usuario,
        this.boolToInt(permisos.puede_crear),
        this.boolToInt(permisos.puede_ver_index_completo),
        this.boolToInt(permisos.puede_gestionar),
        this.boolToInt(permisos.puede_editar),
        this.boolToInt(permisos.puede_eliminar),
        this.normalizePermisosCamposJson(permisos.permisos_campos_json),
      ],
    );
  }

  private async resolveCargoId(rol: string): Promise<number> {
    const rolDb = this.rolDbParaModulo(rol);
    const direct = CARGO_ID_POR_ROL[rolDb];
    if (direct) return direct;

    const aliases =
      rolDb === 'administrador'
        ? ['administrador', 'ADMINISTRADOR']
        : [rol, rolDb, String(rol).toLowerCase()];
    for (const alias of aliases) {
      const cargoRows = await this.dataSource.query(
        `SELECT id FROM cargo WHERE LOWER(TRIM(descripcion)) = LOWER(TRIM(?)) LIMIT 1`,
        [alias],
      );
      const cargoId = Number(cargoRows?.[0]?.id || 0);
      if (cargoId) return cargoId;
    }
    return 0;
  }

  async create(createUsuarioDto: CreateUsuarioDto) {
      try {
        const incomingRole = this.rolDbParaModulo(createUsuarioDto.rol);
        if (!this.rolPermitido(createUsuarioDto.rol)) {
          throw new BadRequestException('Solo se permiten roles del modulo proyectos');
        }

        const cargoId = await this.resolveCargoId(createUsuarioDto.rol);
        if (!cargoId) {
          throw new BadRequestException('El cargo no existe. Ejecute el arranque del servidor para crear cargos base.');
        }

        const editorEsAdmin = await this.usuarioEditorEsAdmin(createUsuarioDto.usuarioCreador);

        const correo = String(createUsuarioDto.correo || '').trim().toLowerCase();
        let contraseña = String(createUsuarioDto.contraseña || '').trim();
        let generadaAutomaticamente = false;
        if (!correo) {
          throw new BadRequestException('El correo electronico es obligatorio.');
        }
        if (!contraseña) {
          contraseña = generarContraseñaTemporal();
          generadaAutomaticamente = true;
        }

        const dup = await this.dataSource.query(
          `SELECT id FROM usuarios WHERE BINARY usuario = BINARY ? OR LOWER(correo) = LOWER(?) LIMIT 1`,
          [createUsuarioDto.usuario, correo],
        );
        if (dup?.length) {
          throw new BadRequestException('Ya existe un usuario con ese nombre de usuario o correo.');
        }

        await this.dataSource.query(
          `INSERT INTO usuarios (nombre, usuario, contraseña, correo, fecha, id_cargo)
           VALUES (?, ?, ?, ?, NOW(), ?)`,
          [
            createUsuarioDto.nombre,
            createUsuarioDto.usuario,
            contraseña,
            correo,
            cargoId,
          ],
        );

        const createdRows = await this.dataSource.query(
          `SELECT id, nombre, usuario, id_cargo FROM usuarios WHERE BINARY usuario = BINARY ? ORDER BY id DESC LIMIT 1`,
          [createUsuarioDto.usuario],
        );
        const usuario = createdRows?.[0];

        await this.upsertProjectPermissions(
          createUsuarioDto.usuario,
          incomingRole,
          createUsuarioDto,
          editorEsAdmin,
        );

        const log = this.logRepository.create({
          evento: 'POST',
          tabla: 'usuarios',
          idTabla: usuario.id,
          usuario: createUsuarioDto.usuarioCreador || createUsuarioDto.usuario,
        });

        await this.logRepository.save(log);

        this.usuariosNotificaciones.notificarUsuarioCreado({
          to: correo,
          nombre: createUsuarioDto.nombre,
          usuario: createUsuarioDto.usuario,
          contraseña,
          generadaAutomaticamente,
        });

        return {
          ok: true,
          contraseña_generada: generadaAutomaticamente,
        };
      } catch (error) {
        if (error instanceof BadRequestException) throw error;
        console.log(error);
        throw new InternalServerErrorException('Error al crear el usuario');
      }
  }

  async findAll() {
    try {
      const usuarios = await this.dataSource.query(
        `SELECT 
          u.id,
          u.nombre,
          u.usuario,
          u.correo,
          u.id_cargo,
          COALESCE(c.descripcion, '') AS rol_descripcion
        FROM usuarios u
        LEFT JOIN cargo c ON c.id = u.id_cargo
        ORDER BY u.id DESC`,
      );
      return (usuarios || []).map((usuario: any) => ({
        id: usuario.id,
        nombre: usuario.nombre,
        usuario: usuario.usuario,
        correo: String(usuario.correo || ''),
        rol: { nombre: String(usuario.rol_descripcion || '').toLowerCase().trim() || 'sin-rol' },
        id_cargo: usuario.id_cargo,
      }));
    } catch (error) {
      console.log(error);
      throw new InternalServerErrorException('Error al obtener usuarios');
    }
  }

  async findAllProjectModuleUsers() {
    try {
      const usuarios = await this.dataSource.query(
        `SELECT 
          u.id,
          u.nombre,
          u.usuario,
          u.correo,
          u.id_cargo,
          COALESCE(c.descripcion, '') AS rol_descripcion,
          COALESCE(pr.rol, '') AS rol_proyectos
        FROM usuarios u
        LEFT JOIN cargo c ON c.id = u.id_cargo
        LEFT JOIN proyectos_roles_usuarios pr ON BINARY pr.usuario = BINARY u.usuario
        ORDER BY u.id DESC`,
      );

      return usuarios
        .map((usuario: any) => {
          const rolProyectos = String(usuario?.rol_proyectos || '').toLowerCase().trim();
          const rolNombre = rolProyectos || String(usuario?.rol_descripcion || '').toLowerCase().trim();
          return {
            id: usuario.id,
            nombre: usuario.nombre,
            usuario: usuario.usuario,
            correo: String(usuario.correo || ''),
            rol: { nombre: rolNombre || 'sin-rol' },
            id_cargo: usuario.id_cargo,
          };
        })
        .filter(
          (usuario: any) =>
            this.projectModuleCargoIds.includes(Number(usuario.id_cargo || 0)) ||
            ROLES_MODULO.has(this.rolDbParaModulo(String(usuario?.rol?.nombre || ''))),
        );
    } catch (error) {
      console.log(error);
      throw new InternalServerErrorException('Error al obtener usuarios del modulo proyectos');
    }
  }

  async findOne(id: number) {
    try {
      const rows = await this.dataSource.query(
        `SELECT 
          u.id,
          u.nombre,
          u.usuario,
          u.correo,
          u.id_cargo,
          COALESCE(c.descripcion, '') AS rol_descripcion,
          COALESCE(pr.rol, '') AS rol_proyectos,
          COALESCE(pp.puede_crear, 0) AS puede_crear,
          COALESCE(pp.puede_ver_index_completo, 0) AS puede_ver_index_completo,
          COALESCE(pp.puede_gestionar, 0) AS puede_gestionar,
          COALESCE(pp.puede_editar, 0) AS puede_editar,
          COALESCE(pp.puede_eliminar, 0) AS puede_eliminar,
          COALESCE(pp.permisos_campos_json, '{}') AS permisos_campos_json
        FROM usuarios u
        LEFT JOIN cargo c ON c.id = u.id_cargo
        LEFT JOIN proyectos_roles_usuarios pr ON BINARY pr.usuario = BINARY u.usuario
        LEFT JOIN proyectos_permisos_usuarios pp ON BINARY pp.usuario = BINARY u.usuario
        WHERE u.id = ?
        LIMIT 1`,
        [id],
      );
      const usuario = rows?.[0];
      if (!usuario) return null;
      return {
        id: usuario.id,
        nombre: usuario.nombre,
        usuario: usuario.usuario,
        correo: String(usuario.correo || ''),
        rol: { nombre: String(usuario.rol_proyectos || usuario.rol_descripcion || '').toLowerCase().trim() || 'sin-rol' },
        id_cargo: usuario.id_cargo,
        permisos: {
          puede_crear: Number(usuario.puede_crear || 0),
          puede_ver_index_completo: Number(usuario.puede_ver_index_completo || 0),
          puede_gestionar: Number(usuario.puede_gestionar || 0),
          puede_editar: Number(usuario.puede_editar || 0),
          puede_eliminar: Number(usuario.puede_eliminar || 0),
          permisos_campos_json: String(usuario.permisos_campos_json || '{}'),
        },
      };
    } catch (error) {
      console.log(error);
    }
  }

  async update(id: number, updateUsuarioDto: UpdateUsuarioDto) {
    try {
      const editorEsAdmin = await this.usuarioEditorEsAdmin(updateUsuarioDto.usuarioCreador);

      if (updateUsuarioDto?.rol && !this.rolPermitido(updateUsuarioDto.rol)) {
        throw new BadRequestException('Solo se permiten roles del modulo proyectos');
      }

      const existingRows = await this.dataSource.query(
        `SELECT id, usuario, id_cargo FROM usuarios WHERE id = ? LIMIT 1`,
        [id],
      );
      if (!existingRows?.[0]) {
        throw new NotFoundException('El usuario no existe');
      }
      const oldUsuario = String(existingRows[0].usuario || '');

      const cargoId = updateUsuarioDto.rol
        ? await this.resolveCargoId(updateUsuarioDto.rol)
        : Number(existingRows[0].id_cargo || 0);
      if (updateUsuarioDto.rol && !cargoId) {
        throw new BadRequestException('El cargo no existe');
      }

      const correo =
        updateUsuarioDto.correo != null
          ? String(updateUsuarioDto.correo).trim().toLowerCase()
          : undefined;
      const contraseña =
        updateUsuarioDto.contraseña != null
          ? String(updateUsuarioDto.contraseña).trim()
          : undefined;

      if (correo) {
        const dup = await this.dataSource.query(
          `SELECT id FROM usuarios WHERE LOWER(correo) = LOWER(?) AND id <> ? LIMIT 1`,
          [correo, id],
        );
        if (dup?.length) {
          throw new BadRequestException('Ya existe otro usuario con ese correo.');
        }
      }

      const sets: string[] = ['nombre = ?', 'usuario = ?'];
      const vals: Array<string | number> = [updateUsuarioDto.nombre, updateUsuarioDto.usuario];
      if (cargoId) {
        sets.push('id_cargo = ?');
        vals.push(cargoId);
      }
      if (correo) {
        sets.push('correo = ?');
        vals.push(correo);
      }
      if (contraseña) {
        sets.push('contraseña = ?');
        vals.push(contraseña);
      }
      vals.push(id);

      await this.dataSource.query(`UPDATE usuarios SET ${sets.join(', ')} WHERE id = ?`, vals);

      if (oldUsuario && oldUsuario !== updateUsuarioDto.usuario) {
        await this.dataSource.query(`DELETE FROM proyectos_roles_usuarios WHERE BINARY usuario = BINARY ?`, [oldUsuario]);
        await this.dataSource.query(`DELETE FROM proyectos_permisos_usuarios WHERE BINARY usuario = BINARY ?`, [oldUsuario]);
      }

      if (updateUsuarioDto.rol) {
        const incomingRole = this.rolDbParaModulo(updateUsuarioDto.rol);
        await this.upsertProjectPermissions(
          updateUsuarioDto.usuario,
          incomingRole,
          updateUsuarioDto,
          editorEsAdmin,
        );
      } else if (
        editorEsAdmin &&
        (updateUsuarioDto.puede_crear !== undefined ||
          updateUsuarioDto.puede_ver_index_completo !== undefined ||
          updateUsuarioDto.puede_gestionar !== undefined ||
          updateUsuarioDto.puede_editar !== undefined ||
          updateUsuarioDto.puede_eliminar !== undefined ||
          updateUsuarioDto.permisos_campos_json !== undefined)
      ) {
        const rolRows = await this.dataSource.query(
          `SELECT rol FROM proyectos_roles_usuarios WHERE BINARY usuario = BINARY ? LIMIT 1`,
          [updateUsuarioDto.usuario],
        );
        const rolActual = String(rolRows?.[0]?.rol || 'operacion');
        await this.upsertProjectPermissions(updateUsuarioDto.usuario, rolActual, updateUsuarioDto, true);
      } else if (
        !editorEsAdmin &&
        (updateUsuarioDto.puede_crear !== undefined ||
          updateUsuarioDto.puede_ver_index_completo !== undefined ||
          updateUsuarioDto.puede_gestionar !== undefined ||
          updateUsuarioDto.puede_editar !== undefined ||
          updateUsuarioDto.puede_eliminar !== undefined ||
          updateUsuarioDto.permisos_campos_json !== undefined)
      ) {
        throw new BadRequestException(
          'Solo un administrador puede modificar permisos adicionales de un usuario.',
        );
      }

      const log = this.logRepository.create({
        evento: 'PATCH',
        tabla: 'usuarios',
        idTabla: id,
        usuario: updateUsuarioDto.usuarioCreador,
      });

      await this.logRepository.save(log);

      return { ok: true };
    } catch (error) {
      if (error instanceof BadRequestException || error instanceof NotFoundException) throw error;
      console.log(error);
      throw new InternalServerErrorException('Error al actualizar el usuario');
    }
  }

  async remove(id: number, updateUsuarioDto: UpdateUsuarioDto) {
    try {
      await this.dataSource.query(`DELETE FROM usuarios WHERE id = ?`, [id]);

      const log = this.logRepository.create({
        evento: 'DELETE',
        tabla:'usuarios',
        idTabla: id,
        usuario: updateUsuarioDto.usuarioCreador
      })

      await this.logRepository.save(log);

      return { ok: true };
    } catch (error) {
      console.log(error);
    }
  }
}
