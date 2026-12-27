const express = require("express");
const db = require('../Conexion'); 
const router = express.Router(); 
const cors = require('cors');
const { registrarAuditoria, obtenerIP } = require('../auditingMiddleware');
const { generarTablaPlana, sqlTotalPlanPlano, sqlToleranciaSaldoPlan } = require('../utils/amortizacion');
const { notificarFacturaEmitida } = require('../notificaciones');

router.use(cors());
router.use(express.json());

const normalizeText = (value = '') => String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

const sincronizarCorrelativoResolucionesEquivalentes = ({ idResolucionBase, idUsuario, numeroResolucion, serie, correlativoActual }, callback) => {
    const idRes = Number(idResolucionBase || 0);
    const idUsr = Number(idUsuario || 0);
    const corr = Number(correlativoActual || 0);
    const numeroNorm = String(numeroResolucion || '').trim().toUpperCase();
    const serieNorm = String(serie || '').trim().toUpperCase();

    if (!Number.isInteger(idRes) || idRes <= 0 || !Number.isInteger(idUsr) || idUsr <= 0 || !Number.isFinite(corr) || corr <= 0 || !numeroNorm || !serieNorm) {
        return callback();
    }

    const sql = `
        UPDATE resoluciones_facturas rf_target
        INNER JOIN resoluciones_facturas rf_base ON rf_base.id_resolucion = ?
        LEFT JOIN empresas e_target ON e_target.id_empresa = rf_target.id_empresa
        LEFT JOIN empresas e_base ON e_base.id_empresa = rf_base.id_empresa
        SET rf_target.correlativo_actual = ?
        WHERE rf_target.id_usuario = ?
          AND UPPER(TRIM(COALESCE(rf_target.numero_resolucion, ''))) = ?
          AND UPPER(TRIM(COALESCE(rf_target.serie, ''))) = ?
          AND (
                rf_target.id_empresa = rf_base.id_empresa
                OR UPPER(TRIM(COALESCE(e_target.nombre_empresa, ''))) = UPPER(TRIM(COALESCE(e_base.nombre_empresa, '')))
              )
          AND rf_target.id_resolucion <> rf_base.id_resolucion
          AND rf_target.correlativo_actual < ?
    `;

    db.query(sql, [idRes, corr, idUsr, numeroNorm, serieNorm, corr], (err) => {
        if (err) {
            return callback(err);
        }
        return callback();
    });
};

const NOMBRES_MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

const obtenerIndiceMes = (mesTexto = '') => {
    const objetivo = normalizeText(mesTexto);
    if (!objetivo) return -1;
    return NOMBRES_MESES.findIndex((nombre) => normalizeText(nombre) === objetivo);
};

const parsearEtiquetaMes = (mesTexto = '') => {
    const limpio = String(mesTexto || '').trim().replace(/\s+/g, ' ');
    if (!limpio) return null;

    const conAnio = limpio.match(/^([A-Za-zÁÉÍÓÚáéíóúÑñ]+)\s+(\d{4})$/);
    if (conAnio) {
        const indiceMes = obtenerIndiceMes(conAnio[1]);
        const anio = Number(conAnio[2]);
        if (indiceMes >= 0 && Number.isInteger(anio)) {
            return new Date(anio, indiceMes, 1);
        }
    }

    const soloMes = limpio.match(/^([A-Za-zÁÉÍÓÚáéíóúÑñ]+)$/);
    if (soloMes) {
        const indiceMes = obtenerIndiceMes(soloMes[1]);
        if (indiceMes >= 0) {
            return { indiceMes };
        }
    }

    return null;
};

const etiquetaMesDesdeFecha = (fecha) => `${NOMBRES_MESES[fecha.getMonth()]} ${fecha.getFullYear()}`;

const obtenerIdentificadorMes = (mesTexto = '') => {
    const limpio = String(mesTexto || '').trim().replace(/\s+/g, ' ');
    if (!limpio) return null;

    const conAnio = limpio.match(/^([A-Za-zÁÉÍÓÚáéíóúÑñ]+)\s+(\d{4})$/);
    if (conAnio) {
        return {
            mes: normalizeText(conAnio[1]),
            anio: Number(conAnio[2])
        };
    }

    const soloMes = limpio.match(/^([A-Za-zÁÉÍÓÚáéíóúÑñ]+)$/);
    if (soloMes) {
        return {
            mes: normalizeText(soloMes[1]),
            anio: null
        };
    }

    return {
        mes: normalizeText(limpio),
        anio: null
    };
};

const compararMesesMora = (mesA = '', mesB = '') => {
    const keyA = obtenerIdentificadorMes(mesA);
    const keyB = obtenerIdentificadorMes(mesB);

    if (!keyA || !keyB) {
        return false;
    }

    if (keyA.anio && keyB.anio) {
        return keyA.mes === keyB.mes && keyA.anio === keyB.anio;
    }

    if (keyA.anio || keyB.anio) {
        return false;
    }

    return keyA.mes === keyB.mes;
};

const esMesVencidoParaMora = (mesTexto = '') => {
    const hoy = new Date();
    const hoyMes = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
    const limpio = String(mesTexto || '').trim().replace(/\s+/g, ' ');
    if (!limpio) return false;

    const conAnio = limpio.match(/^([A-Za-zÁÉÍÓÚáéíóúÑñ]+)\s+(\d{4})$/);
    if (conAnio) {
        const indiceMes = obtenerIndiceMes(conAnio[1]);
        if (indiceMes >= 0) {
            const fechaMes = new Date(Number(conAnio[2]), indiceMes, 1);
            return fechaMes < hoyMes;
        }
    }

    const soloMes = limpio.match(/^([A-Za-zÁÉÍÓÚáéíóúÑñ]+)$/);
    if (soloMes) {
        const indiceMes = obtenerIndiceMes(soloMes[1]);
        if (indiceMes >= 0) {
            const fechaMes = new Date(hoy.getFullYear(), indiceMes, 1);
            return fechaMes < hoyMes;
        }
    }

    return false;
};

