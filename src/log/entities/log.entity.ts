import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from "typeorm";

@Entity('log')
export class Log {

    @PrimaryGeneratedColumn()
    id: number;

    @Column('varchar')
    evento: string;

    @Column('varchar')
    tabla: string;

    @Column('int')
    idTabla: number;

    @Column('varchar')
    usuario: string;

    @CreateDateColumn()
    createdAt: Date

}
