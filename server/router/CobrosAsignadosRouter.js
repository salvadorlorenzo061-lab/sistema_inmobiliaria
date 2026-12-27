const express = require('express');
const db = require('../Conexion');
const { registrarAuditoria, obtenerIP } = require('../auditingMiddleware');

const router = express.Router();
router.use(express.json());

const queryAsync = (sql, params = []) => new Promise((resolve, reject) => {
    db.query(sql, params, (err, rows) => {
        if (err) return reject(err);
        return resolve(rows);
    });
});

let tablaPreparadaPromise = null;
const asegurarTabla = () => {
    if (!tablaPreparadaPromise) {
        tablaPreparadaPromise = (async () => {
            await queryAsync(`
        CREATE TABLE IF NOT EXISTS cobros_asignados (
            id_cobro_asignado INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
            id_contrato INT NOT NULL,
            id_usuario_asignado INT NOT NULL,
            monto DECIMAL(12,2) NOT NULL DEFAULT 0,
            fecha_aplicacion DATE NULL,
            descripcion VARCHAR(255) NOT NULL,
            observaciones TEXT NULL,
            estado VARCHAR(20) NOT NULL DEFAULT 'activo',
            fecha_cobrado DATETIME NULL,
            id_pago INT NULL,
            confirmado_en VARCHAR(20) NULL,
            id_usuario_confirmacion INT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            INDEX idx_cobros_asignados_contrato (id_contrato),
            INDEX idx_cobros_asignados_estado (estado),
            INDEX idx_cobros_asignados_fecha (fecha_aplicacion)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
            const columnas = await queryAsync("SHOW COLUMNS FROM cobros_asignados LIKE 'id_usuario_confirmacion'");
            if (!columnas.length) {
                await queryAsync('ALTER TABLE cobros_asignados ADD COLUMN id_usuario_confirmacion INT NULL');
            }
        })().catch((error) => {
            tablaPreparadaPromise = null;
            throw error;
        });
    }
    return tablaPreparadaPromise;
};

const responderError = (res, error, mensaje) => {
    console.error(mensaje, error);
    return res.status(500).json({ message: mensaje, detail: error?.sqlMessage || error?.message || 'Error desconocido' });
};

const obtenerDetalle = (id) => queryAsync(`
    SELECT
        ca.*,
        c.codigo_contrato,
        c.id_residente,
        r.nombre AS nombre_residente,
        u.nombre AS nombre_usuario_asignado,
        rol.nombre_rol,
        pago.fecha_pago AS fecha_pago_real
    FROM cobros_asignados ca
    LEFT JOIN contratos_residentes c ON c.id_contrato = ca.id_contrato
    LEFT JOIN residentes r ON r.id_residente = c.id_residente
    LEFT JOIN usuarios u ON u.id_usuario = ca.id_usuario_asignado
    LEFT JOIN roles rol ON rol.id_rol = u.id_rol
    LEFT JOIN pagos pago ON pago.id_pago = ca.id_pago
    WHERE ca.id_cobro_asignado = ?
    LIMIT 1
`, [id]);

const validarMesAplicacion = (valor) => {
    const mes = String(valor || '').trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) return null;
    return `${mes}-01`;
};

const validarDatosCobro = (body = {}) => {
    const idContrato = Number(body.id_contrato || 0);
    const idUsuario = Number(body.id_usuario_asignado || 0);
    const monto = Number(body.monto);
    const fechaAplicacion = validarMesAplicacion(body.fecha_aplicacion);
    const descripcion = String(body.descripcion || '').trim();
    const observaciones = String(body.observaciones || '').trim() || null;

    if (!Number.isInteger(idContrato) || idContrato <= 0) {
        return { error: 'Debe seleccionar un contrato válido.' };
    }
    if (!Number.isInteger(idUsuario) || idUsuario <= 0) {
        return { error: 'Debe asignar el cobro a un usuario.' };
    }
    if (!Number.isFinite(monto) || monto <= 0) {
        return { error: 'El monto debe ser mayor que cero.' };
    }
    if (!fechaAplicacion) {
        return { error: 'Seleccione el mes de aplicación del cobro.' };
    }
    if (!descripcion) {
        return { error: 'La descripción del cobro es obligatoria.' };
    }

    return {
        idContrato,
        idUsuario,
        monto: Number(monto.toFixed(2)),
        fechaAplicacion,
        descripcion,
        observaciones
    };
};

router.get('/', async (_req, res) => {
    try {
        await asegurarTabla();
        const rows = await queryAsync(`
            SELECT
                ca.*,
                c.codigo_contrato,
                c.id_residente,
                r.nombre AS nombre_residente,
                u.nombre AS nombre_usuario_asignado,
                rol.nombre_rol,
                pago.fecha_pago AS fecha_pago_real
            FROM cobros_asignados ca
            LEFT JOIN contratos_residentes c ON c.id_contrato = ca.id_contrato
            LEFT JOIN residentes r ON r.id_residente = c.id_residente
            LEFT JOIN usuarios u ON u.id_usuario = ca.id_usuario_asignado
            LEFT JOIN roles rol ON rol.id_rol = u.id_rol
            LEFT JOIN pagos pago ON pago.id_pago = ca.id_pago
            ORDER BY ca.id_cobro_asignado DESC
        `);
        return res.status(200).json(rows);
    } catch (error) {
        return responderError(res, error, 'No se pudieron cargar los cobros asignados.');
    }
});

router.post('/crear', async (req, res) => {
    try {
        await asegurarTabla();
        const datos = validarDatosCobro(req.body);
        if (datos.error) return res.status(400).json({ message: datos.error });

        const [contrato] = await queryAsync(
            'SELECT id_contrato FROM contratos_residentes WHERE id_contrato = ? LIMIT 1',
            [datos.idContrato]
        );
        if (!contrato) return res.status(404).json({ message: 'No se encontró el contrato seleccionado.' });

        const [usuario] = await queryAsync(
            'SELECT id_usuario FROM usuarios WHERE id_usuario = ? LIMIT 1',
            [datos.idUsuario]
        );
        if (!usuario) return res.status(404).json({ message: 'No se encontró el usuario asignado.' });

        const result = await queryAsync(`
            INSERT INTO cobros_asignados
                (id_contrato, id_usuario_asignado, monto, fecha_aplicacion, descripcion, observaciones, estado)
            VALUES (?, ?, ?, ?, ?, ?, 'activo')
        `, [
            datos.idContrato,
            datos.idUsuario,
            datos.monto,
            datos.fechaAplicacion,
            datos.descripcion,
            datos.observaciones
        ]);
        const [detalle] = await obtenerDetalle(result.insertId);
        const usuarioId = Number(req.header('x-user-id') || req.body?.id_usuario || 0) || null;
        const usuarioNombre = String(req.header('x-user-name') || req.body?.nombre_usuario || 'SISTEMA').trim();
        registrarAuditoria(
            usuarioId,
            usuarioNombre,
            'CREAR_COBRO_ASIGNADO',
            'cobros_asignados',
            `Cobro asignado #${result.insertId} creado para contrato #${datos.idContrato}`,
            obtenerIP(req),
            'exitoso'
        );
        return res.status(201).json({ message: 'Cobro asignado registrado.', detalle });
    } catch (error) {
        return responderError(res, error, 'No se pudo crear el cobro asignado.');
    }
});

router.put('/actualizar', async (req, res) => {
    try {
        await asegurarTabla();
        const id = Number(req.body?.id_cobro_asignado || 0);
        const datos = validarDatosCobro(req.body);
        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({ message: 'El ID del cobro asignado no es válido.' });
        }
        if (datos.error) return res.status(400).json({ message: datos.error });

        const [contrato] = await queryAsync(
            'SELECT id_contrato FROM contratos_residentes WHERE id_contrato = ? LIMIT 1',
            [datos.idContrato]
        );
        if (!contrato) return res.status(404).json({ message: 'No se encontró el contrato seleccionado.' });
        const [usuario] = await queryAsync(
            'SELECT id_usuario FROM usuarios WHERE id_usuario = ? LIMIT 1',
            [datos.idUsuario]
        );
        if (!usuario) return res.status(404).json({ message: 'No se encontró el usuario asignado.' });

        const result = await queryAsync(`
            UPDATE cobros_asignados
            SET id_contrato = ?,
                id_usuario_asignado = ?,
                monto = ?,
                fecha_aplicacion = ?,
                descripcion = ?,
                observaciones = ?
            WHERE id_cobro_asignado = ?
              AND LOWER(COALESCE(estado, 'activo')) = 'activo'
        `, [
            datos.idContrato,
            datos.idUsuario,
            datos.monto,
            datos.fechaAplicacion,
            datos.descripcion,
            datos.observaciones,
            id
        ]);
        if (!result.affectedRows) {
            const [registroActivo] = await queryAsync(`
                SELECT id_cobro_asignado
                FROM cobros_asignados
                WHERE id_cobro_asignado = ?
                  AND LOWER(COALESCE(estado, 'activo')) = 'activo'
                LIMIT 1
            `, [id]);
            if (!registroActivo) {
                return res.status(409).json({ message: 'El cobro no existe o ya no está activo para edición.' });
            }
        }

        const [detalle] = await obtenerDetalle(id);
        return res.status(200).json({ message: 'Cobro asignado actualizado.', detalle });
    } catch (error) {
        return responderError(res, error, 'No se pudo actualizar el cobro asignado.');
    }
});

