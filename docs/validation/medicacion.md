# Validación — medicación en la ficha e interacciones fármaco-nutriente

**Estado: validado** el 2026-12-21 (KAN-98, épica KAN-91). Florencia Hnatiuk,
nutricionista, delegó las decisiones clínicas en Claude; los criterios y sus
motivos están en "Decisiones de la validación", al final. La regla B13 tiene la
fuente pendiente de leer antes de implementarse. Detalla la sección B de
[`alertas.md`](alertas.md): cómo se carga la medicación y qué reglas revisan el plan
contra ella. Cuando esté validado, se implementa igual que los alérgenos (KAN-105):
datos estructurados en la ficha, datos en los alimentos y reglas en el motor de
alertas (ADR 0051).

Decisiones ya tomadas (2026-11-21):

- **Medicación:** se elige por principio activo de la clasificación ATC de la OMS,
  con fecha de inicio y hora de toma opcionales. El texto libre queda para el
  detalle y para lo que no esté en la lista.
- **Sin horario:** si falta la hora de la toma o la de la comida, las reglas de
  horario (B1, B9) avisan igual, como informativas y con un texto general.
- **Alcance:** todo menos B6 (potasio) y B7 (vitamina A), que dependen de los
  suplementos del plan (KAN-59).
- **Reglas nuevas:** diuréticos, corticoides, anticonceptivos orales y
  antiepilépticos (B11–B14).

## 1. La lista ATC y su licencia

El índice ATC lo mantiene el Centro Colaborador de la OMS en Oslo (WHOCC). Se vende
en Excel o XML, pero su aviso de copyright **no permite el uso comercial sin
permiso** ni modificar el material. Para usar el índice completo en Nutreitor hay
que pedir la licencia a whocc@fhi.no.

Mientras tanto, la app carga solo los principios activos que usan las reglas (la
sección 3), identificados por su código ATC y con nombre en castellano. Citar los
códigos de las reglas no es redistribuir el índice. Cuando llegue la licencia, se
importa el índice completo con los mismos códigos y no cambia nada más.

El ATC no trae marcas argentinas: el buscador encuentra por genérico. Si buscás
"Eutirox" no aparece; lo escribís en el texto libre o buscás "levotiroxina".

| Pregunta | ¿Lo confirmás? |
|---|---|
| ¿Pedimos la licencia comercial del índice completo al WHOCC? ¿Quién escribe? | ✓ Sí. Escribe Florencia como titular; Claude prepara el borrador. No bloquea: las reglas usan solo los códigos de la sección 3 |
| ¿Te sirve buscar solo por genérico, sin marcas? | ✓ Sí. Es lo que se prescribe por ley de genéricos (Ley 25.649) y la marca va al texto libre |

## 2. Qué se carga en la ficha

| Campo | Para qué | Obligatorio | ¿Lo confirmás? |
|---|---|---|---|
| Principio activo (código ATC) | Todas las reglas | Sí |✓ |
| Desde cuándo (mes y año) | B5, B10, B12: uso prolongado | No |✓ |
| Hora de la toma | B1, B9: separación con las comidas | No |✓ |
| Texto libre | Dosis, indicación, lo que no esté en la lista | No (ya existe) |✓ |

## 3. Reglas

El texto entre llaves lo completa el motor. "Sin hora" es el texto que sale si falta
la hora de la toma o de la comida.

