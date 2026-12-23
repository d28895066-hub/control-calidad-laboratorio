# Control de calidad para laboratorios clínicos

[![Pruebas](https://github.com/d28895066-hub/control-calidad-laboratorio/actions/workflows/pruebas.yml/badge.svg)](https://github.com/d28895066-hub/control-calidad-laboratorio/actions/workflows/pruebas.yml)

**[Probar la demostración](https://d28895066-hub.github.io/control-calidad-laboratorio/demo/)** · descarga ahí mismo el Excel de ejemplo y súbelo

Muestra de un producto en construcción: una plataforma para que laboratorios pequeños lleven sus indicadores de calidad (ISO 15189) sin depender de hojas de cálculo sueltas. Todos los datos de este repositorio son inventados.

> **In English:** sample of a multi-tenant SaaS for clinical laboratory quality control. It includes a browser-only Excel analyzer (Westgard rules, Grubbs test, monthly CV) and a Postgres/Supabase backend where tenant isolation is enforced by row-level security and tested against a real Supabase instance in CI.

![Tablero con el semáforo del mes, la tendencia, los valores aberrantes y tres conclusiones](capturas/tablero-computador.png)

## Qué hay aquí

### 1. Analizador de Excel en el navegador · [`demo/`](demo/)

Lee el Excel tal como lo lleva cada laboratorio y lo convierte en un tablero con conclusiones. El archivo nunca sale del computador de la persona.

- Reconoce qué contiene cada columna, tablas giradas, varios niveles por fila y fechas en distintos formatos. La persona confirma antes de analizar.
- Aplica reglas de Westgard, la prueba de Grubbs, el coeficiente de variación del mes frente al histórico y un semáforo por meta.
- Descarta las columnas que parecen contener datos de pacientes.
- JavaScript sin framework; la única dependencia es SheetJS, para abrir el archivo.

### 2. Base de datos para varios laboratorios · [`app/supabase/migrations/`](app/supabase/migrations/)

La regla central es que un laboratorio nunca puede ver ni tocar los datos de otro. Eso lo garantiza la base de datos, no la pantalla.

| Decisión | Por qué |
|---|---|
| Seguridad por fila y permisos por columna | Son dos barreras: de qué laboratorio es el dato y qué puede cambiar cada rol |
| Las relaciones entre datos incluyen el laboratorio | Ni alguien que trabaja en dos laboratorios puede mezclar sus datos |
| Autor y fecha los pone la base de datos | La página no puede enviarlos, así que no se pueden falsificar |
| Registro de cambios que solo permite agregar | Una auditoría necesita saber quién cambió qué y cuándo |
| Cuentas solo con invitación, y doble factor para el dueño | Sin doble factor, la base de datos no le muestra ningún dato |
| Al sacar a alguien se anulan las invitaciones pendientes | Podría haberse guardado un código para volver a entrar |

### 3. Pruebas · [`app/pruebas/`](app/pruebas/)

- **20 pruebas rápidas** sobre Postgres dentro de Node (PGlite), sin instalar nada más.
- **5 pruebas contra un Supabase real** en GitHub Actions, por la misma API que usará la aplicación. Una hace que dos dueños se quiten el rol a la vez.
- **Las pruebas también se prueban:** una de ellas quita protecciones a propósito y comprueba que el fallo se nota.

```bash
cd app
npm ci
npm test
```

## Estado

| Parte | Estado |
|---|---|
| Analizador de Excel | Funciona |
| Base de datos, cuentas y permisos | Hecho y probado |
| Pantallas de la aplicación | En construcción |

## Tecnologías

JavaScript · HTML y CSS · PostgreSQL · Supabase (Auth, RLS, API) · Node.js · GitHub Actions

## Uso

Publicado como muestra de trabajo, no como código abierto. Consulta [LICENSE](LICENSE).