const esMoraContractualVencida = (mesTexto, fechaContratoRaw, diasGraciaRaw, mesInicioRaw = null, anioInicioRaw = null, diaInicioRaw = null) => {
    const matchFecha = String(fechaContratoRaw || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    const fechaContrato = matchFecha
        ? new Date(Number(matchFecha[1]), Number(matchFecha[2]) - 1, Number(matchFecha[3]))
        : (fechaContratoRaw ? new Date(fechaContratoRaw) : null);
    const mesCuota = parsearEtiquetaMes(mesTexto);
    if (!(fechaContrato instanceof Date) || Number.isNaN(fechaContrato.getTime())) return false;
    if (!(mesCuota instanceof Date) || Number.isNaN(mesCuota.getTime())) return false;

    const mesInicio = Number(mesInicioRaw || 0);
    const anioInicio = Number(anioInicioRaw || 0);
    const inicioConfiguradoValido = Number.isInteger(mesInicio) && mesInicio >= 1 && mesInicio <= 12
        && Number.isInteger(anioInicio) && anioInicio >= 1900;
    const diaInicio = Math.max(1, Math.min(31, Number(diaInicioRaw || fechaContrato.getDate() || 1)));
    const primerMesCuota = inicioConfiguradoValido
        ? new Date(anioInicio, mesInicio - 1, diaInicio)
        : new Date(fechaContrato.getFullYear(), fechaContrato.getMonth() + 1, 1);
    const mesEvaluado = new Date(mesCuota.getFullYear(), mesCuota.getMonth(), 1);
    const primerMesEvaluado = new Date(primerMesCuota.getFullYear(), primerMesCuota.getMonth(), 1);
    if (mesEvaluado < primerMesEvaluado) return false;
    const hoy = new Date();
    const mesActual = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
    // El mes calendario actual nunca genera mora. Solo se cobran cuotas de
    // meses anteriores que ya agotaron todos sus dias de gracia.
    if (mesEvaluado >= mesActual) return false;

    // El periodo iniciado en el mes de la cuota vence el mismo dia del mes siguiente
    // (ej. inicio 2/01 -> vencimiento 2/02), no dentro del mismo mes de la cuota.
    const mesVencimiento = mesCuota;
    const ultimoDiaMesVencimiento = new Date(mesVencimiento.getFullYear(), mesVencimiento.getMonth() + 1, 0).getDate();
    const fechaVencimiento = new Date(
        mesVencimiento.getFullYear(),
        mesVencimiento.getMonth(),
        Math.min(diaInicio, ultimoDiaMesVencimiento)
    );
    const diasGracia = Math.max(0, Math.min(31, Number(diasGraciaRaw ?? 5)));
    const fechaInicioMora = new Date(
        fechaVencimiento.getFullYear(),
        fechaVencimiento.getMonth(),
        fechaVencimiento.getDate()
    );
    fechaInicioMora.setDate(fechaInicioMora.getDate() + diasGracia + 1);

    return hoy >= fechaInicioMora;
};

const obtenerNumeroCuotaDesdeFechas = (fechaInicioContrato, fechaMes) => {
    if (!(fechaInicioContrato instanceof Date) || Number.isNaN(fechaInicioContrato.getTime())) return null;
    if (!(fechaMes instanceof Date) || Number.isNaN(fechaMes.getTime())) return null;

    const inicio = new Date(fechaInicioContrato.getFullYear(), fechaInicioContrato.getMonth(), 1);
    const mes = new Date(fechaMes.getFullYear(), fechaMes.getMonth(), 1);

    const diferenciaMeses = ((mes.getFullYear() - inicio.getFullYear()) * 12) + (mes.getMonth() - inicio.getMonth());
    return Math.max(diferenciaMeses + 1, 1);
};

const esServicioCobroUnico = (periodicidad = '', nombreServicio = '') => {
    const periodicidadNormalizada = normalizeText(periodicidad);
    if (periodicidadNormalizada === 'unico') {
        return true;
    }
    if (periodicidadNormalizada === 'mensual') {
        return false;
    }

    const nombre = normalizeText(nombreServicio);
    return ['derecho', 'paja', 'instalacion', 'conexion', 'matricula', 'inscripcion']
        .some((fragmento) => nombre.includes(fragmento));
};

const calcularComponentesFiscalmente = (total = 0) => {
    const montoTotal = parseFloat(Number(total || 0).toFixed(2));
    const iva = 0;
    const subtotal = montoTotal;

    return {
        subtotal,
        iva,
        total: montoTotal
    };
};

const ULTIMO_CONVENIO_ACTIVO_SUBQUERY = `
    SELECT cp.id_convenio, cp.id_contrato, cp.fecha_inicio, cp.monto_original, cp.saldo_inicial, cp.saldo_actual, cp.cuotas_pactadas, cp.monto_cuota, cp.estado, cp.alcance_convenio
    FROM convenio_pagos cp
    INNER JOIN (
        SELECT id_contrato, MAX(id_convenio) AS ultimo_id_convenio
        FROM convenio_pagos
        WHERE LOWER(COALESCE(estado, 'activo')) IN ('activo', 'pendiente', 'incumplido')
           OR (LOWER(COALESCE(estado, 'activo')) = 'pagado' AND LOWER(COALESCE(alcance_convenio, 'total')) <> 'enganche')
        GROUP BY id_contrato
    ) ult ON ult.ultimo_id_convenio = cp.id_convenio
`;

const RESUMEN_PAGOS_CONTRATO_SUBQUERY = `
    SELECT
        p.id_contrato,
        COALESCE(SUM(CASE
            WHEN pd.tipo_concepto IN ('cuota_terreno', 'enganche', 'abono_capital') THEN pd.subtotal
            ELSE 0
        END), 0) AS capital_pagado_total,
        COALESCE(SUM(CASE
            WHEN pd.tipo_concepto = 'enganche' THEN pd.subtotal
            ELSE 0
        END), 0) AS enganche_pagado,
        COALESCE(COUNT(DISTINCT CASE
            WHEN pd.tipo_concepto = 'cuota_terreno' AND COALESCE(pd.numero_cuota_afectada, 0) > 0 THEN pd.numero_cuota_afectada
            ELSE NULL
        END), 0) AS cuotas_pagadas,
        COALESCE(MAX(CASE
            WHEN pd.tipo_concepto = 'cuota_terreno' AND COALESCE(pd.numero_cuota_afectada, 0) > 0 THEN pd.numero_cuota_afectada
            ELSE 0
        END), 0) AS ultima_cuota_pagada
    FROM pagos p
    INNER JOIN pagos_detalle pd ON pd.id_pago = p.id_pago
    WHERE NOT EXISTS (
        SELECT 1
        FROM facturas_historial fh
        WHERE fh.id_pago = p.id_pago
          AND UPPER(COALESCE(fh.estado_factura, '')) = 'ANULADA'
    )
    GROUP BY p.id_contrato
`;

const RESUMEN_SERVICIOS_ACTIVOS_SUBQUERY = `
    SELECT
        cs.id_contrato,
        COALESCE(SUM(cs.monto_servicio), 0) AS total_servicios_mensual
    FROM contratos_servicios cs
    INNER JOIN servicios s ON s.id_servicio = cs.id_servicio
    WHERE cs.estado = 'activo'
      AND s.estado = 'activo'
    GROUP BY cs.id_contrato
`;

const ensureFacturasHistorialTable = () => {
    const sql = `
        CREATE TABLE IF NOT EXISTS facturas_historial (
            id_historial BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
            id_pago INT NULL,
            id_pago_detalle INT NULL,
            id_contrato INT NULL,
            id_residente INT NULL,
            id_usuario INT NULL,
            rol_usuario_emisor VARCHAR(80) NULL,
            correlativo VARCHAR(80) NULL,
            estado_factura VARCHAR(20) NOT NULL DEFAULT 'EMITIDA',
            tipo_concepto VARCHAR(60) NULL,
            id_concepto_servicio INT NULL,
            nombre_concepto VARCHAR(255) NULL,
            mes_pagado VARCHAR(80) NULL,
            numero_cuota_afectada INT NULL,
            subtotal DECIMAL(12,2) NOT NULL DEFAULT 0,
            fecha_evento DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            evidencia_json LONGTEXT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_historial_pago (id_pago),
            INDEX idx_historial_estado (estado_factura),
            INDEX idx_historial_correlativo (correlativo)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `;

    db.query(sql, (err) => {
        if (err) {
            console.error('Error asegurando tabla facturas_historial:', err.message);
        }
    });
};

const ensureMorosidadExoneracionesTable = () => {
    db.query(`
        CREATE TABLE IF NOT EXISTS morosidad_exoneraciones (
            id_exoneracion BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
            id_contrato INT NOT NULL,
            id_morosidad INT NULL,
            id_usuario INT NULL,
            mes_atrasado VARCHAR(80) NOT NULL,
            monto_exonerado DECIMAL(12,2) NOT NULL DEFAULT 0,
            estado VARCHAR(20) NOT NULL DEFAULT 'EXONERADA',
            fecha_exoneracion DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            motivo VARCHAR(500) NULL,
            fecha_restablecimiento DATETIME NULL,
            id_usuario_restablece INT NULL,
            INDEX idx_exoneracion_contrato (id_contrato),
            INDEX idx_exoneracion_mora (id_morosidad)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `, (err) => {
        if (err) return console.error('Error asegurando historial de exoneraciones:', err.message);
        db.query("SHOW COLUMNS FROM morosidad_exoneraciones LIKE 'motivo'", (colErr, cols) => {
            if (colErr || (cols && cols.length)) return;
            db.query('ALTER TABLE morosidad_exoneraciones ADD COLUMN motivo VARCHAR(500) NULL AFTER fecha_exoneracion', (alterErr) => {
                if (alterErr) console.error('Error agregando motivo a exoneraciones:', alterErr.message);
            });
        });
    });
};

const ensureFacturasHistorialRolColumn = () => {
    db.query("SHOW COLUMNS FROM facturas_historial LIKE 'rol_usuario_emisor'", (err, rows) => {
        if (err) {
            console.error('Error verificando columna rol_usuario_emisor en facturas_historial:', err.message);
            return;
        }

        if (!rows || rows.length === 0) {
            db.query('ALTER TABLE facturas_historial ADD COLUMN rol_usuario_emisor VARCHAR(80) NULL AFTER id_usuario', (alterErr) => {
                if (alterErr) {
                    console.error('Error creando columna rol_usuario_emisor en facturas_historial:', alterErr.message);
                }
            });
        }
    });
};

const normalizarCuotaCeroComoEnganche = () => {
    const sqls = [
        `UPDATE pagos_detalle SET tipo_concepto = 'enganche', numero_cuota_afectada = NULL WHERE tipo_concepto = 'cuota_terreno' AND COALESCE(numero_cuota_afectada, 0) <= 0`,
        `UPDATE facturas_historial SET tipo_concepto = 'enganche', numero_cuota_afectada = NULL WHERE tipo_concepto = 'cuota_terreno' AND COALESCE(numero_cuota_afectada, 0) <= 0`,
        `UPDATE pagos_detalle SET numero_cuota_afectada = NULL WHERE tipo_concepto = 'enganche' AND COALESCE(numero_cuota_afectada, 0) <= 0`,
        `UPDATE facturas_historial SET numero_cuota_afectada = NULL WHERE tipo_concepto = 'enganche' AND COALESCE(numero_cuota_afectada, 0) <= 0`,
        `UPDATE contratos_residentes c
         SET c.cuotas_pagadas = 0,
             c.cuotas_pendientes = COALESCE(NULLIF(c.cuotas_pactadas, 0), c.plazo_meses, 0)
         WHERE EXISTS (
             SELECT 1
             FROM pagos p_eng
             INNER JOIN pagos_detalle pd_eng ON pd_eng.id_pago = p_eng.id_pago
             WHERE p_eng.id_contrato = c.id_contrato
               AND pd_eng.tipo_concepto = 'enganche'
         )
           AND NOT EXISTS (
             SELECT 1
             FROM pagos p_cuota
             INNER JOIN pagos_detalle pd_cuota ON pd_cuota.id_pago = p_cuota.id_pago
             WHERE p_cuota.id_contrato = c.id_contrato
               AND pd_cuota.tipo_concepto = 'cuota_terreno'
               AND COALESCE(pd_cuota.numero_cuota_afectada, 0) > 0
               AND NOT EXISTS (
                   SELECT 1 FROM facturas_historial fh_cuota
                   WHERE fh_cuota.id_pago = p_cuota.id_pago
                     AND UPPER(COALESCE(fh_cuota.estado_factura, '')) = 'ANULADA'
               )
         )`
    ];

    sqls.forEach((sql) => {
        db.query(sql, (err) => {
            if (err && String(err?.code || '').toUpperCase() !== 'ER_NO_SUCH_TABLE') {
                console.error('Error normalizando cuota 0 como enganche en base de datos:', err.message);
            }
        });
    });
};

const ensureInteresPorcentajeContratoColumn = () => {
    db.query("SHOW COLUMNS FROM contratos_residentes LIKE 'interes_porcentaje'", (err, rows) => {
        if (err) {
            console.error('Error verificando columna interes_porcentaje en contratos_residentes:', err.message);
            return;
        }

        if (!rows || rows.length === 0) {
            db.query('ALTER TABLE contratos_residentes ADD COLUMN interes_porcentaje DECIMAL(6,2) NOT NULL DEFAULT 0 AFTER monto_cuota', (alterErr) => {
                if (alterErr) {
                    console.error('Error creando columna interes_porcentaje en contratos_residentes:', alterErr.message);
                }
            });
        }
    });
};

const registrarHistorialFactura = ({
    idPago,
    idContrato,
    idResidente,
    idUsuario,
    correlativo,
    detalleValues,
    serviciosSolicitados,
    serviciosMesInicial,
    numeroRecibo,
    metodoPago,
    bancoPago,
    fechaOperacion,
    boletaReferencia,
    observaciones,
    mesesPagados,
    totalTransaccion,
    montoMora,
    morasExoneradas,
    modalidadPago,
    callback
}) => {
    const rolSql = `
        SELECT r.nombre_rol
        FROM usuarios u
        LEFT JOIN roles r ON r.id_rol = u.id_rol
        WHERE u.id_usuario = ?
        LIMIT 1
    `;

    db.query(rolSql, [idUsuario], (rolErr, rolRows) => {
        if (rolErr) {
            return callback(rolErr);
        }

        const rolUsuarioEmisor = String(rolRows?.[0]?.nombre_rol || '').trim() || null;

        const serviciosPorId = new Map();
        const extraordinariosPorIdPagoExtra = new Map();
        [...(serviciosSolicitados || []), ...(serviciosMesInicial || [])].forEach((servicio) => {
            const id = Number(servicio?.id_servicio);
            if (Number.isInteger(id) && id !== 0) {
                serviciosPorId.set(id, String(servicio?.nombre_servicio || `Servicio #${id}`));
            }

            const idPagoExtra = Number(servicio?.id_pago_extra);
            if (servicio?.es_extraordinario && Number.isInteger(idPagoExtra) && idPagoExtra > 0) {
                extraordinariosPorIdPagoExtra.set(idPagoExtra, String(servicio?.nombre_servicio || `Cargo extraordinario #${idPagoExtra}`));
            }
        });

        const rows = (detalleValues || []).map((detalle) => {
            const tipoConcepto = String(detalle?.[1] || 'concepto');
            const idConceptoServicio = detalle?.[2] == null ? null : Number(detalle[2]);
            const mesPagado = String(detalle?.[3] || '');
            const numeroCuota = detalle?.[4] == null ? null : Number(detalle[4]);
            const subtotal = Number(detalle?.[5] || 0);
            const montoReferencia = Number(detalle?.[7] || 0);
            const subtotalHistorial = tipoConcepto === 'mora_exonerada'
                ? Math.max(montoReferencia, 0)
                : subtotal;
            const idPagoExtra = detalle?.[6] == null ? null : Number(detalle[6]);
            const idConceptoHistorial = tipoConcepto === 'extraordinario'
                ? (Number.isInteger(idPagoExtra) && idPagoExtra > 0 ? idPagoExtra : idConceptoServicio)
                : idConceptoServicio;

            let nombreConcepto = tipoConcepto;
            if (tipoConcepto === 'cuota_terreno') {
                nombreConcepto = String(modalidadPago || '').toLowerCase() === 'contado'
                    ? 'Pago total / al contado del inmueble'
                    : `Cuota de Terreno No. ${numeroCuota || ''}`.trim();
            } else if (tipoConcepto === 'enganche') {
                nombreConcepto = 'Enganche';
            } else if (tipoConcepto === 'abono_capital') {
                nombreConcepto = 'Abono a capital (sin interes)';
            } else if (tipoConcepto === 'mora') {
                nombreConcepto = `Mora ${mesPagado || ''}`.trim();
            } else if (tipoConcepto === 'mora_exonerada') {
                nombreConcepto = `Mora exonerada ${mesPagado || ''}`.trim();
            } else if (tipoConcepto === 'servicio') {
                nombreConcepto = serviciosPorId.get(idConceptoServicio) || `Servicio #${idConceptoServicio || 'N/A'}`;
            } else if (tipoConcepto === 'extraordinario') {
                nombreConcepto = extraordinariosPorIdPagoExtra.get(idPagoExtra)
                    || serviciosPorId.get(idConceptoServicio)
                    || `Cargo extraordinario #${idPagoExtra || 'N/A'}`;
            }

            const evidencia = JSON.stringify({
                numero_recibo: numeroRecibo,
                no_referencia: correlativo,
                metodo_pago: metodoPago,
                banco_pago: bancoPago || '',
                fecha_operacion: fechaOperacion || '',
                boleta_referencia: boletaReferencia || '',
                observaciones: observaciones || '',
                rol_usuario_emisor: rolUsuarioEmisor,
                monto_total_pagado: Number(totalTransaccion || 0),
                monto_mora: Number(montoMora || 0),
                moras_exoneradas: Array.isArray(morasExoneradas) ? morasExoneradas : [],
                meses_pagados: mesesPagados || [],
                detalle: {
                    tipo_concepto: tipoConcepto,
                    nombre_concepto: nombreConcepto,
                    id_concepto_servicio: idConceptoHistorial,
                    id_pago_extra: idPagoExtra,
                    mes_pagado: mesPagado,
                    numero_cuota_afectada: numeroCuota,
                    subtotal: subtotalHistorial
                }
            });

            return [
                idPago,
                null,
                idContrato,
                idResidente,
                idUsuario,
                rolUsuarioEmisor,
                correlativo,
                'EMITIDA',
                tipoConcepto,
                idConceptoHistorial,
                nombreConcepto,
                mesPagado,
                numeroCuota,
                subtotalHistorial,
                evidencia
            ];
        });

        if (!rows.length) {
            return callback();
        }

        const sql = `
            INSERT INTO facturas_historial (
                id_pago, id_pago_detalle, id_contrato, id_residente, id_usuario,
                rol_usuario_emisor, correlativo, estado_factura, tipo_concepto, id_concepto_servicio,
                nombre_concepto, mes_pagado, numero_cuota_afectada, subtotal, evidencia_json
            ) VALUES ?
        `;

        db.query(sql, [rows], (err) => callback(err));
    });
};

const reservarCorrelativoAsignado = (idUsuario, idEmpresa, callback) => {
    if (!idUsuario) {
        return callback(null, null);
    }

    const query = `
        SELECT ac.id_asignacion, ac.id_resolucion, ac.id_empresa, ac.serie,
               COALESCE(ac.correlativo_actual, ac.correlativo_inicio) AS correlativo_actual,
               ac.correlativo_fin
                FROM asignar_correlativos ac
                INNER JOIN resoluciones_facturas rf_ac ON rf_ac.id_resolucion = ac.id_resolucion
                LEFT JOIN empresas e_req ON e_req.id_empresa = ?
        WHERE ac.id_usuario = ?
                    AND (
                                ? IS NULL
                                OR EXISTS (
                                        SELECT 1
                                        FROM resoluciones_facturas rf_match
                                        LEFT JOIN empresas e_match ON e_match.id_empresa = rf_match.id_empresa
                                        WHERE rf_match.id_usuario = ac.id_usuario
                                            AND LOWER(TRIM(COALESCE(rf_match.estado, 'activo'))) = 'activo'
                                            AND UPPER(TRIM(COALESCE(rf_match.numero_resolucion, ''))) = UPPER(TRIM(COALESCE(rf_ac.numero_resolucion, '')))
                                            AND UPPER(TRIM(COALESCE(rf_match.serie, ''))) = UPPER(TRIM(COALESCE(rf_ac.serie, '')))
                                            AND (
                                                rf_match.id_empresa = ?
                                                OR UPPER(TRIM(COALESCE(e_match.nombre_empresa, ''))) = UPPER(TRIM(COALESCE(e_req.nombre_empresa, '')))
                                            )
                                )
                            )
                    AND ac.estado = 'activo'
                    AND COALESCE(ac.correlativo_actual, ac.correlativo_inicio) <= ac.correlativo_fin
                ORDER BY ac.fecha_asignacion ASC,
                                 ac.id_asignacion ASC
        LIMIT 1
    `;

    const idEmpresaNormalizado = idEmpresa ? Number(idEmpresa) : null;

    db.query(query, [idEmpresaNormalizado, idUsuario, idEmpresaNormalizado, idEmpresaNormalizado], (err, rows) => {
        if (err) {
            return callback(err);
        }

        if (!rows || !rows.length) {
            return callback(null, null);
        }

        const asignacion = rows[0];
        const correlativoNumero = Number(asignacion.correlativo_actual || 0);
        const correlativoFin = Number(asignacion.correlativo_fin || 0);
        const correlativoTexto = `${asignacion.serie}-${String(correlativoNumero).padStart(8, '0')}`;
        const siguienteCorrelativo = correlativoNumero + 1;
        const nuevoEstado = siguienteCorrelativo > correlativoFin ? 'agotado' : 'activo';

        // Bloqueo optimista (sin FOR UPDATE): el UPDATE solo aplica si el
        // correlativo sigue siendo el que leimos. Si otro cobro simultaneo lo
        // tomo primero, affectedRows = 0 y reintentamos con el valor fresco.
        // Asi nunca se repite el mismo correlativo en dos cobros.
        db.query(
            'UPDATE asignar_correlativos SET correlativo_actual = ?, estado = ?, fecha_cierre = CASE WHEN ? = \"agotado\" THEN NOW() ELSE fecha_cierre END WHERE id_asignacion = ? AND COALESCE(correlativo_actual, correlativo_inicio) = ?',
            [siguienteCorrelativo, nuevoEstado, nuevoEstado, asignacion.id_asignacion, correlativoNumero],
            (updateErr, updateResult) => {
                if (updateErr) {
                    return callback(updateErr);
                }

                if (!updateResult || Number(updateResult.affectedRows || 0) === 0) {
                    return reservarCorrelativoAsignado(idUsuario, idEmpresa, callback);
                }

                return callback(null, {
                    correlativo: correlativoTexto,
                    id_resolucion: asignacion.id_resolucion,
                    id_asignacion: asignacion.id_asignacion,
                    id_empresa: asignacion.id_empresa ? Number(asignacion.id_empresa) : null
                });
            }
        );
    });
};

const ensureContratosServiciosTable = () => {
    const createTableQuery = `
        CREATE TABLE IF NOT EXISTS contratos_servicios (
            id_contrato_servicio INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
            id_contrato INT NOT NULL,
            id_servicio INT NOT NULL,
            monto_servicio DECIMAL(12,2) NOT NULL DEFAULT 0,
            estado VARCHAR(20) NOT NULL DEFAULT 'activo',
            fecha_asignacion DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY uq_contrato_servicio (id_contrato, id_servicio),
            INDEX idx_cs_contrato (id_contrato),
            INDEX idx_cs_servicio (id_servicio),
            CONSTRAINT fk_cs_contrato FOREIGN KEY (id_contrato) REFERENCES contratos_residentes(id_contrato) ON DELETE CASCADE,
            CONSTRAINT fk_cs_servicio FOREIGN KEY (id_servicio) REFERENCES servicios(id_servicio) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `;

    db.query(createTableQuery, (err) => {
        if (err) {
            console.error('Error asegurando tabla contratos_servicios:', err.message);
        }
    });
};

const ensureConvenioPagosTable = () => {
    const createTableQuery = `
        CREATE TABLE IF NOT EXISTS convenio_pagos (
            id_convenio INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
            id_contrato INT NOT NULL,
            fecha_convenio DATE NOT NULL,
            monto_original DECIMAL(12,2) NOT NULL DEFAULT 0,
            saldo_actual DECIMAL(12,2) NOT NULL DEFAULT 0,
            cuotas_pactadas INT NOT NULL DEFAULT 1,
            monto_cuota DECIMAL(12,2) NOT NULL DEFAULT 0,
            fecha_inicio DATE NULL,
            observaciones TEXT NULL,
            alcance_convenio VARCHAR(20) NOT NULL DEFAULT 'total',
            saldo_inicial DECIMAL(12,2) NOT NULL DEFAULT 0,
            estado VARCHAR(20) NOT NULL DEFAULT 'activo',
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            INDEX idx_convenio_contrato (id_contrato),
            INDEX idx_convenio_estado (estado)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `;

    db.query(createTableQuery, (err) => {
        if (err) {
            console.error('Error asegurando tabla convenio_pagos:', err.message);
            return;
        }

        const asegurarColumnaConvenio = (nombre, definicion, siguiente) => {
            db.query(`SHOW COLUMNS FROM convenio_pagos LIKE '${nombre}'`, (columnErr, rows) => {
                if (columnErr) {
                    console.error(`Error verificando columna ${nombre} del convenio:`, columnErr.message);
                    return;
                }
                if (rows && rows.length > 0) return siguiente?.();

                db.query(`ALTER TABLE convenio_pagos ADD COLUMN ${nombre} ${definicion}`, (alterErr) => {
                    if (alterErr) {
                        console.error(`Error agregando columna ${nombre} del convenio:`, alterErr.message);
                        return;
                    }
                    siguiente?.();
                });
            });
        };

        asegurarColumnaConvenio('alcance_convenio', "VARCHAR(20) NOT NULL DEFAULT 'total'", () => {
            asegurarColumnaConvenio('saldo_inicial', 'DECIMAL(12,2) NOT NULL DEFAULT 0');
        });
    });
};

const resolverColumnaCostoServicios = (callback) => {
    db.query("SHOW COLUMNS FROM servicios LIKE 'costo_servicio'", (errCostoServicio, rowsCostoServicio) => {
        if (errCostoServicio) {
            return callback(errCostoServicio);
        }

        if (rowsCostoServicio && rowsCostoServicio.length > 0) {
            return callback(null, 'costo_servicio');
        }

        db.query("SHOW COLUMNS FROM servicios LIKE 'costo'", (errCosto, rowsCosto) => {
            if (errCosto) {
                return callback(errCosto);
            }

            if (rowsCosto && rowsCosto.length > 0) {
                return callback(null, 'costo');
            }

            db.query("ALTER TABLE servicios ADD COLUMN costo_servicio DECIMAL(12,2) NOT NULL DEFAULT 0", (alterErr) => {
                if (alterErr) {
                    return callback(alterErr);
                }
                return callback(null, 'costo_servicio');
            });
        });
    });
};

ensureContratosServiciosTable();
ensureConvenioPagosTable();
ensureFacturasHistorialTable();
ensureMorosidadExoneracionesTable();
ensureFacturasHistorialRolColumn();
normalizarCuotaCeroComoEnganche();
ensureInteresPorcentajeContratoColumn();

const resolverIdUsuarioValido = (idUsuario, callback) => {
    const id = Number(idUsuario);
    if (!Number.isInteger(id) || id <= 0) {
        return db.query('SELECT id_usuario FROM usuarios ORDER BY id_usuario ASC LIMIT 1', (fallbackErr, fallbackRows) => {
            if (fallbackErr) {
                return callback(fallbackErr);
            }
            if (!fallbackRows || !fallbackRows.length) {
                return callback(null, null);
            }
            return callback(null, Number(fallbackRows[0].id_usuario));
        });
    }

    db.query('SELECT id_usuario FROM usuarios WHERE id_usuario = ? LIMIT 1', [id], (err, rows) => {
        if (err) {
            return callback(err);
        }
        if (!rows || !rows.length) {
            return db.query('SELECT id_usuario FROM usuarios ORDER BY id_usuario ASC LIMIT 1', (fallbackErr, fallbackRows) => {
                if (fallbackErr) {
                    return callback(fallbackErr);
                }
                if (!fallbackRows || !fallbackRows.length) {
                    return callback(null, null);
                }
                return callback(null, Number(fallbackRows[0].id_usuario));
            });
        }
        return callback(null, id);
    });
};

const obtenerContextoPermisosCaja = (idUsuario, callback) => {
    const id = Number(idUsuario || 0);
    if (!Number.isInteger(id) || id <= 0) {
        return callback(null, {
            idUsuario: null,
            esAdminOGerente: false,
            filtrarPorPermiso: false
        });
    }

    const sql = `
        SELECT
            u.id_usuario,
            COALESCE(r.nombre_rol, '') AS nombre_rol
        FROM usuarios u
        LEFT JOIN roles r ON r.id_rol = u.id_rol
        WHERE u.id_usuario = ?
        LIMIT 1
    `;

    db.query(sql, [id], (err, rows) => {
        if (err) {
            return callback(err);
        }

        if (!rows || !rows.length) {
            return callback(null, {
                idUsuario: id,
                esAdminOGerente: false,
                nombreRol: '',
                esJuridico: false,
                esGestorCobros: false,
                filtrarPorPermiso: true
            });
        }

        const rol = normalizeText(rows[0].nombre_rol || '');
        const esAdminOGerente = rol.includes('admin') || rol.includes('gerente');
        const esJuridico = rol.includes('jurid') || rol.includes('legal');

        return callback(null, {
            idUsuario: id,
            esAdminOGerente,
            nombreRol: rol,
            esJuridico,
            esGestorCobros: rol.includes('gestor') && rol.includes('cobro'),
            // El rol Juridico es unico en el sistema y opera sobre todos los contratos sin
            // requerir asignacion de correlativos por empresa. Gestor de Cobros y los demas
            // roles si dependen de sus correlativos/resoluciones asignados (puede haber varios).
            filtrarPorPermiso: !esJuridico
        });
    });
};

// === OBTENER LISTA INICIAL DE RESIDENTES (PENDIENTES Y SOLVENTES) ===
router.get("/residentes-pendientes", (req, res) => {
    const idUsuario = Number(req.query?.id_usuario || 0);

    obtenerContextoPermisosCaja(idUsuario, (ctxErr, contextoPermisos) => {
        if (ctxErr) {
            console.error('Error validando permisos de Caja:', ctxErr.message);
            return res.status(500).send('Error validando permisos de Caja.');
        }

        const filtrarPorPermiso = Boolean(contextoPermisos?.filtrarPorPermiso);
        const permisoSelect = '1';
        const filtroPermisos = filtrarPorPermiso
            ? `
                AND (
                    EXISTS (
                        SELECT 1
                        FROM asignar_correlativos ac
                                                INNER JOIN resoluciones_facturas rf_ac ON rf_ac.id_resolucion = ac.id_resolucion
                        WHERE ac.id_usuario = ?
                          AND ac.estado = 'activo'
                          AND COALESCE(ac.correlativo_actual, ac.correlativo_inicio) <= ac.correlativo_fin
                                                    AND LOWER(TRIM(COALESCE(rf_ac.estado, 'activo'))) = 'activo'
                                                    AND EXISTS (
                                                                SELECT 1
                                                                FROM resoluciones_facturas rf_match
                                                                LEFT JOIN empresas e_match ON e_match.id_empresa = rf_match.id_empresa
                                                                LEFT JOIN empresas e_contrato ON e_contrato.id_empresa = COALESCE(c.id_empresa_marca, r.id_empresa)
                                                                WHERE rf_match.id_usuario = ac.id_usuario
                                                                    AND LOWER(TRIM(COALESCE(rf_match.estado, 'activo'))) = 'activo'
                                                                    AND UPPER(TRIM(COALESCE(rf_match.numero_resolucion, ''))) = UPPER(TRIM(COALESCE(rf_ac.numero_resolucion, '')))
                                                                    AND UPPER(TRIM(COALESCE(rf_match.serie, ''))) = UPPER(TRIM(COALESCE(rf_ac.serie, '')))
                                                                    AND (
                                                                        rf_match.id_empresa = COALESCE(c.id_empresa_marca, r.id_empresa)
                                                                        OR UPPER(TRIM(COALESCE(e_match.nombre_empresa, ''))) = UPPER(TRIM(COALESCE(e_contrato.nombre_empresa, '')))
                                                                    )
                                                    )
                    )
                    OR EXISTS (
                        SELECT 1
                        FROM resoluciones_facturas rf_directa
                        LEFT JOIN empresas e_directa ON e_directa.id_empresa = rf_directa.id_empresa
                        LEFT JOIN empresas e_contrato ON e_contrato.id_empresa = COALESCE(c.id_empresa_marca, r.id_empresa)
                        WHERE rf_directa.id_usuario = ?
                          AND LOWER(TRIM(COALESCE(rf_directa.estado, 'activo'))) = 'activo'
                          AND rf_directa.correlativo_actual BETWEEN rf_directa.rango_inicial AND rf_directa.rango_final
                          AND (rf_directa.fecha_vencimiento IS NULL OR rf_directa.fecha_vencimiento >= CURDATE())
                          AND (
                              rf_directa.id_empresa = COALESCE(c.id_empresa_marca, r.id_empresa)
                              OR UPPER(TRIM(COALESCE(e_directa.nombre_empresa, ''))) = UPPER(TRIM(COALESCE(e_contrato.nombre_empresa, '')))
                          )
                    )
                )
                AND COALESCE(p.id_empresa, COALESCE(c.id_empresa_marca, r.id_empresa)) = COALESCE(c.id_empresa_marca, r.id_empresa)
            `
            : '';

        const query = `
        SELECT 
            r.id_residente, r.nombre, r.dpi, r.nit, r.telefono, r.correo, r.direccion_notificacion, r.numero_identificacion,
            c.id_contrato, c.codigo_contrato, COALESCE(c.modalidad_pago, 'financiado') AS modalidad_pago,
            CASE
                WHEN LOWER(COALESCE(conv.alcance_convenio, '')) = 'capital' THEN COALESCE(conv.saldo_actual, 0)
                ELSE COALESCE(c.saldo_pendiente, c.saldo_pendiente, conv.saldo_actual, c.monto_total)
            END AS saldo_pendiente,
            CASE
                WHEN LOWER(COALESCE(conv.alcance_convenio, '')) = 'capital' THEN COALESCE(NULLIF(conv.saldo_inicial, 0), conv.monto_original)
                ELSE COALESCE(conv.monto_original, c.monto_total)
            END AS monto_total_original,
            c.enganche,
            c.enganche AS enganche_total,
            c.mes_inicio_pagos,
            c.anio_inicio_pagos,
            c.dia_inicio_pagos,
            COALESCE(pagos_resumen.enganche_pagado, 0) AS enganche_pagado,
            GREATEST(
                c.enganche - COALESCE(pagos_resumen.enganche_pagado, 0),
                0
            ) AS enganche_pendiente,
            COALESCE(conv.monto_cuota, c.monto_cuota) AS monto_cuota,
            COALESCE(conv.cuotas_pactadas, c.cuotas_pactadas) AS cuotas_pactadas,
            COALESCE(pagos_resumen.cuotas_pagadas, COALESCE(c.cuotas_pagadas, 0)) AS cuotas_pagadas,
            c.interes_porcentaje, c.mora, c.numero_lote, c.manzana, c.fecha_compra, c.fecha_firma, c.dia_pago_limite, tc.id_tipo_contrato,
            tc.nombre_tipo_contrato AS nombre_contrato,
            conv.id_convenio AS id_convenio_activo,
            conv.fecha_inicio AS convenio_fecha_inicio,
            conv.estado AS convenio_estado,
            conv.alcance_convenio AS convenio_alcance,
            c.id_proyecto,
            COALESCE(c.id_empresa_marca, r.id_empresa) AS id_empresa_facturacion,
            ${permisoSelect} AS permiso_cobro_usuario,
            p.nombre AS nombre_proyecto,
            COALESCE(em.logo, er.logo) AS logo_empresa_pdf,
            COALESCE(ep.logo, em.logo, er.logo) AS logo_proyecto,
            COALESCE(em.nombre_empresa, er.nombre_empresa) AS nombre_marca_pdf,
            COALESCE(p.nombre, ep.nombre_empresa, em.nombre_empresa, er.nombre_empresa) AS nombre_proyecto_pdf,
            COALESCE(servicios_resumen.total_servicios_mensual, 0) AS total_servicios_mensual
        FROM residentes r
        INNER JOIN contratos_residentes c ON r.id_residente = c.id_residente
        INNER JOIN tipos_contrato tc ON c.id_tipo_contrato = tc.id_tipo_contrato
        LEFT JOIN proyecto p ON p.id_proyecto = c.id_proyecto
        LEFT JOIN empresas em ON em.id_empresa = c.id_empresa_marca
        LEFT JOIN empresas ep ON ep.id_empresa = p.id_empresa
        LEFT JOIN empresas er ON er.id_empresa = r.id_empresa
        LEFT JOIN (
            ${ULTIMO_CONVENIO_ACTIVO_SUBQUERY}
        ) conv ON conv.id_contrato = c.id_contrato
        LEFT JOIN (
            ${RESUMEN_PAGOS_CONTRATO_SUBQUERY}
        ) pagos_resumen ON pagos_resumen.id_contrato = c.id_contrato
        LEFT JOIN (
            ${RESUMEN_SERVICIOS_ACTIVOS_SUBQUERY}
        ) servicios_resumen ON servicios_resumen.id_contrato = c.id_contrato
        WHERE LOWER(COALESCE(c.estado, 'activo')) IN ('activo', 'finalizado')
        ${filtroPermisos}
        ORDER BY CASE WHEN c.monto_total > 0 THEN 0 ELSE 1 END, r.nombre ASC
    `;

        const queryParams = filtrarPorPermiso ? [idUsuario, idUsuario] : [];

        db.query(query, queryParams, (err, result) => {
            if (err) {
                console.error("Error al obtener clientes pendientes:", err.message);
                return res.status(500).send("Error al obtener clientes: " + err.message);
            }

            return res.status(200).json(result || []);
        });
    });
});

// === BUSCAR RESIDENTE POR NOMBRE, APELLIDO, DPI O NUMERO DE CONTRATO ===
router.get("/buscar-residente", (req, res) => {
    const { criterio } = req.query;
    const idUsuario = Number(req.query?.id_usuario || 0);

    if (!criterio) {
        return res.status(400).send("Debe proporcionar un criterio de búsqueda.");
    }

    obtenerContextoPermisosCaja(idUsuario, (ctxErr, contextoPermisos) => {
        if (ctxErr) {
            console.error('Error validando permisos de Caja:', ctxErr.message);
            return res.status(500).send('Error validando permisos de Caja.');
        }

        const filtrarPorPermiso = Boolean(contextoPermisos?.filtrarPorPermiso);
        const permisoSelect = '1';
        const filtroPermisos = filtrarPorPermiso
            ? `
                AND (
                    EXISTS (
                        SELECT 1
                        FROM asignar_correlativos ac
                                                INNER JOIN resoluciones_facturas rf_ac ON rf_ac.id_resolucion = ac.id_resolucion
                        WHERE ac.id_usuario = ?
                          AND ac.estado = 'activo'
                          AND COALESCE(ac.correlativo_actual, ac.correlativo_inicio) <= ac.correlativo_fin
                                                    AND LOWER(TRIM(COALESCE(rf_ac.estado, 'activo'))) = 'activo'
                                                    AND EXISTS (
                                                                SELECT 1
                                                                FROM resoluciones_facturas rf_match
                                                                LEFT JOIN empresas e_match ON e_match.id_empresa = rf_match.id_empresa
                                                                LEFT JOIN empresas e_contrato ON e_contrato.id_empresa = COALESCE(c.id_empresa_marca, r.id_empresa)
                                                                WHERE rf_match.id_usuario = ac.id_usuario
                                                                    AND LOWER(TRIM(COALESCE(rf_match.estado, 'activo'))) = 'activo'
                                                                    AND UPPER(TRIM(COALESCE(rf_match.numero_resolucion, ''))) = UPPER(TRIM(COALESCE(rf_ac.numero_resolucion, '')))
                                                                    AND UPPER(TRIM(COALESCE(rf_match.serie, ''))) = UPPER(TRIM(COALESCE(rf_ac.serie, '')))
                                                                    AND (
                                                                        rf_match.id_empresa = COALESCE(c.id_empresa_marca, r.id_empresa)
                                                                        OR UPPER(TRIM(COALESCE(e_match.nombre_empresa, ''))) = UPPER(TRIM(COALESCE(e_contrato.nombre_empresa, '')))
                                                                    )
                                                    )
                    )
                    OR EXISTS (
                        SELECT 1
                        FROM resoluciones_facturas rf_directa
                        LEFT JOIN empresas e_directa ON e_directa.id_empresa = rf_directa.id_empresa
                        LEFT JOIN empresas e_contrato ON e_contrato.id_empresa = COALESCE(c.id_empresa_marca, r.id_empresa)
                        WHERE rf_directa.id_usuario = ?
                          AND LOWER(TRIM(COALESCE(rf_directa.estado, 'activo'))) = 'activo'
                          AND rf_directa.correlativo_actual BETWEEN rf_directa.rango_inicial AND rf_directa.rango_final
                          AND (rf_directa.fecha_vencimiento IS NULL OR rf_directa.fecha_vencimiento >= CURDATE())
                          AND (
                              rf_directa.id_empresa = COALESCE(c.id_empresa_marca, r.id_empresa)
                              OR UPPER(TRIM(COALESCE(e_directa.nombre_empresa, ''))) = UPPER(TRIM(COALESCE(e_contrato.nombre_empresa, '')))
                          )
                    )
                )
                AND COALESCE(p.id_empresa, COALESCE(c.id_empresa_marca, r.id_empresa)) = COALESCE(c.id_empresa_marca, r.id_empresa)
            `
            : '';

        const query = `
        SELECT 
            r.id_residente, r.nombre, r.dpi, r.nit, r.telefono, r.correo, r.direccion_notificacion, r.numero_identificacion,
            c.id_contrato, c.codigo_contrato, COALESCE(c.modalidad_pago, 'financiado') AS modalidad_pago,
            CASE
                WHEN LOWER(COALESCE(conv.alcance_convenio, '')) = 'capital' THEN COALESCE(conv.saldo_actual, 0)
                ELSE COALESCE(c.saldo_pendiente, conv.saldo_actual, c.monto_total)
            END AS saldo_pendiente,
            CASE
                WHEN LOWER(COALESCE(conv.alcance_convenio, '')) = 'capital' THEN COALESCE(NULLIF(conv.saldo_inicial, 0), conv.monto_original)
                ELSE COALESCE(conv.monto_original, c.monto_total)
            END AS monto_total_original,
            c.enganche,
            c.enganche AS enganche_total,
            c.mes_inicio_pagos,
            c.anio_inicio_pagos,
            c.dia_inicio_pagos,
            COALESCE(pagos_resumen.enganche_pagado, 0) AS enganche_pagado,
            GREATEST(
                c.enganche - COALESCE(pagos_resumen.enganche_pagado, 0),
                0
            ) AS enganche_pendiente,
            COALESCE(conv.monto_cuota, c.monto_cuota) AS monto_cuota,
            COALESCE(conv.cuotas_pactadas, c.cuotas_pactadas) AS cuotas_pactadas,
            COALESCE(conv.cuotas_pactadas, c.plazo_meses, c.cuotas_pactadas) AS plazo_meses,
            COALESCE(pagos_resumen.cuotas_pagadas, COALESCE(c.cuotas_pagadas, 0)) AS cuotas_pagadas,
            c.interes_porcentaje,
            c.mora,
            c.numero_lote,
            c.manzana,
            c.fecha_compra,
            c.fecha_firma,
            c.dia_pago_limite,
            tc.id_tipo_contrato,
            tc.nombre_tipo_contrato AS nombre_contrato,
            conv.id_convenio AS id_convenio_activo,
            conv.fecha_inicio AS convenio_fecha_inicio,
            conv.estado AS convenio_estado,
            conv.alcance_convenio AS convenio_alcance,
            c.id_proyecto,
            COALESCE(c.id_empresa_marca, r.id_empresa) AS id_empresa_facturacion,
            ${permisoSelect} AS permiso_cobro_usuario,
            p.nombre AS nombre_proyecto,
            COALESCE(em.logo, er.logo) AS logo_empresa_pdf,
            COALESCE(ep.logo, em.logo, er.logo) AS logo_proyecto,
            COALESCE(em.nombre_empresa, er.nombre_empresa) AS nombre_marca_pdf,
            COALESCE(p.nombre, ep.nombre_empresa, em.nombre_empresa, er.nombre_empresa) AS nombre_proyecto_pdf
        FROM residentes r
        INNER JOIN contratos_residentes c ON r.id_residente = c.id_residente
        INNER JOIN tipos_contrato tc ON c.id_tipo_contrato = tc.id_tipo_contrato
        LEFT JOIN proyecto p ON p.id_proyecto = c.id_proyecto
        LEFT JOIN empresas em ON em.id_empresa = c.id_empresa_marca
        LEFT JOIN empresas ep ON ep.id_empresa = p.id_empresa
        LEFT JOIN empresas er ON er.id_empresa = r.id_empresa
        LEFT JOIN (
            ${ULTIMO_CONVENIO_ACTIVO_SUBQUERY}
        ) conv ON conv.id_contrato = c.id_contrato
        LEFT JOIN (
            ${RESUMEN_PAGOS_CONTRATO_SUBQUERY}
        ) pagos_resumen ON pagos_resumen.id_contrato = c.id_contrato
        WHERE LOWER(COALESCE(c.estado, 'activo')) IN ('activo', 'finalizado')
        ${filtroPermisos}
        AND (
            r.nombre LIKE ? 
            OR r.dpi LIKE ?
            OR r.numero_identificacion LIKE ?
            OR c.codigo_contrato LIKE ?
        )
        ORDER BY CASE WHEN c.monto_total > 0 THEN 0 ELSE 1 END, r.nombre ASC
        LIMIT 50
    `;

        const searchTerm = `%${criterio}%`;
        const queryParams = filtrarPorPermiso
            ? [idUsuario, idUsuario, searchTerm, searchTerm, searchTerm, searchTerm]
            : [searchTerm, searchTerm, searchTerm, searchTerm];

        db.query(query, queryParams, (err, result) => {
            if (err) {
                console.error("Error en la consulta:", err.message);
                return res.status(500).send("Error al consultar el cliente: " + err.message);
            }
            if (result.length === 0) return res.status(404).send("No se encontraron clientes con contratos activos bajo ese criterio.");
            
            return res.status(200).json(result);
        });
    });
});

// === OBTENER MESES PENDIENTES ===
router.get("/meses-pendientes", (req, res) => {
    const { id_contrato } = req.query;

    if (!id_contrato) {
        const hoy = new Date();
        const etiqueta = etiquetaMesDesdeFecha(new Date(hoy.getFullYear(), hoy.getMonth(), 1));
        return res.status(200).json({
            meses: [etiqueta],
            meses_detalle: [{ mes: etiqueta, numero_cuota: 1 }],
            meses_pagados: [],
            total_cuotas: 1,
            cuotas_pagadas: 0,
            cuotas_pendientes: 1,
            siguiente_mes_pendiente: etiqueta
        });
    }

    // Traer datos de contrato para calcular todos los meses cobrables del contrato
    db.query(`
        SELECT
            conv.id_convenio AS id_convenio_activo,
            conv.alcance_convenio AS convenio_alcance,
            COALESCE(conv.fecha_inicio, c.fecha_compra) AS fecha_compra,
            c.fecha_fin,
            c.fecha_firma,
            c.mes_inicio_pagos,
            c.anio_inicio_pagos,
            c.dia_inicio_pagos,
            COALESCE(c.modalidad_pago, 'financiado') AS modalidad_pago,
            COALESCE(conv.cuotas_pactadas, c.cuotas_pactadas) AS cuotas_pactadas,
            COALESCE(conv.cuotas_pactadas, c.plazo_meses, c.cuotas_pactadas) AS plazo_meses,
            CASE
                WHEN LOWER(COALESCE(conv.alcance_convenio, 'total')) = 'enganche' THEN COALESCE(conv.saldo_actual, 0)
                WHEN LOWER(COALESCE(conv.alcance_convenio, 'total')) = 'capital' THEN COALESCE(conv.saldo_actual, 0)
                WHEN conv.id_convenio IS NOT NULL THEN GREATEST(
                    COALESCE(conv.saldo_actual, 0),
                    COALESCE(c.saldo_pendiente, 0)
                )
                ELSE COALESCE(c.saldo_pendiente, c.monto_total, 0)
            END AS monto_total,
            COALESCE(conv.monto_cuota, c.monto_cuota) AS monto_cuota,
            c.enganche AS enganche,
            COALESCE(c.cuotas_pagadas, 0) AS cuotas_pagadas_manual,
            COALESCE((
                SELECT SUM(pd_enganche.subtotal)
                FROM pagos_detalle pd_enganche
                INNER JOIN pagos p_enganche ON p_enganche.id_pago = pd_enganche.id_pago
                WHERE p_enganche.id_contrato = c.id_contrato
                  AND pd_enganche.tipo_concepto = 'enganche'
                  AND NOT EXISTS (
                      SELECT 1
                      FROM facturas_historial fh_enganche
                      WHERE fh_enganche.id_pago = p_enganche.id_pago
                        AND UPPER(COALESCE(fh_enganche.estado_factura, '')) = 'ANULADA'
                        AND UPPER(COALESCE(fh_enganche.tipo_concepto, '')) = 'ENGANCHE'
                  )
            ), 0) AS enganche_pagado
        FROM contratos_residentes c
        LEFT JOIN (
            SELECT cp.id_convenio, cp.id_contrato, cp.fecha_inicio, cp.monto_original, cp.saldo_inicial, cp.saldo_actual, cp.cuotas_pactadas, cp.monto_cuota, cp.alcance_convenio
            FROM convenio_pagos cp
            INNER JOIN (
                SELECT id_contrato, MAX(id_convenio) AS ultimo_id_convenio
                FROM convenio_pagos
                WHERE LOWER(COALESCE(estado, 'activo')) IN ('activo', 'pendiente', 'incumplido')
                   OR (LOWER(COALESCE(estado, 'activo')) = 'pagado' AND LOWER(COALESCE(alcance_convenio, 'total')) <> 'enganche')
                GROUP BY id_contrato
            ) ult ON ult.ultimo_id_convenio = cp.id_convenio
        ) conv ON conv.id_contrato = c.id_contrato
        WHERE c.id_contrato = ?
    `, [id_contrato], (err, contratoResult) => {
        if (err || !contratoResult.length) {
            console.error('Error al obtener contrato:', err?.message);
            return res.status(500).send('Error al consultar el contrato');
        }

        // Calcular meses objetivo del contrato.
        // Prioridad solicitada: fecha_compra -> fecha_fin.
        // Fallback: fecha_firma + cuotas/meses transcurridos.
        const fechaCompraRaw = contratoResult[0].fecha_compra;
        const fechaFinRaw = contratoResult[0].fecha_fin;
        const fechaFirmaRaw = contratoResult[0].fecha_firma;

        const parseFechaValida = (value) => {
            const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
            const parsed = match
                ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
                : (value ? new Date(value) : null);
            return parsed instanceof Date && !Number.isNaN(parsed.getTime()) ? parsed : null;
        };

        const fechaCompra = parseFechaValida(fechaCompraRaw);
        const fechaFin = parseFechaValida(fechaFinRaw);
        const fechaFirma = parseFechaValida(fechaFirmaRaw);

        const fechaInicioBase = fechaCompra || fechaFirma || new Date();
        const hoy = new Date();
        const candidatos = [];
        const plazoMesesContrato = Number(contratoResult[0].plazo_meses || 0);
        const cuotasPactadas = Number(contratoResult[0].cuotas_pactadas || 0);
        const tieneConvenioActivo = Number(contratoResult[0].id_convenio_activo || 0) > 0;
        const engancheContrato = Number(contratoResult[0].enganche || 0);
        const enganchePagado = Number(contratoResult[0].enganche_pagado || 0);
        const cuotasBaseContrato = Number.isInteger(plazoMesesContrato) && plazoMesesContrato > 0
            ? plazoMesesContrato
            : cuotasPactadas;
        const saldoPendiente = Number(contratoResult[0].monto_total || 0);
        const montoCuota = Number(contratoResult[0].monto_cuota || 0);

        const mesInicioConfigurado = Number(contratoResult[0].mes_inicio_pagos || 0);
        const anioInicioConfigurado = Number(contratoResult[0].anio_inicio_pagos || 0);
        const diaInicioConfigurado = Math.max(1, Math.min(31, Number(contratoResult[0].dia_inicio_pagos || fechaInicioBase.getDate() || 1)));
        const inicioConfiguradoValido = Number.isInteger(mesInicioConfigurado)
            && mesInicioConfigurado >= 1 && mesInicioConfigurado <= 12
            && Number.isInteger(anioInicioConfigurado) && anioInicioConfigurado >= 1900;

        // El enganche es la cuota 0 y está anclado al mes de compra/firma, pero NO consume
        // un mes del flujo financiado: es un cargo aparte del contrato. Las cuotas
        // financiadas van 1..N desde el mes/año pactado de inicio de pagos.
        const usaCuotaCeroEnganche = engancheContrato > 0;
        const fechaInicioFinanciado = (!tieneConvenioActivo && inicioConfiguradoValido)
            ? new Date(anioInicioConfigurado, mesInicioConfigurado - 1, diaInicioConfigurado)
            : new Date(
                fechaInicioBase.getFullYear(),
                fechaInicioBase.getMonth(),
                1
            );
        let cursor = new Date(fechaInicioFinanciado.getFullYear(), fechaInicioFinanciado.getMonth(), 1);

        const fechaInicio = new Date(fechaInicioFinanciado.getFullYear(), fechaInicioFinanciado.getMonth(), 1);
        const fechaLimite = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
        const mesesTranscurridos = Math.max(
            ((fechaLimite.getFullYear() - fechaInicio.getFullYear()) * 12) +
            (fechaLimite.getMonth() - fechaInicio.getMonth()) + 1,
            1
        );

        const fechaFinMes = (fechaFin && fechaFin >= fechaInicio)
            ? new Date(fechaFin.getFullYear(), fechaFin.getMonth(), 1)
            : null;

        const candidatosMeta = [];
        const mesesRegistradosSet = new Set();

        const registrarCandidato = (fechaMes) => {
            const etiqueta = etiquetaMesDesdeFecha(fechaMes);
            if (!etiqueta || mesesRegistradosSet.has(etiqueta)) {
                return;
            }
            mesesRegistradosSet.add(etiqueta);
            candidatosMeta.push({
                mes: etiqueta,
                numero_cuota: candidatosMeta.length + 1,
                fecha: new Date(fechaMes.getFullYear(), fechaMes.getMonth(), 1)
            });
            candidatos.push(etiqueta);
        };

        // === CUOTA 0 = ENGANCHE (cargo aparte, sin mes propio en el flujo) ===
        // El flujo cobrable son exactamente las cuotas financiadas pactadas: cuota 1 en el
        // mes de inicio de pagos, cuota 2 el mes siguiente, y así hasta la cuota N. El
        // enganche se cobra como cuota 0 y se informa por separado (mes_enganche); antes se
        // registraba como un mes más del flujo y, cuando el mes de compra coincidía con el
        // mes de inicio de pagos, la deduplicación por etiqueta desplazaba todas las cuotas
        // financiadas un mes hacia adelante (se cobraba Febrero al pedir Enero).
        const mesesFlujoContrato = (Number.isInteger(cuotasBaseContrato) && cuotasBaseContrato > 0)
            ? cuotasBaseContrato
            : 0;

        if (fechaFinMes) {
            while (
                cursor <= fechaFinMes
                && (!(mesesFlujoContrato > 0) || candidatosMeta.length < mesesFlujoContrato)
            ) {
                registrarCandidato(cursor);
                cursor.setMonth(cursor.getMonth() + 1);
            }
        } else {
            // Respetar el plazo pactado del contrato. El tiempo transcurrido no puede ampliar
            // el flujo de cuotas por encima de lo acordado en el contrato, porque eso rompe la
            // conciliación de cuotas reales vs. cuotas pactadas sin tocar la configuración vigente.
            const totalMesesObjetivo = mesesFlujoContrato > 0
                ? mesesFlujoContrato
                : Math.max(mesesTranscurridos, 1);

            while (candidatosMeta.length < totalMesesObjetivo) {
                registrarCandidato(cursor);
                cursor.setMonth(cursor.getMonth() + 1);
            }
        }

        // Traer SOLO meses ya pagados exactos de esta forma: "Mes Año"
        const query = `
            SELECT DISTINCT
                pd.mes_pagado,
                COALESCE(pd.numero_cuota_afectada, 0) AS numero_cuota_afectada
            FROM pagos p
            INNER JOIN pagos_detalle pd ON p.id_pago = pd.id_pago
            WHERE p.id_contrato = ?
              AND pd.tipo_concepto = 'cuota_terreno'
              AND pd.mes_pagado IS NOT NULL
              AND pd.mes_pagado != ''
              AND NOT EXISTS (
                  SELECT 1
                  FROM facturas_historial fh
                  WHERE fh.id_pago = p.id_pago
                    AND UPPER(COALESCE(fh.estado_factura, '')) = 'ANULADA'
              )
        `;

        db.query(query, [id_contrato], (err2, result) => {
            if (err2) {
                console.error('Error al obtener meses pagados:', err2.message);
                return res.status(500).send('Error al consultar meses pendientes');
            }

            const queryMesesAnulados = `
                SELECT DISTINCT fh.mes_pagado
                FROM facturas_historial fh
                WHERE fh.id_contrato = ?
                  AND fh.estado_factura = 'ANULADA'
                  AND fh.tipo_concepto = 'cuota_terreno'
                  AND fh.mes_pagado IS NOT NULL
                  AND fh.mes_pagado != ''
            `;

            db.query(queryMesesAnulados, [id_contrato], (anulErr, anulRows) => {
                if (anulErr && String(anulErr?.code || '').toUpperCase() !== 'ER_NO_SUCH_TABLE') {
                    console.error('Error al obtener meses anulados:', anulErr.message);
                    return res.status(500).send('Error al consultar meses pendientes');
                }

                // Crear un Set con meses pagados de cuota de terreno.
                // La fuente de verdad es la cuota financiada real (numero_cuota_afectada),
                // no el mes de la factura ni el enganche. El enganche no cuenta como cuota.
                const mesesPagadosSet = new Set();
                const legacySoloMes = [];
                const mesesAnuladosSet = new Set();
                const cuotasPagadasRealPorNumero = new Set();

                const registrarMesPagado = (mesTexto, numeroCuota) => {
                    const mes = String(mesTexto || '').trim();
                    if (!mes) return;

                    const cuotaReal = Number.isInteger(Number(numeroCuota)) ? Number(numeroCuota) : 0;
                    if (cuotaReal <= 0) {
                        return;
                    }

                    const parsed = parsearEtiquetaMes(mes);
                    if (parsed instanceof Date) {
                        const etiqueta = etiquetaMesDesdeFecha(new Date(parsed.getFullYear(), parsed.getMonth(), 1));
                        cuotasPagadasRealPorNumero.add(cuotaReal);
                        mesesPagadosSet.add(etiqueta);
                        return;
                    }

                    if (parsed && Number.isInteger(parsed.indiceMes)) {
                        legacySoloMes.push(parsed.indiceMes);
                    }
                };

                (anulRows || []).forEach((row) => {
                    const bruto = String(row?.mes_pagado || '').trim();
                    if (!bruto) return;

                    const parsed = parsearEtiquetaMes(bruto);
                    if (parsed instanceof Date) {
                        mesesAnuladosSet.add(etiquetaMesDesdeFecha(new Date(parsed.getFullYear(), parsed.getMonth(), 1)));
                        return;
                    }

                    const soloMes = String(bruto).match(/^([A-Za-zÁÉÍÓÚáéíóúÑñ]+)$/);
                    if (soloMes) {
                        const idxMes = obtenerIndiceMes(soloMes[1]);
                        if (idxMes >= 0) {
                            candidatosMeta
                                .filter((item) => item.fecha.getMonth() === idxMes)
                                .forEach((item) => mesesAnuladosSet.add(item.mes));
                        }
                    }
                });

                (result || []).forEach((row) => {
                    const bruto = String(row?.mes_pagado || '').trim();
                    const cuotaAfectada = Number(row?.numero_cuota_afectada || 0);
                    if (!bruto && cuotaAfectada <= 0) return;

                    if (cuotaAfectada > 0) {
                        cuotasPagadasRealPorNumero.add(cuotaAfectada);
                        const cuotaCoincidente = candidatosMeta.find((item) => Number(item.numero_cuota) === cuotaAfectada);
                        if (cuotaCoincidente) {
                            mesesPagadosSet.add(cuotaCoincidente.mes);
                        }
                    }

                    if (bruto) {
                        registrarMesPagado(bruto, cuotaAfectada);
                    }
                });
                const mesesPagadosVivosSet = new Set(mesesPagadosSet);

                // Importante: no se debe marcar un bloque completo de meses como pagados solo porque
                // se detectó la cuota financiada más alta del historial. Eso provoca el salto artificial
                // de marzo a abril cuando solo hay una cuota real cobrada.
                // La fuente de verdad sigue siendo cada mes pagado exacto y la cuota real asociada.

                let pendientesMeta = [];
                let mesesPagadosOrdenados = [];
                let totalCuotasContrato = (Number.isInteger(cuotasPactadas) && cuotasPactadas > 0)
                    ? cuotasPactadas
                    : Math.max(candidatosMeta.length, 1);
                let cuotasPagadasContrato = 0;
                let cuotasPendientesContrato = 0;

                const cuotasRestantesPorSaldo = (montoCuota > 0 && saldoPendiente > 0)
                    ? Math.max(Math.ceil((saldoPendiente - Math.max(totalCuotasContrato - 1, 0.5)) / montoCuota), 1)
                    : 0;

                if (tieneConvenioActivo) {
                    const cuotasPendientesConvenio = Math.min(
                        Math.max(cuotasRestantesPorSaldo, 0),
                        Math.max(totalCuotasContrato, 0)
                    );
                    cuotasPagadasContrato = Math.max(totalCuotasContrato - cuotasPendientesConvenio, 0);
                    cuotasPendientesContrato = cuotasPendientesConvenio;

                    for (let indice = 0; indice < totalCuotasContrato; indice += 1) {
                        const fechaCuota = new Date(fechaInicio.getFullYear(), fechaInicio.getMonth(), 1);
                        fechaCuota.setMonth(fechaCuota.getMonth() + indice);
                        const itemMeta = {
                            mes: etiquetaMesDesdeFecha(fechaCuota),
                            numero_cuota: indice + 1,
                            fecha: new Date(fechaCuota.getFullYear(), fechaCuota.getMonth(), 1)
                        };

                        if (indice < cuotasPagadasContrato) {
                            mesesPagadosOrdenados.push(itemMeta.mes);
                        } else {
                            pendientesMeta.push(itemMeta);
                        }
                    }
                } else {
                    // Compatibilidad con datos historicos guardados solo como "Mes" sin año.
                    // Se asigna cada mes legado a la primera ocurrencia cronologica no marcada.
                    if (legacySoloMes.length) {
                        const usados = new Set(mesesPagadosSet);
                        legacySoloMes.forEach((indiceMesLegacy) => {
                            const match = candidatosMeta.find((item) => item.fecha.getMonth() === indiceMesLegacy && !usados.has(item.mes));
                            if (match) {
                                usados.add(match.mes);
                                mesesPagadosSet.add(match.mes);
                            }
                        });
                    }

                    // Una factura vigente posterior a la anulacion vuelve a pagar el mes.
                    mesesAnuladosSet.forEach((mes) => {
                        if (!mesesPagadosVivosSet.has(mes)) {
                            mesesPagadosSet.delete(mes);
                        }
                    });

                    // El detalle vivo de pagos es la fuente de verdad. No completar desde la cuota 1
                    // usando contratos_residentes.cuotas_pagadas cuando ya existe detalle, porque al
                    // anular una cuota intermedia ese contador solo conserva la cantidad y volveria a
                    // marcar como pagado el mes que acaba de ser restaurado. El contador manual queda
                    // exclusivamente como compatibilidad para contratos antiguos sin detalle.
                    const cuotasPagadasManualBruta = Math.max(Number(contratoResult[0]?.cuotas_pagadas_manual || 0), 0);
                    const cuotasPagadasHistoricas = mesesPagadosSet.size;
                    const cuotasObjetivoMinimas = cuotasPagadasHistoricas === 0
                        ? cuotasPagadasManualBruta
                        : 0;
                    if (candidatosMeta.length > 0 && cuotasObjetivoMinimas > 0) {
                        // candidatosMeta[0] ya es la cuota 1 financiada: el enganche no ocupa lugar.
                        // Un historial manual viejo no debe reabrir meses pagados si ya desaparecieron
                        // de los registros vivos del cobro, especialmente tras una anulación.
                        for (let indice = 0; indice < cuotasObjetivoMinimas; indice += 1) {
                            const cuotaHistorica = candidatosMeta[indice];
                            if (!cuotaHistorica) break;
                            if (!mesesAnuladosSet.has(cuotaHistorica.mes)) {
                                mesesPagadosSet.add(cuotaHistorica.mes);
                            }
                        }
                    }

                    // Filtrar: solo retornar meses que NO estén en pagados. El estado del
                    // enganche (cuota 0) no altera esta lista, porque su mes puede coincidir
                    // con el de la cuota 1 y esa cuota debe seguir siendo cobrable.
                    pendientesMeta = candidatosMeta.filter((item) => !mesesPagadosSet.has(item.mes));

                    // Si hay saldo pendiente, asegurar que existan meses pendientes suficientes para poder cobrar.
                    if (cuotasRestantesPorSaldo > 0 && pendientesMeta.length < cuotasRestantesPorSaldo) {
                        const pendientesSet = new Set(pendientesMeta.map((item) => item.mes));
                        const base = fechaFinMes
                            ? new Date(fechaFinMes.getFullYear(), fechaFinMes.getMonth(), 1)
                            : new Date(fechaInicio.getFullYear(), fechaInicio.getMonth(), 1);
                        let offset = fechaFinMes ? 1 : candidatos.length;

                        while (pendientesMeta.length < cuotasRestantesPorSaldo) {
                            const extra = new Date(base.getFullYear(), base.getMonth(), 1);
                            extra.setMonth(extra.getMonth() + offset);
                            const numeroCuotaExtra = obtenerNumeroCuotaDesdeFechas(fechaInicio, extra) || (candidatosMeta.length + pendientesMeta.length + 1);

                            if (mesesFlujoContrato > 0 && numeroCuotaExtra > mesesFlujoContrato) {
                                break;
                            }

                            const etiqueta = etiquetaMesDesdeFecha(extra);
                            if (!mesesPagadosSet.has(etiqueta) && !pendientesSet.has(etiqueta)) {
                                pendientesSet.add(etiqueta);
                                pendientesMeta.push({
                                    mes: etiqueta,
                                    numero_cuota: numeroCuotaExtra,
                                    fecha: new Date(extra.getFullYear(), extra.getMonth(), 1)
                                });
                            }
                            offset += 1;
                        }
                    }

                    pendientesMeta = pendientesMeta.sort((a, b) => a.fecha.getTime() - b.fecha.getTime());
                    mesesPagadosOrdenados = candidatosMeta
                        .filter((item) => mesesPagadosSet.has(item.mes))
                        .sort((a, b) => a.fecha.getTime() - b.fecha.getTime())
                        .map((item) => item.mes);

                    // candidatosMeta ya son solo cuotas financiadas (1..N): el enganche no cuenta.
                    totalCuotasContrato = (Number.isInteger(cuotasPactadas) && cuotasPactadas > 0)
                        ? cuotasPactadas
                        : Math.max(candidatosMeta.length, mesesPagadosOrdenados.length + pendientesMeta.length, 1);

                    cuotasPagadasContrato = Math.min(mesesPagadosOrdenados.length, totalCuotasContrato);
                    cuotasPendientesContrato = Math.max(totalCuotasContrato - cuotasPagadasContrato, 0);
                }

                pendientesMeta = pendientesMeta.sort((a, b) => a.fecha.getTime() - b.fecha.getTime());
                const pendientesMetaUnicas = [];
                const mesPendienteVisto = new Set();
                pendientesMeta.forEach((item) => {
                    if (mesPendienteVisto.has(item.mes)) {
                        return;
                    }
                    mesPendienteVisto.add(item.mes);
                    pendientesMetaUnicas.push(item);
                });

                // El enganche (cuota 0) está anclado al mes de compra/firma del contrato y se
                // informa por separado. No se filtra ningún mes del flujo por su estado:
                // el mes del enganche puede ser el mismo de la cuota 1 y esa cuota se cobra igual.
                const enganchePendienteContratoFinal = Math.max(engancheContrato - enganchePagado, 0);
                const mesEngancheBase = usaCuotaCeroEnganche
                    ? new Date(fechaInicioBase.getFullYear(), fechaInicioBase.getMonth(), 1)
                    : null;
                const mesEngancheContratoFinal = usaCuotaCeroEnganche && mesEngancheBase
                    ? etiquetaMesDesdeFecha(mesEngancheBase)
                    : null;

                const mesesPendientes = pendientesMetaUnicas.map((item) => item.mes);
                const mesesPendientesDetalle = pendientesMetaUnicas.map((item) => ({
                    mes: item.mes,
                    numero_cuota: item.numero_cuota,
                    es_enganche: false
                }));

                // En convenios, pendientesMeta ya contiene el calendario propio del convenio.
                // No insertar además el mes inicial del contrato original porque duplicaría la cuota.
                if (usaCuotaCeroEnganche && !tieneConvenioActivo && inicioConfiguradoValido) {
                    const mesInicioFinanciado = new Date(anioInicioConfigurado, mesInicioConfigurado - 1, 1);
                    const etiquetaInicioFinanciado = etiquetaMesDesdeFecha(mesInicioFinanciado);
                    const yaExisteMesInicioFinanciado = mesesPendientes.some((mes) => String(mes || '').trim().toLowerCase() === String(etiquetaInicioFinanciado || '').trim().toLowerCase());
                    const yaFuePagado = mesesPagadosOrdenados.some((mes) => String(mes || '').trim().toLowerCase() === String(etiquetaInicioFinanciado || '').trim().toLowerCase());
                    if (!yaExisteMesInicioFinanciado && !yaFuePagado && etiquetaInicioFinanciado) {
                        mesesPendientes.unshift(etiquetaInicioFinanciado);
                        mesesPendientesDetalle.unshift({
                            mes: etiquetaInicioFinanciado,
                            numero_cuota: 1,
                            es_enganche: false
                        });
                    }
                }

                // Si el enganche ya fue pagado, debe permanecer dentro de los meses ya cobrados.
                // No se elimina del historial de meses pagados porque eso volvía a mostrarlo como pendiente.
                return res.status(200).json({
                    meses: mesesPendientes,
                    meses_detalle: mesesPendientesDetalle,
                    meses_pagados: mesesPagadosOrdenados,
                    modalidad_pago: contratoResult[0].modalidad_pago || 'financiado',
                    id_convenio_activo: contratoResult[0].id_convenio_activo || null,
                    convenio_alcance: contratoResult[0].convenio_alcance || null,
                    total_cuotas: totalCuotasContrato,
                    cuotas_pagadas: cuotasPagadasContrato,
                    cuotas_pendientes: cuotasPendientesContrato,
                    siguiente_mes_pendiente: mesesPendientes[0] || null,
                    usa_cuota_cero_enganche: usaCuotaCeroEnganche,
                    mes_enganche: mesEngancheContratoFinal,
                    mes_inicio_pagos: mesInicioConfigurado > 0 ? mesInicioConfigurado : null,
                    anio_inicio_pagos: anioInicioConfigurado > 0 ? anioInicioConfigurado : null,
                    dia_inicio_pagos: diaInicioConfigurado > 0 ? diaInicioConfigurado : null,
                    enganche: engancheContrato,
                    enganche_pagado: enganchePagado,
                    enganche_pendiente: enganchePendienteContratoFinal
                });
            });
        });
    });
});

router.get('/servicios-contrato/:id_contrato', (req, res) => {
    const { id_contrato } = req.params;
    const mes = String(req.query?.mes || '').trim();

    if (!id_contrato) {
        return res.status(400).send('Debe proporcionar el id del contrato.');
    }

    const query = `
        SELECT DISTINCT
            base.id_servicio,
            base.nombre_servicio,
            base.monto_servicio,
            base.periodicidad,
            CASE
                WHEN ? != '' AND EXISTS (
                    SELECT 1
                    FROM pagos_detalle pd
                    INNER JOIN pagos p ON p.id_pago = pd.id_pago
                    WHERE p.id_contrato = ?
                      AND pd.tipo_concepto = 'servicio'
                      AND pd.id_concepto_servicio = base.id_servicio
                      AND pd.mes_pagado = ?
                                            AND EXISTS (
                                                    SELECT 1 FROM facturas_historial fh
                                                    WHERE fh.id_pago = p.id_pago
                                                        AND UPPER(COALESCE(fh.estado_factura, '')) = 'EMITIDA'
                      )
                                            AND NOT EXISTS (
                                                    SELECT 1 FROM facturas_historial fh_anulada
                                                    WHERE fh_anulada.id_pago = p.id_pago
                                                        AND UPPER(COALESCE(fh_anulada.estado_factura, '')) = 'ANULADA'
                                            )
                ) THEN 1
                ELSE 0
            END AS ya_pagado_mes,
            CASE
                WHEN EXISTS (
                    SELECT 1
                    FROM pagos_detalle pd
                    INNER JOIN pagos p ON p.id_pago = pd.id_pago
                    WHERE p.id_contrato = ?
                      AND pd.tipo_concepto = 'servicio'
                      AND pd.id_concepto_servicio = base.id_servicio
                                            AND EXISTS (
                                                    SELECT 1 FROM facturas_historial fh
                                                    WHERE fh.id_pago = p.id_pago
                                                        AND UPPER(COALESCE(fh.estado_factura, '')) = 'EMITIDA'
                      )
                                            AND NOT EXISTS (
                                                    SELECT 1 FROM facturas_historial fh_anulada
                                                    WHERE fh_anulada.id_pago = p.id_pago
                                                        AND UPPER(COALESCE(fh_anulada.estado_factura, '')) = 'ANULADA'
                                            )
                ) THEN 1
                ELSE 0
            END AS ya_pagado_alguna_vez
            ,CASE
                WHEN EXISTS (
                    SELECT 1
                    FROM pagos_detalle pd
                    INNER JOIN pagos p ON p.id_pago = pd.id_pago
                    INNER JOIN servicios s_pagado ON s_pagado.id_servicio = pd.id_concepto_servicio
                    WHERE p.id_contrato = ?
                      AND pd.tipo_concepto = 'servicio'
                      AND LOWER(TRIM(s_pagado.nombre_servicio)) = LOWER(TRIM(base.nombre_servicio))
                                            AND EXISTS (
                                                    SELECT 1 FROM facturas_historial fh
                                                    WHERE fh.id_pago = p.id_pago
                                                        AND UPPER(COALESCE(fh.estado_factura, '')) = 'EMITIDA'
                      )
                                            AND NOT EXISTS (
                                                    SELECT 1 FROM facturas_historial fh_anulada
                                                    WHERE fh_anulada.id_pago = p.id_pago
                                                        AND UPPER(COALESCE(fh_anulada.estado_factura, '')) = 'ANULADA'
                                            )
                ) THEN 1
                ELSE 0
            END AS ya_pagado_por_nombre
        FROM (
            SELECT
                cs.id_servicio,
                s.nombre_servicio,
                cs.monto_servicio,
                COALESCE(s.periodicidad, 'mensual') AS periodicidad
            FROM contratos_servicios cs
            INNER JOIN servicios s ON s.id_servicio = cs.id_servicio
            WHERE cs.id_contrato = ?
              AND cs.estado = 'activo'
              AND s.estado = 'activo'

            UNION

            SELECT
                ps.id_servicio,
                s.nombre_servicio,
                ps.monto_servicio,
                COALESCE(s.periodicidad, 'mensual') AS periodicidad
            FROM contratos_residentes c
            INNER JOIN proyecto_servicios ps ON ps.id_proyecto = c.id_proyecto
            INNER JOIN servicios s ON s.id_servicio = ps.id_servicio
            WHERE c.id_contrato = ?
              AND ps.estado = 'activo'
              AND s.estado = 'activo'
        ) AS base
        ORDER BY base.nombre_servicio ASC
    `;

    db.query(query, [mes, id_contrato, mes, id_contrato, id_contrato, id_contrato, id_contrato], (err, rows) => {
        if (err) {
            console.error('Error al obtener servicios del contrato:', err.message);
            return res.status(500).send('Error al obtener servicios del contrato.');
        }

        const serviciosBase = (rows || [])
            .map((row) => {
                const nombreServicio = String(row.nombre_servicio || '').trim();
                const periodicidad = String(row.periodicidad || 'mensual').trim().toLowerCase();
                const esCobroUnico = esServicioCobroUnico(periodicidad, nombreServicio);
                const yaPagadoAlgunaVez = Number(row.ya_pagado_alguna_vez || 0) === 1;
                const yaPagadoPorNombre = Number(row.ya_pagado_por_nombre || 0) === 1;
                const solventeContrato = yaPagadoAlgunaVez || yaPagadoPorNombre;

                return {
                    id_servicio: Number(row.id_servicio),
                    nombre_servicio: nombreServicio,
                    costo_servicio: Number(row.monto_servicio || 0),
                    periodicidad,
                    es_extraordinario: false,
                    id_pago_extra: null,
                    es_cobro_unico: esCobroUnico,
                    ya_pagado_mes: esCobroUnico ? solventeContrato : Number(row.ya_pagado_mes || 0) === 1,
                    ya_pagado_alguna_vez: solventeContrato
                };
            })
            .filter((servicio) => !(servicio.es_cobro_unico && servicio.ya_pagado_alguna_vez));

        const extrasQuery = `
            SELECT id_pago_extra, concepto, monto
            FROM pagos_extraordinarios
            WHERE id_contrato = ?
              AND LOWER(COALESCE(estado, 'pendiente')) = 'pendiente'
            ORDER BY id_pago_extra ASC
        `;

        db.query(extrasQuery, [id_contrato], (extraErr, extraRows) => {
            if (extraErr) {
                console.error('Error al obtener cargos extraordinarios pendientes:', extraErr.message);
                return res.status(500).send('Error al obtener cargos extraordinarios pendientes.');
            }

            const serviciosExtra = (extraRows || []).map((extra) => ({
                id_servicio: -Number(extra.id_pago_extra || 0),
                nombre_servicio: `Cargo extraordinario: ${String(extra.concepto || 'Concepto').trim()}`,
                costo_servicio: Number(extra.monto || 0),
                periodicidad: 'unico',
                es_extraordinario: true,
                id_pago_extra: Number(extra.id_pago_extra || 0),
                es_cobro_unico: true,
                ya_pagado_mes: false,
                ya_pagado_alguna_vez: false
            })).filter((item) => Number.isFinite(item.costo_servicio) && item.costo_servicio > 0);

            return res.status(200).json({
                id_contrato: Number(id_contrato),
                mes_consulta: mes,
                servicios: [...serviciosBase, ...serviciosExtra]
            });
        });
    });
});

router.get('/moras-pendientes/:id_contrato', (req, res) => {
    const idContrato = Number(req.params.id_contrato || 0);

    if (!Number.isInteger(idContrato) || idContrato <= 0) {
        return res.status(400).send({ message: 'ID de contrato invalido.' });
    }

    const sql = `
                SELECT m.id_morosidad,
                             m.id_contrato,
                             m.mes_atrasado,
                             m.dias_retraso,
                             CASE
                                     WHEN COALESCE(c.mora, 0) > 0 THEN COALESCE(c.mora, 0)
                                     ELSE m.monto_mora
                             END AS monto_mora,
                                 m.estado,
                                 COALESCE(vp.fecha_compra, c.fecha_compra, c.fecha_firma) AS fecha_contrato,
                                 COALESCE(c.dia_pago_limite, 5) AS dias_gracia,
                                 c.mes_inicio_pagos,
                                 c.anio_inicio_pagos,
                                 c.dia_inicio_pagos
                FROM morosidad m
                INNER JOIN contratos_residentes c ON c.id_contrato = m.id_contrato
                LEFT JOIN (
                    SELECT id_contrato, MAX(fecha_compra) AS fecha_compra
                    FROM ventas_propiedad
                    GROUP BY id_contrato
                ) vp ON vp.id_contrato = c.id_contrato
                WHERE m.id_contrato = ?
                    AND LOWER(TRIM(COALESCE(m.estado, 'pendiente'))) = 'pendiente'
                    AND m.id_morosidad = (SELECT MAX(m2.id_morosidad) FROM morosidad m2 WHERE m2.id_contrato = m.id_contrato AND LOWER(TRIM(m2.mes_atrasado)) = LOWER(TRIM(m.mes_atrasado)))
                    AND NOT EXISTS (
                        SELECT 1
                        FROM pagos p_mora
                        INNER JOIN pagos_detalle pd_mora ON pd_mora.id_pago = p_mora.id_pago
                        WHERE p_mora.id_contrato = m.id_contrato
                          AND pd_mora.tipo_concepto = 'mora'
                          AND LOWER(TRIM(COALESCE(pd_mora.mes_pagado, ''))) = LOWER(TRIM(COALESCE(m.mes_atrasado, '')))
                          AND NOT EXISTS (
                              SELECT 1
                              FROM facturas_historial fh_mora
                              WHERE fh_mora.id_pago = p_mora.id_pago
                                AND UPPER(TRIM(COALESCE(fh_mora.estado_factura, ''))) = 'ANULADA'
                          )
                    )
        ORDER BY m.id_morosidad ASC
    `;

    db.query(sql, [idContrato], (err, rows) => {
        if (err) {
            if (String(err?.code || '').toUpperCase() === 'ER_NO_SUCH_TABLE') {
                return res.status(200).json({ id_contrato: idContrato, total_mora_pendiente: 0, moras: [] });
            }
            console.error('Error al obtener moras pendientes del contrato:', err.message);
            return res.status(500).send({ message: 'No se pudieron obtener las moras pendientes.' });
        }

        const morasValidas = (rows || [])
        .filter((row) => esMoraContractualVencida(
            row.mes_atrasado,
            row.fecha_contrato,
            row.dias_gracia,
            row.mes_inicio_pagos,
            row.anio_inicio_pagos,
            row.dia_inicio_pagos
        ))
        .map((row) => ({
            id_morosidad: Number(row.id_morosidad || 0),
            id_contrato: Number(row.id_contrato || 0),
            mes_atrasado: String(row.mes_atrasado || ''),
            dias_retraso: Number(row.dias_retraso || 0),
            monto_mora: Number(row.monto_mora || 0),
            estado: String(row.estado || 'pendiente')
        }));

        // Una mora contractual se cobra una sola vez por mes. Bases historicas pueden
        // contener mas de un registro pendiente para la misma etiqueta de mes.
        const morasPorMes = new Map();
        morasValidas.forEach((mora) => {
            const claveMes = normalizeText(String(mora.mes_atrasado || '').replace(/\s+/g, ' ').trim());
            if (!claveMes) return;
            const existente = morasPorMes.get(claveMes);
            if (!existente || Number(mora.id_morosidad || 0) < Number(existente.id_morosidad || 0)) {
                morasPorMes.set(claveMes, mora);
            }
        });
        const moras = Array.from(morasPorMes.values());

        const totalMoraPendiente = moras.reduce((sum, mora) => sum + Number(mora.monto_mora || 0), 0);

        return res.status(200).json({
            id_contrato: idContrato,
            total_mora_pendiente: Number(totalMoraPendiente.toFixed(2)),
            moras
        });
    });
});

router.get('/moras-exoneradas/:id_contrato', (req, res) => {
    db.query(
        `SELECT id_exoneracion, id_morosidad, mes_atrasado, monto_exonerado, estado,
                fecha_exoneracion, fecha_restablecimiento
         FROM morosidad_exoneraciones WHERE id_contrato = ?
         ORDER BY fecha_exoneracion DESC, id_exoneracion DESC`,
        [req.params.id_contrato],
        (err, rows) => err
            ? res.status(500).send('No se pudo consultar el historial de exoneraciones.')
            : res.status(200).json({ exoneraciones: rows || [] })
    );
});

router.post('/exonerar-moras', (req, res) => {
    const idContrato = Number(req.body?.id_contrato || 0);
    const idUsuario = Number(req.body?.id_usuario || 0) || null;
    const motivo = String(req.body?.motivo || '').trim().slice(0, 500) || null;
    const moras = (Array.isArray(req.body?.moras) ? req.body.moras : []).map((mora) => ({
        id: Number(mora?.id_morosidad || 0),
        mes: String(mora?.mes_atrasado || '').trim(),
        monto: Math.max(Number(mora?.monto_mora || 0), 0)
    })).filter((mora) => mora.mes && mora.monto > 0);
    if (!idContrato || !moras.length) return res.status(400).send('Seleccione al menos una mora válida para exonerar.');

    db.beginTransaction((txErr) => {
        if (txErr) return res.status(500).send('No se pudo iniciar la exoneración.');
        const condiciones = moras.map(() => '(id_morosidad = ? OR LOWER(TRIM(mes_atrasado)) = ?)').join(' OR ');
        const params = [idContrato, ...moras.flatMap((mora) => [mora.id || -1, mora.mes.toLowerCase()])];
        db.query(`UPDATE morosidad SET estado = 'anulado' WHERE id_contrato = ? AND LOWER(TRIM(COALESCE(estado, 'pendiente'))) = 'pendiente' AND (${condiciones})`, params, (updErr) => {
            if (updErr) return db.rollback(() => res.status(500).send('No se pudo actualizar la mora exonerada.'));
            const values = moras.map((mora) => [idContrato, mora.id || null, idUsuario, mora.mes, mora.monto, 'EXONERADA', motivo]);
            db.query('INSERT INTO morosidad_exoneraciones (id_contrato, id_morosidad, id_usuario, mes_atrasado, monto_exonerado, estado, motivo) VALUES ?', [values], (insErr) => {
                if (insErr) return db.rollback(() => res.status(500).send('No se pudo guardar el historial de exoneración.'));
                db.commit((commitErr) => commitErr
                    ? db.rollback(() => res.status(500).send('No se pudo confirmar la exoneración.'))
                    : res.status(200).json({ success: true }));
            });
        });
    });
});

router.post('/restablecer-exoneracion', (req, res) => {
    const idExoneracion = Number(req.body?.id_exoneracion || 0);
    const idUsuario = Number(req.body?.id_usuario || 0) || null;
    if (!idExoneracion) return res.status(400).send('Exoneración inválida.');
    db.query("SELECT * FROM morosidad_exoneraciones WHERE id_exoneracion = ? AND estado = 'EXONERADA' LIMIT 1", [idExoneracion], (findErr, rows) => {
        if (findErr || !rows?.length) return res.status(404).send('La exoneración ya fue restablecida o no existe.');
        const item = rows[0];
        db.beginTransaction((txErr) => {
            if (txErr) return res.status(500).send('No se pudo iniciar el restablecimiento.');
            db.query(`UPDATE morosidad SET estado = 'pendiente' WHERE id_contrato = ? AND (id_morosidad = ? OR LOWER(TRIM(mes_atrasado)) = ?)`, [item.id_contrato, item.id_morosidad || -1, String(item.mes_atrasado).toLowerCase()], (updErr) => {
                if (updErr) return db.rollback(() => res.status(500).send('No se pudo restablecer la mora.'));
                db.query("UPDATE morosidad_exoneraciones SET estado = 'RESTABLECIDA', fecha_restablecimiento = NOW(), id_usuario_restablece = ? WHERE id_exoneracion = ?", [idUsuario, idExoneracion], (histErr) => {
                    if (histErr) return db.rollback(() => res.status(500).send('No se pudo actualizar el historial.'));
                    db.commit((commitErr) => commitErr
                        ? db.rollback(() => res.status(500).send('No se pudo confirmar el restablecimiento.'))
                        : res.status(200).json({ success: true }));
                });
            });
        });
    });
});

const bloquearCobroSiExisteMora = (req, res, next) => {
    const idContrato = Number(req.body?.id_contrato || 0);
    const idUsuario = Number(req.body?.id_usuario || 0);
    if (!idContrato || !idUsuario) return next();

    obtenerContextoPermisosCaja(idUsuario, (rolErr, contextoRol) => {
        if (rolErr) return res.status(500).send('No se pudo validar el rol para revisar la mora.');
        if (contextoRol?.esJuridico) return next();

        {
            const sqlMora = `
                SELECT m.id_morosidad, m.mes_atrasado,
                       CASE WHEN COALESCE(c.mora, 0) > 0 THEN c.mora ELSE m.monto_mora END AS monto_mora,
                       COALESCE(vp.fecha_compra, c.fecha_compra, c.fecha_firma) AS fecha_contrato,
                       COALESCE(c.dia_pago_limite, 5) AS dias_gracia,
                       c.mes_inicio_pagos, c.anio_inicio_pagos, c.dia_inicio_pagos
                FROM morosidad m
                INNER JOIN contratos_residentes c ON c.id_contrato = m.id_contrato
                LEFT JOIN (
                    SELECT id_contrato, MAX(fecha_compra) AS fecha_compra
                    FROM ventas_propiedad
                    GROUP BY id_contrato
                ) vp ON vp.id_contrato = c.id_contrato
                WHERE m.id_contrato = ?
                  AND LOWER(TRIM(COALESCE(m.estado, 'pendiente'))) = 'pendiente'
                    AND m.id_morosidad = (SELECT MAX(m2.id_morosidad) FROM morosidad m2 WHERE m2.id_contrato = m.id_contrato AND LOWER(TRIM(m2.mes_atrasado)) = LOWER(TRIM(m.mes_atrasado)))
                  AND NOT EXISTS (
                      SELECT 1 FROM pagos p_mora
                      INNER JOIN pagos_detalle pd_mora ON pd_mora.id_pago = p_mora.id_pago
                      WHERE p_mora.id_contrato = m.id_contrato
                        AND pd_mora.tipo_concepto = 'mora'
                        AND LOWER(TRIM(COALESCE(pd_mora.mes_pagado, ''))) = LOWER(TRIM(COALESCE(m.mes_atrasado, '')))
                        AND NOT EXISTS (
                            SELECT 1 FROM facturas_historial fh_mora
                            WHERE fh_mora.id_pago = p_mora.id_pago
                              AND UPPER(TRIM(COALESCE(fh_mora.estado_factura, ''))) = 'ANULADA'
                        )
                  )
            `;
            db.query(sqlMora, [idContrato], (moraErr, moraRows) => {
                if (moraErr) {
                    if (String(moraErr?.code || '').toUpperCase() === 'ER_NO_SUCH_TABLE') return next();
                    return res.status(500).send('No se pudo validar la mora pendiente del cliente.');
                }
                // Mismo criterio que /moras-pendientes: solo mora vencida, una por mes.
                const morasPorMes = new Map();
                (moraRows || []).forEach((row) => {
                    if (!esMoraContractualVencida(row.mes_atrasado, row.fecha_contrato, row.dias_gracia, row.mes_inicio_pagos, row.anio_inicio_pagos, row.dia_inicio_pagos)) return;
                    const clave = normalizeText(String(row.mes_atrasado || '').replace(/\s+/g, ' ').trim());
                    if (!morasPorMes.has(clave)) morasPorMes.set(clave, Number(row.monto_mora || 0));
                });
                const totalMora = Array.from(morasPorMes.values()).reduce((sum, monto) => sum + monto, 0);
                if (totalMora > 0) {
                    return res.status(409).send({
                        code: 'CLIENTE_CON_MORA',
                        total_mora: Number(totalMora.toFixed(2)),
                        message: `Cobro bloqueado: el cliente tiene mora pendiente por Q${totalMora.toFixed(2)}. Debe abocarse al departamento Jurídico para que la mora sea cobrada o exonerada antes de realizar otro cobro.`
                    });
                }
                return next();
            });
        }
    });
};

// === PROCESAR COBRO ===
router.post("/procesar-pago", bloquearCobroSiExisteMora, (req, res) => {
    const { 
        id_residente, id_contrato, id_tipo_contrato, id_usuario,
        monto_pagar, monto_terreno_pagar, monto_enganche_pagar, monto_abono_capital, monto_interes, monto_mora, metodo_pago, no_referencia, banco_pago, fecha_operacion, boleta_referencia, observaciones,
        mes_pagado, meses_pagados, numero_cuota, servicios_pagados, moras_aplicadas, moras_exoneradas, rol_cobro,
        id_cobro_asignado
    } = req.body;
    const idCobroAsignado = Number(id_cobro_asignado || 0);
    if (id_cobro_asignado != null && id_cobro_asignado !== '' && (!Number.isInteger(idCobroAsignado) || idCobroAsignado <= 0)) {
        return res.status(400).send('El cobro asignado enviado a Caja no es válido.');
    }

    // Normalizar etiquetas de mes preservando el año enviado por la UI.
    // Si llega un mes sin año (dato legacy), se mantiene para no inventar años incorrectos.
    const normalizarMeses = (meses) => {
        return (meses || [])
            .map((mes) => String(mes || '').trim().replace(/\s+/g, ' '))
            .filter(Boolean)
            .map((mes) => {
                const parsed = parsearEtiquetaMes(mes);
                if (parsed instanceof Date) {
                    return etiquetaMesDesdeFecha(new Date(parsed.getFullYear(), parsed.getMonth(), 1));
                }

                const soloMes = String(mes || '').match(/^([A-Za-zÁÉÍÓÚáéíóúÑñ]+)$/);
                if (soloMes) {
                    const idx = obtenerIndiceMes(soloMes[1]);
                    return idx >= 0 ? NOMBRES_MESES[idx] : mes;
                }

                return mes;
            });
    };

    const ordenarMesesCronologicos = (mesesLista = []) => {
        return [...mesesLista].sort((a, b) => {
            const aParse = parsearEtiquetaMes(a);
            const bParse = parsearEtiquetaMes(b);

            if (aParse instanceof Date && bParse instanceof Date) {
                return aParse.getTime() - bParse.getTime();
            }

            if (aParse instanceof Date) return -1;
            if (bParse instanceof Date) return 1;
            return String(a || '').localeCompare(String(b || ''), 'es');
        });
    };

    const meses = Array.isArray(meses_pagados) && meses_pagados.length ? meses_pagados : (mes_pagado ? [mes_pagado] : []);
    const mesesAProcesar = ordenarMesesCronologicos(normalizarMeses(meses.length ? meses : []));
    const cantidadMeses = Math.max(mesesAProcesar.length, 1);

    let serviciosSolicitados = Array.isArray(servicios_pagados)
        ? servicios_pagados
            .map((item) => ({
                id_servicio: Number(item?.id_servicio),
                id_pago_extra: Number(item?.id_pago_extra || 0),
                es_extraordinario: Boolean(item?.es_extraordinario),
                subtotal: Number(item?.subtotal),
                nombre_servicio: String(item?.nombre_servicio || '').trim(),
                periodicidad: String(item?.periodicidad || '').trim().toLowerCase(),
                es_cobro_unico: Boolean(item?.es_cobro_unico) || esServicioCobroUnico(item?.periodicidad || '', item?.nombre_servicio || '')
            }))
            .filter((item) => {
                if (!Number.isFinite(item.subtotal) || item.subtotal <= 0) {
                    return false;
                }

                if (item.es_extraordinario && Number.isInteger(item.id_pago_extra) && item.id_pago_extra > 0) {
                    return true;
                }

                return Number.isInteger(item.id_servicio) && item.id_servicio > 0;
            })
        : [];

    const morasAplicadasNormalizadas = Array.isArray(moras_aplicadas)
        ? moras_aplicadas
            .map((item) => ({
                id_morosidad: Number(item?.id_morosidad || 0),
                mes_atrasado: String(item?.mes_atrasado || '').trim(),
                monto_mora: Number(item?.monto_mora || 0)
            }))
            .filter((item) => Number.isFinite(item.monto_mora) && item.monto_mora > 0)
            .filter((item) => {
                const mes = String(item?.mes_atrasado || '').trim();
                // Solo acepta meses vencidos y registros persistidos como pendientes.
                // Las moras pagadas, anuladas o re-generadas por edición de contrato nunca deben
                // re-aplicarse en un nuevo cobro.
                return !mes || esMesVencidoParaMora(mes);
            })
        : [];

    const morasAplicadasPorMes = new Map();
    morasAplicadasNormalizadas.forEach((mora) => {
        const claveMes = normalizeText(String(mora.mes_atrasado || '').replace(/\s+/g, ' ').trim())
            || `id:${Number(mora.id_morosidad || 0)}`;
        if (!morasAplicadasPorMes.has(claveMes)) {
            morasAplicadasPorMes.set(claveMes, mora);
        }
    });
    const morasAplicadas = Array.from(morasAplicadasPorMes.values());

    // Acepta arreglo de strings (formato legado) u objetos { id_morosidad, mes_atrasado }.
    const morasExoneradasNormalizadas = (Array.isArray(moras_exoneradas) ? moras_exoneradas : [])
        .map((item) => ({
            id_morosidad: Number(item?.id_morosidad || 0),
            mes_atrasado: String(typeof item === 'string' ? item : (item?.mes_atrasado || '')).trim(),
            monto_mora: Math.max(Number(typeof item === 'string' ? 0 : (item?.monto_mora || 0)), 0)
        }))
        .filter((item) => item.mes_atrasado);
    const morasExoneradas = [...new Set(morasExoneradasNormalizadas.map((item) => item.mes_atrasado))];
    const idsMorasExoneradas = [...new Set(
        morasExoneradasNormalizadas
            .map((item) => item.id_morosidad)
            .filter((id) => Number.isInteger(id) && id > 0)
    )];

    const moraTotalSeleccionada = parseFloat(
        morasAplicadas.reduce((sum, item) => sum + Number(item?.monto_mora || 0), 0).toFixed(2)
    );

    let serviciosMesInicial = [];

    const montoSolicitado = parseFloat(monto_pagar || 0);
    const montoTerrenoSolicitado = parseFloat(monto_terreno_pagar);
    const montoEngancheSolicitado = parseFloat(monto_enganche_pagar || 0);
    const montoAbonoCapitalSolicitado = parseFloat(monto_abono_capital || 0);
    const montoInteresSolicitado = parseFloat(monto_interes || 0);
    const metodoPagoNormalizado = normalizeText(metodo_pago || '');
    const esPagoBancario = metodoPagoNormalizado.includes('deposit') || metodoPagoNormalizado.includes('transfer') || metodoPagoNormalizado.includes('cheque');
    if (esPagoBancario && (!String(banco_pago || '').trim() || !String(fecha_operacion || '').trim() || !String(boleta_referencia || no_referencia || '').trim())) {
        return res.status(400).send('Para depósito, transferencia o cheque de caja debes indicar banco, fecha de operación y número de referencia, boleta o cheque.');
    }
    const montoTerrenoTotalBase = Number.isFinite(montoTerrenoSolicitado)
        ? parseFloat(Math.max(montoTerrenoSolicitado, 0).toFixed(2))
        : parseFloat(Math.max((Number.isFinite(montoSolicitado) ? montoSolicitado : 0), 0).toFixed(2));

    let montoTerrenoTotal = montoTerrenoTotalBase;
    let montoServiciosMensual = 0;
    let montoServiciosMesInicial = 0;
    let montoServiciosTotal = 0;
    let montoEngancheTotal = Number.isFinite(montoEngancheSolicitado)
        ? parseFloat(Math.max(montoEngancheSolicitado, 0).toFixed(2))
        : 0;
    let montoAbonoCapitalTotal = Number.isFinite(montoAbonoCapitalSolicitado)
        ? parseFloat(Math.max(montoAbonoCapitalSolicitado, 0).toFixed(2))
        : 0;
    let montoPrincipalTotal = 0;
    let montoInteresTotal = 0;
    let montoPorMesTerreno = 0;
    let ivaTotal = 0;
    let ivaPorMes = 0;

    const recalcularTotales = () => {
        const serviciosMensuales = serviciosSolicitados.filter((item) => !item.es_cobro_unico);
        const serviciosUnicos = serviciosSolicitados.filter((item) => item.es_cobro_unico);

        montoServiciosMensual = serviciosMensuales.reduce((sum, item) => sum + Number(item?.subtotal || 0), 0);
        const montoServiciosUnicos = serviciosUnicos.reduce((sum, item) => sum + Number(item?.subtotal || 0), 0);
        montoServiciosMesInicial = serviciosMesInicial.reduce((sum, item) => sum + Number(item?.subtotal || 0), 0);
        const periodosServicios = cantidadMeses;
        montoServiciosTotal = parseFloat(((montoServiciosMensual * periodosServicios) + montoServiciosUnicos + montoServiciosMesInicial).toFixed(2));

        if (!Number.isFinite(montoTerrenoSolicitado)) {
            montoTerrenoTotal = parseFloat(Math.max((Number.isFinite(montoSolicitado) ? montoSolicitado : 0) - montoServiciosTotal, 0).toFixed(2));
        }

        montoPrincipalTotal = parseFloat((montoTerrenoTotal + montoServiciosTotal + montoEngancheTotal + montoAbonoCapitalTotal).toFixed(2));
        montoPorMesTerreno = parseFloat((montoTerrenoTotal / cantidadMeses).toFixed(2));
        ivaTotal = 0;
        ivaPorMes = 0;
    };

    recalcularTotales();

    const numero_recibo = "REC-" + Math.floor(100000 + Math.random() * 900000);

    if (!id_contrato || !id_residente) {
        return res.status(400).send('Datos incompletos para procesar el cobro.');
    }

    const totalConceptosCobrables = Number(montoPrincipalTotal || 0) + Number(moraTotalSeleccionada || 0);
    if (!Number.isFinite(totalConceptosCobrables) || totalConceptosCobrables <= 0) {
        return res.status(400).send('Debe cobrar al menos un concepto valido (terreno, servicios, cargos extraordinarios o mora).');
    }

    resolverIdUsuarioValido(id_usuario, (usuarioErr, idUsuarioSeguro) => {
        if (usuarioErr) {
            return res.status(500).send('Error validando usuario que procesa el cobro.');
        }
        if (!idUsuarioSeguro) {
            return res.status(400).send('No hay usuarios registrados para asociar el cobro. Crea al menos un usuario activo.');
        }

        obtenerContextoPermisosCaja(idUsuarioSeguro, (rolErr, contextoRol) => {
            if (rolErr) {
                return res.status(500).send('Error validando el rol del usuario que procesa el cobro.');
            }

            const montoServiciosSolicitado = serviciosSolicitados.reduce((total, servicio) => total + Number(servicio.subtotal || 0), 0);
            const tieneMoraSolicitada = moraTotalSeleccionada > 0;
            const tieneTerrenoSolicitado = montoTerrenoTotalBase > 0;
            const tieneEngancheSolicitado = montoEngancheSolicitado > 0 || montoAbonoCapitalSolicitado > 0;
            const tieneInteresSolicitado = montoInteresSolicitado > 0;

            if (contextoRol?.esJuridico && !contextoRol?.esAdminOGerente) {
                if (tieneTerrenoSolicitado || tieneEngancheSolicitado || tieneInteresSolicitado) {
                    return res.status(403).send('El rol Jurídico solo puede cobrar servicios, cargos extraordinarios y mora.');
                }
                if (montoServiciosSolicitado <= 0 && !tieneMoraSolicitada) {
                    return res.status(403).send('El rol Jurídico debe seleccionar al menos un servicio, cargo extraordinario o mora.');
                }
            }

            if (morasExoneradas.length && !contextoRol?.esJuridico && !contextoRol?.esAdminOGerente) {
                return res.status(403).send('Solo el rol Jurídico puede exonerar mora en una factura.');
            }

            if (contextoRol?.esGestorCobros && !contextoRol?.esAdminOGerente) {
                if (montoServiciosSolicitado > 0 || tieneMoraSolicitada || montoAbonoCapitalSolicitado > 0) {
                    return res.status(403).send('El rol Gestor de Cobros solo puede cobrar enganche y cuotas financiadas.');
                }
                if (!tieneTerrenoSolicitado && montoEngancheSolicitado <= 0 && montoInteresSolicitado <= 0) {
                    return res.status(403).send('El rol Gestor de Cobros debe seleccionar un enganche o una cuota financiada.');
                }
            }

        db.beginTransaction((err) => {
            if (err) return res.status(500).send("Error de transacción.");

            const sqlContratoCobro = `
                SELECT
                    c.monto_total AS monto_total,
                    COALESCE(c.modalidad_pago, 'financiado') AS modalidad_pago,
                    COALESCE(conv.saldo_actual, c.saldo_pendiente, c.monto_total) AS saldo_pendiente,
                    CASE
                        WHEN LOWER(COALESCE(conv.alcance_convenio, '')) = 'capital' THEN COALESCE(NULLIF(conv.saldo_inicial, 0), conv.monto_original)
                        ELSE COALESCE(conv.monto_original, c.monto_total)
                    END AS monto_total_original,
                    c.enganche,
                    COALESCE((
                        SELECT SUM(pd_capital.subtotal)
                        FROM pagos_detalle pd_capital
                        INNER JOIN pagos p_capital ON p_capital.id_pago = pd_capital.id_pago
                        WHERE p_capital.id_contrato = c.id_contrato
                          AND pd_capital.tipo_concepto IN ('cuota_terreno', 'interes', 'abono_capital')
                    ), 0) AS capital_pagado_total,
                    COALESCE((
                        SELECT SUM(pd_enganche.subtotal)
                        FROM pagos_detalle pd_enganche
                        INNER JOIN pagos p_enganche ON p_enganche.id_pago = pd_enganche.id_pago
                        WHERE p_enganche.id_contrato = c.id_contrato
                          AND pd_enganche.tipo_concepto = 'enganche'
                    ), 0) AS enganche_pagado,
                                        COALESCE((
                                                SELECT COUNT(DISTINCT CASE
                                                    WHEN COALESCE(pd_cuota.numero_cuota_afectada, 0) > 0 THEN pd_cuota.numero_cuota_afectada
                                                    ELSE NULL
                                                END)
                                                FROM pagos_detalle pd_cuota
                                                INNER JOIN pagos p_cuota ON p_cuota.id_pago = pd_cuota.id_pago
                                                WHERE p_cuota.id_contrato = c.id_contrato
                                                    AND pd_cuota.tipo_concepto = 'cuota_terreno'
                                        ), 0) AS cuotas_pagadas_registradas,
                    GREATEST(
                        COALESCE(c.cuotas_pagadas, 0),
                        COALESCE((
                            SELECT MAX(CASE
                                WHEN COALESCE(pd_cuota.numero_cuota_afectada, 0) > 0 THEN pd_cuota.numero_cuota_afectada
                                ELSE NULL
                            END)
                            FROM pagos_detalle pd_cuota
                            INNER JOIN pagos p_cuota ON p_cuota.id_pago = pd_cuota.id_pago
                            WHERE p_cuota.id_contrato = c.id_contrato
                              AND pd_cuota.tipo_concepto = 'cuota_terreno'
                        ), 0)
                    ) AS cuotas_pagadas,
                    COALESCE(conv.fecha_inicio, c.fecha_compra) AS fecha_compra,
                    c.fecha_firma,
                    c.mes_inicio_pagos,
                    c.anio_inicio_pagos,
                    c.dia_inicio_pagos,
                    COALESCE(conv.cuotas_pactadas, c.cuotas_pactadas) AS cuotas_pactadas,
                    COALESCE(conv.cuotas_pactadas, c.plazo_meses, c.cuotas_pactadas) AS plazo_meses,
                    COALESCE(conv.monto_cuota, c.monto_cuota) AS monto_cuota,
                    c.interes_porcentaje,
                    conv.id_convenio AS id_convenio_activo,
                    conv.alcance_convenio AS convenio_alcance,
                    c.id_proyecto,
                    COALESCE(c.id_empresa_marca, r.id_empresa) AS id_empresa_facturacion
                FROM contratos_residentes c
                LEFT JOIN residentes r ON r.id_residente = c.id_residente
                LEFT JOIN (
                    SELECT cp.id_convenio, cp.id_contrato, cp.fecha_inicio, cp.monto_original, cp.saldo_inicial, cp.saldo_actual, cp.cuotas_pactadas, cp.monto_cuota, cp.alcance_convenio
                    FROM convenio_pagos cp
                    INNER JOIN (
                        SELECT id_contrato, MAX(id_convenio) AS ultimo_id_convenio
                        FROM convenio_pagos
                        WHERE LOWER(COALESCE(estado, 'activo')) IN ('activo', 'pendiente', 'incumplido')
                           OR (LOWER(COALESCE(estado, 'activo')) = 'pagado' AND LOWER(COALESCE(alcance_convenio, 'total')) <> 'enganche')
                        GROUP BY id_contrato
                    ) ult ON ult.ultimo_id_convenio = cp.id_convenio
                ) conv ON conv.id_contrato = c.id_contrato
                WHERE c.id_contrato = ?
                LIMIT 1
            `;

            db.query(sqlContratoCobro, [id_contrato], (saldoErr, saldoRows) => {
            if (saldoErr) {
                return db.rollback(() => res.status(500).send('Error al validar saldo pendiente: ' + saldoErr.message));
            }

            if (!saldoRows || !saldoRows.length) {
                return db.rollback(() => res.status(404).send('No se encontró el contrato para aplicar el cobro.'));
            }

            const idProyectoContrato = Number(saldoRows[0]?.id_proyecto || 0);
            const idEmpresaFacturacionContrato = Number(saldoRows[0]?.id_empresa_facturacion || 0);

            if (!contextoRol?.esJuridico && (!Number.isInteger(idProyectoContrato) || idProyectoContrato <= 0 || !Number.isInteger(idEmpresaFacturacionContrato) || idEmpresaFacturacionContrato <= 0)) {
                return db.rollback(() => res.status(400).send('No se puede generar cobro: el contrato no tiene empresa y/o proyecto asignado.'));
            }

                        const bypassPermisoJuridico = (contextoRol?.esJuridico && !contextoRol?.esGestorCobros) ? 1 : 0;
                        const sqlPermisoCobroContrato = `
                                SELECT 1
                                FROM contratos_residentes c
                                LEFT JOIN residentes r ON r.id_residente = c.id_residente
                                LEFT JOIN proyecto p ON p.id_proyecto = c.id_proyecto
                                WHERE c.id_contrato = ?
                                    AND (
                                        ? = 1
                                        OR (
                                            COALESCE(c.id_proyecto, 0) > 0
                                            AND COALESCE(c.id_empresa_marca, r.id_empresa, 0) > 0
                                            AND COALESCE(p.id_empresa, COALESCE(c.id_empresa_marca, r.id_empresa)) = COALESCE(c.id_empresa_marca, r.id_empresa)
                                            AND (
                                                ? = 1
                                                OR EXISTS (
                                                SELECT 1
                                                FROM asignar_correlativos ac
                                                INNER JOIN resoluciones_facturas rf_ac ON rf_ac.id_resolucion = ac.id_resolucion
                                                WHERE ac.id_usuario = ?
                                                    AND ac.estado = 'activo'
                                                    AND COALESCE(ac.correlativo_actual, ac.correlativo_inicio) <= ac.correlativo_fin
                                                    AND LOWER(TRIM(COALESCE(rf_ac.estado, 'activo'))) = 'activo'
                                                    AND EXISTS (
                                                                SELECT 1
                                                                FROM resoluciones_facturas rf_match
                                                                LEFT JOIN empresas e_match ON e_match.id_empresa = rf_match.id_empresa
                                                                LEFT JOIN empresas e_contrato ON e_contrato.id_empresa = COALESCE(c.id_empresa_marca, r.id_empresa)
                                                                WHERE rf_match.id_usuario = ac.id_usuario
                                                                    AND LOWER(TRIM(COALESCE(rf_match.estado, 'activo'))) = 'activo'
                                                                    AND UPPER(TRIM(COALESCE(rf_match.numero_resolucion, ''))) = UPPER(TRIM(COALESCE(rf_ac.numero_resolucion, '')))
                                                                    AND UPPER(TRIM(COALESCE(rf_match.serie, ''))) = UPPER(TRIM(COALESCE(rf_ac.serie, '')))
                                                                    AND (
                                                                                rf_match.id_empresa = COALESCE(c.id_empresa_marca, r.id_empresa)
                                                                                OR UPPER(TRIM(COALESCE(e_match.nombre_empresa, ''))) = UPPER(TRIM(COALESCE(e_contrato.nombre_empresa, '')))
                                                                            )
                                                    )
                                        )
                                        OR EXISTS (
                                                SELECT 1
                                                FROM resoluciones_facturas rf_directa
                                                LEFT JOIN empresas e_directa ON e_directa.id_empresa = rf_directa.id_empresa
                                                LEFT JOIN empresas e_contrato ON e_contrato.id_empresa = COALESCE(c.id_empresa_marca, r.id_empresa)
                                                WHERE rf_directa.id_usuario = ?
                                                    AND LOWER(TRIM(COALESCE(rf_directa.estado, 'activo'))) = 'activo'
                                                    AND rf_directa.correlativo_actual BETWEEN rf_directa.rango_inicial AND rf_directa.rango_final
                                                    AND (rf_directa.fecha_vencimiento IS NULL OR rf_directa.fecha_vencimiento >= CURDATE())
                                                    AND (
                                                                rf_directa.id_empresa = COALESCE(c.id_empresa_marca, r.id_empresa)
                                                                OR UPPER(TRIM(COALESCE(e_directa.nombre_empresa, ''))) = UPPER(TRIM(COALESCE(e_contrato.nombre_empresa, '')))
                                                            )
                                                )
                                            )
                                        )
                                    )
                                LIMIT 1
                        `;

                        return db.query(sqlPermisoCobroContrato, [id_contrato, bypassPermisoJuridico, bypassPermisoJuridico, idUsuarioSeguro, idUsuarioSeguro], (permisoErr, permisoRows) => {
                                if (permisoErr) {
                                        return db.rollback(() => res.status(500).send('Error validando permisos de cobro del usuario: ' + permisoErr.message));
                                }

                                if (!permisoRows || !permisoRows.length) {
                                        return db.rollback(() => res.status(403).send('No se puede generar cobro: este contrato no pertenece a tus empresas/proyectos con correlativos activos asignados.'));
                                }

                        const saldoActual = parseFloat(saldoRows[0]?.saldo_pendiente ?? saldoRows[0]?.monto_total ?? 0);
                        const engancheContrato = Math.max(Number(saldoRows[0]?.enganche || 0), 0);
                        const enganchePagadoContrato = Math.max(Number(saldoRows[0]?.enganche_pagado || 0), 0);
                        const enganchePendienteContrato = Math.max(engancheContrato - enganchePagadoContrato, 0);
            const fechaCompraContrato = saldoRows[0]?.fecha_compra ? new Date(saldoRows[0].fecha_compra) : null;
            const fechaFirmaContrato = saldoRows[0]?.fecha_firma ? new Date(saldoRows[0].fecha_firma) : null;
            const plazoMesesContrato = Number(saldoRows[0]?.plazo_meses || 0);
            const cuotasPactadasContrato = Number(saldoRows[0]?.cuotas_pactadas || 0);
            const cuotasContratoBase = Number.isInteger(plazoMesesContrato) && plazoMesesContrato > 0
                ? plazoMesesContrato
                : cuotasPactadasContrato;
            const redondear2 = (valor) => Number(Number(valor || 0).toFixed(2));
            const montoCuotaContratoRaw = Number(saldoRows[0]?.monto_cuota || 0);
            const interesPorcentajeContrato = Math.max(Number(saldoRows[0]?.interes_porcentaje || 0), 0);
            const montoCuotaBaseContrato = Number.isFinite(montoCuotaContratoRaw) && montoCuotaContratoRaw > 0
                ? redondear2(montoCuotaContratoRaw)
                : 0;
            const fechaInicioContrato = (fechaCompraContrato && !Number.isNaN(fechaCompraContrato.getTime()))
                ? new Date(fechaCompraContrato.getFullYear(), fechaCompraContrato.getMonth(), 1)
                : ((fechaFirmaContrato && !Number.isNaN(fechaFirmaContrato.getTime()))
                    ? new Date(fechaFirmaContrato.getFullYear(), fechaFirmaContrato.getMonth(), 1)
                    : null);
            const mesInicioPagosContrato = Number(saldoRows[0]?.mes_inicio_pagos || 0);
            const anioInicioPagosContrato = Number(saldoRows[0]?.anio_inicio_pagos || 0);
            const diaInicioPagosContrato = Math.max(1, Math.min(31, Number(saldoRows[0]?.dia_inicio_pagos || fechaCompraContrato?.getDate() || fechaFirmaContrato?.getDate() || 1)));
            const inicioFinanciadoConfiguradoValido = Number.isInteger(mesInicioPagosContrato)
                && mesInicioPagosContrato >= 1 && mesInicioPagosContrato <= 12
                && Number.isInteger(anioInicioPagosContrato) && anioInicioPagosContrato >= 1900;
            const fechaInicioFinanciadoContrato = inicioFinanciadoConfiguradoValido
                ? new Date(anioInicioPagosContrato, mesInicioPagosContrato - 1, diaInicioPagosContrato)
                : (fechaInicioContrato
                    ? new Date(
                        fechaInicioContrato.getFullYear(),
                        fechaInicioContrato.getMonth(),
                        1
                    )
                    : null);
            const cuotasBaseInteres = Number.isInteger(cuotasContratoBase) && cuotasContratoBase > 0
                ? cuotasContratoBase
                : Math.max(mesesAProcesar.length, 1);
            const tieneConvenioActivoContrato = Number(saldoRows[0]?.id_convenio_activo || 0) > 0;
            const esConvenioCapitalContrato = String(saldoRows[0]?.convenio_alcance || '').toLowerCase() === 'capital';
            const usaCuotaCeroEngancheContrato = engancheContrato > 0;

            // === PLAN FINANCIERO PACTADO EN EL CONTRATO (PLAN LINEAL OFICIAL) ===
            // Unica formula del sistema (server/utils/amortizacion.js):
            //   interes por cuota = capital inicial x tasa anual / 12 (FIJO cada mes)
            //   capital por cuota = cuota fija - interes fijo (FIJO cada mes)
            //   cuota fija        = techo((capital + interes total) / cuotas); la
            //   ultima cuota ajusta el saldo para cerrar exactamente en cero.
            // La cuota guardada del contrato se respeta solo si amortiza el plan.
            const cuotasPendientesPorSaldoConvenio = (tieneConvenioActivoContrato && montoCuotaBaseContrato > 0 && saldoActual > 0)
                ? Math.min(
                    Math.max(Math.ceil((saldoActual - Math.max(cuotasBaseInteres - 1, 0.5)) / montoCuotaBaseContrato), 1),
                    cuotasBaseInteres
                )
                : 0;
            const cuotasPagadasContrato = esConvenioCapitalContrato
                ? Math.max(cuotasBaseInteres - cuotasPendientesPorSaldoConvenio, 0)
                : Math.max(Number(saldoRows[0]?.cuotas_pagadas || 0), 0);
            const cuotasPendientesContrato = Math.max(cuotasBaseInteres - cuotasPagadasContrato, 0);
            const montoOriginalContrato = Math.max(Number(saldoRows[0]?.monto_total_original || 0), 0);
            const capitalBaseInteresContrato = tieneConvenioActivoContrato
                ? redondear2(montoOriginalContrato)
                : redondear2(Math.max(montoOriginalContrato - engancheContrato, 0));
            const interesPlanContrato = tieneConvenioActivoContrato ? 0 : interesPorcentajeContrato;
            // Con convenio el plan se reparte solo entre las cuotas que quedan del convenio;
            // sin convenio se usa el plazo pactado completo del contrato (igual que el cliente).
            const cuotasPlanContrato = tieneConvenioActivoContrato
                ? (esConvenioCapitalContrato ? cuotasBaseInteres : Math.max(cuotasPendientesContrato, 1))
                : cuotasBaseInteres;
            const primeraCuotaPlanContrato = tieneConvenioActivoContrato && !esConvenioCapitalContrato ? (cuotasPagadasContrato + 1) : 1;
            const cuotaGuardadaContrato = redondear2(montoCuotaBaseContrato);
            const tablaAmortizacionContrato = generarTablaPlana(
                capitalBaseInteresContrato,
                interesPlanContrato,
                cuotasPlanContrato,
                primeraCuotaPlanContrato - 1,
                cuotaGuardadaContrato
            );
            const cuotaFijaPactadaContrato = Number(tablaAmortizacionContrato[0]?.cuota_estimada || 0);
            const interesPorCuotaContrato = Number(tablaAmortizacionContrato[0]?.interes_mes || 0);
            const capitalPorCuotaContrato = Number(tablaAmortizacionContrato[0]?.capital_cuota || 0);
            const interesTotalPlanContrato = redondear2(
                tablaAmortizacionContrato.reduce((sum, fila) => sum + Number(fila.interes_mes || 0), 0)
            );
            const totalFinanciadoPlanContrato = redondear2(
                tablaAmortizacionContrato.reduce((sum, fila) => sum + Number(fila.cuota_estimada || 0), 0)
            );
            const cuotaBaseParaSaldo = capitalPorCuotaContrato > 0
                ? capitalPorCuotaContrato
                : montoCuotaBaseContrato;

            // El flujo cobrable nunca puede superar las cuotas pactadas del contrato.
            const cuotasRestantesContrato = (cuotaBaseParaSaldo > 0 && saldoActual > 0)
                ? Math.min(
                    Math.max(Math.ceil((saldoActual - 0.5) / cuotaBaseParaSaldo), 1),
                    Math.max(cuotasBaseInteres, 1)
                )
                : Math.max(mesesAProcesar.length, 1);

            const ultimaCuotaPlanContrato = primeraCuotaPlanContrato + cuotasPlanContrato - 1;
            const obtenerFilaAmortizacion = (numeroCuota) => {
                const cuotaNumero = Number(numeroCuota || 0);
                return tablaAmortizacionContrato.find((fila) => fila.numero_cuota === cuotaNumero) || null;
            };

            const obtenerNumeroCuotaParaMes = (mesTexto = '', fallbackIndex = 0) => {
                const parsed = parsearEtiquetaMes(mesTexto);
                if (parsed instanceof Date && fechaInicioFinanciadoContrato) {
                    const cuotaCalculada = obtenerNumeroCuotaDesdeFechas(fechaInicioFinanciadoContrato, parsed);
                    if (Number.isInteger(cuotaCalculada) && cuotaCalculada > 0) {
                        return cuotaCalculada;
                    }
                }

                const cuotaBasePayload = Number.parseInt(numero_cuota, 10);
                const base = Number.isInteger(cuotaBasePayload) && cuotaBasePayload > 0 ? cuotaBasePayload : 1;
                return base + fallbackIndex;
            };

            const primerMesSeleccionado = mesesAProcesar[0] || '';
            // El enganche (cuota 0) es un cargo aparte y debe respetar la referencia contractual
            // de inicio de pagos. Si el contrato define mes/año de inicio, ese es el origen de verdad;
            // si no viene definido, usamos la fecha de compra/firma como respaldo.
            const esConvenioEngancheContrato = String(saldoRows[0]?.convenio_alcance || '').toLowerCase() === 'enganche';
            const mesEngancheContrato = esConvenioEngancheContrato
                ? (mesesAProcesar[0] || primerMesSeleccionado)
                : ((usaCuotaCeroEngancheContrato && fechaInicioContrato)
                    ? etiquetaMesDesdeFecha(new Date(fechaInicioContrato.getFullYear(), fechaInicioContrato.getMonth(), 1))
                    : primerMesSeleccionado);
            const mesesTerrenoProcesar = montoTerrenoTotal > 0 ? [...mesesAProcesar] : [];

            if (montoTerrenoTotal > 0 && !mesesTerrenoProcesar.length) {
                return db.rollback(() => res.status(400).send('Debe seleccionar al menos una cuota financiada para cobrar cuota de terreno.'));
            }

            const cuotasInteresSolicitadas = montoTerrenoTotal > 0
                ? mesesTerrenoProcesar
                    .slice(0, Math.min(mesesTerrenoProcesar.length, cuotasRestantesContrato))
                    .map((mes, idx) => obtenerNumeroCuotaParaMes(mes, idx))
                : [];
            const interesCalculadoContrato = redondear2(
                cuotasInteresSolicitadas.reduce((sum, cuotaNumero) => sum + Number(obtenerFilaAmortizacion(cuotaNumero)?.interes_mes || 0), 0)
            );

            if (montoTerrenoTotal > 0 && cuotasInteresSolicitadas.length > 0) {
                montoPorMesTerreno = redondear2(montoTerrenoTotal / cuotasInteresSolicitadas.length);
            }

            // Priorizar cálculo de backend para consistencia; usar payload solo como respaldo.
            montoInteresTotal = tieneConvenioActivoContrato
                ? 0
                : (interesCalculadoContrato > 0
                    ? interesCalculadoContrato
                    : redondear2(Math.max(montoInteresSolicitado, 0)));

            const distribuirTerrenoPorMes = (mesesLista = [], cuotasLista = [], montoTerreno = 0) => {
                const montos = [];
                let restante = redondear2(Math.max(Number(montoTerreno || 0), 0));

                for (let idx = 0; idx < mesesLista.length; idx += 1) {
                    if (restante <= 0) {
                        montos.push(0);
                        continue;
                    }

                    const cuotaNumero = Number(cuotasLista[idx] || 0);
                    const esUltimaCuotaContrato = Number.isInteger(cuotasContratoBase)
                        && cuotasContratoBase > 0
                        && cuotaNumero >= cuotasContratoBase;
                    const esUltimoMesSeleccionado = idx === (mesesLista.length - 1);

                    let montoAsignado = 0;
                    if (esUltimaCuotaContrato || esUltimoMesSeleccionado) {
                        montoAsignado = redondear2(restante);
                        restante = 0;
                    } else {
                        const capitalAmortizado = Number(obtenerFilaAmortizacion(cuotaNumero)?.capital_cuota || 0);
                        const sugerido = capitalAmortizado > 0
                            ? capitalAmortizado
                            : redondear2(Number(montoTerreno || 0) / Math.max(mesesLista.length, 1));
                        montoAsignado = redondear2(Math.min(sugerido, restante));
                        restante = redondear2(restante - montoAsignado);
                    }

                    montos.push(montoAsignado);
                }

                if (restante > 0 && montos.length > 0) {
                    montos[montos.length - 1] = redondear2(montos[montos.length - 1] + restante);
                }

                return montos;
            };

            const distribuirInteresPorMes = (cuotasLista = []) => {
                if (!Array.isArray(cuotasLista) || !cuotasLista.length) return [];
                return cuotasLista.map((cuotaNumero) => redondear2(obtenerFilaAmortizacion(cuotaNumero)?.interes_mes || 0));
            };

            if (montoTerrenoTotal > 0) {
                if (String(saldoRows[0]?.convenio_alcance || '').toLowerCase() === 'enganche') {
                    return db.rollback(() => res.status(409).send(
                        'Los pagos de este convenio de enganche deben registrarse como abonos al enganche.'
                    ));
                }
                if (enganchePendienteContrato > 0.009) {
                    return db.rollback(() => res.status(409).send(
                        'Debe pagar completamente el enganche (Cuota 0) antes de cobrar cuotas financiadas.'
                    ));
                }
                if (!Number.isFinite(saldoActual) || saldoActual <= 0) {
                    return db.rollback(() => res.status(400).send('Este contrato ya está totalmente pagado para cuota de terreno.'));
                }

                if (montoTerrenoTotal > saldoActual) {
                    return db.rollback(() => res.status(400).send(`El monto de terreno excede el saldo pendiente actual (Q${saldoActual.toFixed(2)}).`));
                }
            }

            if (montoEngancheTotal > 0) {
                if (enganchePendienteContrato <= 0) {
                    return db.rollback(() => res.status(400).send('El enganche de este contrato ya se encuentra pagado.'));
                }

                if (montoEngancheTotal > enganchePendienteContrato) {
                    return db.rollback(() => res.status(400).send(`El monto de enganche excede el pendiente (Q${enganchePendienteContrato.toFixed(2)}).`));
                }
            }

            // El saldo del contrato corresponde únicamente al financiamiento.
            // Servicios y mora son cargos adicionales y no deben consumir ese saldo.
            // Usar moraTotal aquí también provocaba un ReferenceError porque esa variable
            // solo se declara posteriormente al insertar el pago.
            const capitalCobroTotal = redondear2(
                montoTerrenoTotal + montoInteresTotal + montoAbonoCapitalTotal
            );
            if (capitalCobroTotal > redondear2(Math.max(saldoActual, 0))) {
                return db.rollback(() => res.status(400).send(`El capital a cobrar excede el saldo pendiente del contrato (Q${saldoActual.toFixed(2)}).`));
            }

            const prepararServiciosMesInicial = (callbackPreparar) => {
                if (contextoRol?.esGestorCobros && !contextoRol?.esAdminOGerente) {
                    return callbackPreparar();
                }

                const fechaCompraRaw = saldoRows[0]?.fecha_compra;
                const fechaFirmaRaw = saldoRows[0]?.fecha_firma;
                const fechaCompra = fechaCompraRaw ? new Date(fechaCompraRaw) : null;
                const fechaFirma = fechaFirmaRaw ? new Date(fechaFirmaRaw) : null;
                const fechaInicio = (fechaCompra && !Number.isNaN(fechaCompra.getTime()))
                    ? fechaCompra
                    : ((fechaFirma && !Number.isNaN(fechaFirma.getTime())) ? fechaFirma : null);

                if (!fechaInicio || montoTerrenoTotal <= 0) {
                    return callbackPreparar();
                }

                const mesInicialContrato = etiquetaMesDesdeFecha(new Date(fechaInicio.getFullYear(), fechaInicio.getMonth(), 1));
                if (!mesesAProcesar.includes(mesInicialContrato)) {
                    return callbackPreparar();
                }

                const mesesOrdenados = [...mesesAProcesar]
                    .map((item) => {
                        const parsed = parsearEtiquetaMes(item);
                        return {
                            etiqueta: item,
                            fecha: parsed instanceof Date ? parsed : null
                        };
                    })
                    .filter((item) => item.fecha instanceof Date)
                    .sort((a, b) => a.fecha.getTime() - b.fecha.getTime());

                const primerMesCobrado = mesesOrdenados.length ? mesesOrdenados[0].etiqueta : mesesAProcesar[0];
                if (primerMesCobrado !== mesInicialContrato) {
                    return callbackPreparar();
                }

                const idsServiciosMensuales = new Set(serviciosSolicitados.map((s) => Number(s.id_servicio)));

                const sqlServiciosIniciales = `
                    SELECT
                        cs.id_servicio,
                        s.nombre_servicio,
                        cs.monto_servicio,
                        CASE
                            WHEN EXISTS (
                                SELECT 1
                                FROM pagos_detalle pd
                                INNER JOIN pagos p ON p.id_pago = pd.id_pago
                                WHERE p.id_contrato = cs.id_contrato
                                  AND pd.tipo_concepto = 'servicio'
                                  AND pd.id_concepto_servicio = cs.id_servicio
                                  AND pd.mes_pagado = ?
                                  AND NOT EXISTS (
                                      SELECT 1 FROM facturas_historial fh
                                      WHERE fh.id_pago = p.id_pago
                                        AND UPPER(COALESCE(fh.estado_factura, '')) = 'ANULADA'
                                  )
                            ) THEN 1
                            ELSE 0
                        END AS ya_cobrado
                    FROM contratos_servicios cs
                    INNER JOIN servicios s ON s.id_servicio = cs.id_servicio
                    WHERE cs.id_contrato = ?
                      AND cs.estado = 'activo'
                      AND s.estado = 'activo'
                `;

                db.query(sqlServiciosIniciales, [mesInicialContrato, id_contrato], (autoErr, autoRows) => {
                    if (autoErr) {
                        return db.rollback(() => res.status(500).send('Error preparando cobro de servicios del mes inicial: ' + autoErr.message));
                    }

                    serviciosMesInicial = (autoRows || [])
                        .filter((row) => Number(row.ya_cobrado || 0) !== 1)
                        .filter((row) => !idsServiciosMensuales.has(Number(row.id_servicio)))
                        .map((row) => ({
                            id_servicio: Number(row.id_servicio),
                            nombre_servicio: String(row.nombre_servicio || '').trim(),
                            periodicidad: String(row.periodicidad || 'mensual').trim().toLowerCase(),
                            subtotal: Number(row.monto_servicio || 0)
                        }))
                        .filter((item) => Number.isFinite(item.subtotal) && item.subtotal > 0);

                    recalcularTotales();
                    return callbackPreparar();
                });
            };

            prepararServiciosMesInicial(() => {

            const validarServiciosYContinuar = () => {
                const serviciosExtraordinarios = serviciosSolicitados.filter((s) => s.es_extraordinario && Number.isInteger(s.id_pago_extra) && s.id_pago_extra > 0);
                const serviciosRegularesSolicitados = serviciosSolicitados.filter((s) => !s.es_extraordinario);
                const serviciosAValidar = [...serviciosRegularesSolicitados, ...serviciosMesInicial];

                const validarExtrasPendientes = (onSuccess) => {
                    const idsPagoExtra = [...new Set(serviciosExtraordinarios.map((s) => Number(s.id_pago_extra)).filter((id) => Number.isInteger(id) && id > 0))];
                    if (!idsPagoExtra.length) {
                        return onSuccess();
                    }

                    const placeholdersExtra = idsPagoExtra.map(() => '?').join(',');
                    const sqlExtra = `
                        SELECT id_pago_extra, estado
                        FROM pagos_extraordinarios
                                                WHERE id_contrato = ?
                          AND id_pago_extra IN (${placeholdersExtra})
                                                    AND LOWER(COALESCE(estado, 'pendiente')) IN ('pendiente', 'activo')
                        FOR UPDATE
                    `;

                    db.query(sqlExtra, [id_contrato, ...idsPagoExtra], (extraErr, extraRows) => {
                        if (extraErr) {
                            return db.rollback(() => res.status(500).send('Error validando cargos extraordinarios pendientes: ' + extraErr.message));
                        }

                        const idsEncontrados = new Set((extraRows || []).map((row) => Number(row.id_pago_extra)));
                        const faltantes = idsPagoExtra.filter((id) => !idsEncontrados.has(id));
                        if (faltantes.length) {
                            return db.rollback(() => res.status(400).send('Algunos cargos extraordinarios ya no existen para este contrato.'));
                        }

                        const invalidos = (extraRows || []).filter((row) => String(row.estado || '').toLowerCase() !== 'pendiente');
                        if (invalidos.length) {
                            return db.rollback(() => res.status(409).send('Uno o más cargos extraordinarios ya no están pendientes.'));
                        }

                        return onSuccess();
                    });
                };

                // Guardia anti-duplicado: una cuota de terreno con cobro vigente
                // (no anulado) no puede volver a cobrarse. Evita cargos repetidos
                // de la misma cuota aunque lleguen varias peticiones seguidas.
                const procesarCobroPrincipalConValidacionCuotas = () => {
                    if (!(montoTerrenoTotal > 0) || !cuotasInteresSolicitadas.length) {
                        return procesarCobroPrincipal();
                    }

                    const placeholdersCuotas = cuotasInteresSolicitadas.map(() => '?').join(',');
                    const sqlCuotasYaCobradas = `
                        SELECT DISTINCT pd.numero_cuota_afectada
                        FROM pagos p
                        INNER JOIN pagos_detalle pd ON pd.id_pago = p.id_pago
                        WHERE p.id_contrato = ?
                          AND pd.tipo_concepto = 'cuota_terreno'
                          AND pd.numero_cuota_afectada IN (${placeholdersCuotas})
                          AND NOT EXISTS (
                              SELECT 1 FROM facturas_historial fa
                              WHERE fa.id_pago = p.id_pago
                                AND UPPER(TRIM(COALESCE(fa.estado_factura, ''))) = 'ANULADA'
                          )
                    `;

                    db.query(sqlCuotasYaCobradas, [id_contrato, ...cuotasInteresSolicitadas], (cuotaErr, cuotaRows) => {
                        if (cuotaErr) {
                            return db.rollback(() => res.status(500).send('Error validando duplicidad de cuotas: ' + cuotaErr.message));
                        }

                        if (cuotaRows && cuotaRows.length) {
                            const listaCuotas = cuotaRows.map((r) => `Cuota ${r.numero_cuota_afectada}`).join(', ');
                            return db.rollback(() => res.status(409).send(`Ya existe un cobro vigente para: ${listaCuotas}. Si el cobro anterior fue un error, anulelo primero en Anular Cobro.`));
                        }

                        return procesarCobroPrincipal();
                    });
                };

                if (!serviciosAValidar.length) {
                    return validarExtrasPendientes(() => procesarCobroPrincipalConValidacionCuotas());
                }

                const idsServicios = [...new Set(serviciosAValidar.map((s) => s.id_servicio))];
                const placeholdersIds = idsServicios.map(() => '?').join(',');
                const placeholdersMeses = mesesAProcesar.map(() => '?').join(',');

                const fechaCompra = saldoRows[0]?.fecha_compra ? new Date(saldoRows[0].fecha_compra) : null;
                const fechaFirma = saldoRows[0]?.fecha_firma ? new Date(saldoRows[0].fecha_firma) : null;
                const fechaInicioValida = (fechaCompra && !Number.isNaN(fechaCompra.getTime()))
                    ? fechaCompra
                    : ((fechaFirma && !Number.isNaN(fechaFirma.getTime())) ? fechaFirma : null);
                const mesInicialContrato = fechaInicioValida
                    ? etiquetaMesDesdeFecha(new Date(fechaInicioValida.getFullYear(), fechaInicioValida.getMonth(), 1))
                    : null;

                const sqlServiciosAsignados = `
                                        SELECT DISTINCT base.id_servicio
                                        FROM (
                                                SELECT cs.id_servicio
                                                FROM contratos_servicios cs
                                                INNER JOIN servicios s ON s.id_servicio = cs.id_servicio
                                                WHERE cs.id_contrato = ?
                                                    AND cs.estado = 'activo'
                                                    AND s.estado = 'activo'

                                                UNION

                                                SELECT ps.id_servicio
                                                FROM contratos_residentes c
                                                INNER JOIN proyecto_servicios ps ON ps.id_proyecto = c.id_proyecto
                                                INNER JOIN servicios s ON s.id_servicio = ps.id_servicio
                                                WHERE c.id_contrato = ?
                                                    AND ps.estado = 'activo'
                                                    AND s.estado = 'activo'
                                        ) AS base
                                        WHERE base.id_servicio IN (${placeholdersIds})
                `;

                                db.query(sqlServiciosAsignados, [id_contrato, id_contrato, ...idsServicios], (servErr, servRows) => {
                    if (servErr) {
                        return db.rollback(() => res.status(500).send('Error validando servicios del contrato: ' + servErr.message));
                    }

                    const idsValidos = new Set((servRows || []).map((r) => Number(r.id_servicio)));
                    const idsNoValidos = idsServicios.filter((id) => !idsValidos.has(id));
                    if (idsNoValidos.length) {
                        return db.rollback(() => res.status(400).send('Hay servicios que no estan asignados o activos en este contrato.'));
                    }

                    const sqlDuplicados = `
                        SELECT DISTINCT pd.id_concepto_servicio, pd.mes_pagado
                        FROM pagos_detalle pd
                        INNER JOIN pagos p ON p.id_pago = pd.id_pago
                                                INNER JOIN facturas_historial fh ON fh.id_pago = p.id_pago
                        WHERE p.id_contrato = ?
                          AND pd.tipo_concepto = 'servicio'
                          AND pd.id_concepto_servicio IN (${placeholdersIds})
                          AND pd.mes_pagado IN (${placeholdersMeses})
                                                    AND UPPER(COALESCE(fh.estado_factura, '')) = 'EMITIDA'
                                                    AND NOT EXISTS (
                                                            SELECT 1 FROM facturas_historial fh_anulada
                                                            WHERE fh_anulada.id_pago = p.id_pago
                                                                AND UPPER(COALESCE(fh_anulada.estado_factura, '')) = 'ANULADA'
                                                    )
                    `;

                    db.query(sqlDuplicados, [id_contrato, ...idsServicios, ...mesesAProcesar], (dupErr, dupRows) => {
                        if (dupErr) {
                            return db.rollback(() => res.status(500).send('Error validando duplicidad de cobro de servicios: ' + dupErr.message));
                        }

                        if (dupRows && dupRows.length) {
                            const detalleDuplicado = dupRows.map((d) => `servicio ${d.id_concepto_servicio} (${d.mes_pagado})`).join(', ');
                            return db.rollback(() => res.status(400).send(`Ya existen cobros registrados para: ${detalleDuplicado}.`));
                        }

                        if (!serviciosMesInicial.length || !mesInicialContrato) {
                            return validarExtrasPendientes(() => procesarCobroPrincipalConValidacionCuotas());
                        }

                        const idsServiciosInicial = [...new Set(serviciosMesInicial.map((s) => s.id_servicio))];
                        const placeholdersIniciales = idsServiciosInicial.map(() => '?').join(',');
                        const sqlDuplicadosInicial = `
                            SELECT DISTINCT pd.id_concepto_servicio
                            FROM pagos_detalle pd
                            INNER JOIN pagos p ON p.id_pago = pd.id_pago
                                                INNER JOIN facturas_historial fh ON fh.id_pago = p.id_pago
                            WHERE p.id_contrato = ?
                              AND pd.tipo_concepto = 'servicio'
                              AND pd.id_concepto_servicio IN (${placeholdersIniciales})
                              AND pd.mes_pagado = ?
                                                    AND UPPER(COALESCE(fh.estado_factura, '')) = 'EMITIDA'
                                                    AND NOT EXISTS (
                                                            SELECT 1 FROM facturas_historial fh_anulada
                                                            WHERE fh_anulada.id_pago = p.id_pago
                                                                AND UPPER(COALESCE(fh_anulada.estado_factura, '')) = 'ANULADA'
                                                    )
                        `;

                        db.query(sqlDuplicadosInicial, [id_contrato, ...idsServiciosInicial, mesInicialContrato], (dupIniErr, dupIniRows) => {
                            if (dupIniErr) {
                                return db.rollback(() => res.status(500).send('Error validando servicios del mes inicial: ' + dupIniErr.message));
                            }

                            if (dupIniRows && dupIniRows.length) {
                                const idsDuplicados = new Set((dupIniRows || []).map((r) => Number(r.id_concepto_servicio)));
                                serviciosMesInicial = serviciosMesInicial.filter((item) => !idsDuplicados.has(Number(item.id_servicio)));
                                recalcularTotales();
                            }

                            return validarExtrasPendientes(() => procesarCobroPrincipalConValidacionCuotas());
                        });
                    });
                });
            };

            const procesarCobroPrincipal = () => {
            const sqlCaja = `INSERT INTO caja_ingresos 
                (numero_recibo, fecha_pago, monto_pagado, monto_mora, metodo_pago, observaciones, id_residente, id_tipo_contrato) 
                VALUES (?, CURDATE(), ?, ?, ?, ?, ?, ?)`;

            const montoCajaSinMora = redondear2(montoPrincipalTotal + montoInteresTotal);
            db.query(sqlCaja, [numero_recibo, montoCajaSinMora, moraTotalSeleccionada, metodo_pago, observaciones, id_residente, id_tipo_contrato], (err, resCaja) => {
                if (err) return db.rollback(() => res.status(500).send("Error en caja_ingresos: " + err.message));

                const sqlEmpresaContrato = `
                    SELECT COALESCE(c.id_empresa_marca, r.id_empresa) AS id_empresa_facturacion
                    FROM contratos_residentes c
                    LEFT JOIN residentes r ON r.id_residente = c.id_residente
                    WHERE c.id_contrato = ?
                    LIMIT 1
                `;

                db.query(sqlEmpresaContrato, [id_contrato], (empresaErr, empresaRows) => {
                    if (empresaErr) {
                        return db.rollback(() => res.status(500).send("Error al obtener empresa del contrato: " + empresaErr.message));
                    }

                    const idEmpresaFacturacion = empresaRows?.[0]?.id_empresa_facturacion || null;

                    const continuarConInsertPago = (correlativoAsignado, idResolucionUsada = null, correlativoMeta = {}) => {
                        const sqlPago = `INSERT INTO pagos (
                                            id_contrato, id_usuario, fecha_pago, monto_total_pagado,
                                            forma_pago, no_referencia, banco_pago, fecha_operacion, boleta_referencia
                                         ) VALUES (?, ?, NOW(), ?, ?, ?, ?, NULLIF(?, ''), ?)`;
                        const moraTotal = moraTotalSeleccionada;
                        const totalTransaccion = parseFloat((montoPrincipalTotal + montoInteresTotal + moraTotal).toFixed(2));


                        
                        db.query(sqlPago, [
                            id_contrato,
                            idUsuarioSeguro,
                            totalTransaccion,
                            metodo_pago,
                            correlativoAsignado,
                            banco_pago || null,
                            fecha_operacion || '',
                            boleta_referencia || null
                        ], (err, resPago) => {
                            if (err) return db.rollback(() => res.status(500).send("Error en tabla pagos: " + err.message));

                            const lastIdPago = resPago.insertId;
                            const correlativoFinal = correlativoAsignado || `TMP-${String(lastIdPago).padStart(8, '0')}`;

                            const finalizarConDetalles = () => {
                                const detalleValues = [];
                                const cuotasTerrenoCalculadas = montoTerrenoTotal > 0
                                    ? mesesTerrenoProcesar.map((mes, index) => obtenerNumeroCuotaParaMes(mes, index))
                                    : [];
                                const montosTerrenoPorMes = montoTerrenoTotal > 0
                                    ? distribuirTerrenoPorMes(mesesTerrenoProcesar, cuotasTerrenoCalculadas, montoTerrenoTotal)
                                    : [];
                                const mesesConTerreno = montoTerrenoTotal > 0
                                    ? mesesTerrenoProcesar.filter((_, index) => Number(montosTerrenoPorMes[index] || 0) > 0)
                                    : [];
                                const cuotasMesesConTerreno = montoTerrenoTotal > 0
                                    ? cuotasTerrenoCalculadas.filter((_, index) => Number(montosTerrenoPorMes[index] || 0) > 0)
                                    : [];
                                const montosInteresPorMes = montoInteresTotal > 0
                                    ? distribuirInteresPorMes(cuotasMesesConTerreno)
                                    : [];
                                const numeroCuotaAbonoCapital = mesesAProcesar.length > 0
                                    ? (cuotasMesesConTerreno[0] || obtenerNumeroCuotaParaMes(mesesAProcesar[0], 0) || null)
                                    : null;

                                if (montoTerrenoTotal > 0) {
                                    mesesTerrenoProcesar.forEach((mes, index) => {
                                        const subtotalCuota = redondear2(
                                            Number(montosTerrenoPorMes[index] || 0) + Number(montosInteresPorMes[index] || 0)
                                        );
                                        detalleValues.push([
                                            lastIdPago,
                                            'cuota_terreno',
                                            null,
                                            mes,
                                            cuotasTerrenoCalculadas[index] || null,
                                            subtotalCuota,
                                            null
                                        ]);
                                    });
                                }

                                if (montoEngancheTotal > 0) {
                                    detalleValues.push([
                                        lastIdPago,
                                        'enganche',
                                        null,
                                        mesEngancheContrato || mesesAProcesar[0] || '',
                                        0,
                                        redondear2(montoEngancheTotal),
                                        null
                                    ]);
                                }

                                if (montoAbonoCapitalTotal > 0) {
                                    detalleValues.push([
                                        lastIdPago,
                                        'abono_capital',
                                        null,
                                        mesesAProcesar[0] || '',
                                        numeroCuotaAbonoCapital,
                                        redondear2(montoAbonoCapitalTotal),
                                        null
                                    ]);
                                }

                                if (montoInteresTotal > 0 && mesesConTerreno.length && !montoTerrenoTotal) {
                                    mesesConTerreno.forEach((mes, index) => {
                                        detalleValues.push([
                                            lastIdPago,
                                            'interes',
                                            null,
                                            mes,
                                            null,
                                            redondear2(montosInteresPorMes[index] || 0),
                                            null
                                        ]);
                                    });
                                }

                                if (serviciosSolicitados.length > 0) {
                                    const serviciosNormales = serviciosSolicitados.filter((servicio) => !servicio.es_extraordinario);
                                    const serviciosExtraordinarios = serviciosSolicitados.filter((servicio) => servicio.es_extraordinario);

                                    const serviciosMensuales = serviciosNormales.filter((servicio) => !servicio.es_cobro_unico);
                                    const serviciosUnicos = serviciosNormales.filter((servicio) => servicio.es_cobro_unico);
                                    // Un pago exclusivo de enganche no contiene meses financiados.
                                    // Los servicios seleccionados deben quedar asociados una sola vez
                                    // al mes contractual del enganche, igual que en el total calculado.
                                    const mesesServicioProcesar = mesesAProcesar.length > 0
                                        ? mesesAProcesar
                                        : (montoEngancheTotal > 0 && mesEngancheContrato ? [mesEngancheContrato] : []);

                                    mesesServicioProcesar.forEach((mes) => {
                                        serviciosMensuales.forEach((servicio) => {
                                            detalleValues.push([lastIdPago, 'servicio', servicio.id_servicio, mes, null, servicio.subtotal, null]);
                                        });
                                    });

                                    serviciosUnicos.forEach((servicio) => {
                                        detalleValues.push([lastIdPago, 'servicio', servicio.id_servicio, mesesServicioProcesar[0] || mesEngancheContrato || '', null, servicio.subtotal, null]);
                                    });

                                    serviciosExtraordinarios.forEach((servicio) => {
                                        detalleValues.push([lastIdPago, 'extraordinario', null, mesesServicioProcesar[0] || mesEngancheContrato || '', null, servicio.subtotal, servicio.id_pago_extra || null]);
                                    });
                                }

                                if (serviciosMesInicial.length > 0) {
                                    const fechaCompra = saldoRows[0]?.fecha_compra ? new Date(saldoRows[0].fecha_compra) : null;
                                    const fechaFirma = saldoRows[0]?.fecha_firma ? new Date(saldoRows[0].fecha_firma) : null;
                                    const fechaInicioValida = (fechaCompra && !Number.isNaN(fechaCompra.getTime()))
                                        ? fechaCompra
                                        : ((fechaFirma && !Number.isNaN(fechaFirma.getTime())) ? fechaFirma : null);
                                    const mesInicialContrato = fechaInicioValida
                                        ? etiquetaMesDesdeFecha(new Date(fechaInicioValida.getFullYear(), fechaInicioValida.getMonth(), 1))
                                        : mesesAProcesar[0];

                                    serviciosMesInicial.forEach((servicio) => {
                                        detalleValues.push([lastIdPago, 'servicio', servicio.id_servicio, mesInicialContrato, null, servicio.subtotal, null]);
                                    });
                                }

                                if (moraTotal > 0) {
                                    if (morasAplicadas.length) {
                                        morasAplicadas.forEach((mora) => {
                                            detalleValues.push([
                                                lastIdPago,
                                                'mora',
                                                null,
                                                mora.mes_atrasado || (mesesAProcesar[0] || ''),
                                                null,
                                                Number(mora.monto_mora || 0),
                                                null
                                            ]);
                                        });
                                    } else {
                                        detalleValues.push([lastIdPago, 'mora', null, mesesAProcesar[0] || '', null, moraTotal, null]);
                                    }
                                }

                                // La exoneración no incrementa el total facturado, pero debe
                                // quedar ligada al comprobante para mostrarla en Detalle de
                                // Pagos y restaurarla si posteriormente se anula el cobro.
                                morasExoneradasNormalizadas.forEach((mora) => {
                                    detalleValues.push([
                                        lastIdPago,
                                        'mora_exonerada',
                                        null,
                                        mora.mes_atrasado,
                                        null,
                                        0,
                                        null,
                                        mora.monto_mora
                                    ]);
                                });

                                const placeholders = detalleValues.map(() => '(?, ?, ?, ?, ?, ?)').join(', ');
                                const flatValues = detalleValues.map((detalle) => detalle.slice(0, 6)).flat();

                                const idsServiciosDetalle = [...new Set(
                                    detalleValues
                                        .map((detalle) => Number(detalle?.[2]))
                                        .filter((id) => Number.isInteger(id) && id > 0)
                                )];

                                const insertarDetalles = () => db.query(`INSERT INTO pagos_detalle (id_pago, tipo_concepto, id_concepto_servicio, mes_pagado, numero_cuota_afectada, subtotal) VALUES ${placeholders}`,
                                    flatValues,
                                    (err) => {
                                        if (err) return db.rollback(() => res.status(500).send("Error en pagos_detalle: " + err.message));

                                        let cobroAsignadoConfirmadoEnCaja = false;
                                        const finalizarCommit = () => {
                                            db.commit((err) => {
                                                if (err) return db.rollback(() => res.status(500).send("Error al confirmar base de datos."));

                                                // Aviso por correo fuera del flujo de cobro: nunca bloquea ni falla la factura.
                                                notificarFacturaEmitida({ idContrato: id_contrato, correlativo: correlativoAsignado, total: totalTransaccion });

                                                // Obtener empresa real del contrato para membrete/logo
                                                const empresaQuery = `
                                                    SELECT
                                                        COALESCE(em.nombre_empresa, er.nombre_empresa) AS nombre_empresa,
                                                        COALESCE(em.logo, er.logo) AS logo_empresa,
                                                        COALESCE(ep.logo, em.logo, er.logo) AS logo_proyecto,
                                                        COALESCE(em.logo, er.logo) AS logo,
                                                        COALESCE(em.nit, ep.nit, er.nit, 'N/A') AS nit,
                                                        COALESCE(em.pais, ep.pais, er.pais, 'Guatemala') AS pais,
                                                        COALESCE(em.moneda, ep.moneda, er.moneda, 'GTQ') AS moneda,
                                                        c.id_proyecto,
                                                        COALESCE(p.nombre, ep.nombre_empresa, em.nombre_empresa, er.nombre_empresa) AS nombre_proyecto
                                                    FROM contratos_residentes c
                                                    LEFT JOIN residentes r ON r.id_residente = c.id_residente
                                                    LEFT JOIN proyecto p ON p.id_proyecto = c.id_proyecto
                                                    LEFT JOIN empresas em ON em.id_empresa = c.id_empresa_marca
                                                    LEFT JOIN empresas ep ON ep.id_empresa = p.id_empresa
                                                    LEFT JOIN empresas er ON er.id_empresa = r.id_empresa
                                                    WHERE c.id_contrato = ?
                                                    LIMIT 1
                                                `;

                                                db.query(empresaQuery, [id_contrato], (errEmpresa, resEmpresa) => {
                                                    const empresa = resEmpresa?.[0] || { nombre_empresa: 'INMOBILIARIA ALFA S.A.', logo: null, nit: 'N/A', pais: 'Guatemala', moneda: 'GTQ' };
                                                    const detalleCobro = [];
                                                    const numeroCuotaInicio = cuotasTerrenoCalculadas.length ? cuotasTerrenoCalculadas[0] : null;
                                                    const numeroCuotaFin = cuotasTerrenoCalculadas.length ? cuotasTerrenoCalculadas[cuotasTerrenoCalculadas.length - 1] : null;
                                                    const cantidadCuotasPagadas = cuotasTerrenoCalculadas.length;
                                                    const totalCuotaNormal = redondear2(montosTerrenoPorMes.reduce((sum, item) => sum + Number(item || 0), 0));
                                                    const totalInteres = redondear2(montosInteresPorMes.reduce((sum, item) => sum + Number(item || 0), 0));
                                                    const mesesServicioDetalle = mesesAProcesar.length > 0
                                                        ? mesesAProcesar
                                                        : (montoEngancheTotal > 0 && mesEngancheContrato ? [mesEngancheContrato] : []);

                                                    mesesTerrenoProcesar.forEach((mes, index) => {
                                                        if (Number(montosTerrenoPorMes[index] || 0) > 0) {
                                                            const montoTerrenoConcepto = redondear2(montosTerrenoPorMes[index]);
                                                            const desgloseTerreno = calcularComponentesFiscalmente(montoTerrenoConcepto);
                                                            detalleCobro.push({
                                                                concepto: String(saldoRows[0]?.modalidad_pago || '').toLowerCase() === 'contado'
                                                                    ? 'Pago total / al contado del inmueble'
                                                                    : `Cuota de Terreno No. ${cuotasTerrenoCalculadas[index] || (index + 1)}`,
                                                                tipo_concepto: 'cuota_terreno',
                                                                numero_cuota_afectada: cuotasTerrenoCalculadas[index] || (index + 1),
                                                                mes,
                                                                monto_base: desgloseTerreno.subtotal,
                                                                iva: desgloseTerreno.iva,
                                                                total: desgloseTerreno.total
                                                            });
                                                        }
                                                    });

                                                    serviciosSolicitados
                                                        .filter((servicio) => !servicio.es_extraordinario && !servicio.es_cobro_unico)
                                                        .forEach((servicio) => {
                                                            mesesServicioDetalle.forEach((mes) => {
                                                                const desgloseServicio = calcularComponentesFiscalmente(Number(servicio?.subtotal || 0));
                                                                detalleCobro.push({
                                                                    concepto: `Servicio: ${servicio?.nombre_servicio || `ID ${servicio?.id_servicio || 'N/A'}`}`,
                                                                    tipo_concepto: 'servicio',
                                                                    id_concepto_servicio: servicio?.id_servicio || null,
                                                                    mes,
                                                                    monto_base: desgloseServicio.subtotal,
                                                                    iva: desgloseServicio.iva,
                                                                    total: desgloseServicio.total
                                                                });
                                                            });
                                                        });

                                                    serviciosSolicitados
                                                        .filter((servicio) => !servicio.es_extraordinario && servicio.es_cobro_unico)
                                                        .forEach((servicio) => {
                                                            const desgloseServicio = calcularComponentesFiscalmente(Number(servicio?.subtotal || 0));
                                                            detalleCobro.push({
                                                                concepto: `Servicio único: ${servicio?.nombre_servicio || `ID ${servicio?.id_servicio || 'N/A'}`}`,
                                                                tipo_concepto: 'servicio',
                                                                id_concepto_servicio: servicio?.id_servicio || null,
                                                                mes: mesesServicioDetalle[0] || '',
                                                                monto_base: desgloseServicio.subtotal,
                                                                iva: desgloseServicio.iva,
                                                                total: desgloseServicio.total
                                                            });
                                                        });

                                                    serviciosSolicitados
                                                        .filter((servicio) => servicio.es_extraordinario)
                                                        .forEach((servicio) => {
                                                            const desgloseServicio = calcularComponentesFiscalmente(Number(servicio?.subtotal || 0));
                                                            detalleCobro.push({
                                                                concepto: `Cargo extraordinario: ${servicio?.nombre_servicio || `ID ${servicio?.id_pago_extra || 'N/A'}`}`,
                                                                tipo_concepto: 'extraordinario',
                                                                id_concepto_servicio: servicio?.id_pago_extra || null,
                                                                mes: mesesServicioDetalle[0] || '',
                                                                monto_base: desgloseServicio.subtotal,
                                                                iva: desgloseServicio.iva,
                                                                total: desgloseServicio.total
                                                            });
                                                        });

                                                    if (montoEngancheTotal > 0) {
                                                        const desgloseEnganche = calcularComponentesFiscalmente(montoEngancheTotal);
                                                        detalleCobro.push({
                                                            concepto: 'Enganche',
                                                            tipo_concepto: 'enganche',
                                                            numero_cuota_afectada: 0,
                                                            mes: mesEngancheContrato || mesesAProcesar[0] || '',
                                                            monto_base: desgloseEnganche.subtotal,
                                                            iva: desgloseEnganche.iva,
                                                            total: desgloseEnganche.total
                                                        });
                                                    }

                                                    if (montoAbonoCapitalTotal > 0) {
                                                        const desgloseAbonoCapital = calcularComponentesFiscalmente(montoAbonoCapitalTotal);
                                                        detalleCobro.push({
                                                            concepto: 'Abono a capital (sin interes)',
                                                            tipo_concepto: 'abono_capital',
                                                            numero_cuota_afectada: numeroCuotaAbonoCapital,
                                                            mes: mesesAProcesar[0] || '',
                                                            monto_base: desgloseAbonoCapital.subtotal,
                                                            iva: desgloseAbonoCapital.iva,
                                                            total: desgloseAbonoCapital.total
                                                        });
                                                    }

                                                    if (montoInteresTotal > 0 && mesesConTerreno.length) {
                                                        mesesConTerreno.forEach((mes, index) => {
                                                            const montoInteresConcepto = redondear2(montosInteresPorMes[index] || 0);
                                                            if (montoInteresConcepto <= 0) return;
                                                            detalleCobro.push({
                                                                concepto: `Interés ${interesPorcentajeContrato.toFixed(2)}%`,
                                                                tipo_concepto: 'interes',
                                                                numero_cuota_afectada: cuotasMesesConTerreno[index] || null,
                                                                mes,
                                                                monto_base: montoInteresConcepto,
                                                                iva: 0,
                                                                total: montoInteresConcepto
                                                            });
                                                        });
                                                    }

                                                    // Los servicios de cobro único ya se agregaron arriba como
                                                    // "Servicio único"; repetirlos aquí duplicaba su importe en la factura.

                                                    if (serviciosMesInicial.length > 0) {
                                                        const fechaCompra = saldoRows[0]?.fecha_compra ? new Date(saldoRows[0].fecha_compra) : null;
                                                        const fechaFirma = saldoRows[0]?.fecha_firma ? new Date(saldoRows[0].fecha_firma) : null;
                                                        const fechaInicioValida = (fechaCompra && !Number.isNaN(fechaCompra.getTime()))
                                                            ? fechaCompra
                                                            : ((fechaFirma && !Number.isNaN(fechaFirma.getTime())) ? fechaFirma : null);
                                                        const mesInicialContrato = fechaInicioValida
                                                            ? etiquetaMesDesdeFecha(new Date(fechaInicioValida.getFullYear(), fechaInicioValida.getMonth(), 1))
                                                            : mesesAProcesar[0];

                                                        serviciosMesInicial.forEach((servicio) => {
                                                            const desgloseServicio = calcularComponentesFiscalmente(Number(servicio?.subtotal || 0));
                                                            detalleCobro.push({
                                                                concepto: `Servicio inicial: ${servicio?.nombre_servicio || `ID ${servicio?.id_servicio || 'N/A'}`}`,
                                                                tipo_concepto: 'servicio',
                                                                id_concepto_servicio: servicio?.id_servicio || null,
                                                                mes: mesInicialContrato,
                                                                monto_base: desgloseServicio.subtotal,
                                                                iva: desgloseServicio.iva,
                                                                total: desgloseServicio.total
                                                            });
                                                        });
                                                    }

                                                    if (moraTotal > 0) {
                                                        if (morasAplicadas.length) {
                                                            morasAplicadas.forEach((mora) => {
                                                                const desgloseMora = calcularComponentesFiscalmente(Number(mora?.monto_mora || 0));
                                                                detalleCobro.push({
                                                                    concepto: `Mora ${mora?.mes_atrasado || ''}`.trim(),
                                                                    tipo_concepto: 'mora',
                                                                    mes: mora?.mes_atrasado || (mesesAProcesar[0] || ''),
                                                                    monto_base: desgloseMora.subtotal,
                                                                    iva: desgloseMora.iva,
                                                                    total: desgloseMora.total
                                                                });
                                                            });
                                                        } else {
                                                            const desgloseMora = calcularComponentesFiscalmente(moraTotal);
                                                            detalleCobro.push({
                                                                concepto: 'Mora',
                                                                tipo_concepto: 'mora',
                                                                mes: mesesAProcesar[0] || '',
                                                                monto_base: desgloseMora.subtotal,
                                                                iva: desgloseMora.iva,
                                                                total: desgloseMora.total
                                                            });
                                                        }
                                                    }

                                                    const cuotasPagadasDespuesCobro = Math.max(Number(
                                                        (saldoRows[0]?.cuotas_pagadas || 0) + (montoTerrenoTotal > 0 || montoInteresTotal > 0 || montoAbonoCapitalTotal > 0 ? (mesesAProcesar.length || 1) : 0)
                                                    ), 0);
                                                    const cuotasTotalesContrato = Math.max(
                                                        Number(saldoRows[0]?.cuotas_pactadas || saldoRows[0]?.plazo_meses || cuotasPagadasDespuesCobro || 1),
                                                        1
                                                    );
                                                    const cuotasPendientesDespuesCobro = Math.max(cuotasTotalesContrato - cuotasPagadasDespuesCobro, 0);

                                                    res.status(200).json({
                                                        success: true,
                                                        numero_recibo,
                                                        fecha: new Date().toLocaleDateString(),
                                                        monto_pagado: redondear2(montoPrincipalTotal + montoInteresTotal),
                                                        monto_terreno_pagado: montoTerrenoTotal,
                                                        monto_enganche_pagado: montoEngancheTotal,
                                                        monto_abono_capital_pagado: montoAbonoCapitalTotal,
                                                        monto_interes_pagado: montoInteresTotal,
                                                        monto_servicios_pagado: montoServiciosTotal,
                                                        monto_servicios_mes_inicial: montoServiciosMesInicial,
                                                        servicios_cobrados: serviciosSolicitados,
                                                        servicios_cobrados_mes_inicial: serviciosMesInicial,
                                                        monto_mora: moraTotal,
                                                        moras_aplicadas: morasAplicadas,
                                                        moras_exoneradas: morasExoneradas,
                                                        iva_total: ivaTotal,
                                                        iva_por_mes: ivaPorMes,
                                                        monto_por_mes: montoPorMesTerreno,
                                                        monto_cuota_base_entera: montoCuotaBaseContrato,
                                                        total_cobrado: totalTransaccion,
                                                        mes_pagado: mesesAProcesar[0],
                                                        meses_pagados: mesesAProcesar,
                                                        detalle_cobro: detalleCobro,
                                                        desglose_totales: {
                                                            capital_total: totalCuotaNormal,
                                                            enganche_total: montoEngancheTotal,
                                                            abono_capital_total: montoAbonoCapitalTotal,
                                                            interes_total: totalInteres,
                                                            cuota_normal_total: totalCuotaNormal,
                                                            mora_total: moraTotal,
                                                            total_final: totalTransaccion
                                                        },
                                                        numero_cuota: numeroCuotaInicio,
                                                        numero_cuota_inicio: numeroCuotaInicio,
                                                        numero_cuota_fin: numeroCuotaFin,
                                                        cantidad_cuotas_pagadas: cantidadCuotasPagadas,
                                                        cuotas_pagadas: cuotasPagadasDespuesCobro,
                                                        cuotas_pendientes: cuotasPendientesDespuesCobro,
                                                        metodo_pago: metodo_pago,
                                                        banco_pago: banco_pago || '',
                                                        fecha_operacion: fecha_operacion || '',
                                                        boleta_referencia: boleta_referencia || '',
                                                        saldo_pendiente_restante: redondear2(Math.max(saldoActual - montoTerrenoTotal - montoInteresTotal - montoAbonoCapitalTotal, 0)),
                                                        enganche_pendiente_restante: redondear2(Math.max(enganchePendienteContrato - montoEngancheTotal, 0)),
                                                        no_referencia: correlativoFinal,
                                                        id_pago: lastIdPago,
                                                        id_cobro_asignado: idCobroAsignado || null,
                                                        cobro_asignado_confirmado: cobroAsignadoConfirmadoEnCaja,
                                                        id_resolucion_usada: idResolucionUsada,
                                                        id_asignacion_correlativo: correlativoMeta?.id_asignacion || null,
                                                        origen_correlativo: correlativoMeta?.origen || null,
                                                        empresa: {
                                                            nombre: empresa.nombre_empresa,
                                                            nit: empresa.nit,
                                                            logo: empresa.logo,
                                                            pais: empresa.pais,
                                                            moneda: empresa.moneda
                                                        }
                                                    });
                                                });
                                            });
                                        };

                                        const continuarConSaldoYCommit = () => {
                                            const sincronizarMorosidadPagada = (callbackSync) => {
                                                const idsMorosidad = [...new Set(
                                                    (morasAplicadas || [])
                                                        .map((item) => Number(item?.id_morosidad || 0))
                                                        .filter((id) => Number.isInteger(id) && id > 0)
                                                )];
                                                const mesesMora = [...new Set(
                                                    (morasAplicadas || [])
                                                        .map((item) => String(item?.mes_atrasado || '').trim())
                                                        .filter((mes) => mes)
                                                )];

                                                if (!idsMorosidad.length && !mesesMora.length) {
                                                    return callbackSync();
                                                }

                                                let sqlMorosidad = `
                                                    UPDATE morosidad
                                                    SET estado = 'pagado'
                                                    WHERE id_contrato = ?
                                                      AND LOWER(TRIM(COALESCE(estado, 'pendiente'))) = 'pendiente'
                                                `;
                                                const paramsMorosidad = [id_contrato];

                                                const condicionesMorosidad = [];
                                                if (idsMorosidad.length) {
                                                    const placeholdersIds = idsMorosidad.map(() => '?').join(', ');
                                                    condicionesMorosidad.push(`id_morosidad IN (${placeholdersIds})`);
                                                    paramsMorosidad.push(...idsMorosidad);
                                                }
                                                if (mesesMora.length) {
                                                    const placeholdersMeses = mesesMora.map(() => '?').join(', ');
                                                    condicionesMorosidad.push(`LOWER(TRIM(mes_atrasado)) IN (${placeholdersMeses})`);
                                                    paramsMorosidad.push(...mesesMora.map((mes) => String(mes).trim().toLowerCase()));
                                                }
                                                if (condicionesMorosidad.length) {
                                                    sqlMorosidad += ` AND (${condicionesMorosidad.join(' OR ')})`;
                                                }

                                                db.query(sqlMorosidad, paramsMorosidad, (moraErr) => {
                                                    if (moraErr && String(moraErr?.code || '').toUpperCase() !== 'ER_NO_SUCH_TABLE') {
                                                        return db.rollback(() => res.status(500).send('Error al actualizar estado de morosidad despues del cobro: ' + moraErr.message));
                                                    }
                                                    return callbackSync();
                                                });
                                            };

                                            // La mora exonerada por Juridico deja de ser deuda pendiente: se marca 'anulado'
                                            // igual que una anulacion, para que ya no aparezca como pendiente ni se recobre.
                                            const sincronizarMorosidadExonerada = (callbackSync) => {
                                                if (!idsMorasExoneradas.length && !morasExoneradas.length) {
                                                    return callbackSync();
                                                }

                                                let sqlExoneracion = `
                                                    UPDATE morosidad
                                                    SET estado = 'anulado'
                                                    WHERE id_contrato = ?
                                                      AND LOWER(TRIM(COALESCE(estado, 'pendiente'))) = 'pendiente'
                                                `;
                                                const paramsExoneracion = [id_contrato];

                                                const condicionesExoneracion = [];
                                                if (idsMorasExoneradas.length) {
                                                    const placeholdersIds = idsMorasExoneradas.map(() => '?').join(', ');
                                                    condicionesExoneracion.push(`id_morosidad IN (${placeholdersIds})`);
                                                    paramsExoneracion.push(...idsMorasExoneradas);
                                                }
                                                if (morasExoneradas.length) {
                                                    const placeholdersMeses = morasExoneradas.map(() => '?').join(', ');
                                                    condicionesExoneracion.push(`LOWER(TRIM(mes_atrasado)) IN (${placeholdersMeses})`);
                                                    paramsExoneracion.push(...morasExoneradas.map((mes) => String(mes).trim().toLowerCase()));
                                                }
                                                if (condicionesExoneracion.length) {
                                                    sqlExoneracion += ` AND (${condicionesExoneracion.join(' OR ')})`;
                                                }

                                                db.query(sqlExoneracion, paramsExoneracion, (exonErr) => {
                                                    if (exonErr && String(exonErr?.code || '').toUpperCase() !== 'ER_NO_SUCH_TABLE') {
                                                        return db.rollback(() => res.status(500).send('Error al exonerar mora del contrato: ' + exonErr.message));
                                                    }
                                                    return callbackSync();
                                                });
                                            };

                                            const sincronizarConvenio = (descuentoCapital, callbackSync) => {
                                                const sqlConvenioActivo = `
                                                    SELECT id_convenio, saldo_actual, estado, alcance_convenio
                                                    FROM convenio_pagos
                                                    WHERE id_contrato = ?
                                                      AND LOWER(COALESCE(estado, 'activo')) IN ('activo', 'pendiente', 'incumplido', 'pagado')
                                                    ORDER BY id_convenio DESC
                                                    LIMIT 1
                                                `;

                                                db.query(sqlConvenioActivo, [id_contrato], (convErr, convRows) => {
                                                    if (convErr) {
                                                        if (String(convErr?.code || '').toUpperCase() === 'ER_NO_SUCH_TABLE') {
                                                            return callbackSync();
                                                        }
                                                        return db.rollback(() => res.status(500).send('Error al consultar convenio de pago: ' + convErr.message));
                                                    }

                                                    if (!convRows || !convRows.length) {
                                                        return callbackSync();
                                                    }

                                                    const convenio = convRows[0];
                                                    const alcanceConvenio = String(convenio.alcance_convenio || 'total').toLowerCase();
                                                    const descuentoConvenio = alcanceConvenio === 'enganche'
                                                        ? montoEngancheTotal
                                                        : (Number.isFinite(descuentoCapital) ? descuentoCapital : 0);
                                                    if (descuentoConvenio <= 0) {
                                                        return callbackSync();
                                                    }
                                                    const saldoActualConvenio = Number(convenio.saldo_actual || 0);
                                                    const nuevoSaldoConvenio = Math.max(saldoActualConvenio - descuentoConvenio, 0);
                                                    const estadoConvenioActual = String(convenio.estado || 'pendiente').toLowerCase();
                                                    const nuevoEstadoConvenio = nuevoSaldoConvenio <= 0
                                                        ? 'pagado'
                                                        : (estadoConvenioActual === 'incumplido' ? 'incumplido' : 'pendiente');

                                                    const sqlActualizarConvenio = `
                                                        UPDATE convenio_pagos
                                                        SET saldo_actual = ?,
                                                            estado = ?
                                                        WHERE id_convenio = ?
                                                    `;

                                                    db.query(
                                                        sqlActualizarConvenio,
                                                        [nuevoSaldoConvenio, nuevoEstadoConvenio, convenio.id_convenio],
                                                        (updConvErr) => {
                                                            if (updConvErr) {
                                                                return db.rollback(() => res.status(500).send('Error al actualizar saldo del convenio: ' + updConvErr.message));
                                                            }
                                                            return callbackSync();
                                                        }
                                                    );
                                                });
                                            };

                                            const sincronizarCuotasContrato = (callbackSync) => {
                                                const sqlSincronizarCuotas = `
                                                    UPDATE contratos_residentes c
                                                    LEFT JOIN (
                                                        SELECT p.id_contrato,
                                                               COUNT(DISTINCT CASE
                                                                   WHEN COALESCE(pd.numero_cuota_afectada, 0) > 0 THEN pd.numero_cuota_afectada
                                                                   ELSE NULL
                                                               END) AS cuotas_reales
                                                        FROM pagos p
                                                        INNER JOIN pagos_detalle pd ON pd.id_pago = p.id_pago
                                                        WHERE pd.tipo_concepto = 'cuota_terreno'
                                                          AND NOT EXISTS (
                                                              SELECT 1
                                                              FROM facturas_historial fh
                                                              WHERE fh.id_pago = p.id_pago
                                                                AND UPPER(COALESCE(fh.estado_factura, '')) = 'ANULADA'
                                                          )
                                                        GROUP BY p.id_contrato
                                                    ) pagos_resumen ON pagos_resumen.id_contrato = c.id_contrato
                                                    SET c.cuotas_pagadas = COALESCE(pagos_resumen.cuotas_reales, COALESCE(c.cuotas_pagadas, 0)),
                                                        c.cuotas_pendientes = GREATEST(
                                                            COALESCE(c.cuotas_pactadas, c.plazo_meses, 0) - COALESCE(pagos_resumen.cuotas_reales, COALESCE(c.cuotas_pagadas, 0)),
                                                            0
                                                        )
                                                    WHERE c.id_contrato = ?
                                                `;

                                                db.query(sqlSincronizarCuotas, [id_contrato], (cuotasErr) => {
                                                    if (cuotasErr) {
                                                        return db.rollback(() => res.status(500).send('Error al sincronizar cuotas pagadas y pendientes del contrato: ' + cuotasErr.message));
                                                    }
                                                    return callbackSync();
                                                });
                                            };

                                            sincronizarMorosidadExonerada(() => sincronizarMorosidadPagada(() => {
                                            const descuentoCapital = redondear2(montoTerrenoTotal + montoInteresTotal + montoAbonoCapitalTotal);
                                            // Plan lineal: saldo = capital + interes fijo x cuotas - pagado.
                                            const totalPlanPlanoSql = sqlTotalPlanPlano(
                                                'COALESCE(c.monto_total, 0) - COALESCE(c.enganche, 0)',
                                                'c.interes_porcentaje',
                                                'COALESCE(c.cuotas_pactadas, c.plazo_meses, 1)'
                                            );
                                            const toleranciaSaldoSql = sqlToleranciaSaldoPlan(
                                                'COALESCE(c.monto_total, 0) - COALESCE(c.enganche, 0)',
                                                'c.interes_porcentaje', 'COALESCE(c.cuotas_pactadas, c.plazo_meses, 1)', 'c.monto_cuota'
                                            );
                                            const confirmarCobroAsignadoEnCaja = (callbackConfirmacion) => {
                                                if (!idCobroAsignado) return callbackConfirmacion();

                                                const fechaMesAplicacion = parsearEtiquetaMes(mesesAProcesar[0] || '');
                                                if (!(fechaMesAplicacion instanceof Date) || Number.isNaN(fechaMesAplicacion.getTime())) {
                                                    return callbackConfirmacion();
                                                }
                                                const fechaAplicacion = `${fechaMesAplicacion.getFullYear()}-${String(fechaMesAplicacion.getMonth() + 1).padStart(2, '0')}-01`;
                                                db.query(`
                                                    UPDATE cobros_asignados
                                                    SET estado = 'pagado',
                                                        fecha_cobrado = NOW(),
                                                        id_pago = ?,
                                                        confirmado_en = 'caja',
                                                        id_usuario_confirmacion = ?
                                                    WHERE id_cobro_asignado = ?
                                                      AND id_contrato = ?
                                                      AND fecha_aplicacion = ?
                                                      AND ROUND(monto, 2) = ROUND(?, 2)
                                                      AND LOWER(COALESCE(estado, 'activo')) = 'activo'
                                                `, [
                                                    lastIdPago,
                                                    Number(id_usuario || 0) || null,
                                                    idCobroAsignado,
                                                    Number(id_contrato),
                                                    fechaAplicacion,
                                                    totalTransaccion
                                                ], (asignadoErr, resultadoAsignado) => {
                                                    if (asignadoErr) {
                                                        return db.rollback(() => res.status(500).send('No se pudo sincronizar el cobro asignado con el recibo de Caja: ' + asignadoErr.message));
                                                    }
                                                    cobroAsignadoConfirmadoEnCaja = Number(resultadoAsignado?.affectedRows || 0) === 1;
                                                    return callbackConfirmacion();
                                                });
                                            };
                                            const finalizarConConvenio = () => sincronizarConvenio(
                                                descuentoCapital,
                                                () => sincronizarCuotasContrato(() => confirmarCobroAsignadoEnCaja(finalizarCommit))
                                            );

                                            if (descuentoCapital > 0) {
                                                const sqlRestar = `
                                                    UPDATE contratos_residentes c
                                                    LEFT JOIN (
                                                        SELECT p.id_contrato,
                                                               COALESCE(SUM(CASE WHEN pd.tipo_concepto IN ('cuota_terreno', 'interes', 'abono_capital') THEN pd.subtotal ELSE 0 END), 0) AS total_pagado
                                                        FROM pagos p
                                                        INNER JOIN pagos_detalle pd ON pd.id_pago = p.id_pago
                                                        GROUP BY p.id_contrato
                                                    ) pagos ON pagos.id_contrato = c.id_contrato
                                                    SET c.saldo_pendiente = CASE
                                                        WHEN (${totalPlanPlanoSql} - COALESCE(pagos.total_pagado, 0)) <= ${toleranciaSaldoSql} THEN 0
                                                        ELSE (${totalPlanPlanoSql} - COALESCE(pagos.total_pagado, 0))
                                                    END,
                                                        c.estado = CASE
                                                            WHEN c.saldo_pendiente <= 0.009 THEN 'finalizado'
                                                            ELSE 'activo'
                                                        END
                                                    WHERE c.id_contrato = ?
                                                `;
                                                db.query(sqlRestar, [id_contrato], (updErr) => {
                                                    if (updErr) return db.rollback(() => res.status(500).send("Error al actualizar saldo: " + updErr.message));
                                                    db.query(`
                                                        UPDATE ventas_propiedad vp
                                                        INNER JOIN contratos_residentes c ON c.id_contrato = vp.id_contrato
                                                        SET vp.saldo_pendiente = COALESCE(c.saldo_pendiente, 0),
                                                            vp.estado_venta = CASE
                                                                WHEN LOWER(COALESCE(c.estado, 'activo')) IN ('activo', 'vigente') THEN 'vigente'
                                                                ELSE LOWER(COALESCE(c.estado, 'vigente'))
                                                            END
                                                        WHERE c.id_contrato = ?
                                                    `, [id_contrato], (ventaErr) => {
                                                        // La venta es un resumen auxiliar: una falla de sincronización
                                                        // nunca debe cancelar un cobro que ya fue validado correctamente.
                                                        if (ventaErr && ventaErr.code !== 'ER_NO_SUCH_TABLE' && ventaErr.code !== 'ER_BAD_FIELD_ERROR') {
                                                            console.error('[caja] no se pudo sincronizar ventas_propiedad:', ventaErr.message);
                                                        }
                                                        return finalizarConConvenio();
                                                    });
                                                });
                                            } else {
                                                return sincronizarCuotasContrato(() => finalizarConConvenio());
                                            }
                                            }));
                                        };

                                        const marcarExtrasComoPagados = (onSuccess) => {
                                            const idsPagoExtra = [...new Set(
                                                (serviciosSolicitados || [])
                                                    .filter((s) => s.es_extraordinario && Number.isInteger(s.id_pago_extra) && s.id_pago_extra > 0)
                                                    .map((s) => Number(s.id_pago_extra))
                                            )];

                                            if (!idsPagoExtra.length) {
                                                return onSuccess();
                                            }

                                            const placeholdersExtra = idsPagoExtra.map(() => '?').join(',');
                                            const sqlMarcarExtra = `
                                                UPDATE pagos_extraordinarios
                                                SET estado = 'pagado', fecha_pago = CURDATE()
                                                WHERE id_contrato = ?
                                                  AND id_pago_extra IN (${placeholdersExtra})
                                                  AND LOWER(COALESCE(estado, 'pendiente')) = 'pendiente'
                                            `;

                                            db.query(sqlMarcarExtra, [id_contrato, ...idsPagoExtra], (extraUpdErr) => {
                                                if (extraUpdErr) {
                                                    return db.rollback(() => res.status(500).send("No se pudieron actualizar los cargos extraordinarios cobrados."));
                                                }
                                                return onSuccess();
                                            });
                                        };

                                        marcarExtrasComoPagados(() => {
                                            registrarHistorialFactura({
                                                idPago: lastIdPago,
                                                idContrato: id_contrato,
                                                idResidente: id_residente,
                                                idUsuario: idUsuarioSeguro,
                                                correlativo: correlativoFinal,
                                                detalleValues,
                                                serviciosSolicitados,
                                                serviciosMesInicial,
                                                numeroRecibo: numero_recibo,
                                                metodoPago: metodo_pago,
                                                bancoPago: banco_pago,
                                                fechaOperacion: fecha_operacion,
                                                boletaReferencia: boleta_referencia,
                                                observaciones,
                                                mesesPagados: mesesAProcesar,
                                                totalTransaccion,
                                                montoMora: moraTotal,
                                                morasExoneradas,
                                                modalidadPago: saldoRows[0]?.modalidad_pago || 'financiado',
                                                callback: (histErr) => {
                                                    if (histErr) {
                                                        return db.rollback(() => res.status(500).send("No se pudo guardar evidencia fiscal inmutable del comprobante."));
                                                    }
                                                    return continuarConSaldoYCommit();
                                                }
                                            });
                                        });
                                    });

                                if (!idsServiciosDetalle.length) {
                                    return insertarDetalles();
                                }

                                const placeholdersServicios = idsServiciosDetalle.map(() => '?').join(', ');
                                db.query(
                                    `SELECT id_servicio FROM servicios WHERE id_servicio IN (${placeholdersServicios})`,
                                    idsServiciosDetalle,
                                    (servCheckErr, servCheckRows) => {
                                        if (servCheckErr) {
                                            return db.rollback(() => res.status(500).send('Error validando conceptos de servicio antes de facturar: ' + servCheckErr.message));
                                        }

                                        const idsValidosDetalle = new Set((servCheckRows || []).map((row) => Number(row.id_servicio)));
                                        const idsInvalidosDetalle = idsServiciosDetalle.filter((id) => !idsValidosDetalle.has(id));

                                        if (idsInvalidosDetalle.length) {
                                            return db.rollback(() => res.status(400).send(`Hay servicios invalidos en el cobro: ${idsInvalidosDetalle.join(', ')}. Actualiza los servicios asignados del contrato antes de cobrar.`));
                                        }

                                        return insertarDetalles();
                                    }
                                );
                            };

                            if (correlativoAsignado) {
                                return finalizarConDetalles();
                            }

                            return db.rollback(() => res.status(400).send("No hay correlativo fiscal disponible para este usuario. Asigna correlativos antes de registrar el cobro."));
                        });
                    };

                    return reservarCorrelativoAsignado(idUsuarioSeguro, idEmpresaFacturacion, (asignErr, asignacionReservada) => {
                        if (asignErr) {
                            return db.rollback(() => res.status(500).send("Error al obtener correlativo asignado al usuario: " + asignErr.message));
                        }

                        if (asignacionReservada?.correlativo) {
                            return continuarConInsertPago(asignacionReservada.correlativo, asignacionReservada.id_resolucion, {
                                id_asignacion: asignacionReservada.id_asignacion,
                                origen: 'asignado'
                            });
                        }

                        const sqlResolucionUsuario = `
                            SELECT rf.id_resolucion, rf.id_empresa, rf.numero_resolucion, rf.serie, rf.correlativo_actual, rf.rango_final
                            FROM resoluciones_facturas rf
                            LEFT JOIN empresas e_rf ON e_rf.id_empresa = rf.id_empresa
                            LEFT JOIN empresas e_req ON e_req.id_empresa = ?
                            WHERE rf.id_usuario = ?
                              AND LOWER(TRIM(COALESCE(rf.estado, 'activo'))) = 'activo'
                              AND rf.correlativo_actual BETWEEN rf.rango_inicial AND rf.rango_final
                              AND (rf.fecha_vencimiento IS NULL OR rf.fecha_vencimiento >= CURDATE())
                              AND (
                                  ? IS NULL
                                  OR rf.id_empresa = ?
                                  OR UPPER(TRIM(COALESCE(e_rf.nombre_empresa, ''))) = UPPER(TRIM(COALESCE(e_req.nombre_empresa, '')))
                              )
                            ORDER BY rf.fecha_vencimiento ASC, rf.id_resolucion ASC
                            LIMIT 1
                        `;

                        db.query(sqlResolucionUsuario, [idEmpresaFacturacion, idUsuarioSeguro, idEmpresaFacturacion, idEmpresaFacturacion], (resErr, resRows) => {
                            if (resErr) {
                                return db.rollback(() => res.status(500).send("Error al obtener resolución asignada al usuario: " + resErr.message));
                            }

                            if (!resRows || !resRows.length) {
                                return continuarConInsertPago(null, null, {
                                    id_asignacion: null,
                                    origen: 'temporal'
                                });
                            }

                            const resolucion = resRows[0];
                            const correlativoNumero = Number(resolucion.correlativo_actual || 0);
                            const rangoFinal = Number(resolucion.rango_final || 0);

                            if (!Number.isFinite(correlativoNumero) || correlativoNumero <= 0 || correlativoNumero > rangoFinal) {
                                return continuarConInsertPago(null, null, {
                                    id_asignacion: null,
                                    origen: 'temporal'
                                });
                            }

                            const correlativoGenerado = `${resolucion.serie}-${String(correlativoNumero).padStart(8, '0')}`;
                            const siguienteCorrelativo = correlativoNumero + 1;

                            db.query(
                                'UPDATE resoluciones_facturas SET correlativo_actual = ? WHERE id_resolucion = ?',
                                [siguienteCorrelativo, resolucion.id_resolucion],
                                (updErr) => {
                                    if (updErr) {
                                        return db.rollback(() => res.status(500).send("No se pudo reservar correlativo de la resolución asignada al usuario."));
                                    }

                                    return sincronizarCorrelativoResolucionesEquivalentes({
                                        idResolucionBase: resolucion.id_resolucion,
                                        idUsuario: idUsuarioSeguro,
                                        numeroResolucion: resolucion.numero_resolucion,
                                        serie: resolucion.serie,
                                        correlativoActual: siguienteCorrelativo
                                    }, (syncErr) => {
                                        if (syncErr) {
                                            return db.rollback(() => res.status(500).send("No se pudo sincronizar correlativos entre empresas asignadas."));
                                        }

                                        return continuarConInsertPago(correlativoGenerado, resolucion.id_resolucion, {
                                            id_asignacion: null,
                                            origen: 'resolucion_usuario'
                                        });
                                    });
                                }
                            );
                        });
                    });
                });
            });
            };

            return validarServiciosYContinuar();
            });
            });
        });
        });
    });
});
});

module.exports = router;
