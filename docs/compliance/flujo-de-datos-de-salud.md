# Flujo de datos de salud

- **Estado:** borrador para revisión legal (KAN-25, parte de KAN-6)
- **Fecha:** 2026-12-22
- **Describe:** el código de `main` a esa fecha. Lo que está programado pero todavía no
  se fusionó va marcado **(en revisión)**; lo que falta hacer, **(pendiente)**.

Este documento explica qué datos de salud guarda Nutreitor, dónde quedan, quién
puede verlos y qué sale de la plataforma. Es la base del dossier de cumplimiento:
lo leen el abogado y quien tenga que responder a una organización cliente o a la
AAIP.

Las preguntas que necesitan respuesta legal están en la
[sección 9](#9-preguntas-para-la-revisión-legal).

## 1. Resumen

1. **Todos los datos viven en Estados Unidos**, en la cuenta de AWS de Nutreitor,
   región us-east-1 (Virginia). Es una transferencia internacional en los términos
   de la Ley 25.326 y alcanza a todo el producto, no sólo a la IA.
2. **Cada organización sólo ve lo suyo.** Un club o consultorio no puede leer los
   datos de otro: la base lo impide por sí misma, aunque la aplicación tenga un error.
3. **Dentro de la organización, cada persona ve según su rol.** El profesional ve a
   los deportistas que tiene asignados; el cuerpo técnico ve un tablero recortado, sin
   la ficha clínica; el deportista ve lo que su profesional le habilita.
4. **Queda registro de quién vio cada ficha**, además de quién cambió qué.
5. **Afuera sólo salen dos cosas:**
   - **Mails** por Amazon SES, sin contenido clínico.
   - **Pedidos a la IA** (Claude por Amazon Bedrock, también en EE.UU.). Están
     **apagados** hasta cerrar lo legal, y cuando se prendan sólo llevan los campos
     que cada asistente necesita.
6. **No hay terceros en el navegador:** ni analytics, ni píxeles de publicidad, ni
   fuentes o scripts cargados de otros dominios.
7. **Falta:**
   - la política de retención y borrado de datos clínicos (KAN-24);
   - el consentimiento general del deportista (KAN-26);
   - los contratos (KAN-20, KAN-21, KAN-22).

## 2. Quiénes intervienen

| Actor | Quién es | Relación con los datos |
|---|---|---|
| **Organización** | El club, gimnasio o consultorio que contrata Nutreitor | Decide qué datos se cargan y quién los ve. Propuesta: es el **responsable** del tratamiento (a confirmar, pregunta 1). |
| **Nutreitor** | La plataforma | Guarda y procesa los datos por cuenta de la organización. Propuesta: **encargado** del tratamiento. |
| **Admin** | Quien administra la organización | Gestiona equipo, deportistas y configuración; ve todas las fichas de su organización. |
| **Profesional** | Nutricionista de la organización | Carga y ve los datos clínicos de los deportistas **que tiene asignados**. |
| **Cuerpo técnico** | DT, preparador físico | Ve un tablero de su plantel, sin la ficha clínica (sección 5). |
| **Deportista** | La persona titular de los datos | Ve su plan y su evolución en el portal; ve de su ficha sólo lo que el profesional le habilita. |
| **Operador de plataforma** | Personal de Nutreitor | Da de alta organizaciones y revisa matrículas. No ve datos de deportistas. |
| **Administrador de la cuenta AWS** | Hoy, los socios de Nutreitor | Administra la infraestructura. Ver sección 5.2. |
| **AWS** | Amazon Web Services | Proveedor de infraestructura (base, backups, mails, IA). Subencargado. |

## 3. Qué datos de salud se guardan

Todos están en la base de datos (sección 4). Ningún dato clínico se guarda en
archivos sueltos ni en el navegador.

| Categoría | Qué incluye | Quién la carga |
|---|---|---|
| **Ficha clínica** | Motivo de consulta, antecedentes médicos y familiares, alergias e intolerancias, medicación, diagnósticos, preferencias alimentarias | Profesional, o el deportista en un formulario previo a la consulta que el profesional revisa |
| **Notas del profesional** | Notas de evolución. Nunca las ve el deportista | Profesional |
| **Mediciones** | Peso, talla y otras métricas en el tiempo | Profesional |
| **Antropometría** | Pliegues, perímetros y diámetros (protocolo ISAK); de ahí salen Σ6, masa muscular y masa grasa | Profesional |
| **Evaluaciones** | Recordatorio de 24 h, frecuencia de consumo, prueba de sudoración, requerimiento energético | Profesional; la frecuencia de consumo también el deportista |
| **Plan alimentario** | El plan, sus versiones y las alertas clínicas que el profesional revisó al guardarlo | Profesional |
| **Seguimiento diario** | Qué comidas cumplió el deportista, y cómo se sintió (hambre, energía, ánimo) | Deportista |
| **Reportes mensuales** | Resumen del mes con comentario del profesional | Profesional |
| **Mensajes** | Conversaciones privadas deportista ↔ profesional | Ambos |
| **Turnos** | Fecha y hora de las consultas | Profesional o deportista |
| **Charlas con los asistentes de IA** | Lo que el profesional o el deportista escriben a los asistentes y sus respuestas | Profesional o deportista |
| **Foto de comida (en revisión, KAN-110)** | El deportista saca una foto y la IA estima qué comió. **La foto no se guarda**: se guarda sólo lo que el deportista confirma (alimentos y gramos) | Deportista |

**Datos que no son de salud pero sí personales:** nombre, email, contraseña (guardada
con un algoritmo de un solo sentido, argon2id), sesiones abiertas, y consultas desde
la vidriera pública o la landing.

**Datos que hoy no se guardan:** datos de relojes o GPS. La integración con Garmin
está decidida pero no programada (ADR 0053); cuando exista, entra en este documento.

## 4. Dónde viven

```mermaid
flowchart LR
  subgraph user["Dispositivos"]
    staff["Staff<br/>admin · profesional · cuerpo técnico"]
    dep["Deportista<br/>portal web"]
  end

  subgraph aws["Cuenta AWS de Nutreitor · us-east-1 (EE.UU.)"]
    direction TB
    cf["CloudFront + WAF<br/>entrada única, HTTPS"]
    subgraph priv["Red privada"]
      app["Aplicación<br/>web · API · worker · agentes"]
    end
    subgraph data["Red de datos, sin internet"]
      db[("Base de datos<br/>PostgreSQL · cifrada")]
      redis[("Redis<br/>cola de mails · contadores")]
    end
    bk[("Backups automáticos<br/>cifrados")]
    logs[("Logs técnicos<br/>cifrados")]
    ses["Amazon SES<br/>envío de mails"]
    bedrock["Amazon Bedrock<br/>Claude (apagado)"]
  end

  inbox["Casilla de mail<br/>del destinatario"]

  staff -->|HTTPS| cf
  dep -->|HTTPS| cf
  cf --> app
  app -->|"TLS, con permisos por rol"| db
  app --> redis
  db -.-> bk
  app -.-> logs
  app -->|"aviso sin datos clínicos"| ses
  ses --> inbox
  app -.->|"sólo campos mínimos,<br/>con consentimiento"| bedrock
```

| Lugar | Qué guarda | Protección | Cuánto dura |
|---|---|---|---|
| **Base de datos** (Amazon RDS, PostgreSQL) | Todos los datos de las secciones 3 | Cifrada en disco con una llave propia de Nutreitor (KMS); sólo acepta conexiones cifradas; en una red sin salida a internet | Mientras exista la cuenta. **No hay borrado automático todavía (KAN-24)** |
| **Backups de la base** | Copias completas de la base | Cifrados con la misma llave; se pueden restaurar a cualquier minuto de la ventana | 14 días en producción |
| **Redis** | Contadores anti-abuso y la cola de mails por enviar (destinatario, asunto y texto del aviso, sin datos clínicos) | Cifrado en disco y en tránsito; red sin internet; sin copias | Minutos a horas; se borra al enviarse |
| **Logs técnicos** (CloudWatch) | Errores y eventos de la aplicación. No se registran los datos que se cargan ni los que se leen | Cifrados con KMS | 90 días en producción |
| **Logs de acceso (en revisión, KAN-18)** | Por cada pedido: fecha, IP, dirección pedida y resultado. Se excluyen las cookies y los parámetros de la dirección | Bucket privado y cifrado | 365 días en producción |
| **Navegador** | Nada clínico: la app no guarda datos para usar sin conexión. La sesión va en una cookie que el código de la página no puede leer | — | Sesión |

**Todo está en us-east-1.** Lo decidieron los socios por costo (ADR 0048: en São Paulo
cada recurso salía entre 72 y 116 % más caro). Mover los datos a otra región es una
migración planificada, no un cambio de configuración.

## 5. Quién accede

### 5.1 Dentro de la plataforma

Tres barreras, de afuera hacia adentro:

1. **Sesión:** hay que iniciar sesión; la contraseña se guarda con argon2id y la
   sesión vence.
2. **Rol y asignación:** la aplicación chequea qué puede hacer cada rol y, para el
   profesional, si el deportista está asignado a él.
3. **Aislamiento entre organizaciones en la base:** cada fila tiene la organización a
   la que pertenece y la base sólo devuelve las de la organización de la sesión. Si
   la aplicación tuviera un error que se olvidara de filtrar, la base igual no
   devuelve datos de otra organización. Un test automático revisa que todas las
   tablas tengan esta regla.

| Dato | Admin | Profesional | Cuerpo técnico | Deportista (lo propio) | Operador de plataforma |
|---|---|---|---|---|---|
| Ficha clínica | ✓ | ✓ asignados | — | Sólo los campos que el profesional habilita (por defecto, ninguno) | — |
| Notas del profesional | ✓ | ✓ asignados | — | — | — |
| Plan, mediciones y antropometría | ✓ | ✓ asignados | Peso, si tiene plan | ✓ | — |
| Otras evaluaciones (recordatorio de 24 h, frecuencia de consumo, sudoración, requerimiento) | ✓ | ✓ asignados | % de pérdida en la sudoración | — (ve los reportes que publica el profesional) | — |
| Σ6 y masa muscular | ✓ | ✓ asignados | Sólo si el deportista lo autoriza en el portal | ✓ | — |
| Seguimiento diario | ✓ | ✓ asignados | Adherencia de 7 días, último ánimo y energía | ✓ | — |
| Mensajes | Los propios | Los propios | — | Los propios | — |
| Charlas con la IA | ✓, para supervisarlas | Las de sus asignados, para supervisarlas | — | Las propias | — |
| Nombre, email, organización | ✓ | ✓ | Nombre | ✓ | Sólo de admins y profesionales, para el alta |

**Registro de lecturas.** Cada vez que alguien del staff abre datos de salud de un
deportista (ficha, notas, mediciones, plan, informes, mensajes, etc.) queda una fila
con quién, qué y cuándo (agrupada en ventanas de 15 minutos). Si el registro falla,
la lectura falla: no hay acceso sin rastro. La admin lo ve en "Quién vio esta ficha".
Lo que el deportista ve de sí mismo no se registra (ADR 0042).

**Registro de cambios.** Las altas, ediciones y bajas de datos clínicos quedan en un
registro de auditoría que la aplicación no puede modificar ni borrar.

### 5.2 Personal de Nutreitor

- **Operadores de plataforma:** su consola no tiene acceso a datos de deportistas.
  El rol de base que usa sólo ve tablas de plataforma (ADR 0049).
- **Administradores de la cuenta AWS:** técnicamente pueden acceder a la base o
  restaurar un backup y leerlo. Es inevitable en cualquier servicio que administra
  su propia infraestructura. Hoy:
  - las credenciales de la base están en un almacén de secretos, no en el código ni
    en manos de las personas;
  - las aplicaciones usan roles de base sin permiso para saltear el aislamiento
    entre organizaciones;
  - **(pendiente)** no hay un procedimiento escrito de acceso de emergencia ni un
    registro centralizado de las acciones en la cuenta AWS (CloudTrail). Ver
    pregunta 6.

## 6. Qué sale de la plataforma

### 6.1 Mails (Amazon SES)

Los avisos salen por Amazon SES, en la misma cuenta y región. **Ningún mail lleva
contenido clínico** ni el texto de un mensaje: avisan que hay algo nuevo y llevan un
link al portal, donde hay que iniciar sesión.

| Aviso | A quién | Qué dice |
|---|---|---|
| Recordatorio de turno | Deportista | Día, hora, nombre del profesional y de la organización |
| Mensaje nuevo | Deportista o profesional | Quién escribió; aclara que por privacidad no incluye el mensaje |
| Recordatorio de registrar comidas | Deportista que lo activó | Que no marcó sus comidas del día |
| Reporte mensual publicado | Deportista | Que su reporte del mes está listo |
| Formulario previo a la consulta | Deportista | Que su profesional le pide completar un formulario |
| Invitación al portal | Deportista o staff | Nombre de la organización y link personal que vence |
| Recuperar contraseña | Cualquier usuario | Link que vence en 60 minutos |

**Lo que sí revela un mail:** que esa persona es deportista o paciente de esa
organización y de ese profesional. El mail puede leerlo otra persona con acceso a la
casilla. Ver pregunta 4.

**Estado:** el envío real por SES se activa en KAN-17. Hasta entonces, en desarrollo
los mails sólo se escriben en el log local.

### 6.2 Inteligencia artificial (Amazon Bedrock)

Los asistentes usan Claude, un modelo de Anthropic, **a través de Amazon Bedrock**:
el pedido no sale de AWS hacia Anthropic, y AWS no usa los datos para entrenar
modelos ni los guarda después de responder (ADR 0014).

**Hoy están apagados.** La plataforma responde con un simulador que no manda nada
afuera. Para prenderlos hacen falta tres cosas:

1. la decisión legal (este documento, KAN-20 y KAN-22);
2. un cambio de configuración en la infraestructura;
3. que la organización instale el complemento de asistentes.

**Cuando estén prendidos:**

- **Consentimiento:** el deportista tiene que aceptar un consentimiento informado
  antes de usar un asistente (no es terapia, no es una emergencia, su profesional ve
  las charlas). Se guarda la versión aceptada y la fecha. Los asistentes del
  profesional sobre un deportista también exigen ese consentimiento.
- **Datos mínimos por asistente:**

  | Asistente | Lo usa | Datos que se envían |
  |---|---|---|
  | NUTRI | Profesional | Nombre y objetivo del deportista, plan vigente, últimas mediciones; para armar un borrador de plan, también preferencias y alergias |
  | CHEF | Deportista | Nombre, objetivo, el plan, preferencias y alergias |
  | PSICO | Deportista | Sólo nombre y objetivo general. Si detecta una crisis, corta y muestra recursos de emergencia |
  | Foto de comida (en revisión) | Deportista | La foto y la lista de alimentos de referencia. La foto no se guarda |

- **Nunca se envían:** notas del profesional, antecedentes médicos, medicación,
  diagnósticos ni mensajes con el profesional.
- **Dónde se procesa:** en EE.UU. Para tener capacidad suficiente, Bedrock puede
  atender el pedido en cualquiera de sus regiones de EE.UU. (Virginia, Ohio u
  Oregón), nunca fuera de EE.UU. (ADR 0057, en revisión).
- **Revisión humana:** lo que propone la IA es un borrador. El profesional lo revisa
  antes de que se aplique; la IA nunca escribe valores nutricionales.
- **Tope de uso:** cada organización tiene un máximo de pedidos por minuto y de uso
  mensual; al pasarlo, no sale nada.

### 6.3 Lo que no sale

- **Sin analytics ni publicidad:** las páginas no cargan Google Analytics, píxeles,
  mapas de calor ni scripts de terceros.
- **Sin integraciones de salud:** no hay conexión con relojes, historias clínicas
  externas ni obras sociales.
- **Sin exportaciones automáticas:** no hay envío de datos a otros sistemas.

## 7. Recorrido de un dato

Ejemplo: el profesional carga una antropometría y el deportista la ve en su portal.

```mermaid
sequenceDiagram
  autonumber
  actor Pro as Profesional
  participant App as Nutreitor (AWS us-east-1)
  participant DB as Base de datos
  actor Dep as Deportista

  Pro->>App: Inicia sesión y carga la antropometría
  App->>App: ¿Rol profesional? ¿Deportista asignado?
  App->>DB: Guarda, marcada con la organización
  DB-->>App: OK (rechaza si la organización no coincide)
  App->>DB: Registro de auditoría: quién y cuándo
  App-)Dep: Nada por mail: no se avisa con datos clínicos
  Dep->>App: Entra a su portal
  App->>DB: Lee sólo lo suyo
  App-->>Dep: Evolución de pliegues y masas
  Note over Pro,DB: Si después la admin abre esa ficha,<br/>queda en el registro de lecturas
```

## 8. Retención, borrado y derechos del titular

| Tema | Hoy | Pendiente |
|---|---|---|
| Retención de datos clínicos | Se guardan sin plazo | Definir plazos (KAN-24); la ley de historia clínica puede exigir un mínimo |
| Borrado de un deportista | No existe todavía en el producto | Borrado o anonimización a pedido (KAN-24). El registro de lecturas está diseñado para sobrevivir al borrado |
| Acceso y portabilidad | El deportista ve su plan, evolución y reportes en el portal | Exportación completa de sus datos (KAN-24) |
| Backups | 14 días; un dato borrado sigue en los backups hasta que vencen | Documentarlo en la política |
| Logs | 90 días (técnicos), 365 días (acceso, en revisión) | Confirmar plazos |
| Consentimiento | Sólo para los asistentes de IA (versionado) y para compartir Σ6 con el cuerpo técnico | Consentimiento general al tratamiento y a la transferencia (KAN-26) |

## 9. Preguntas para la revisión legal

1. **Roles.** ¿La organización es responsable y Nutreitor encargado? ¿Cambia algo
   para el profesional independiente, que es una organización de una sola persona?
2. **Transferencia internacional.** Todo vive en EE.UU. ¿Alcanza con el
   consentimiento del titular más cláusulas contractuales con AWS? ¿Hay que
   registrar algo ante la AAIP (KAN-22)?
3. **Consentimiento.** ¿Quién lo pide: la organización al cargar al deportista o
   Nutreitor en el portal? Hoy hay deportistas cargados que no tienen cuenta en el
   portal. ¿Qué pasa con los menores (fuera de alcance por ahora)?
4. **Mails.** Un recordatorio dice "tu turno con [profesional] de [organización]".
   ¿Es un dato de salud por inferencia? ¿Conviene un texto más neutro?
5. **IA.** ¿El consentimiento actual de los asistentes alcanza para el envío a
   Bedrock? ¿Hace falta un consentimiento distinto para NUTRI, que usa el
   profesional sobre los datos del deportista?
6. **Acceso del personal técnico.** ¿Qué medidas mínimas espera para el acceso de
   los administradores de AWS (procedimiento, registro, confidencialidad)?
7. **Retención.** ¿Qué plazos mínimos y máximos aplican a los datos de nutrición
   deportiva? ¿Rige la ley de historia clínica (26.529) aunque no sea un
   establecimiento de salud?
8. **Cuerpo técnico.** El DT ve peso y adherencia sin un consentimiento explícito
   del deportista; Σ6 y masa muscular sí lo piden. ¿Está bien ese corte?

## 10. Pendientes técnicos ligados

- **KAN-17:** activar SES y verificar el dominio.
- **KAN-18 (en revisión):** logs de acceso, WAF, alarmas y restauración probada de
  backups.
- **KAN-24:** retención, borrado y exportación.
- **KAN-26:** consentimiento general.
- **CloudTrail:** registro de las acciones en la cuenta AWS. No tiene ticket; se
  propone sumarlo según la respuesta a la pregunta 6.

## Referencias técnicas

- Arquitectura: [`overview.md`](../architecture/overview.md),
  [`infraestructura-aws.md`](../architecture/infraestructura-aws.md),
  [`multi-tenancy.md`](../architecture/multi-tenancy.md),
  [`data-model.md`](../architecture/data-model.md).
- Flujos: [`agents.md`](../flows/agents.md), [`notifications.md`](../flows/notifications.md),
  [`team.md`](../flows/team.md), [`patients.md`](../flows/patients.md),
  [`auth.md`](../flows/auth.md).
- Decisiones:
  - [0001](../decisions/0001-pool-rls-multi-tenancy.md): aislamiento por organización;
  - [0008](../decisions/0008-visibilidad-campo-ficha-clinica.md): qué ve el deportista
    de su ficha;
  - [0014](../decisions/0014-inferencia-bedrock-y-controles-de-costo.md): Bedrock;
  - [0015](../decisions/0015-agentes-del-paciente-psico-supervisado.md): asistentes del
    deportista;
  - [0042](../decisions/0042-registro-de-lecturas-de-datos-de-salud.md): registro de
    lecturas;
  - [0048](../decisions/0048-region-us-east-1.md): región;
  - [0049](../decisions/0049-plano-de-control-sin-superusuario.md): plano de control;
  - [0054](../decisions/0054-rol-cuerpo-tecnico.md): cuerpo técnico.
