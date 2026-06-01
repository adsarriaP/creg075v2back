import { Injectable } from '@nestjs/common';
import { CreateLogDto } from './dto/create-log.dto';
import { UpdateLogDto } from './dto/update-log.dto';
import { InjectRepository } from '@nestjs/typeorm';
import { Log } from './entities/log.entity';
import { Repository } from 'typeorm';

@Injectable()
export class LogService {

  constructor(
    @InjectRepository(Log)
    private readonly logRepository: Repository<Log>
  ) {}

  async create(createLogDto: CreateLogDto) {
    try {
      const log =  this.logRepository.create({...createLogDto});
      await this.logRepository.save(log);
      return log 
    } catch (error) {
      console.log(error)
    }
  }

  findAll() {
    return `This action returns all log`;
  }

  findOne(id: number) {
    return `This action returns a #${id} log`;
  }

  update(id: number, updateLogDto: UpdateLogDto) {
    return `This action updates a #${id} log`;
  }

  remove(id: number) {
    return `This action removes a #${id} log`;
  }
}
