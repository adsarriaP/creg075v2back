import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';

export type DirectoryAuthResult =
  | { ok: true }
  | { ok: false; motivo: 'credenciales_invalidas' | 'servicio_no_disponible' };

export type DirectoryAuthDetalle = DirectoryAuthResult & {
  url: string;
  http_status: number | null;
  respuesta: unknown;
};

@Injectable()
export class EmcaliDirectoryService {
  private readonly logger = new Logger(EmcaliDirectoryService.name);

  isEnabled(): boolean {
    return String(process.env.EMCALI_DIRECTORY_AUTH_ENABLED ?? 'true').trim() !== 'false';
  }

  private getServiceUrl(): string {
    return String(
      process.env.EMCALI_DIRECTORY_AUTH_URL ||
        'https://numeracioncontratosbk.emcali.com.co/communal_services/directory/auth',
    ).trim();
  }

  private interpretarRespuestaExitosa(status: number, data: unknown): boolean {
    if (status < 200 || status >= 300) return false;
    if (data == null || data === '') return true;
    if (typeof data !== 'object') return true;
    const d = data as Record<string, unknown>;
    if (d.ejecuto === false || d.success === false || d.valid === false) return false;
    if (d.ejecuto === true || d.success === true || d.valid === true || d.authenticated === true) {
      return true;
    }
    const msg = String(d.mensaje || d.message || '').toLowerCase();
    if (msg.includes('invalid') || msg.includes('incorrect') || msg.includes('no autorizado')) {
      return false;
    }
    return true;
  }

  async autenticarConDetalle(username: string, password: string): Promise<DirectoryAuthDetalle> {
    const user = String(username || '').trim();
    const pass = String(password || '');
    const url = this.getServiceUrl();
    if (!user || !pass) {
      return {
        ok: false,
        motivo: 'credenciales_invalidas',
        url,
        http_status: null,
        respuesta: { detalle: 'Usuario o contraseña vacíos' },
      };
    }

    const timeout = Number(process.env.EMCALI_DIRECTORY_AUTH_TIMEOUT_MS || 30000);

    try {
      const response = await axios.post(
        url,
        { username: user, password: pass },
        {
          headers: { 'Content-Type': 'application/json' },
          timeout: Number.isFinite(timeout) && timeout > 0 ? timeout : 30000,
          validateStatus: () => true,
        },
      );

      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          motivo: 'credenciales_invalidas',
          url,
          http_status: response.status,
          respuesta: response.data ?? null,
        };
      }

      const exito = this.interpretarRespuestaExitosa(response.status, response.data);
      if (!exito) {
        this.logger.warn(
          `Directorio activo rechazó ${user} (HTTP ${response.status}): ${JSON.stringify(response.data)}`,
        );
        return {
          ok: false,
          motivo: 'credenciales_invalidas',
          url,
          http_status: response.status,
          respuesta: response.data ?? null,
        };
      }

      this.logger.log(`Autenticación directorio activo OK: ${user}`);
      return {
        ok: true,
        url,
        http_status: response.status,
        respuesta: response.data ?? null,
      };
    } catch (err: any) {
      this.logger.error(`Error llamando directorio activo: ${err?.message || err}`);
      return {
        ok: false,
        motivo: 'servicio_no_disponible',
        url,
        http_status: null,
        respuesta: { error: String(err?.message || err) },
      };
    }
  }

  async autenticar(username: string, password: string): Promise<DirectoryAuthResult> {
    const r = await this.autenticarConDetalle(username, password);
    if (r.ok) return { ok: true };
    if (r.ok === false) return { ok: false, motivo: r.motivo };
    return { ok: false, motivo: 'credenciales_invalidas' };
  }
}