router.put('/estado/:id_cobro_asignado', async (req, res) => {
    try {
        await asegurarTabla();
        const id = Number(req.params.id_cobro_asignado || 0);
        const estado = String(req.body?.estado || '').toLowerCase();
        const usuarioId = Number(req.header('x-user-id') || req.body?.id_usuario || 0) || null;
        const estadosValidos = ['activo', 'pagado', 'anulado', 'exonerado'];
        if (!Number.isInteger(id) || id <= 0 || !estadosValidos.includes(estado)) {
            return res.status(400).json({ message: 'ID o estado de cobro inválido.' });
        }

        const [actual] = await queryAsync(
            'SELECT estado, id_pago FROM cobros_asignados WHERE id_cobro_asignado = ? LIMIT 1',
            [id]
        );
        if (!actual) return res.status(404).json({ message: 'No se encontró el cobro asignado.' });
        const estadoActual = String(actual.estado || '').toLowerCase();
        if (estadoActual === estado) {
            return res.status(409).json({ message: 'El cobro ya tiene ese estado.' });
        }
        if (estadoActual === 'pagado' && Number(actual.id_pago || 0) > 0 && estado !== 'pagado') {
            return res.status(409).json({ message: 'Este cobro tiene un recibo de Caja. Anule el recibo desde Anular Cobro para conservar la conciliación.' });
        }
        if (estadoActual === 'pagado' && estado !== 'activo') {
            return res.status(409).json({ message: 'Un cobro pagado manualmente solo puede reactivarse.' });
        }
        if (estadoActual !== 'activo' && estado !== 'activo') {
            return res.status(409).json({ message: 'Reactive el cobro antes de cambiar su estado.' });
        }

        const esPagoManual = estado === 'pagado';
        const resultado = await queryAsync(`
            UPDATE cobros_asignados
            SET estado = ?,
                fecha_cobrado = ${esPagoManual ? 'NOW()' : 'NULL'},
                confirmado_en = ?,
                id_usuario_confirmacion = ?,
                id_pago = NULL
            WHERE id_cobro_asignado = ?
              AND LOWER(COALESCE(estado, 'activo')) = ?
        `, [estado, esPagoManual ? 'manual' : null, esPagoManual ? usuarioId : null, id, estadoActual]);
        if (!resultado.affectedRows) {
            return res.status(409).json({ message: 'El cobro cambió de estado durante la operación; vuelva a cargarlo.' });
        }

        const [detalle] = await obtenerDetalle(id);
        const usuarioNombre = String(req.header('x-user-name') || 'SISTEMA').trim();
        registrarAuditoria(
            usuarioId,
            usuarioNombre,
            'CAMBIAR_ESTADO_COBRO_ASIGNADO',
            'cobros_asignados',
            `Cobro asignado #${id} actualizado a estado ${estado}`,
            obtenerIP(req),
            'exitoso'
        );
        return res.status(200).json({ message: 'Estado del cobro actualizado.', detalle });
    } catch (error) {
        return responderError(res, error, 'No se pudo actualizar el estado del cobro.');
    }
});

module.exports = router;