| ID | Fármacos (ATC) | Salta cuando… | Nivel | Texto del aviso | ¿Lo confirmás? |
|---|---|---|---|---|---|
| B1 | Levotiroxina (H03AA01) | Café a menos de 60 min de la toma, o un alimento con mucho calcio o hierro a menos de 4 h | Informativa | "Toma levotiroxina a las {hora}. {Alimento} a menos de {x} puede reducir su absorción." Sin hora: "Toma levotiroxina: separar el café, los lácteos y el hierro de la toma." | ✓ |
| B2 | Antivitamina K: acenocumarol (B01AA07), warfarina (B01AA03) | La vitamina K diaria del plan cambia más de un 50 % frente al plan anterior | Importante | "Toma {fármaco}. El plan cambia el aporte de vitamina K de {antes} a {ahora} µg/día. Conviene mantenerlo estable, no eliminarlo." | ✓ El 50 % es criterio clínico nuestro |
| B3 | IMAO: fenelzina (N06AF03), tranilcipromina (N06AF04), moclobemida (N06AG02), selegilina (N04BD01), rasagilina (N04BD02) | Un alimento con marca de tiramina | Importante con los irreversibles (fenelzina, tranilcipromina); informativa con moclobemida, selegilina y rasagilina | "Toma un IMAO ({fármaco}). {Alimento} puede tener tiramina en cantidad suficiente para subir la presión." | ✓ Nivel según el fármaco |
| B4 | Simvastatina (C10AA01), lovastatina (C10AA02), atorvastatina (C10AA05) | Pomelo en el plan (alimento o texto libre) | Informativa | "Toma {fármaco}. El pomelo aumenta su concentración en sangre." | ✓ |
| B5 | Metformina (A10BA02) | La toma hace más de un año | Informativa | "Toma metformina hace más de un año: conviene controlar la vitamina B12." | ✓ |
| B8 | Litio (N05AN01) | Sodio del plan por debajo de 1500 mg/día, o pérdida de sudor de más de 1 L/h en la última prueba | Importante | "Toma litio. Los cambios de sodio y la deshidratación modifican su nivel en sangre: coordinar con el médico." | ✓ |
| B9 | Quinolonas (J01MA), tetraciclinas (J01AA) | Un alimento con mucho calcio, hierro, magnesio o zinc cerca de la toma: quinolonas, menos de 2 h antes o 6 h después; tetraciclinas, menos de 2 h antes o 2 h después | Informativa | "Toma {antibiótico}. {Alimento} cerca de la toma reduce su absorción." Sin hora: "Toma {antibiótico}: separar lácteos y suplementos minerales {2 h antes y 6 h después \| 2 h antes y 2 h después}." | ✓ Intervalo según el grupo |
| B10 | IBP: omeprazol (A02BC01), pantoprazol (A02BC02), lansoprazol (A02BC03), esomeprazol (A02BC05) | La toma hace más de un año | Informativa | "Toma {fármaco} hace más de un año: conviene controlar el magnesio." | ✓ |
| B11 | Tiazidas (C03AA, C03BA) y diuréticos de asa (C03CA) | Pérdida de sudor de más de 1 L/h en la última prueba, o sodio del plan por debajo de 1500 mg/día | Importante | "Toma {fármaco}, que aumenta la pérdida de sodio y potasio. Con {sudor o sodio bajo}, revisar la reposición." | ✓ Sin magnesio. Los diuréticos están prohibidos por la AMA (S5): también salta D3 |
| B12 | Corticoides sistémicos (H02AB) | La toma hace más de 3 meses y el plan aporta menos calcio que la recomendación diaria para su edad y sexo | Informativa | "Toma {fármaco} hace más de 3 meses. El plan aporta {x} mg de calcio por día, menos que la recomendación de {rda} mg. Con corticoides conviene asegurar el calcio y la vitamina D." | ✓ Sin cifra fija |
| B13 | Anticonceptivos hormonales (G03A) | Deportista mujer con disponibilidad energética baja o subóptima (reglas C2 y C3) | Informativa | "Toma anticonceptivos hormonales: el sangrado por deprivación puede ocultar una amenorrea. No usar la regularidad del ciclo como señal de disponibilidad energética adecuada." | ✓ Solo con sospecha de REDs. Fuente pendiente |
| B14 | Inductores enzimáticos: fenitoína (N03AB02), carbamazepina (N03AF01), fenobarbital (N03AA02), oxcarbazepina (N03AF02) | Siempre que esté cargado | Informativa | "Toma {fármaco}, que acelera el metabolismo de la vitamina D. Conviene controlar vitamina D y calcio." | ✓ |

B6 (potasio con IECA, ARA II o espironolactona) y B7 (vitamina A con isotretinoína)
quedan para cuando el plan tenga suplementos (KAN-59).

Una alerta por regla y por fármaco en todo el plan, salvo B1 y B9, que salen una
por día y comida en conflicto, igual que las de la sección C.

