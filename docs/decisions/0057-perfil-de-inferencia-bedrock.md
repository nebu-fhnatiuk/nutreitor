# 0057 — Perfil de inferencia de Bedrock: US

- **Estado**: aceptada
- **Fecha**: 2026-12-21
- **Jira**: KAN-50
- **Complementa**: [0014](./0014-inferencia-bedrock-y-controles-de-costo.md) (Bedrock y
  controles de costo) y [0048](./0048-region-us-east-1.md) (región de la app)

## Contexto

Los modelos de Claude en Bedrock se llaman, casi siempre, a través de un **perfil de
inferencia entre regiones**: el pedido entra por la región de la cuenta y AWS lo
procesa en alguna de las regiones del perfil, según la capacidad disponible. Hay tres
familias:

| Perfil | Prefijo del id | Dónde puede procesarse el pedido |
|---|---|---|
| US | `us.` | Regiones de EE.UU. que AWS define para el perfil |
| EU | `eu.` | Regiones de la Unión Europea |
| Global | `global.` | Cualquier región comercial de AWS |

En `sa-east-1` Claude sólo está con ruteo Global, que no garantiza dónde se procesa el
dato. La app y los datos ya corren en us-east-1 (ADR 0048), y para la ley 25.326 mandar
datos de salud a un modelo fuera de Argentina es una **transferencia internacional**
(art. 12) que hay que documentar ante la AAIP y explicar en el consentimiento del
paciente (KAN-52).

## Opciones consideradas

1. **US (`us.`).** El pedido se procesa en EE.UU., el mismo país donde ya están la base
   y los contenedores. Una sola jurisdicción de destino.
2. **EU (`eu.`).** La UE tiene adecuación reconocida por Argentina, pero la app y los
   datos siguen en EE.UU.: sumaría un segundo destino a documentar, sin sacar al
   primero. Además agrega latencia (la app llama desde Virginia).
3. **Global (`global.`).** Más capacidad y algo más barato, pero el pedido puede
   procesarse en cualquier región del mundo: no hay forma de decirle al paciente ni a
   la AAIP adónde va su dato.

## Decisión

**Perfil US.** `BEDROCK_REGION` sigue en `us-east-1` y los modelos se configuran con su
id de perfil `us.anthropic.…` en `bedrock_model_ids`. Qué modelo exacto usar es
KAN-51.

- **Una sola jurisdicción de destino:** EE.UU., para la app, la base y la inferencia.
  Es lo que se declara en el registro ante la AAIP y en el texto del consentimiento.
- **Permisos acotados al perfil:** la política de IAM de `agents` ya da `InvokeModel`
  sobre el perfil `us.` de cada modelo y sobre el modelo en las regiones `us-*`, y
  nada más (`infra/terraform/modules/ecs`). Un id `global.` o `eu.` no tiene permiso:
  la llamada falla en vez de sacar el dato de EE.UU.
- **Ningún perfil Global**, aunque sea más barato o tenga más cuota, mientras haya
  datos de salud en el pedido.

## Consecuencias

- **A favor:** un solo país para explicar y documentar; misma región que el resto de la
  plataforma; la configuración actual de Terraform ya lo soporta.
- **En contra:** las cuotas del perfil US son las de EE.UU. y no se pueden sumar las
  de otras regiones; si la demanda supera la cuota, hay que pedir aumento a AWS
  (KAN-52), no cambiar de perfil.
- **Lo que no cambia:** sigue habiendo transferencia internacional. Bedrock queda
  apagado (`INFERENCE_PROVIDER=stub`) hasta tener el acuerdo con AWS y el
  consentimiento del paciente que nombre a AWS y a EE.UU. como destino (KAN-52).
- **Si la app se mudara** a otra región (ADR 0046/0048), Bedrock no tiene que moverse
  con ella: `BEDROCK_REGION` es independiente. Cambiar de perfil sería un ADR nuevo.
