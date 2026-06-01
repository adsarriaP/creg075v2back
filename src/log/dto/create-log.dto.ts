import { IsInt, IsString } from "class-validator";

export class CreateLogDto {
    @IsString()
    evento: string;

    @IsString()
    tabla: string;

    @IsInt()
    idTabla: number;

    @IsString()
    usuario: string;
}