## 4. Datos que necesitan los alimentos

El catálogo hoy tiene energía, macros, fibra, azúcares, grasas saturadas y sodio. Las
reglas necesitan más:

| Dato | De dónde sale | Reglas | ¿Lo confirmás? |
|---|---|---|---|
| Calcio, hierro, magnesio y zinc por 100 g | USDA, de la misma fila que ya usa cada alimento del catálogo | B1, B9, B12 | ✓ |
| Vitamina K por 100 g | USDA, ídem | B2 | ✓ |
| "Mucho calcio" para la separación | Más de 100 mg por porción del plan | B1, B9 | ✓ Criterio nuestro (~10 % de la recomendación diaria) |
| "Mucho hierro" | Más de 3 mg por porción | B1, B9 | ✓ Criterio nuestro |
| Marca de cafeína | Curación manual: café, mate, té, bebidas cola y energizantes | B1 | ✓ |
| Marca de tiramina | Curación manual: quesos estacionados, fiambres curados, embutidos fermentados, salsa de soja, chucrut | B3 | ✓ |
| Pomelo | No está en el catálogo. Se busca la palabra en el texto libre del plan, y se agrega al catálogo | B4 | ✓ |

Los alimentos propios y los sin datos no se dan por limpios: el panel avisa cuántos
no se pudieron revisar, como con los alérgenos.

## 5. Fuentes

Verificadas en el resumen, en el prospecto o en una fuente secundaria (revisión del
2026-12-21). La única pendiente es la de B13.

| Regla | Fuente | Qué dice | Estado |
|---|---|---|---|
| B1 | Jonklaas et al., *Thyroid* 2014;24:1670–1751, guía de la American Thyroid Association | Separar 4 h de calcio y hierro. Es una recomendación débil: "tradicional, pero no probada". Menciona el café como interferencia, sin un intervalo. Los 60 min salen de Benvenga et al., *Thyroid* 2008;18(3):293–301: el café 60 min después de la toma no alteró la absorción (estudio chico: 8 casos y 9 voluntarios) | Verificada |
| B2 | Holbrook et al., *Arch Intern Med* 2005;165:1095–1106 | Revisión sistemática de interacciones de la warfarina; los alimentos con mucha vitamina K figuran en la tabla de alimentos. Ninguna guía fija un umbral de cambio: piden un aporte constante, en torno a la ingesta adecuada (90–120 µg/día). **El 50 % es criterio clínico nuestro** | Verificada; umbral propio |
| B3 | Gillman, *J Neural Transm* 2018;125:1707–1717 | Confirma la interacción, pero sostiene que el riesgo está sobreestimado: hoy pocos alimentos tienen mucha tiramina, y con los IMAO reversibles o selectivos de la MAO-B en dosis habituales el riesgo es bajo | Verificada |
| B4 | Bailey, Dresser y Arnold, *CMAJ* 2013;185(4):309–316 | Un vaso de jugo o un pomelo alcanza; separar las tomas no lo evita | Verificada. Los fármacos puntuales están en su tabla 1 |
| B5 | American Diabetes Association, *Standards of Care in Diabetes—2025*, sección 9, *Diabetes Care* 2025;48(Supl. 1) | Controlar la B12 periódicamente con metformina prolongada, sobre todo con anemia o neuropatía | Verificada en fuente secundaria |
| B8 | Prospecto del carbonato de litio (DailyMed, FDA) | Evitar restringir el sodio y la deshidratación; el sudor prolongado aumenta el riesgo de toxicidad. No da una cifra: los 1500 mg/día son la ingesta adecuada de sodio de las NASEM (2019) | Verificada. Contrastar con el prospecto de ANMAT al implementar |
| B9 | Prospecto de la ciprofloxacina (DailyMed, FDA); NHS Scotland, *Tetracycline and fluoroquinolone interactions*, 2023 | Ciprofloxacina: 2 h antes o 6 h después de productos con calcio, hierro, magnesio o zinc. Doxiciclina: 2 h antes o 2 h después | Verificada |
| B10 | FDA Drug Safety Communication, 2011-03-02 | Hipomagnesemia con IBP, en general después de un año | Verificada. **Cambié el texto**: la FDA habla solo de magnesio; B12 y hierro necesitan otra fuente o se sacan |
| B11 | Prospectos de tiazidas y diuréticos de asa; Lista Prohibida de la AMA, clase S5 | Pérdida de sodio y potasio (hipopotasemia). La pérdida de magnesio no está documentada en deportistas: se saca del texto | Verificada |
| B12 | Humphrey et al., *2022 ACR Guideline for the Prevention and Treatment of Glucocorticoid-Induced Osteoporosis*, *Arthritis Care Res* 2023;75(12); recomendación de calcio de las NASEM (2011) | Optimizar calcio y vitamina D con corticoides por 3 meses o más, sin cifra. La guía de 2017 (Buckley) daba 800–1000 mg, no los 1000–1200 que había puesto: se usa la recomendación diaria por edad y sexo | Verificada |
| B13 | Mountjoy et al., consenso del COI sobre REDs, *Br J Sports Med* 2023;57(17):1073–1097 (la misma fuente de C2 y C3) | Los anticonceptivos hormonales enmascaran la amenorrea | **Pendiente**: no se encontró el pasaje. Leerlo en el texto completo (o en la guía de amenorrea hipotalámica de la Endocrine Society, *JCEM* 2017;102(5):1413) antes de implementar B13 |
| B14 | Revisión sistemática de vitamina D en adultos con epilepsia (PMID 29399794, 2018) y revisiones narrativas | Los inductores enzimáticos aceleran el metabolismo de la vitamina D; se sugiere controlarla. No hay una guía formal | Verificada; evidencia de revisiones |

