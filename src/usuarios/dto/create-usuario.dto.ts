import { IsEmail, IsOptional, IsString, MinLength, ValidateIf } from 'class-validator';

export class CreateUsuarioDto {
    @IsString()
    nombre: string;

    @IsString()
    usuario: string;

    @IsEmail({}, { message: 'Debe indicar un correo electronico valido.' })
    correo: string;

    @IsOptional()
    @ValidateIf((o) => o.contraseña != null && String(o.contraseña).trim() !== '')
    @IsString()
    @MinLength(6, { message: 'La contraseña debe tener al menos 6 caracteres.' })
    contraseña?: string;

    @IsOptional()
    @IsString()
    jefe?: string;

    @IsString()
    rol: string;

    @IsString()
    usuarioCreador: string;

    @IsOptional()
    puede_crear?: boolean | number;

    @IsOptional()
    puede_ver_index_completo?: boolean | number;

    @IsOptional()
    puede_gestionar?: boolean | number;

    @IsOptional()
    puede_editar?: boolean | number;

    @IsOptional()
    puede_eliminar?: boolean | number;

    @IsOptional()
    @IsString()
    permisos_campos_json?: string;
}
