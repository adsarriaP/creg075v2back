import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { UsuariosService } from './usuarios.service';
import { CreateUsuarioDto } from './dto/create-usuario.dto';
import { UpdateUsuarioDto } from './dto/update-usuario.dto';
import { JwtAuthGuard } from '../proyectos-auth/jwt-auth.guard';
import { ProyectosAdminGuard } from '../proyectos-auth/proyectos-admin.guard';

@UseGuards(JwtAuthGuard, ProyectosAdminGuard)
@Controller('usuarios')
export class UsuariosController {
  constructor(private readonly usuariosService: UsuariosService) {}

  @Post()
  create(@Body() createUsuarioDto: CreateUsuarioDto) {
    return this.usuariosService.create(createUsuarioDto);
  }

  
  @Get('obtenerUsuarios')
  findAll() {
    return this.usuariosService.findAll();
  }

  @Get('obtenerUsuariosProyectos')
  findAllProjectModuleUsers() {
    return this.usuariosService.findAllProjectModuleUsers();
  }

  
  @Get(':id')
  findOne(@Param('id') id: number) {
    return this.usuariosService.findOne(id);
  }

  
  @Patch(':id')
  update(
    @Param('id') id: number,
    @Body() updateUsuarioDto: UpdateUsuarioDto,
  ) {
    return this.usuariosService.update(id, updateUsuarioDto);
  }

  
  @Delete(':id')
  remove(@Param('id') id: number,
  @Body() updateUsuarioDto: UpdateUsuarioDto) {
    return this.usuariosService.remove(id, updateUsuarioDto);
  }
}
