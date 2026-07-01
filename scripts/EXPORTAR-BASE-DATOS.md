# Exportar base de datos (utf8mb4 / utf8mb4_0900_ai_ci)

Script **independiente** del backend: solo genera un archivo `.sql` para respaldo o importación en otro servidor.

## Opción 1 — Script del proyecto (recomendado)

1. Configure `back/.env` con `DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, `DB_NAME`.
2. Desde la carpeta `back/`:

```bash
npm run export:database
```

El archivo queda en `back/exports/NOMBRE_BD_YYYYMMDD_HHMMSS.sql`.

Ruta personalizada:

```bash
node scripts/export-database.js --output=C:\respaldos\proyectos_emcali.sql
```

Si tiene **mysqldump** instalado (MySQL Client):

```bash
node scripts/export-database.js --mysqldump
```

## Opción 2 — phpMyAdmin (como en su captura)

Al exportar:

| Campo      | Valor                 |
|-----------|------------------------|
| Charset   | **utf8mb4**            |
| Collation | **utf8mb4_0900_ai_ci** |

Formato: **SQL**  
Marcar: estructura + datos (o “Personalizado” con las tablas que necesite).

## Opción 3 — Línea de comandos MySQL

```bash
mysqldump -h HOST -P 3306 -u USUARIO -p ^
  --default-character-set=utf8mb4 ^
  --set-charset ^
  --single-transaction ^
  --routines --triggers ^
  NOMBRE_BD > export_proyectos.sql
```

## Importar el respaldo

En phpMyAdmin o MySQL:

```sql
CREATE DATABASE IF NOT EXISTS nombre_bd
  DEFAULT CHARACTER SET utf8mb4
  COLLATE utf8mb4_0900_ai_ci;
```

Luego **Importar** el archivo `.sql` generado.

> **Nota:** `utf8mb4_0900_ai_ci` requiere **MySQL 8.0+**. En MySQL 5.7 use `utf8mb4_unicode_ci` al importar.
