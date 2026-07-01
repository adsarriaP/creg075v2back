import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { ProyectosService } from './proyectos.service';
import { JwtAuthGuard } from '../proyectos-auth/jwt-auth.guard';
import { CrearProyectoDto } from './dto/crear-proyecto.dto';
import {
  AdjuntoCambioRepresentantePublicoDto,
  CrearCambioRepresentantePublicoDto,
  ResolverCambioRepresentanteDto,
} from './dto/cambio-representante-publico.dto';

/** Rutas bajo el prefijo global `proyectos` (main.ts); no repetir "proyectos" aquí para evitar /proyectos/proyectos/... */
@Controller()
export class ProyectosController {
  constructor(private readonly proyectosService: ProyectosService) {}

  @Get('siguiente-codigo')
  siguienteCodigo() {
    return this.proyectosService.siguienteCodigo();
  }

  @Post()
  crear(@Body() crearProyectoDto: CrearProyectoDto) {
    return this.proyectosService.crear(crearProyectoDto);
  }

  @Post('publico/solicitud-correccion/acceso')
  accesoCorreccionSolicitud(@Body() body: { codigo?: string; documento?: string }) {
    return this.proyectosService.accesoCorreccionSolicitud(
      (body?.codigo || '').trim(),
      (body?.documento || '').trim(),
    );
  }

  @Patch('publico/solicitud-correccion/:id')
  actualizarCorreccionSolicitud(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { codigo?: string; documento?: string; campos?: Record<string, any> },
  ) {
    return this.proyectosService.actualizarCorreccionSolicitud(id, body || {});
  }

  @Post('publico/solicitud-correccion/:id/documentos/:tipoDocumento')
  @UseInterceptors(FileInterceptor('archivo', { storage: memoryStorage() }))
  subirDocumentoCorreccionPublica(
    @Param('id', ParseIntPipe) id: number,
    @Param('tipoDocumento') tipoDocumento: string,
    @UploadedFile() archivo: any,
    @Body() body: { codigo?: string; documento?: string; etapa_key?: string },
  ) {
    return this.proyectosService.subirDocumentoCorreccionPublica(
      id,
      tipoDocumento,
      archivo,
      body?.codigo,
      body?.documento,
      body?.etapa_key,
    );
  }

  @Post('publico/estado')
  estadoPublicoProyecto(@Body() body: { codigo?: string }) {
    return this.proyectosService.estadoPublicoProyecto((body?.codigo || '').trim());
  }

  @Post('publico/cambio-representante')
  crearCambioRepresentantePublico(@Body() body: CrearCambioRepresentantePublicoDto) {
    return this.proyectosService.crearCambioRepresentantePublico(body);
  }