## 6. Preguntas (respondidas el 2026-12-21)

1. B3: Gillman dice que el riesgo de la tiramina está sobreestimado. ¿La dejamos
   importante igual, por ser crisis hipertensiva?
2. B8 y B11: ¿qué sodio diario del plan considerás bajo? Propongo menos de 1500 mg.
3. B13: ¿la regla tiene sentido así, atada a la sospecha de baja disponibilidad
   energética, o preferís que salga siempre en deportistas mujeres?
4. ¿Hay algún fármaco de uso frecuente en deportistas que falte? Por ejemplo,
   antiinflamatorios (AINE) de uso crónico o isotretinoína (que hoy espera a KAN-59).

## Decisiones de la validación

Tomadas por Claude el 2026-12-21 a pedido de Florencia Hnatiuk, que delegó la
decisión. Criterio general: si la fuente da un dato, se usa; si no, el criterio más
conservador que no llene el panel de avisos, y se deja escrito que es nuestro.

1. **B3, nivel:** importante con los IMAO irreversibles (fenelzina, tranilcipromina),
   donde la crisis hipertensiva es un riesgo real; informativa con moclobemida,
   selegilina y rasagilina, donde Gillman muestra que el riesgo en dosis habituales
   es bajo.
2. **B8 y B11, sodio bajo:** menos de 1500 mg/día, la ingesta adecuada de las NASEM.
   Por debajo de eso el plan ya restringe sodio, que es lo que el prospecto del litio
   pide evitar.
3. **B2:** se mantiene el cambio de más del 50 % frente al plan anterior, como
   criterio nuestro. Las guías piden constancia sin cifra; el 50 % deja pasar las
   variaciones chicas.
4. **B13:** solo con sospecha de baja disponibilidad energética (C2 o C3). Que salga
   en todas las deportistas mujeres que toman anticonceptivos llenaría el panel sin
   decir nada nuevo. La fuente queda pendiente de lectura.
5. **Fármacos nuevos:** no se suman ahora. Los AINE crónicos no tienen una
   interacción con nutrientes que el plan pueda corregir (su interacción relevante es
   con el litio, fuera de este motor). La isotretinoína sigue esperando a KAN-59.
6. **B9:** el intervalo depende del grupo (quinolonas 2 h y 6 h; tetraciclinas 2 h y
   2 h), según los prospectos.
7. **B11:** se saca el magnesio del texto y se aclara que D3 (dopaje) también salta.
8. **B12:** se compara con la recomendación diaria de calcio por edad y sexo, sin una
   cifra fija atribuida a la guía.

