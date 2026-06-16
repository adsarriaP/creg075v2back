import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { LoginDto } from './dto/login.dto';
import { OlvidoClaveDto } from './dto/olvido-clave.dto';
import { RestablecerClaveDto } from './dto/restablecer-clave.dto';
import { ProyectosAuthService } from './proyectos-auth.service';

@Controller('auth')
export class ProyectosAuthController {
  constructor(private readonly authService: ProyectosAuthService) {}

  @Post('login')
  login(@Body() loginDto: LoginDto) {
    return this.authService.login(loginDto);
  }

  /** Prueba directorio activo + login local (solo dev o EMCALI_DIRECTORY_AUTH_DEBUG=true). */
  @Post('probar-directorio')
  probarDirectorio(@Body() body: { usuario?: string; contraseña?: string }) {
    return this.authService.diagnosticarLoginDirectorio(
      body?.usuario || '',
      body?.contraseña || '',
    );
  }

  @Post('olvido-clave')
  olvidoClave(@Body() body: OlvidoClaveDto) {
    return this.authService.solicitarRecuperacionClave(body);
  }

  @Get('validar-token-recuperacion')
  validarToken(@Query('token') token: string) {
    return this.authService.validarTokenRecuperacion(token);
  }

  @Post('restablecer-clave')
  restablecerClave(@Body() body: RestablecerClaveDto) {
    return this.authService.restablecerClave(body);
  }
}