  @Post('publico/cambio-representante/:id/adjunto')
  @UseInterceptors(FileInterceptor('archivo', { storage: memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } }))
  subirAdjuntoCambioRepresentantePublico(
    @Param('id', ParseIntPipe) id: number,
    @UploadedFile() archivo: any,
    @Body() body: AdjuntoCambioRepresentantePublicoDto,
  ) {
    return this.proyectosService.subirAdjuntoCambioRepresentantePublico(id, archivo, body || {});
  }

  @UseGuards(JwtAuthGuard)
  @Get()
  listar() {
    return this.proyectosService.listar();
  }

  @UseGuards(JwtAuthGuard)
  @Get('reportes/resumen')
  resumenReportes() {
    return this.proyectosService.resumenReportes();
  }

  @UseGuards(JwtAuthGuard)
  @Get('reportes/tiempos')
  tiemposPorProyecto(@Query('codigo') codigo?: string) {
    return this.proyectosService.tiemposPorProyecto((codigo || '').trim());
  }

  @UseGuards(JwtAuthGuard)
  @Get('permisos/usuarios')
  listarPermisosUsuarios(
    @Query('busqueda') busqueda?: string,
    @Query('rol') rol?: string,
  ) {
    return this.proyectosService.listarPermisosUsuarios(busqueda ?? '', rol ?? '');
  }

  @UseGuards(JwtAuthGuard)
  @Get('permisos/:usuario')
  detallePermisos(@Param('usuario') usuario: string) {
    return this.proyectosService.detallePermisosUsuario(usuario);
  }

  @UseGuards(JwtAuthGuard)
  @Get('asignacion-disenador/pendientes')
  listarPendientesAsignacionDisenador() {
    return this.proyectosService.listarPendientesAsignacionDisenador();
  }

  @UseGuards(JwtAuthGuard)
  @Get('asignacion-disenador/trazabilidad')
  listarAsignacionDisenadorTrazabilidad() {
    return this.proyectosService.listarAsignacionDisenadorTrazabilidad();
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id/asignacion-disenador')
  asignarDisenador(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { disenador_usuario?: string; asignado_por?: string },
    @Req() req: any,
  ) {
    const user = req?.user?.usuario || 'jefe';
    return this.proyectosService.asignarDisenadorProyecto(id, {
      ...body,
      asignado_por: body?.asignado_por || user,
    });
  }

  @UseGuards(JwtAuthGuard)
  @Get('redisenno/pendientes')
  listarRedisennoPendientes() {
    return this.proyectosService.listarRedisennoPendientes();
  }

  @UseGuards(JwtAuthGuard)
  @Get('redisenno/trazabilidad')
  listarRedisennoTrazabilidad() {
    return this.proyectosService.listarRedisennoTrazabilidad();
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id/redisenno/resolucion')
  resolverRedisenno(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { decision: 'aprobado' | 'rechazado'; comentario_admin?: string; updated_by?: string },
  ) {
    return this.proyectosService.resolverRedisenno(id, body || {});
  }

  @UseGuards(JwtAuthGuard)
  @Get('cartas-remisoria-jefe/pendientes')
  listarCartaRemisoriaPendientesJefe() {
    return this.proyectosService.listarCartaRemisoriaPendientesJefe();
  }

  @UseGuards(JwtAuthGuard)
  @Get('cartas-remisoria-jefe/trazabilidad')
  listarCartaRemisoriaTrazabilidadJefe() {
    return this.proyectosService.listarCartaRemisoriaTrazabilidadJefe();
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id/cartas-remisoria-jefe/resolucion')
  resolverCartaRemisoriaJefe(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { decision: 'aprobado' | 'rechazado'; comentario_jefe?: string; updated_by?: string },
  ) {
    return this.proyectosService.resolverCartaRemisoriaJefe(id, body || {});
  }

  @Post('publico/solicitud-correccion/:id/retie/cantidades')
  declararCantidadesRetiePublico(
    @Param('id', ParseIntPipe) id: number,
    @Body()
    body: {
      codigo?: string;
      documento?: string;
      cantidades?: Record<string, number>;
    },
  ) {
    return this.proyectosService.declararCantidadesRetiePublico(id, body || {});
  }

  @UseGuards(JwtAuthGuard)
  @Get('interventor-asignacion/pendientes')
  listarInterventorPendientesAsignacion() {
    return this.proyectosService.listarInterventorPendientesAsignacion();
  }

  @UseGuards(JwtAuthGuard)
  @Get('interventor-asignacion/trazabilidad')
  listarInterventorTrazabilidadAsignacion() {
    return this.proyectosService.listarInterventorTrazabilidadAsignacion();
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id/interventor-asignacion')
  asignarInterventor(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { interventor_usuario?: string; asignado_por?: string },
    @Req() req: any,
  ) {
    const user = req?.user?.usuario || 'jefe';
    return this.proyectosService.asignarInterventorProyecto(id, {
      ...body,
      asignado_por: body?.asignado_por || user,
    });
  }

  @UseGuards(JwtAuthGuard)
  @Get('cambio-representante/pendientes')
  listarCambioRepresentantePendientes() {
    return this.proyectosService.listarCambioRepresentantePendientes();
  }

  @UseGuards(JwtAuthGuard)
  @Get('cambio-representante/trazabilidad')
  listarCambioRepresentanteTrazabilidad() {
    return this.proyectosService.listarCambioRepresentanteTrazabilidad();
  }

  @UseGuards(JwtAuthGuard)
  @Patch('cambio-representante/:solicitudId/resolucion')
  resolverCambioRepresentante(
    @Param('solicitudId', ParseIntPipe) solicitudId: number,
    @Body() body: ResolverCambioRepresentanteDto,
    @Req() req: { user?: { sub?: string; username?: string } },
  ) {
    const u = (req as any)?.user;
    const updated_by =
      body.updated_by ||
      (u?.usuario != null ? String(u.usuario) : null) ||
      (u?.sub != null ? String(u.sub) : null) ||
      'admin';
    return this.proyectosService.resolverCambioRepresentante(solicitudId, { ...body, updated_by });
  }

  @UseGuards(JwtAuthGuard)
  @Get('cambio-representante/:solicitudId/adjunto/:index')
  verAdjuntoCambioRepresentante(
    @Param('solicitudId', ParseIntPipe) solicitudId: number,
    @Param('index', ParseIntPipe) index: number,
  ) {
    return this.proyectosService.verAdjuntoCambioRepresentante(solicitudId, index);
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id/etapa/:etapaKey')
  actualizarEtapa(
    @Param('id', ParseIntPipe) id: number,
    @Param('etapaKey') etapaKey: string,
    @Body() body: any,
  ) {
    return this.proyectosService.actualizarEtapa(id, etapaKey, body);
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id/factibilidad')
  actualizarFactibilidad(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: any,
  ) {
    return this.proyectosService.actualizarFactibilidad(id, body);
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id/revision-aprobacion')
  actualizarRevisionAprobacion(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: any,
  ) {
    return this.proyectosService.actualizarRevisionAprobacion(id, body);
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id/ejecucion-obras')
  actualizarEjecucionObras(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: any,
  ) {
    return this.proyectosService.actualizarEjecucionObras(id, body);
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id/puesta-servicio')
  actualizarPuestaServicio(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: any,
  ) {
    return this.proyectosService.actualizarPuestaServicio(id, body);
  }

  @UseGuards(JwtAuthGuard)
  @Get('burden/medidores')
  listarBurdenMedidores(@Query('todos') todos?: string) {
    return this.proyectosService.listarBurdenMedidores(todos !== '1' && todos !== 'true');
  }

  @UseGuards(JwtAuthGuard)
  @Post('burden/medidores')
  crearBurdenMedidor(
    @Body() body: { nombre?: string; cto_corriente_va?: number; cto_tension_va?: number },
    @Req() req: { user?: { id_cargo?: number; rol?: string | null } },
  ) {
    return this.proyectosService.crearBurdenMedidor(body, req.user);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('burden/medidores/:medidorId')
  actualizarBurdenMedidor(
    @Param('medidorId', ParseIntPipe) medidorId: number,
    @Body()
    body: {
      nombre?: string;
      cto_corriente_va?: number;
      cto_tension_va?: number;
      activo?: boolean;
    },
    @Req() req: { user?: { id_cargo?: number; rol?: string | null } },
  ) {
    return this.proyectosService.actualizarBurdenMedidor(medidorId, body, req.user);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('burden/medidores/:medidorId')
  eliminarBurdenMedidor(
    @Param('medidorId', ParseIntPipe) medidorId: number,
    @Req() req: { user?: { id_cargo?: number; rol?: string | null } },
  ) {
    return this.proyectosService.eliminarBurdenMedidor(medidorId, req.user);
  }

  @UseGuards(JwtAuthGuard)
  @Get(':id/burden/historial')
  obtenerBurdenHistorial(@Param('id', ParseIntPipe) id: number) {
    return this.proyectosService.obtenerBurdenHistorial(id);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/burden')
  guardarBurdenCalculo(@Param('id', ParseIntPipe) id: number, @Body() body: any) {
    return this.proyectosService.guardarBurdenCalculo(id, body);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/liquidacion-diseno')
  @UseInterceptors(FileInterceptor('archivo', { storage: memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } }))
  subirLiquidacionDiseno(
    @Param('id', ParseIntPipe) id: number,
    @UploadedFile() archivo: any,
    @Req() req: { user?: { id_cargo?: number; rol?: string | null; usuario?: string } },
  ) {
    return this.proyectosService.subirLiquidacionDiseno(id, archivo, req.user);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/documentos/revision/:tipoDocumento')
  @UseInterceptors(FileInterceptor('archivo', { storage: memoryStorage() }))
  subirDocumentoRevision(
    @Param('id', ParseIntPipe) id: number,
    @Param('tipoDocumento') tipoDocumento: string,
    @UploadedFile() archivo: any,
    @Body() body: { etapa_key?: string },
    @Req() req: { user?: { id_cargo?: number; rol?: string | null } },
  ) {
    return this.proyectosService.subirDocumentoRevision(
      id,
      tipoDocumento,
      archivo,
      body?.etapa_key,
      req.user,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id/documentos/revision/validar')
  validarDocumentoRevision(
    @Param('id', ParseIntPipe) id: number,
    @Body()
    body: {
      tipo_documento?: string;
      documento_id?: number;
      estado?: 'Aprobado' | 'Desaprobado';
      observacion?: string;
    },
  ) {
    return this.proyectosService.validarDocumentoRevision(id, body || {});
  }

  @UseGuards(JwtAuthGuard)
  @Get('documentos/:docId/archivo')
  @HttpCode(200)
  verDocumentoArchivo(@Param('docId', ParseIntPipe) docId: number) {
    return this.proyectosService.verDocumentoArchivo(docId);
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id/gestion-documental')
  resolverGestionDocumental(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { decision?: 'Aprobado' | 'Devuelto'; observaciones?: string; updated_by?: string },
    @Req() req: any,
  ) {
    return this.proyectosService.resolverGestionDocumental(id, {
      ...body,
      updated_by: body?.updated_by || req?.user?.usuario || 'sistema',
    });
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id/informe-avance-obra/config')
  guardarConfigInformeAvanceObra(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { correo_mantenimiento_default?: string },
    @Req() req: { user?: { id_cargo?: number; rol?: string | null; usuario?: string } },
  ) {
    return this.proyectosService.guardarConfigInformeAvanceObra(id, body, req.user);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/informe-avance-obra')
  @UseInterceptors(FileInterceptor('archivo', { storage: memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } }))
  subirInformeAvanceObra(
    @Param('id', ParseIntPipe) id: number,
    @UploadedFile() archivo: any,
    @Body()
    body: {
      titulo?: string;
      usar_correo_default?: string;
      correo_destino?: string;
      fila_id?: string;
    },
    @Req() req: { user?: { id_cargo?: number; rol?: string | null; usuario?: string } },
  ) {
    return this.proyectosService.subirInformeAvanceObra(id, archivo, body, req.user);
  }

  @UseGuards(JwtAuthGuard)
  @Get(':id')
  detalle(@Param('id', ParseIntPipe) id: number) {
    return this.proyectosService.detalle(id);
  }
}
