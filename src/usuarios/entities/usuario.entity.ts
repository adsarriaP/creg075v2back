import { Column, Entity, PrimaryGeneratedColumn } from "typeorm";

@Entity('usuarios')
export class Usuario {
    @PrimaryGeneratedColumn()
    id: number;

    @Column('varchar')
    nombre: string;

    @Column('varchar')
    usuario: string;

    @Column('varchar')
    contraseña: string;

    @Column('varchar', { length: 180, default: '' })
    correo: string;

    @Column('datetime')
    fecha: Date;

    @Column('int')
    id_cargo: number;
}
