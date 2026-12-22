# 0058 — Contraseñas con argon2id y migración al próximo login

- **Estado**: aceptada
- **Fecha**: 2026-12-22
- **Jira**: KAN-15

## Contexto

Las contraseñas se guardaban con bcrypt (`bcryptjs`, costo 10). bcrypt usa poca
memoria, así que un atacante con el dump de la tabla `users` puede probar muchas
contraseñas en paralelo con GPU. Antes de tener datos de clubes reales en prod
conviene pasar a una función que use memoria. No podemos pedirle a nadie que
resetee su contraseña.

## Opciones consideradas

1. **argon2id con migración al próximo login.** Hash nuevo para cuentas nuevas y
   resets; las viejas se verifican con bcrypt y se rehashean cuando el login sale
   bien.
2. **Envolver bcrypt dentro de argon2** (`argon2(bcrypt(pw))`) y migrar toda la tabla
   de una vez. Protege también a quien no vuelve a entrar, pero deja dos algoritmos
   encadenados para siempre y complica el código.
3. **Subir el costo de bcrypt.** No cambia el problema de fondo (poca memoria).

## Decisión

La opción 1, con `argon2` (node-argon2, binarios precompilados para `node:22-slim`).

- Parámetros: **argon2id, m = 19 MiB, t = 2, p = 1**, el mínimo que recomienda OWASP.
  Alcanza en una tarea de 512 MB de Fargate sin frenar el login.
- Un solo módulo, `packages/db/src/password.ts` (`hashPassword`, `verifyPassword`,
  `needsRehash`, `timingEqualizerHash`), que usan la API y los scripts de la base.
- En los dos logins (consultorio y consola de plataforma), si `needsRehash` da
  verdadero después de un login correcto, se guarda el hash nuevo. Si esa escritura
  falla, el login sigue y se reintenta la próxima vez. No toca `password_changed_at`.
- El hash fijo para igualar tiempos cuando el usuario no existe pasa a ser argon2id.

## Consecuencias

- **A favor:** nadie hace nada; las cuentas activas migran solas. Cambiar los
  parámetros en el futuro es cambiar la constante: `needsRehash` también detecta
  argon2 con parámetros viejos.
- **En contra:** una cuenta que nunca vuelve a entrar queda con bcrypt. Mientras haya
  cuentas bcrypt, un email existente con bcrypt y uno inexistente (argon2) no tardan
  exactamente lo mismo; la diferencia es chica y desaparece a medida que migran.
- `bcryptjs` queda sólo en `packages/db` para leer hashes viejos. Cuando no queden
  (`select count(*) from users where hashed_password like '$2%'`), se puede sacar.
