import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { jsPDF } from 'jspdf';
import Swal from 'sweetalert2';
import 'bootstrap/dist/css/bootstrap.min.css';
import { getPaginatedData, PaginationControls } from '../utils/paginationUtils';
import { buildConsolidatedInvoiceRows, renderFacturaComprobante, formatearNotaMoraExonerada } from '../utils/facturaPdf';
import { formatearCuota, generarTablaAmortizacion } from '../utils/amortizacion';
import { API_BASE_URL } from '../config';

// El sistema emite un unico formato de documento (FACTURA / COMPROBANTE DE COBRO).
// Los layouts de Recibo Juridico y Recibo de Caja se conservan mas abajo, desactivados.
const USAR_FORMATO_RECIBO_JURIDICO = false;

const getImageFormatFromDataUrl = (dataUrl = '') => {
    const match = dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,/i);
    if (!match) return 'PNG';
    const rawFormat = match[1].toLowerCase();
    if (rawFormat === 'jpg' || rawFormat === 'jpeg') return 'JPEG';
    if (rawFormat === 'webp') return 'WEBP';
    return 'PNG';
};

const normalizeImageDataUrl = (value = '') => {
    if (!value || typeof value !== 'string') return '';

    const raw = String(value).trim();
    if (!raw) return '';

    if (/^data:image\/[a-zA-Z0-9+.-]+;base64,/i.test(raw)) {
        return raw;
    }

    const base64Part = raw.includes('base64,') ? raw.split('base64,')[1] : raw;
    const cleaned = String(base64Part || '').replace(/\s+/g, '');
    if (!cleaned) return '';

    const looksLikeBase64 = /^[A-Za-z0-9+/=]+$/.test(cleaned);
    if (!looksLikeBase64) return '';

    let mime = 'image/png';
    if (cleaned.startsWith('/9j/')) {
        mime = 'image/jpeg';
    } else if (cleaned.startsWith('UklGR')) {
        mime = 'image/webp';
    } else if (cleaned.startsWith('iVBOR')) {
        mime = 'image/png';
    }

    return `data:${mime};base64,${cleaned}`;
};

const normalizeSearchValue = (value = '') => String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

const UNIDADES = ['', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce', 'trece', 'catorce', 'quince', 'dieciseis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiuno', 'veintidos', 'veintitres', 'veinticuatro', 'veinticinco', 'veintiseis', 'veintisiete', 'veintiocho', 'veintinueve'];
const DECENAS = ['', '', 'veinte', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
const CENTENAS = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos', 'setecientos', 'ochocientos', 'novecientos'];

const cientosALetras = (n) => {
    if (n === 100) return 'cien';
    const c = Math.floor(n / 100);
    const r = n % 100;
    if (r === 0) return CENTENAS[c];
    if (r < 30) return `${CENTENAS[c]} ${UNIDADES[r]}`.trim();
    const d = Math.floor(r / 10);
    const u = r % 10;
    return `${CENTENAS[c]} ${DECENAS[d]}${u ? ` y ${UNIDADES[u]}` : ''}`.trim();
};

const numeroALetrasRecibo = (n) => {
    const numero = Math.floor(Number(n || 0));
    if (!Number.isFinite(numero) || numero <= 0) return 'cero';
    let restante = numero;
    let salida = '';

    if (restante >= 1000000) {
        const millones = Math.floor(restante / 1000000);
        salida += `${numeroALetrasRecibo(millones)} ${millones === 1 ? 'millon' : 'millones'} `;
        restante %= 1000000;
    }
    if (restante >= 1000) {
        const miles = Math.floor(restante / 1000);
        salida += `${miles === 1 ? 'mil' : `${cientosALetras(miles)} mil`} `;
        restante %= 1000;
    }
    if (restante > 0) salida += cientosALetras(restante);
    return salida.trim();
};

const montoALetrasRecibo = (monto) => {
    const base = numeroALetrasRecibo(monto);
    return `${base.charAt(0).toUpperCase()}${base.slice(1)} quetzales exactos`;
};

const fechaLargaGT = (valor) => {
    const fecha = valor instanceof Date && !Number.isNaN(valor.getTime()) ? valor : new Date();
    return fecha.toLocaleDateString('es-GT', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    });
};

const getUsuarioSesion = () => {
    try {
        return JSON.parse(localStorage.getItem('usuario') || '{}');
    } catch {
        return {};
    }
};

const esRolJuridico = (usuario = {}) => {
    const rol = String(usuario?.nombre_rol || '').toLowerCase();
    return rol.includes('jurid') || rol.includes('legal');
};

const BANCOS_GUATEMALA = [
    'Banco Industrial',
    'Banco G&T Continental',
    'Banco Agromercantil de Guatemala',
    'Banco Internacional',
    'Banco Promerica',
    'Banrural',
    'Banco Ficohsa Guatemala',
    'Banco Cuscatlan Guatemala',
    'Banco de los Trabajadores',
    'Banco Azteca Guatemala',
    'Banco Inmobiliario',
    'Banco CHN',
    'Banco Americano',
    'Banco Industrial Internacional',
    'Banco Lafise',
    'Credibanco',
    'Otro'
];

const NOMBRES_MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const etiquetaMesDesdeFecha = (fecha) => {
    if (!(fecha instanceof Date) || Number.isNaN(fecha.getTime())) {
        return '';
    }
    return `${NOMBRES_MESES[fecha.getMonth()]} ${fecha.getFullYear()}`;
};

const PREFILL_CAJA_KEY = 'prefill_caja_desde_cuenta_estado';

const Caja = () => {
    const usuarioSesion = getUsuarioSesion();
    const rolSesion = String(usuarioSesion?.nombre_rol || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
    const esUsuarioJuridico = rolSesion.includes('jurid') || rolSesion.includes('legal');
    const esUsuarioGestorCobros = rolSesion.includes('gestor') && rolSesion.includes('cobro');
    const getNitDisplay = (nit) => (nit && String(nit).trim() ? String(nit).trim() : 'C/F');
    const getSaldoDisplay = (saldo) => Math.max(parseFloat(saldo || 0), 0);
    const redondear2 = (valor) => parseFloat((Number(valor || 0)).toFixed(2));
    // Caja NO define su propio plan financiero: consume el mismo que pacta el modulo de Contratos.
    // Unica formula del sistema (plan lineal oficial de las tablas PDF):
    //   capital financiado = Precio Total del contrato (saldo/monto_total) - Enganche
    //   interes por cuota  = capital x tasa anual / 12 (FIJO todos los meses)
    //   cuota mensual      = capital fijo por cuota + interes fijo (constante)
    // De esa forma la "Cuota 1+ (capital + interes)" de Caja coincide con el
    // "Monto de Cuota (Auto)" que muestra y guarda el contrato.
    const calcularPlanFinancieroContrato = (contrato = {}) => {
        const tieneConvenioActivo = Number(contrato?.id_convenio_activo || 0) > 0;
        const saldoPendiente = Math.max(parseFloat(contrato?.saldo_pendiente || 0), 0);
        // El convenio modifica el financiamiento, no elimina el enganche contractual.
        // Si su factura fue anulada, Caja debe volver a mostrarlo como Cuota 0.
        const enganche = Math.max(parseFloat(contrato?.enganche ?? contrato?.enganche_total ?? 0), 0);
        const enganchePagado = Math.max(parseFloat(contrato?.enganche_pagado || 0), 0);
        const capitalPagadoTotal = Math.max(parseFloat(contrato?.capital_pagado_total || 0), 0);
        const cuotasPactadas = Math.max(parseInt(contrato?.plazo_meses || contrato?.cuotas_pactadas || 0, 10), 0);
        const cuotasPagadas = Math.max(parseInt(contrato?.cuotas_pagadas || 0, 10), 0);
        const cuotasPendientes = Math.max(cuotasPactadas - cuotasPagadas, 0);
        const enganchePendiente = Math.max(parseFloat(contrato?.enganche_pendiente || 0), 0);
        const interesPorcentaje = tieneConvenioActivo
            ? 0
            : Math.max(parseFloat(contrato?.interes_porcentaje || 0), 0);

        // El precio original nunca se reconstruye desde el saldo pendiente. El saldo ya
        // incluye capital e interés pendiente y descontarle otra vez el enganche altera la cuota.
        const precioOriginal = Math.max(parseFloat(contrato?.monto_total_original || 0), 0);
        const capitalTotalContrato = tieneConvenioActivo
            ? parseFloat(precioOriginal.toFixed(2))
            : parseFloat(Math.max(precioOriginal - enganche, 0).toFixed(2));
        const capitalPagadoFinanciado = tieneConvenioActivo
            ? 0
            : Math.max(parseFloat((capitalPagadoTotal - enganchePagado).toFixed(2)), 0);
        // saldoPendiente (monto_total) ya viene neto de lo abonado, por eso el capital
        // financiado pactado es tambien el capital que queda por cobrar.
        const capitalPendienteFinanciado = capitalTotalContrato;
        const capitalBaseInteres = capitalTotalContrato;
        // Tabla del plan lineal oficial (cliente/src/utils/amortizacion.js):
        // capital fijo e interes fijo por cuota; la ultima cuota cierra en cero.
        // La cuota guardada del contrato se respeta solo si amortiza el plan.
        const cuotaRegularGuardada = redondear2(Math.max(parseFloat(contrato?.monto_cuota || 0), 0));
        const tablaContratoCompleta = generarTablaAmortizacion(
            capitalBaseInteres,
            interesPorcentaje,
            cuotasPactadas,
            0,
            cuotaRegularGuardada
        );
        const tablaAmortizacion = tieneConvenioActivo
            ? tablaContratoCompleta
            : tablaContratoCompleta.filter((fila) => Number(fila?.numero_cuota || 0) > cuotasPagadas);
        const cuotaMensualConInteres = tablaAmortizacion[0]?.cuota_estimada || 0;
        // Capital de la cuota = cuota pactada - interes de la cuota (mismo desglose del contrato).
        const capitalPorCuota = parseFloat(Number(tablaAmortizacion[0]?.capital_cuota || 0).toFixed(2));
        const interesTotalContrato = parseFloat(
            tablaAmortizacion.reduce((sum, fila) => sum + Number(fila.interes_mes || 0), 0).toFixed(2)
        );
        const interesPorCuota = tablaAmortizacion.length > 0
            ? parseFloat((interesTotalContrato / tablaAmortizacion.length).toFixed(2))
            : 0;
        const cuotaTotalConInteres = tablaAmortizacion.length > 0 ? cuotaMensualConInteres : 0;
        const cuotasRestantes = tablaAmortizacion.length;
        const totalContratoConInteres = parseFloat(((capitalPendienteFinanciado + enganchePendiente) + interesTotalContrato).toFixed(2));

        return {
            saldoPendiente,
            precioTotalContrato: parseFloat((capitalTotalContrato + enganche).toFixed(2)),
            enganche,
            enganchePagado,
            capitalPorCuota,
            capitalPagadoTotal,
            capitalPagadoFinanciado,
            capitalPendienteFinanciado,
            cuotasPactadas,
            cuotasPagadas,
            cuotasPendientes,
            interesPorcentaje,
            capitalTotalContrato,
            capitalBaseInteres,
            interesTotalContrato,
            interesPorCuota,
            cuotaTotalConInteres,
            tablaContratoCompleta,
            tablaAmortizacion,
            cuotasRestantes,
            totalContratoConInteres
        };
    };

    const esServicioCobroUnico = (periodicidad = '', nombreServicio = '') => {
        const periodicidadNormalizada = String(periodicidad || '').trim().toLowerCase();
        if (periodicidadNormalizada === 'unico') {
            return true;
        }
        if (periodicidadNormalizada === 'mensual') {
            return false;
        }

        const nombre = String(nombreServicio || '')
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .trim();

        return ['derecho', 'paja', 'instalacion', 'conexion', 'matricula', 'inscripcion']
            .some((fragmento) => nombre.includes(fragmento));
    };

    const filtrarServiciosMostrables = (servicios = []) => {
        return (Array.isArray(servicios) ? servicios : []).filter((servicio) => {
            const esUnico = typeof servicio?.es_cobro_unico === 'boolean'
                ? servicio.es_cobro_unico
                : esServicioCobroUnico(servicio?.periodicidad, servicio?.nombre_servicio);
            const yaPagadoAlgunaVez = Boolean(servicio?.ya_pagado_alguna_vez);

            // El flujo funcional del sistema exige que los servicios activos sigan visibles y
            // seleccionables en cada mes. Si el usuario desmarca un servicio, entonces el cobro
            // queda limitado a la cuota financiada y a la mora según corresponda.
            if (esUnico && yaPagadoAlgunaVez) {
                return true;
            }

            return true;
        });
    };

    const filtrarServiciosPorRol = (servicios = []) => (
        esUsuarioGestorCobros ? [] : filtrarServiciosMostrables(servicios)
    );

    const esCobroUnicoServicio = (servicio = {}) => {
        if (typeof servicio?.es_cobro_unico === 'boolean') {
            return servicio.es_cobro_unico;
        }

        return esServicioCobroUnico(servicio?.periodicidad, servicio?.nombre_servicio);
    };

    // ✅ Función helper para mostrar notificaciones flotantes (toast)
    const mostrarToast = (titulo, tipo = 'success') => {
        Swal.fire({
            icon: tipo,
            title: titulo,
            toast: true,
            position: 'top-end',
            showConfirmButton: false,
            timer: 3000,
            timerProgressBar: true,
            didOpen: (toast) => {
                toast.addEventListener('mouseenter', Swal.stopTimer);
                toast.addEventListener('mouseleave', Swal.resumeTimer);
            }
        });
    };

    // Estados de búsqueda
    const [busqueda, setBusqueda] = useState(''); // Ahora acepta texto o números
    const [listaResidentes, setListaResidentes] = useState([]); // Guarda las coincidencias
    const [listaResidentesPendientes, setListaResidentesPendientes] = useState([]); // Lista inicial de residentes con pagos pendientes
    const [datosDeuda, setDatosDeuda] = useState(null); // Cliente seleccionado actualmente
    const [idResidenteActivo, setIdResidenteActivo] = useState(''); // Guarda el ID del seleccionado para el pago

    // Estados del formulario de cobro
    const [montoAPagar, setMontoAPagar] = useState('');
    const [montoMora, setMontoMora] = useState('0');
    const [mesPagado, setMesPagado] = useState('Enero');
    const [numCuota, setNumCuota] = useState('1');
    const [opcionesCuota, setOpcionesCuota] = useState([]);
    const [metodoPago, setMetodoPago] = useState('Efectivo');
    const [referencia, setReferencia] = useState('');
    const [bancoPago, setBancoPago] = useState('');
    const [fechaOperacion, setFechaOperacion] = useState('');
    const [mesesPendientes, setMesesPendientes] = useState([]);
    const [mesesDetalleMap, setMesesDetalleMap] = useState({});
    // Mes al que pertenece la cuota 0 (enganche): mes de compra/firma del contrato.
    // Lo envia /meses-pendientes para que Caja no lo confunda con el primer mes pendiente.
    const [mesEngancheContrato, setMesEngancheContrato] = useState('');
    const [mesesSeleccionados, setMesesSeleccionados] = useState([]);
    const [montoTotalSeleccionado, setMontoTotalSeleccionado] = useState(0);
    const [montoTerrenoSeleccionado, setMontoTerrenoSeleccionado] = useState(0);
    const [montoEngancheContratoSeleccionado, setMontoEngancheContratoSeleccionado] = useState(0);
    const [montoEngancheContratoAplicado, setMontoEngancheContratoAplicado] = useState(0);
    const [montoEngancheSeleccionado, setMontoEngancheSeleccionado] = useState(0);
    const [montoInteresSeleccionado, setMontoInteresSeleccionado] = useState(0);
    const [morasPendientes, setMorasPendientes] = useState([]);
    const [morasSeleccionadas, setMorasSeleccionadas] = useState([]);
    const [quitarMoraTodo, setQuitarMoraTodo] = useState(false);
    const [quitarMoraMesesSeleccionados, setQuitarMoraMesesSeleccionados] = useState(false);
    const [serviciosContrato, setServiciosContrato] = useState([]);
    const [serviciosSeleccionados, setServiciosSeleccionados] = useState([]);
    const [montoServiciosSeleccionado, setMontoServiciosSeleccionado] = useState(0);
    const [montoCargosExtraSeleccionado, setMontoCargosExtraSeleccionado] = useState(0);
    const [showModalCobro, setShowModalCobro] = useState(false);
    const [cobroAsignadoEnCaja, setCobroAsignadoEnCaja] = useState(null);
    const [prefillCobroAsignadoPendiente, setPrefillCobroAsignadoPendiente] = useState(null);
    const [estadoCorrelativoUsuario, setEstadoCorrelativoUsuario] = useState(null);
    const [estadoCorrelativo, setEstadoCorrelativo] = useState(null);
    const [resumenServiciosIniciales, setResumenServiciosIniciales] = useState(null);
    const [currentPage, setCurrentPage] = useState(1);
    const itemsPerPage = 10;

    useEffect(() => {
        // Solo inicializar el mes por defecto cuando la pantalla acaba de cargar o
        // el usuario no ha elegido aún ningún mes válido. Si el cajero eligió otro
        // mes manualmente, esa decisión debe mantenerse y no debe reescribirse con el
        // primer mes del flujo.
        if (!Array.isArray(mesesPendientes) || !mesesPendientes.length) {
            if (mesPagado) {
                setMesPagado('');
            }
            return;
        }

        if (!mesPagado) {
            setMesPagado(mesesPendientes[0]);
            return;
        }

        if (!mesesPendientes.includes(mesPagado) && !mesPagado.startsWith('Enganche')) {
            setMesPagado(mesesPendientes[0]);
        }
    }, [mesesPendientes]);

    const obtenerUsuarioActivo = () => {
        try {
            const usuario = JSON.parse(localStorage.getItem('usuario') || '{}');
            const id = Number(usuario?.id_usuario);
            return Number.isInteger(id) && id > 0 ? id : null;
        } catch {
            return null;
        }
    };

    const obtenerPrefillCaja = () => {
        try {
            const raw = localStorage.getItem(PREFILL_CAJA_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return null;
            return parsed;
        } catch {
            return null;
        }
    };

    const limpiarPrefillCaja = () => {
        try {
            localStorage.removeItem(PREFILL_CAJA_KEY);
        } catch {
            // noop
        }
    };

    const contratoTieneAsignacionValida = (registro = {}) => {
        const idProyecto = Number(registro?.id_proyecto || 0);
        const idEmpresaFacturacion = Number(registro?.id_empresa_facturacion || 0);
        return Number.isInteger(idProyecto) && idProyecto > 0 && Number.isInteger(idEmpresaFacturacion) && idEmpresaFacturacion > 0;
    };

    const puedeCobrarContrato = (registro = {}) => esUsuarioJuridico
        || (contratoTieneAsignacionValida(registro) && usuarioTienePermisoCobro(registro));

    const usaCuotaCeroEnganche = Number(datosDeuda?.id_convenio_activo || 0) <= 0
        && Math.max(parseFloat(datosDeuda?.enganche || 0), 0) > 0;

    const obtenerNumeroCuotaVisual = (numeroCuotaReal) => {
        const numero = Number(numeroCuotaReal || 0);
        if (!Number.isInteger(numero) || numero < 0) {
            return null;
        }

        return numero;
    };

    const normalizarMesClave = (valor = '') => String(valor || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim();

    const obtenerClaveMesBase = (valor = '') => normalizarMesClave(String(valor || '').split(' ')[0] || '');
    const tieneAnioEnEtiquetaMes = (valor = '') => /\b(19|20)\d{2}\b/.test(String(valor || ''));

    const parsearEtiquetaMes = (valor = '') => {
        const limpio = String(valor || '').trim().replace(/\s+/g, ' ');
        if (!limpio) return null;

        const conAnio = limpio.match(/^([A-Za-zÁÉÍÓÚáéíóúÑñ]+)\s+(\d{4})$/);
        if (conAnio) {
            const indice = obtenerIndiceMesLocal(conAnio[1]);
            if (indice >= 0) {
                return new Date(Number(conAnio[2]), indice, 1);
            }
        }

        const soloMes = limpio.match(/^([A-Za-zÁÉÍÓÚáéíóúÑñ]+)$/);
        if (soloMes) {
            const indice = obtenerIndiceMesLocal(soloMes[1]);
            if (indice >= 0) {
                return new Date(new Date().getFullYear(), indice, 1);
            }
        }

        const indice = obtenerIndiceMesLocal(limpio);
        if (indice >= 0) {
            return new Date(new Date().getFullYear(), indice, 1);
        }

        return null;
    };

    // La cuota 0 (enganche) es SIEMPRE el mes de compra/firma del contrato que envia el backend.
    // Antes se tomaba "el primer mes pendiente", por eso la etiqueta y el monto cambiaban segun
    // los meses que el cajero marcaba. Ahora depende solo de datos del contrato.
    const esMesEngancheVisual = (mesEtiqueta = '', enganchePendienteValor = null, mesesBase = null, mesEngancheBase = null, numeroCuotaReal = null) => {
        if (Number(datosDeuda?.id_convenio_activo || 0) > 0) {
            return false;
        }
        if (!mesEtiqueta) return false;

        const engancheActual = enganchePendienteValor == null
            ? Math.max(Number(datosDeuda?.enganche_pendiente || 0), 0)
            : Math.max(Number(enganchePendienteValor || 0), 0);
        if (!(engancheActual > 0)) return false;

        const normalizarMes = (valor = '') => String(valor || '').trim().replace(/\s+/g, ' ').toLowerCase();
        const mesEngancheActual = mesEngancheBase == null ? mesEngancheContrato : mesEngancheBase;
        const mesesLista = Array.isArray(mesesBase) ? mesesBase : (mesesPendientes || []);

        const cuotaRealNumero = (() => {
            const valorExplicito = Number(numeroCuotaReal || 0);
            if (Number.isInteger(valorExplicito) && valorExplicito > 0) {
                return valorExplicito;
            }

            const indiceMes = mesesLista.findIndex((mes) => normalizarMes(mes) === normalizarMes(mesEtiqueta));
            if (indiceMes >= 0) {
                const numeroMap = Number(mesesDetalleMap?.[mesesLista[indiceMes]] || 0);
                if (Number.isInteger(numeroMap) && numeroMap > 0) {
                    return numeroMap;
                }
                return indiceMes + 1;
            }

            return 0;
        })();

        // Si el enganche y la primera cuota financiada comparten el mismo mes, la cuota 1
        // debe seguir siendo cobrable con su numeración real y no debe ocultarse por la etiqueta.
        const coincideConMesEnganche = mesEngancheActual
            ? normalizarMes(mesEtiqueta) === normalizarMes(mesEngancheActual)
            : false;

        if (coincideConMesEnganche) {
            return !(Number.isInteger(cuotaRealNumero) && cuotaRealNumero > 0);
        }

        if (Number.isInteger(cuotaRealNumero) && cuotaRealNumero > 0) {
            return false;
        }

        if (mesEngancheActual) {
            const hayCuotaFinanciadaEnEseMes = mesesLista.some((mes) => normalizarMes(mes) === normalizarMes(mesEtiqueta));
            if (hayCuotaFinanciadaEnEseMes) {
                return false;
            }
            return false;
        }

        // Respaldo para contratos históricos sin mes de enganche explícito.
        const primerMesPendiente = mesesLista[0] || '';
        return Boolean(primerMesPendiente) && normalizarMes(mesEtiqueta) === normalizarMes(primerMesPendiente);
    };

    const obtenerMesKeyLocal = (mesTexto = '') => {
        const limpio = String(mesTexto || '').trim().replace(/\s+/g, ' ');
        if (!limpio) return null;

        const conAnio = limpio.match(/^([A-Za-zÁÉÍÓÚáéíóúÑñ]+)\s+(\d{4})$/);
        if (conAnio) {
            return {
                mes: normalizarMesClave(conAnio[1]),
                anio: Number(conAnio[2])
            };
        }

        const soloMes = limpio.match(/^([A-Za-zÁÉÍÓÚáéíóúÑñ]+)$/);
        if (soloMes) {
            return {
                mes: normalizarMesClave(soloMes[1]),
                anio: null
            };
        }

        return {
            mes: normalizarMesClave(limpio),
            anio: null
        };
    };

    const obtenerEtiquetaInicioFinanciadoContrato = () => {
        const mesInicioContrato = Number(datosDeuda?.mes_inicio_pagos || 0);
        const anioInicioContrato = Number(datosDeuda?.anio_inicio_pagos || 0);
        if (!Number.isInteger(mesInicioContrato) || mesInicioContrato < 1 || mesInicioContrato > 12) {
            return null;
        }
        if (!Number.isInteger(anioInicioContrato) || anioInicioContrato < 1900) {
            return null;
        }

        const fechaInicio = new Date(anioInicioContrato, mesInicioContrato - 1, 1);
        return etiquetaMesDesdeFecha(fechaInicio);
    };

    const asegurarMesInicioFinanciadoEnCaja = (mesesOriginales = []) => {
        // El backend ya conoce las cuotas pagadas/anuladas y es la fuente de verdad.
        // El cliente solo deduplica; nunca debe reinsertar la cuota 1 si ya fue pagada.
        const mesesUnicos = new Map();
        (Array.isArray(mesesOriginales) ? mesesOriginales : []).forEach((mes) => {
            const etiqueta = String(mes || '').trim().replace(/\s+/g, ' ');
            if (!etiqueta) return;
            const clave = etiqueta.toLowerCase();
            if (!mesesUnicos.has(clave)) mesesUnicos.set(clave, etiqueta);
        });
        return Array.from(mesesUnicos.values());
    };

    const esMesVencidoParaMoraLocal = (
        mesTexto = '',
        fechaContratoRaw = datosDeuda?.fecha_compra || datosDeuda?.fecha_firma,
        diasGraciaRaw = datosDeuda?.dia_pago_limite ?? 5,
        mesInicioRaw = datosDeuda?.mes_inicio_pagos,
        anioInicioRaw = datosDeuda?.anio_inicio_pagos,
        diaInicioRaw = datosDeuda?.dia_inicio_pagos
    ) => {
        const limpio = String(mesTexto || '').trim().replace(/\s+/g, ' ');
        if (!limpio) return false;

        const fechaContratoMatch = String(fechaContratoRaw || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
        const fechaContrato = fechaContratoMatch
            ? new Date(Number(fechaContratoMatch[1]), Number(fechaContratoMatch[2]) - 1, Number(fechaContratoMatch[3]))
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
        // El mes calendario actual no esta vencido para mora, aunque ya haya
        // transcurrido el dia contractual. Se evalua a partir del mes siguiente.
        if (mesEvaluado >= mesActual) return false;

        // El periodo iniciado en el mes de la cuota vence el mismo dia del mes siguiente.
        const mesVencimiento = mesCuota;
        const ultimoDiaMesVencimiento = new Date(mesVencimiento.getFullYear(), mesVencimiento.getMonth() + 1, 0).getDate();
        const fechaVencimiento = new Date(
            mesVencimiento.getFullYear(),
            mesVencimiento.getMonth(),
            Math.min(diaInicio, ultimoDiaMesVencimiento)
        );
        const diasGracia = Math.max(0, Math.min(31, Number(diasGraciaRaw ?? 5)));
        const fechaInicioMora = new Date(fechaVencimiento.getFullYear(), fechaVencimiento.getMonth(), fechaVencimiento.getDate());
        fechaInicioMora.setDate(fechaInicioMora.getDate() + diasGracia + 1);

        return hoy >= fechaInicioMora;
    };

    // Fecha real de pago (dia contractual) y fecha limite tras los dias de gracia,
    // para que el cliente vea cuando vencio o vence realmente cada mes.
    const obtenerFechasVencimientoMes = (mesTexto = '') => {
        const fechaContratoRaw = datosDeuda?.fecha_compra || datosDeuda?.fecha_firma;
        const diasGraciaRaw = datosDeuda?.dia_pago_limite ?? 5;
        const mesInicioRaw = datosDeuda?.mes_inicio_pagos;
        const anioInicioRaw = datosDeuda?.anio_inicio_pagos;
        const diaInicioRaw = datosDeuda?.dia_inicio_pagos;
        const fechaContratoMatch = String(fechaContratoRaw || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
        const fechaContrato = fechaContratoMatch
            ? new Date(Number(fechaContratoMatch[1]), Number(fechaContratoMatch[2]) - 1, Number(fechaContratoMatch[3]))
            : (fechaContratoRaw ? new Date(fechaContratoRaw) : null);
        const mesCuota = parsearEtiquetaMes(mesTexto);

        if (!(fechaContrato instanceof Date) || Number.isNaN(fechaContrato.getTime())) return null;
        if (!(mesCuota instanceof Date) || Number.isNaN(mesCuota.getTime())) return null;

        const mesInicio = Number(mesInicioRaw || 0);
        const anioInicio = Number(anioInicioRaw || 0);
        const inicioConfiguradoValido = Number.isInteger(mesInicio) && mesInicio >= 1 && mesInicio <= 12
            && Number.isInteger(anioInicio) && anioInicio >= 1900;
        const diaInicio = Math.max(1, Math.min(31, Number(diaInicioRaw || fechaContrato.getDate() || 1)));
        const mesVencimiento = mesCuota;
        const ultimoDiaMes =  new Date(mesVencimiento.getFullYear(), mesVencimiento.getMonth() + 1, 0).getDate();
        const fechaVencimiento = new Date(
            mesVencimiento.getFullYear(),
            mesVencimiento.getMonth(),
            Math.min(diaInicio, ultimoDiaMes)
        );
        const diasGracia = Math.max(0, Math.min(31, Number(diasGraciaRaw ?? 5)));
        const fechaLimiteGracia = new Date(fechaVencimiento.getFullYear(), fechaVencimiento.getMonth(), fechaVencimiento.getDate());
        fechaLimiteGracia.setDate(fechaLimiteGracia.getDate() + diasGracia);

        return { fechaVencimiento, fechaLimiteGracia };
    };

    const formatearFechaCorta = (fecha) => {
        if (!(fecha instanceof Date) || Number.isNaN(fecha.getTime())) return '';
        return `${String(fecha.getDate()).padStart(2, '0')}/${String(fecha.getMonth() + 1).padStart(2, '0')}/${fecha.getFullYear()}`;
    };

    const compararMesesMoraLocal = (mesA = '', mesB = '') => {
        const keyA = obtenerMesKeyLocal(mesA);
        const keyB = obtenerMesKeyLocal(mesB);

        if (!keyA || !keyB) return false;

        if (keyA.anio && keyB.anio) {
            return keyA.mes === keyB.mes && keyA.anio === keyB.anio;
        }

        if (keyA.anio || keyB.anio) {
            return false;
        }

        return keyA.mes === keyB.mes;
    };

    const obtenerIndiceMesLocal = (mesTexto = '') => {
        const objetivo = normalizarMesClave(mesTexto);
        if (!objetivo) return -1;
        const nombres = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
        return nombres.findIndex((nombre) => nombre === objetivo);
    };

    const esConvenioEnganche = (contrato = datosDeuda) => (
        Number(contrato?.id_convenio_activo || 0) > 0
        && String(contrato?.convenio_alcance || '').toLowerCase() === 'enganche'
    );

    const esConvenioCapital = (contrato = datosDeuda) => (
        Number(contrato?.id_convenio_activo || 0) > 0
        && String(contrato?.convenio_alcance || '').toLowerCase() === 'capital'
    );

    const obtenerMontoPagoConvenioEnganche = (numeroCuota, contrato = datosDeuda) => {
        const numero = Number(numeroCuota || 0);
        const montoCuota = Math.max(Number(contrato?.monto_cuota || 0), 0);
        const montoConvenio = Math.max(Number(contrato?.monto_total_original || 0), 0);
        if (!Number.isInteger(numero) || numero <= 0 || montoCuota <= 0 || montoConvenio <= 0) {
            return 0;
        }
        return redondear2(Math.min(montoCuota, Math.max(montoConvenio - ((numero - 1) * montoCuota), 0)));
    };

    const getEtiquetaCuotaMes = (mesEtiqueta = '', numeroCuotaReal = null, enganchePendienteValor = null, mesesBase = null, mesEngancheBase = null) => {
        const cuotaRealNumero = Number(numeroCuotaReal || 0);
        const esEnganche = esMesEngancheVisual(mesEtiqueta, enganchePendienteValor, mesesBase, mesEngancheBase, cuotaRealNumero);
        if (esEnganche) {
            return 'Enganche / Cuota 0';
        }

        const numeroVisual = obtenerNumeroCuotaVisual(numeroCuotaReal);
        if (esConvenioEnganche()) {
            return `Pago de enganche ${numeroVisual ?? '-'} - ${mesEtiqueta}`;
        }
        if (esConvenioCapital()) {
            return `Pago de capital ${numeroVisual ?? '-'} - ${mesEtiqueta}`;
        }
        return `Cuota ${numeroVisual ?? '-'} - ${mesEtiqueta}`;
    };

    const getValorCuotaMes = (mesEtiqueta = '', numeroCuotaReal = null, enganchePendienteValor = null, mesesBase = null, mesEngancheBase = null) => {
        const cuotaRealNumero = Number(numeroCuotaReal || 0);
        const esEnganche = esMesEngancheVisual(mesEtiqueta, enganchePendienteValor, mesesBase, mesEngancheBase, cuotaRealNumero);
        if (esEnganche) {
            return '0';
        }

        const numeroVisual = obtenerNumeroCuotaVisual(numeroCuotaReal);
        return Number.isInteger(numeroVisual) && numeroVisual >= 0 ? String(numeroVisual) : '';
    };

    const obtenerMorasAplicables = (mesesLista = []) => {
        if (!Array.isArray(morasPendientes) || !morasPendientes.length) {
            return [];
        }

        const mesesFinanciados = [...new Set((Array.isArray(mesesLista) ? mesesLista : [])
            .map((mes) => String(mes || '').trim())
            .filter(Boolean))]
            .filter((mes) => !esMesEngancheVisual(mes, null, mesesLista, mesEngancheContrato, obtenerNumeroCuotaRealMesVista(mes)));

        if (!mesesFinanciados.length) {
            return [];
        }

        if (quitarMoraTodo) {
            return [];
        }

        const mesesSeleccionadosFinanciados = (Array.isArray(mesesSeleccionados) ? mesesSeleccionados : [])
            .filter((mes) => !esMesEngancheVisual(mes, null, mesesLista, mesEngancheContrato, obtenerNumeroCuotaRealMesVista(mes)))
            .map((mes) => String(mes || '').trim())
            .filter(Boolean);

        const morasSinExonerar = morasPendientes.filter((mora) => {
            const mesMora = String(mora?.mes_atrasado || '').trim();
            if (!mesMora) return false;
            if (!esMesVencidoParaMoraLocal(mesMora, datosDeuda?.fecha_compra || datosDeuda?.fecha_firma, datosDeuda?.dia_pago_limite ?? 5)) {
                return false;
            }

            const perteneceAMesesSeleccionados = mesesSeleccionadosFinanciados.some((mesSeleccionado) => compararMesesMoraLocal(mesSeleccionado, mesMora));
            if (quitarMoraMesesSeleccionados && perteneceAMesesSeleccionados) {
                return false;
            }

            return mesesFinanciados.some((mesSeleccionado) => compararMesesMoraLocal(mesSeleccionado, mesMora));
        });

        const morasPorMes = new Map();
        morasSinExonerar.forEach((mora) => {
            const clave = obtenerMesKeyLocal(mora?.mes_atrasado);
            if (!clave) return;
            const claveUnica = `${clave.anio || 'sin-anio'}:${clave.mes}`;
            const existente = morasPorMes.get(claveUnica);
            if (!existente || Number(mora?.id_morosidad || 0) < Number(existente?.id_morosidad || 0)) {
                morasPorMes.set(claveUnica, mora);
            }
        });

        return Array.from(morasPorMes.values());
    };

    const usuarioTienePermisoCobro = (registro = {}) => Number(registro?.permiso_cobro_usuario || 0) === 1;

    useEffect(() => {
        const prefill = obtenerPrefillCaja();
        if (!prefill?.codigo_contrato) return;

        setBusqueda(String(prefill.codigo_contrato));

        const ejecutarBusquedaPrefill = async () => {
            try {
                const idUsuario = obtenerUsuarioActivo();
                setDatosDeuda(null);
                setListaResidentesPendientes([]);
                const res = await axios.get(`${API_BASE_URL}/api/caja/buscar-residente`, {
                    params: {
                        criterio: String(prefill.codigo_contrato).trim(),
                        ...(idUsuario ? { id_usuario: idUsuario } : {})
                    }
                });

                const lista = Array.isArray(res?.data) ? res.data : [];
                setListaResidentes(lista);

                const candidato = lista.find((item) => Number(item?.id_contrato || 0) === Number(prefill?.id_contrato || 0))
                    || lista.find((item) => String(item?.codigo_contrato || '').trim() === String(prefill.codigo_contrato).trim())
                    || null;

                if (candidato) {
                    await seleccionarResidente(candidato);
                    if (String(prefill?.source || '') === 'cobro_asignado') {
                        setPrefillCobroAsignadoPendiente(prefill);
                    } else {
                        await abrirModalCobroConDatosActualizados();
                    }
                }
            } catch (error) {
                console.error('No se pudo aplicar prefill desde Cuenta Estado:', error);
            }
        };

        ejecutarBusquedaPrefill();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        const consultarEstadoCorrelativoUsuario = async () => {
            const idUsuario = obtenerUsuarioActivo();
            if (!idUsuario) {
                setEstadoCorrelativoUsuario(null);
                return;
            }

            try {
                const res = await axios.get(`${API_BASE_URL}/api/asignar_correlativo/estado-usuario?id_usuario=${idUsuario}`);
                setEstadoCorrelativoUsuario(res.data || null);
            } catch (error) {
                console.error('No se pudo consultar el estado general de correlativos del usuario:', error);
                setEstadoCorrelativoUsuario({
                    disponible: false,
                    mensaje: error?.response?.data?.message || 'No se pudo consultar si tienes correlativos asignados.'
                });
            }
        };

        consultarEstadoCorrelativoUsuario();
    }, []);

    // ✅ Cargar lista inicial de residentes con pagos pendientes al iniciar
    useEffect(() => {
        const cargarResidentesPendientes = async () => {
            const idUsuario = obtenerUsuarioActivo();
            try {
                const res = await axios.get(`${API_BASE_URL}/api/caja/residentes-pendientes`, {
                    params: idUsuario ? { id_usuario: idUsuario } : {}
                });
                setListaResidentesPendientes(res.data || []);
            } catch (error) {
                console.error("Error al cargar residentes pendientes:", error);
                setListaResidentesPendientes([]);
            }
        };
        
        cargarResidentesPendientes();
    }, []);

    const limpiarBusquedaCaja = async () => {
        setBusqueda('');
        setListaResidentes([]);
        setDatosDeuda(null);
        setIdResidenteActivo('');
        setMesesPendientes([]);
        setMesesDetalleMap({});
        setMesEngancheContrato('');
        setMesesSeleccionados([]);
        setMontoAPagar('');
        setMontoMora('0');
        setMontoTotalSeleccionado(0);
        setMontoTerrenoSeleccionado(0);
        setMontoEngancheContratoSeleccionado(0);
        setMontoEngancheContratoAplicado(0);
        setMontoEngancheSeleccionado(0);
        setMontoInteresSeleccionado(0);
        setMorasPendientes([]);
        setMorasSeleccionadas([]);
        setQuitarMoraTodo(false);
        setQuitarMoraMesesSeleccionados(false);
        setServiciosContrato([]);
        setServiciosSeleccionados([]);
        setMontoServiciosSeleccionado(0);
        setMontoCargosExtraSeleccionado(0);
        setShowModalCobro(false);
        setCobroAsignadoEnCaja(null);
        setEstadoCorrelativo(null);
        setResumenServiciosIniciales(null);

        try {
            const idUsuario = obtenerUsuarioActivo();
            const res = await axios.get(`${API_BASE_URL}/api/caja/residentes-pendientes`, {
                params: idUsuario ? { id_usuario: idUsuario } : {}
            });
            setListaResidentesPendientes(res.data || []);
        } catch (error) {
            console.error("Error al recargar residentes pendientes:", error);
            setListaResidentesPendientes([]);
        }
    };

    const recalcularTotalesCobro = (
        meses = mesesSeleccionados,
        serviciosIds = serviciosSeleccionados,
        residenteActual = datosDeuda,
        serviciosDisponibles = serviciosContrato,
        engancheOverride = null,
        engancheContratoOverride = null,
        mesEngancheOverride = null
    ) => {
        const cantidadMeses = (meses || []).length;
        const planContrato = calcularPlanFinancieroContrato(residenteActual || {});
        const saldoPendiente = planContrato.saldoPendiente;
        const tablaAmortizacion = planContrato.tablaAmortizacion || [];
        const tablaContratoCompleta = planContrato.tablaContratoCompleta || [];

        const obtenerNumeroCuotaMes = (mesEtiqueta = '') => {
            const mapNumero = Number(mesesDetalleMap?.[mesEtiqueta] || 0);
            if (Number.isInteger(mapNumero) && mapNumero > 0) {
                return mapNumero;
            }

            const idx = (mesesPendientes || []).indexOf(mesEtiqueta);
            return idx >= 0 ? idx + 1 : null;
        };

        const obtenerFilaAmortizacion = (numeroCuota) => (
            tablaContratoCompleta.find((fila) => fila.numero_cuota === numeroCuota) || null
        );
        const obtenerFilaAmortizacionMes = (mesEtiqueta = '') => {
            const numeroCuota = obtenerNumeroCuotaMes(mesEtiqueta);
            const filaPorNumero = obtenerFilaAmortizacion(numeroCuota);
            if (filaPorNumero) return filaPorNumero;
            const indicePendiente = (mesesPendientes || []).indexOf(mesEtiqueta);
            return indicePendiente >= 0 ? (tablaAmortizacion[indicePendiente] || null) : null;
        };

        // No permitir cobrar terreno por encima del saldo pendiente real del contrato.
        const cuotasRestantes = planContrato.cuotasRestantes;
        const serviciosSeleccionadosDetalle = (serviciosDisponibles || [])
            .filter((s) => serviciosIds.includes(s.id_servicio));
        const costoServiciosMensual = serviciosSeleccionadosDetalle
            .filter((s) => !esCobroUnicoServicio(s))
            .reduce((sum, s) => sum + parseFloat(s.costo_servicio || 0), 0);
        const costoServiciosUnicos = serviciosSeleccionadosDetalle
            .filter((s) => esCobroUnicoServicio(s) && !s.es_extraordinario)
            .reduce((sum, s) => sum + parseFloat(s.costo_servicio || 0), 0);
        const costoCargosExtra = serviciosSeleccionadosDetalle
            .filter((s) => Boolean(s.es_extraordinario))
            .reduce((sum, s) => sum + parseFloat(s.costo_servicio || 0), 0);

        const enganchePendienteContrato = Math.max(Number(residenteActual?.enganche_pendiente || 0), 0);
        const esConvenioEngancheActual = esConvenioEnganche(residenteActual);
        const abonoManualBase = engancheOverride == null
            ? parseFloat(montoEngancheSeleccionado || 0)
            : parseFloat(engancheOverride || 0);
        const abonoCapitalManualAplicado = Math.max(abonoManualBase, 0);
        // Los servicios mensuales se cobran por cada mes seleccionado; los únicos y extraordinarios,
        // una sola vez dentro del mismo documento.
        const periodosServicio = cantidadMeses > 0
            ? cantidadMeses
            : (serviciosSeleccionadosDetalle.length > 0 || enganchePendienteContrato > 0 ? 1 : 0);
        const serviciosTotal = periodosServicio > 0
            ? ((costoServiciosMensual * periodosServicio) + costoServiciosUnicos + costoCargosExtra)
            : 0;

        // Jurídico puede seleccionar meses como referencia para distribuir servicios y mora,
        // pero esos meses nunca representan una cuota financiera dentro de su cobro.
        if (esUsuarioJuridico) {
            setMontoTerrenoSeleccionado(0);
            setMontoEngancheContratoAplicado(0);
            setMontoEngancheSeleccionado(0);
            setMontoServiciosSeleccionado(serviciosTotal);
            setMontoCargosExtraSeleccionado(costoCargosExtra);
            setMontoInteresSeleccionado(0);
            setMontoTotalSeleccionado(serviciosTotal);
            setMontoAPagar(String(serviciosTotal.toFixed(2)));
            return;
        }

        const mesesOrdenados = [...(meses || [])]
            .sort((a, b) => (mesesPendientes.indexOf(a) - mesesPendientes.indexOf(b)));
        if (esConvenioEngancheActual) {
            const montoCuotasConvenio = mesesOrdenados.reduce((sum, mes) => (
                sum + obtenerMontoPagoConvenioEnganche(obtenerNumeroCuotaMes(mes), residenteActual)
            ), 0);
            const engancheConvenioAplicado = redondear2(Math.min(montoCuotasConvenio, enganchePendienteContrato));
            const totalConvenio = engancheConvenioAplicado + abonoCapitalManualAplicado + serviciosTotal;

            setMontoTerrenoSeleccionado(0);
            setMontoEngancheContratoAplicado(engancheConvenioAplicado);
            setMontoEngancheSeleccionado(abonoCapitalManualAplicado);
            setMontoServiciosSeleccionado(serviciosTotal);
            setMontoCargosExtraSeleccionado(costoCargosExtra);
            setMontoInteresSeleccionado(0);
            setMontoTotalSeleccionado(totalConvenio);
            setMontoAPagar(String(totalConvenio.toFixed(2)));
            return;
        }

        // Mes de la cuota 0: viene del contrato (mes de compra/firma), no del primer mes marcado.
        const mesEngancheBase = mesEngancheOverride == null ? mesEngancheContrato : mesEngancheOverride;
        const primerMesConEnganche = enganchePendienteContrato > 0
            ? (mesEngancheBase || (mesesPendientes || [])[0] || '')
            : '';
        const engancheContratoBase = engancheContratoOverride == null
            ? parseFloat(montoEngancheContratoSeleccionado || residenteActual?.enganche_pendiente || 0)
            : parseFloat(engancheContratoOverride || 0);
        const soloEngancheSeleccionado = enganchePendienteContrato > 0 && !mesesOrdenados.length;
        const engancheContratoAplicado = (enganchePendienteContrato > 0 && (soloEngancheSeleccionado || (primerMesConEnganche && mesesOrdenados.includes(primerMesConEnganche))))
            ? Math.max(Math.min(engancheContratoBase, enganchePendienteContrato), 0)
            : 0;
        const mesesElegiblesTerreno = enganchePendienteContrato > 0
            ? []
            : mesesOrdenados.filter((mes) => {
            if (!(enganchePendienteContrato > 0) || !primerMesConEnganche) return true;
            if (mes !== primerMesConEnganche) return true;
            const numeroCuotaMes = Number(mesesDetalleMap?.[mes] || 0);
            return !Number.isInteger(numeroCuotaMes) || numeroCuotaMes <= 0;
        });
        const mesesTerrenoReales = Math.min(mesesElegiblesTerreno.length, cuotasRestantes);
        const mesesConTerreno = mesesElegiblesTerreno.slice(0, mesesTerrenoReales);
        const terrenoCalculadoAjustado = mesesConTerreno.reduce((sum, mes) => {
            return sum + redondear2(obtenerFilaAmortizacionMes(mes)?.capital_cuota || 0);
        }, 0);
        const terrenoTotalAjustado = Math.min(parseFloat(terrenoCalculadoAjustado.toFixed(2)), Math.max(saldoPendiente, 0));
        const interesSeleccionado = parseFloat(
            mesesConTerreno
                .reduce((acc, mes) => {
                    return acc + redondear2(obtenerFilaAmortizacionMes(mes)?.interes_mes || 0);
                }, 0)
                .toFixed(2)
        );
        const total = terrenoTotalAjustado + engancheContratoAplicado + abonoCapitalManualAplicado + serviciosTotal + interesSeleccionado;

        setMontoTerrenoSeleccionado(terrenoTotalAjustado);
        setMontoEngancheContratoAplicado(engancheContratoAplicado);
        setMontoEngancheSeleccionado(abonoCapitalManualAplicado);
        setMontoServiciosSeleccionado(serviciosTotal);
        setMontoCargosExtraSeleccionado(costoCargosExtra);
        setMontoInteresSeleccionado(interesSeleccionado);
        setMontoTotalSeleccionado(total);
        setMontoAPagar(String(total.toFixed(2)));
    };

    const consultarSiguienteCorrelativo = async (idContrato) => {
        const idUsuario = obtenerUsuarioActivo();
        if (!idUsuario || !idContrato) {
            setEstadoCorrelativo(null);
            return;
        }

        try {
            const res = await axios.get(`${API_BASE_URL}/api/asignar_correlativo/siguiente-correlativo?id_usuario=${idUsuario}&id_contrato=${idContrato}`);
            setEstadoCorrelativo(res.data || null);
        } catch (error) {
            console.error('No se pudo consultar el siguiente correlativo:', error);
            setEstadoCorrelativo({
                disponible: false,
                origen: null,
                correlativo: null,
                id_asignacion: null,
                mensaje: error?.response?.data?.message || 'No se pudo consultar el correlativo disponible.'
            });
        }
    };

    // Buscar residentes por el término ingresado utilizando el puerto correcto 3001
    const buscarResidente = async () => {
        if (!busqueda.trim()) return mostrarToast("Ingresa nombre, apellido, DPI o número de contrato para buscar", "warning");
        try {
            const idUsuario = obtenerUsuarioActivo();
            setDatosDeuda(null); // Resetea selecciones anteriores
            setListaResidentesPendientes([]); // Limpia la lista inicial
            const res = await axios.get(`${API_BASE_URL}/api/caja/buscar-residente`, {
                params: {
                    criterio: busqueda.trim(),
                    ...(idUsuario ? { id_usuario: idUsuario } : {})
                }
            });
            
            setListaResidentes(res.data);
            
            // Si solo encuentra uno, lo selecciona automáticamente
            if (res.data.length === 1) {
                seleccionarResidente(res.data[0]);
            }
        } catch (error) {
            mostrarToast(error.response?.data || "Error al buscar cliente", "error");
            setListaResidentes([]);
            setDatosDeuda(null);
        }
    };

    const obtenerDatosContratoActualizados = async (residenteBase) => {
        if (!residenteBase?.codigo_contrato) return residenteBase;

        try {
            const idUsuario = obtenerUsuarioActivo();
            const res = await axios.get(`${API_BASE_URL}/api/caja/buscar-residente`, {
                params: {
                    criterio: String(residenteBase.codigo_contrato || '').trim(),
                    ...(idUsuario ? { id_usuario: idUsuario } : {})
                }
            });

            const lista = Array.isArray(res?.data) ? res.data : [];
            const actualizado = lista.find((item) => Number(item?.id_contrato) === Number(residenteBase?.id_contrato));
            return actualizado ? { ...residenteBase, ...actualizado } : residenteBase;
        } catch (error) {
            console.error('No se pudo refrescar el contrato en Caja, se usara la version actual en memoria:', error);
            return residenteBase;
        }
    };

    // Al dar clic sobre un residente de la lista de resultados
    const seleccionarResidente = async (residente) => {
        const residenteActualizado = await obtenerDatosContratoActualizados(residente);

        setDatosDeuda(residenteActualizado);
        setIdResidenteActivo(residenteActualizado.id_residente);
        setEstadoCorrelativo(null);
        setListaResidentes([]); // Limpia la lista de búsqueda en pantalla
        setMesesSeleccionados([]);
        setServiciosContrato([]);
        setServiciosSeleccionados([]);
        setNumCuota('0');
        setMontoMora('0');
        setMontoTotalSeleccionado(0);
        setMontoTerrenoSeleccionado(0);
        setMontoEngancheContratoSeleccionado(0);
        setMontoEngancheContratoAplicado(0);
        setMontoEngancheSeleccionado(0);
        setMontoInteresSeleccionado(0);
        setMorasPendientes([]);
        setMorasSeleccionadas([]);
        setQuitarMoraTodo(false);
        setQuitarMoraMesesSeleccionados(false);
        setMontoServiciosSeleccionado(0);
        setMontoCargosExtraSeleccionado(0);
        setResumenServiciosIniciales(null);

        try {
            await consultarSiguienteCorrelativo(residenteActualizado.id_contrato);
            const res = await axios.get(`${API_BASE_URL}/api/caja/meses-pendientes?id_contrato=${residenteActualizado.id_contrato}`);
            const meses = res?.data?.meses || [];
            const mesesDetalle = Array.isArray(res?.data?.meses_detalle) ? res.data.meses_detalle : [];
            const mapaMeses = {};
            mesesDetalle.forEach((item) => {
                const mes = String(item?.mes || '').trim();
                const numero = Number(item?.numero_cuota || 0);
                if (mes && Number.isInteger(numero) && numero > 0) {
                    mapaMeses[mes] = numero;
                }
            });
            const mesEngancheApi = String(res?.data?.mes_enganche || '').trim();
            const convenioAlcanceApi = String(res?.data?.convenio_alcance || residenteActualizado?.convenio_alcance || '').toLowerCase();
            const esConvenioEngancheApi = Number(res?.data?.id_convenio_activo || residenteActualizado?.id_convenio_activo || 0) > 0
                && convenioAlcanceApi === 'enganche';
            const mesInicioPagosApi = Number(res?.data?.mes_inicio_pagos ?? residenteActualizado?.mes_inicio_pagos ?? 0);
            const anioInicioPagosApi = Number(res?.data?.anio_inicio_pagos ?? residenteActualizado?.anio_inicio_pagos ?? 0);
            const enganchePendienteApi = Math.max(
                Number(res?.data?.enganche_pendiente ?? residenteActualizado?.enganche_pendiente ?? residenteActualizado?.enganche ?? 0),
                0
            );
            const mesesOrdenados = asegurarMesInicioFinanciadoEnCaja(meses, mesInicioPagosApi, anioInicioPagosApi);
            const mapaMesesOrdenado = { ...mapaMeses };
            if (mesInicioPagosApi >= 1 && mesInicioPagosApi <= 12 && anioInicioPagosApi >= 1900) {
                const etiquetaInicio = etiquetaMesDesdeFecha(new Date(anioInicioPagosApi, mesInicioPagosApi - 1, 1));
                if (etiquetaInicio && !mapaMesesOrdenado[etiquetaInicio]) {
                    mapaMesesOrdenado[etiquetaInicio] = 1;
                }
            }
            setMesesPendientes(mesesOrdenados);
            setMesesDetalleMap(mapaMesesOrdenado);
            setMesEngancheContrato(mesEngancheApi);
            setDatosDeuda((prev) => ({
                ...(prev || residenteActualizado),
                mes_inicio_pagos: Number.isInteger(mesInicioPagosApi) && mesInicioPagosApi >= 1 && mesInicioPagosApi <= 12 ? mesInicioPagosApi : (prev?.mes_inicio_pagos ?? residenteActualizado?.mes_inicio_pagos ?? null),
                anio_inicio_pagos: Number.isInteger(anioInicioPagosApi) && anioInicioPagosApi >= 1900 ? anioInicioPagosApi : (prev?.anio_inicio_pagos ?? residenteActualizado?.anio_inicio_pagos ?? null),
                cuotas_pagadas: Number(res?.data?.cuotas_pagadas || 0),
                cuotas_pendientes: Number(res?.data?.cuotas_pendientes || 0),
                enganche_pendiente: enganchePendienteApi,
                id_convenio_activo: res?.data?.id_convenio_activo ?? residenteActualizado?.id_convenio_activo ?? null,
                convenio_alcance: convenioAlcanceApi || null,
                enganche: Math.max(Number(residenteActualizado?.enganche ?? res?.data?.enganche ?? 0), 0)
            }));
            
            const engancheInicial = enganchePendienteApi;
            const esPagoContado = String(res?.data?.modalidad_pago || residenteActualizado?.modalidad_pago || '').toLowerCase() === 'contado';
            const prefillCajaActual = obtenerPrefillCaja();
            const esPrefillCargoExtra = String(prefillCajaActual?.source || '') === 'cobro_extraordinario'
                && Number(prefillCajaActual?.id_contrato || 0) === Number(residenteActualizado.id_contrato || 0)
                && Number(prefillCajaActual?.id_pago_extra || 0) > 0;
            const esPrefillCobroAsignado = String(prefillCajaActual?.source || '') === 'cobro_asignado'
                && Number(prefillCajaActual?.id_contrato || 0) === Number(residenteActualizado.id_contrato || 0)
                && Number(prefillCajaActual?.id_cobro_asignado || 0) > 0;
            const mesAsignadoMatch = String(prefillCajaActual?.fecha_aplicacion || '').match(/^(\d{4})-(0[1-9]|1[0-2])$/);
            const mesAsignadoEtiqueta = mesAsignadoMatch
                ? etiquetaMesDesdeFecha(new Date(Number(mesAsignadoMatch[1]), Number(mesAsignadoMatch[2]) - 1, 1))
                : '';
            const mesAsignadoPendiente = esPrefillCobroAsignado
                ? meses.find((mes) => normalizarMesClave(mes) === normalizarMesClave(mesAsignadoEtiqueta))
                : '';
            const mesEngancheVisible = String(mesEngancheApi || '').trim()
                || (mesInicioPagosApi >= 1 && mesInicioPagosApi <= 12 && anioInicioPagosApi >= 1900
                    ? etiquetaMesDesdeFecha(new Date(anioInicioPagosApi, mesInicioPagosApi - 1, 1))
                    : '')
                || obtenerEtiquetaInicioFinanciadoContrato() || '';
            const debePriorizarEnganche = engancheInicial > 0 && (
                !meses.length
                || Boolean(mesEngancheVisible)
                || mesInicioPagosApi > 0
                || Number(residenteActualizado?.enganche || 0) > 0
            ) && !esConvenioEngancheApi;
            const mesesASeleccionar = esPrefillCobroAsignado
                ? (mesAsignadoPendiente ? [mesAsignadoPendiente] : [])
                : ((debePriorizarEnganche || esPrefillCargoExtra) ? [] : (meses.length > 0 ? [meses[0]] : []));
            setMesesSeleccionados(mesesASeleccionar);
            
            if (mesesASeleccionar.length) {
                setMesPagado(mesesASeleccionar[0]);
            } else {
                setMesPagado('');
            }
            setMontoEngancheContratoSeleccionado(engancheInicial);
            const opcionEnganche = engancheInicial > 0 && !esConvenioEngancheApi
                ? [{ value: '0', mes: mesEngancheVisible || mesEngancheApi || '', label: 'Enganche / Cuota 0' }]
                : [];
            const opcionCargoExtra = esPrefillCargoExtra
                ? [{ value: 'cargo-extra', mes: '', label: `Cargo extraordinario #${Number(prefillCajaActual.id_pago_extra)}` }]
                : [];
            const opcionesMeses = mesesOrdenados.map((mes, index) => {
                const numeroCuotaReal = Number(mapaMesesOrdenado?.[mes] || index + 1);
                return {
                    value: getValorCuotaMes(mes, numeroCuotaReal, engancheInicial, mesesOrdenados, mesEngancheApi),
                    mes,
                    label: esConvenioEngancheApi
                        ? `Pago de enganche ${numeroCuotaReal} - ${mes}`
                        : esPagoContado
                        ? `Pago total / al contado - ${mes}`
                        : getEtiquetaCuotaMes(mes, numeroCuotaReal, engancheInicial, mesesOrdenados, mesEngancheApi)
                };
            });
            const opciones = [...opcionCargoExtra, ...opcionEnganche, ...opcionesMeses];
            setOpcionesCuota(opciones.length ? opciones : [{ value: 'sin-cuotas', mes: '', label: 'Sin cuotas pendientes' }]);
            const valorCuotaAsignada = mesesASeleccionar.length
                ? opcionesMeses.find((opcion) => opcion.mes === mesesASeleccionar[0])?.value
                : '';
            setNumCuota(esPrefillCobroAsignado
                ? (valorCuotaAsignada || 'sin-cuotas')
                : (esPrefillCargoExtra ? 'cargo-extra' : (debePriorizarEnganche ? '0' : (opciones[0]?.value || '0'))));

            const primerMes = mesesASeleccionar[0] || (esPrefillCobroAsignado ? mesAsignadoEtiqueta : '') || meses[0] || '';
            // Los servicios y cargos también deben poder cobrarse cuando el terreno ya
            // no tiene meses pendientes. El endpoint acepta un mes de referencia para
            // los servicios mensuales y devuelve igualmente los cobros únicos/extra.
            const mesParaServicios = primerMes
                || (engancheInicial > 0 ? mesEngancheVisible : '')
                || etiquetaMesDesdeFecha(new Date());
            if (mesParaServicios) {
                try {
                    const serviciosRes = await axios.get(`${API_BASE_URL}/api/caja/servicios-contrato/${residenteActualizado.id_contrato}?mes=${encodeURIComponent(mesParaServicios)}`);
                    const servicios = filtrarServiciosPorRol(serviciosRes?.data?.servicios || []);
                    setServiciosContrato(servicios);

                    const prefillCaja = obtenerPrefillCaja();
                    const idPagoExtraObjetivo = String(prefillCaja?.source || '') === 'cobro_extraordinario'
                        && Number(prefillCaja?.id_contrato || 0) === Number(residenteActualizado.id_contrato || 0)
                        ? Number(prefillCaja?.id_pago_extra || 0)
                        : 0;
                    const seleccionInicialServicios = esPrefillCobroAsignado
                        ? []
                        : idPagoExtraObjetivo > 0
                        ? servicios
                            .filter((s) => Number(s?.id_pago_extra || 0) === idPagoExtraObjetivo)
                            .map((s) => s.id_servicio)
                        : servicios
                            .filter((s) => !s.ya_pagado_mes)
                            .map((s) => s.id_servicio);

                    setServiciosSeleccionados(seleccionInicialServicios);
                    recalcularTotalesCobro(mesesASeleccionar, seleccionInicialServicios, residenteActualizado, servicios, null, engancheInicial, mesEngancheApi);
                } catch (serviciosError) {
                    console.error('Error al obtener servicios del contrato:', serviciosError);
                    setServiciosContrato([]);
                    setServiciosSeleccionados([]);
                    // Mantener meses pendientes aunque servicios falle, para no bloquear el cobro de terreno.
                    recalcularTotalesCobro(mesesASeleccionar, [], residenteActualizado, [], null, engancheInicial, mesEngancheApi);
                }
            } else {
                recalcularTotalesCobro(mesesASeleccionar, [], residenteActualizado, undefined, null, engancheInicial, mesEngancheApi);
            }

            try {
                await axios.post(`${API_BASE_URL}/api/morosidad/generar-automatico`, {
                    id_contrato: residente.id_contrato
                });
                const morasRes = await axios.get(`${API_BASE_URL}/api/caja/moras-pendientes/${residente.id_contrato}`);
                const moras = Array.isArray(morasRes?.data?.moras) ? morasRes.data.moras : [];
                setMorasPendientes(moras);
                setMorasSeleccionadas([]);
            } catch (moraError) {
                console.error('Error al consultar moras pendientes:', moraError);
                setMorasPendientes([]);
                setMorasSeleccionadas([]);
                setMontoMora('0');
            }

            const saldoPendienteResidente = parseFloat(residenteActualizado?.saldo_pendiente || 0);
            if (saldoPendienteResidente <= 0) {
                mostrarToast('Contrato de terreno solvente. Solo se mostrarán servicios pendientes de cobro.', 'info');
            }
            if (saldoPendienteResidente > 0 && meses.length === 0) {
                mostrarToast('La cuenta ya se encuentra solvente para cuotas de terreno.', 'info');
            }

            const prefillCaja = obtenerPrefillCaja();
            if (String(prefillCaja?.source || '') === 'cobro_extraordinario'
                && Number(prefillCaja?.id_contrato || 0) === Number(residenteActualizado.id_contrato || 0)
            ) {
                setShowModalCobro(true);
                mostrarToast('Cargo extraordinario cargado en Caja. Verifica y confirma el cobro.', 'info');
                limpiarPrefillCaja();
            }
        } catch (error) {
            console.error('Error al obtener meses pendientes:', error);
            setMesesPendientes([]);
            setMesesSeleccionados([]);
            setMesPagado('');
            setOpcionesCuota([{ value: 'sin-cuotas', mes: '', label: 'Sin cuotas pendientes' }]);
            recalcularTotalesCobro([], [], residente);
        }
    };

    const agregarAbonoCapital = () => {
        const valor = Math.max(parseFloat(montoEngancheSeleccionado || 0), 0);
        if (valor <= 0) {
            mostrarToast('Ingresa un monto de abono a capital mayor a cero.', 'warning');
            return;
        }

        let mesesAUsar = Array.isArray(mesesSeleccionados) ? [...mesesSeleccionados] : [];
        if (Array.isArray(mesesPendientes) && mesesPendientes.length > 0) {
            const primerMes = mesesPendientes[0];
            if (!mesesAUsar.includes(primerMes)) {
                mesesAUsar = [primerMes, ...mesesAUsar];
            }
            setMesesSeleccionados(mesesAUsar);
            setMesPagado(primerMes);
            setNumCuota(getValorCuotaMes(primerMes, obtenerNumeroCuotaRealMesVista(primerMes)));
        }

        recalcularTotalesCobro(mesesAUsar, serviciosSeleccionados, datosDeuda, serviciosContrato, valor);
    };

    const abrirModalCobroConDatosActualizados = async () => {
        if (!datosDeuda) return;

        const actualizado = await obtenerDatosContratoActualizados(datosDeuda);
        const prefill = obtenerPrefillCaja();
        const esPrefillCobroAsignado = String(prefill?.source || '') === 'cobro_asignado'
            && Number(prefill?.id_contrato || 0) === Number(actualizado?.id_contrato || 0)
            && Number(prefill?.id_cobro_asignado || 0) > 0;
        if (esPrefillCobroAsignado
            && Number(actualizado?.enganche_pendiente || 0) > 0.009
            && !esConvenioEnganche(actualizado)
        ) {
            mostrarToast('Caja debe cobrar primero el Enganche / Cuota 0 de este contrato. El cobro asignado sigue activo.', 'warning');
            limpiarPrefillCaja();
            setCobroAsignadoEnCaja(null);
            return;
        }
        const mesAsignadoMatch = String(prefill?.fecha_aplicacion || '').match(/^(\d{4})-(0[1-9]|1[0-2])$/);
        const mesAsignadoEtiqueta = mesAsignadoMatch
            ? etiquetaMesDesdeFecha(new Date(Number(mesAsignadoMatch[1]), Number(mesAsignadoMatch[2]) - 1, 1))
            : '';
        const mesAsignadoPendiente = esPrefillCobroAsignado
            ? (mesesPendientes || []).find((mes) => normalizarMesClave(mes) === normalizarMesClave(mesAsignadoEtiqueta))
            : '';
        if (esPrefillCobroAsignado && !mesAsignadoPendiente) {
            mostrarToast(`El mes ${prefill.fecha_aplicacion} no está pendiente en este contrato. El cobro asignado sigue activo; revise su mes antes de cobrar.`, 'warning');
            limpiarPrefillCaja();
            setCobroAsignadoEnCaja(null);
            return;
        }
        const seleccionBase = Array.isArray(mesesSeleccionados) && mesesSeleccionados.length
            ? mesesSeleccionados
            : ((Array.isArray(mesesPendientes) && mesesPendientes.length)
                ? [mesesPendientes[0]]
                : []);
        const engancheActualizado = Math.max(Number(actualizado?.enganche_pendiente || 0), 0);

        setDatosDeuda(actualizado);
        setMontoEngancheContratoSeleccionado(engancheActualizado);
        if (seleccionBase.length) {
            setMesesSeleccionados(seleccionBase);
            setMesPagado(seleccionBase[0]);
            setNumCuota(getValorCuotaMes(seleccionBase[0], obtenerNumeroCuotaRealMesVista(seleccionBase[0]), engancheActualizado));
        }
        recalcularTotalesCobro(
            seleccionBase,
            serviciosSeleccionados,
            actualizado,
            serviciosContrato,
            parseFloat(montoEngancheSeleccionado || 0),
            engancheActualizado
        );

        if (prefill
            && Number(prefill?.id_contrato || 0) === Number(actualizado?.id_contrato || 0)
        ) {
            const cuotaObjetivo = Number(prefill?.cuota_objetivo || 0);
            const mesObjetivo = (mesesPendientes || []).find((mes, idx) => {
                const cuotaReal = Number(mesesDetalleMap?.[mes] || (idx + 1));
                return cuotaObjetivo > 0 && cuotaReal === cuotaObjetivo;
            });

            const seleccionPrefill = esPrefillCobroAsignado
                ? [mesAsignadoPendiente]
                : (mesObjetivo ? [mesObjetivo] : seleccionBase);
            const abonoCapitalPrefill = String(prefill?.tipo || '').toLowerCase() === 'liquidacion'
                ? Math.max(Number(prefill?.monto_capital || 0), 0)
                : 0;

            if (seleccionPrefill.length) {
                setMesesSeleccionados(seleccionPrefill);
                setMesPagado(seleccionPrefill[0]);
                setNumCuota(getValorCuotaMes(seleccionPrefill[0], obtenerNumeroCuotaRealMesVista(seleccionPrefill[0]), engancheActualizado));
            } else if (esPrefillCobroAsignado) {
                setMesesSeleccionados([]);
                setMesPagado('');
                setNumCuota('sin-cuotas');
            }

            const serviciosPrefill = esPrefillCobroAsignado ? [] : serviciosSeleccionados;
            if (esPrefillCobroAsignado) setServiciosSeleccionados([]);
            if (abonoCapitalPrefill > 0) {
                setMontoEngancheSeleccionado(abonoCapitalPrefill);
            }

            recalcularTotalesCobro(
                seleccionPrefill,
                serviciosPrefill,
                actualizado,
                serviciosContrato,
                abonoCapitalPrefill,
                engancheActualizado
            );

            if (esPrefillCobroAsignado) {
                setCobroAsignadoEnCaja(prefill);
                mostrarToast(`Cobro asignado #${prefill.id_cobro_asignado} cargado por ${Number(prefill.monto_asignado || 0).toFixed(2)}. Verifica el importe y confirma en Caja.`, 'info');
            } else {
                mostrarToast('Prefill aplicado desde Cuenta Estado. Verifica y confirma el cobro.', 'info');
            }
            limpiarPrefillCaja();
        }

        setShowModalCobro(true);
    };

    useEffect(() => {
        if (!prefillCobroAsignadoPendiente
            || Number(datosDeuda?.id_contrato || 0) !== Number(prefillCobroAsignadoPendiente.id_contrato || 0)
        ) {
            return;
        }

        setPrefillCobroAsignadoPendiente(null);
        abrirModalCobroConDatosActualizados();
        // Abrir una sola vez cuando la carga del contrato y sus cuotas ya terminó.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [prefillCobroAsignadoPendiente, datosDeuda?.id_contrato, mesesPendientes]);

    const actualizarMontoParaSeleccion = (seleccionados) => {
        recalcularTotalesCobro(seleccionados, serviciosSeleccionados, datosDeuda);
    };

    const toggleMesSeleccionado = (mes) => {
        if (Number(datosDeuda?.enganche_pendiente || 0) > 0.009 && !esConvenioEnganche()) {
            mostrarToast('Debe pagar completamente el Enganche / Cuota 0 antes de seleccionar cuotas financiadas.', 'warning');
            return;
        }
        setMesesSeleccionados(prev => {
            const next = prev.includes(mes)
                ? prev.filter(item => item !== mes)
                : [...prev, mes];
            const ordenado = [...new Set(next)].sort((a, b) => {
                const indiceA = mesesPendientes.indexOf(a);
                const indiceB = mesesPendientes.indexOf(b);
                const ordenA = indiceA >= 0 ? indiceA : Number.MAX_SAFE_INTEGER;
                const ordenB = indiceB >= 0 ? indiceB : Number.MAX_SAFE_INTEGER;
                return ordenA - ordenB;
            });

            const siguienteMes = ordenado.length ? ordenado[0] : (mesesPendientes[0] || '');
            const mesAUsar = ordenado.length ? siguienteMes : (mesPagado && mesesPendientes.includes(mesPagado) ? mesPagado : siguienteMes);
            setMesPagado(mesAUsar);
            setNumCuota(mesAUsar ? getValorCuotaMes(mesAUsar, obtenerNumeroCuotaRealMesVista(mesAUsar)) : '0');
            actualizarMontoParaSeleccion(ordenado);
            return ordenado;
        });
    };

    const toggleServicioSeleccionado = (idServicio) => {
        setServiciosSeleccionados(prev => {
            const next = prev.includes(idServicio) ? prev.filter(id => id !== idServicio) : [...prev, idServicio];
            recalcularTotalesCobro(mesesSeleccionados, next, datosDeuda);
            return next;
        });
    };

    const toggleMoraMesJuridico = (mesMora) => {
        const mes = String(mesMora || '').trim();
        if (!mes) return;

        setMesesSeleccionados((prev) => {
            const siguiente = prev.includes(mes)
                ? prev.filter((item) => item !== mes)
                : [...prev, mes];
            const ordenado = [...new Set(siguiente)];
            const mesReferencia = ordenado[0] || '';

            setMesPagado(mesReferencia);
            recalcularTotalesCobro(ordenado, serviciosSeleccionados, datosDeuda, serviciosContrato);
            return ordenado;
        });
    };

    useEffect(() => {
        if (!Array.isArray(morasPendientes) || !morasPendientes.length) {
            setMorasSeleccionadas([]);
            setMontoMora('0');
            return;
        }

        const morasAplicables = obtenerMorasAplicables(mesesSeleccionados);
        const idsSeleccionados = morasAplicables
            .map((mora) => Number(mora.id_morosidad))
            .filter((id) => Number.isInteger(id) && id > 0);
        const totalSeleccionado = morasAplicables
            .reduce((sum, mora) => sum + Number(mora.monto_mora || 0), 0);

        setMorasSeleccionadas(idsSeleccionados);
        setMontoMora(String(Number(totalSeleccionado).toFixed(2)));
        const moraIncluidaEnEsteRol = esUsuarioGestorCobros ? 0 : totalSeleccionado;
        setMontoAPagar(String((Number(montoTotalSeleccionado || 0) + Number(moraIncluidaEnEsteRol || 0)).toFixed(2)));
    }, [morasPendientes, mesesSeleccionados, montoTotalSeleccionado, quitarMoraTodo, quitarMoraMesesSeleccionados]);

    // Procesar Cobro utilizando el puerto correcto 3001 y Generar PDF
    const ejecutarCobro = async (e) => {
        e.preventDefault();

        const usuarioSujetoABloqueoMora = !esUsuarioJuridico;
        if (usuarioSujetoABloqueoMora && Number(moraPendienteTotalVista || 0) > 0) {
            await Swal.fire({
                icon: 'warning',
                title: 'Cobro bloqueado por mora',
                html: `El cliente tiene mora pendiente por <strong>Q${Number(moraPendienteTotalVista).toFixed(2)}</strong>.<br><br>Debe abocarse al departamento Jurídico, donde decidirán cobrar o exonerar la mora antes de permitir otro cobro.`,
                confirmButtonText: 'Entendido'
            });
            return;
        }

        const saldoPendienteActual = parseFloat(datosDeuda?.saldo_pendiente || 0);
        const montoTerreno = esUsuarioJuridico ? 0 : parseFloat(montoTerrenoSeleccionado || 0);
        const montoEngancheContrato = esUsuarioJuridico ? 0 : parseFloat(montoEngancheContratoAplicado || 0);
        const montoAbonoCapital = esUsuarioJuridico ? 0 : parseFloat(montoEngancheSeleccionado || 0);
        const montoInteres = esUsuarioJuridico ? 0 : parseFloat(montoInteresSeleccionado || 0);
        const montoServicios = esUsuarioGestorCobros ? 0 : parseFloat(montoServiciosSeleccionado || 0);
        const montoSolicitado = esUsuarioJuridico
            ? parseFloat((Number(montoServiciosSeleccionado || 0) + Number(montoMora || 0)).toFixed(2))
            : (parseFloat(montoAPagar || 0) > 0
                ? parseFloat(montoAPagar || 0)
                : parseFloat((
                    Number(montoTotalSeleccionado || 0)
                    || (String(numCuota || '') === '0' && !(mesesSeleccionados || []).length
                        ? Math.max(Number(datosDeuda?.enganche_pendiente || 0), 0)
                        : 0)
                ).toFixed(2)));
        const tieneServicioRegularSeleccionado = (serviciosContrato || []).some((servicio) => (
            serviciosSeleccionados.includes(servicio.id_servicio) && !servicio.es_extraordinario
        ));
        const tieneConceptosAdicionales = parseFloat(montoServiciosSeleccionado || 0) > 0
            || parseFloat(montoEngancheSeleccionado || 0) > 0;
        const esCobroEnganche = String(numCuota || '') === '0' && Number(datosDeuda?.enganche_pendiente || 0) > 0;
        let mesesParaPago = [];
        if (!esCobroEnganche) {
            if (Array.isArray(mesesSeleccionados) && mesesSeleccionados.length) {
                mesesParaPago = mesesSeleccionados;
            } else if (tieneServicioRegularSeleccionado) {
                mesesParaPago = [etiquetaMesDesdeFecha(new Date())];
            } else if (!tieneConceptosAdicionales && Array.isArray(mesesPendientes) && mesesPendientes.length) {
                mesesParaPago = [mesesPendientes[0]];
            } else if (mesPagado) {
                mesesParaPago = [mesPagado];
            }
        }
        const mesesFinanciadosParaPago = mesesParaPago.filter((mes) => !esMesEngancheVisual(mes));
        // Jurídico cobra mora por los meses que el mismo marca en el panel de mora,
        // independientemente de la lógica de cuotas financiadas usada por otros roles.
        const mesesMoraDelCobro = esUsuarioJuridico
            ? (mesesSeleccionados || []).filter((mes) => !esMesEngancheVisual(mes))
            : mesesFinanciadosParaPago;
        // `morasPendientes` ya fue validado por el backend. No se debe volver a
        // descartar aquí por la fecha local del navegador: esa segunda validación
        // podía dejar vacío el payload de exoneración aunque Jurídico hubiera
        // seleccionado el mes visible en el panel.
        const morasVencidasDelCobro = (morasPendientes || [])
            .filter((mora) => mesesMoraDelCobro.some((mes) => compararMesesMoraLocal(mes, mora?.mes_atrasado)))
            .sort((a, b) => {
                const fechaA = parsearEtiquetaMes(a?.mes_atrasado);
                const fechaB = parsearEtiquetaMes(b?.mes_atrasado);
                if (fechaA instanceof Date && fechaB instanceof Date) return fechaA - fechaB;
                return 0;
            });
        const seExoneraMoraDelCobro = esUsuarioJuridico && (quitarMoraTodo || quitarMoraMesesSeleccionados);
        const morasSeleccionadasPayload = (esUsuarioGestorCobros || seExoneraMoraDelCobro)
            ? []
            : morasVencidasDelCobro
                .map((mora) => ({
                    id_morosidad: Number(mora.id_morosidad || 0),
                    mes_atrasado: String(mora.mes_atrasado || ''),
                    monto_mora: Number(mora.monto_mora || 0)
                }));
        const montoMoraPayload = parseFloat(morasSeleccionadasPayload.reduce((sum, mora) => sum + Number(mora.monto_mora || 0), 0).toFixed(2));
        const metodoPagoNormalizado = String(metodoPago || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase();
        const esPagoBancario = metodoPagoNormalizado.includes('deposit') || metodoPagoNormalizado.includes('transfer') || metodoPagoNormalizado.includes('cheque');

        if (esPagoBancario && (!bancoPago.trim() || !fechaOperacion || !referencia.trim())) {
            mostrarToast('Para depósito, transferencia o cheque de caja debes indicar banco, fecha de operación y número de referencia, boleta o cheque.', 'warning');
            return;
        }
        const morasExoneradasPayload = seExoneraMoraDelCobro
            ? morasVencidasDelCobro
                .map((mora) => ({
                    id_morosidad: Number(mora?.id_morosidad || 0),
                    mes_atrasado: String(mora?.mes_atrasado || '').trim(),
                    monto_mora: Number(mora?.monto_mora || 0)
                }))
                .filter((mora) => mora.mes_atrasado)
            : [];

        if (esUsuarioGestorCobros && (montoServicios > 0 || montoMoraPayload > 0 || montoAbonoCapital > 0)) {
            mostrarToast('El rol Gestor de Cobros solo puede cobrar enganche y cuotas financiadas.', 'warning');
            return;
        }

        if (!esUsuarioJuridico && !contratoTieneAsignacionValida(datosDeuda)) {
            mostrarToast('No se puede generar cobro: el contrato no tiene empresa y/o proyecto asignado.', 'warning');
            return;
        }

        if (!esUsuarioJuridico && !usuarioTienePermisoCobro(datosDeuda)) {
            mostrarToast('No se puede generar cobro: este contrato no pertenece a tus correlativos asignados.', 'warning');
            return;
        }

        const montoMoraExoneradaReferencia = morasExoneradasPayload.reduce(
            (sum, mora) => sum + Number(mora?.monto_mora || 0),
            0
        );
        if (!Number.isFinite(montoSolicitado) || (montoSolicitado <= 0 && montoMoraExoneradaReferencia <= 0)) {
            mostrarToast('El monto a cobrar debe ser mayor a cero.', 'warning');
            return;
        }

        const esSoloAbonoCapital = (montoEngancheContrato > 0 || montoAbonoCapital > 0)
            && montoTerreno <= 0
            && montoServicios <= 0
            && parseFloat(montoMora || 0) <= 0;

        const esSoloServiciosOCargos = montoServicios > 0 && montoTerreno <= 0;
        if (!mesesParaPago.length && !esSoloAbonoCapital && !esSoloServiciosOCargos) {
            mostrarToast('Debe seleccionar al menos un mes pendiente para generar el cobro.', 'warning');
            return;
        }

        if (montoTerreno > 0 && saldoPendienteActual <= 0) {
            mostrarToast('Este contrato ya está solvente para cuota de terreno.', 'warning');
            return;
        }

        if (montoTerreno > saldoPendienteActual) {
            mostrarToast(`El monto excede el saldo pendiente (Q${saldoPendienteActual.toFixed(2)}).`, 'warning');
            return;
        }

        const serviciosPayload = (esUsuarioGestorCobros ? [] : (serviciosContrato || []))
            .filter((servicio) => serviciosSeleccionados.includes(servicio.id_servicio))
            .map((servicio) => ({
                id_servicio: servicio.es_extraordinario ? null : servicio.id_servicio,
                id_pago_extra: servicio.id_pago_extra || null,
                es_extraordinario: Boolean(servicio.es_extraordinario),
                nombre_servicio: servicio.nombre_servicio,
                subtotal: parseFloat(servicio.costo_servicio || 0),
                periodicidad: servicio.periodicidad || 'mensual',
                es_cobro_unico: Boolean(servicio.es_cobro_unico)
            }));
        
        const payload = {
            id_residente: idResidenteActivo,
            id_contrato: datosDeuda.id_contrato,
            id_cobro_asignado: Number(cobroAsignadoEnCaja?.id_cobro_asignado || 0) || null,
            id_tipo_contrato: datosDeuda.id_tipo_contrato || 1, 
            id_usuario: obtenerUsuarioActivo(), 
            rol_cobro: esUsuarioJuridico ? 'juridico' : (esUsuarioGestorCobros ? 'gestor_cobros' : ''),
            monto_pagar: montoSolicitado,
            monto_terreno_pagar: montoTerreno,
            monto_interes: montoInteres,
            monto_mora: montoMoraPayload,
            monto_enganche_pagar: montoEngancheContrato,
            monto_abono_capital: montoAbonoCapital,
            metodo_pago: metodoPago,
            banco_pago: esPagoBancario ? bancoPago.trim() : '',
            fecha_operacion: esPagoBancario ? fechaOperacion : '',
            no_referencia: esPagoBancario ? referencia.trim() : 'N/A',
            boleta_referencia: esPagoBancario ? referencia.trim() : '',
            observaciones: mesesParaPago.length
                ? `Pago de cuota de terreno mes de ${mesesParaPago.join(', ')}`
                : 'Cobro de servicios/cargos adicionales desde Caja',
            mes_pagado: mesesParaPago[0] || mesPagado,
            meses_pagados: mesesParaPago,
            numero_cuota: Number.isFinite(parseInt(numCuota, 10)) ? parseInt(numCuota, 10) : null,
            servicios_pagados: serviciosPayload,
            moras_aplicadas: morasSeleccionadasPayload,
            moras_exoneradas: morasExoneradasPayload
        };

        try {
            const response = await axios.post(`${API_BASE_URL}/api/caja/procesar-pago`, payload);
            
            if (response?.data?.success) {
                const asignacionNoConfirmada = Number(payload.id_cobro_asignado || 0) > 0
                    && !response?.data?.cobro_asignado_confirmado;
                mostrarToast(
                    asignacionNoConfirmada
                        ? 'Recibo registrado. El cobro asignado sigue activo: verifique mes y monto.'
                        : '¡Cobro realizado con éxito! Generando recibo...',
                    asignacionNoConfirmada ? 'warning' : 'success'
                );
                if (Number(payload.id_cobro_asignado || 0) > 0) {
                    setCobroAsignadoEnCaja(null);
                    limpiarPrefillCaja();
                }
                const empresaPdf = {
                    ...(response.data?.empresa || {}),
                    logo_empresa: datosDeuda?.logo_empresa_pdf || response.data?.empresa?.logo_empresa || response.data?.empresa?.logo || null,
                    logo_proyecto: datosDeuda?.logo_proyecto || response.data?.empresa?.logo_proyecto || response.data?.empresa?.logo || null,
                    logo: datosDeuda?.logo_empresa_pdf || response.data?.empresa?.logo_empresa || response.data?.empresa?.logo || null,
                    nombre_empresa: datosDeuda?.nombre_marca_pdf || response.data?.empresa?.nombre_empresa || response.data?.empresa?.nombre || null,
                    nombre_proyecto: datosDeuda?.nombre_proyecto_pdf || datosDeuda?.nombre_proyecto || response.data?.empresa?.nombre_proyecto || null,
                    nombre: datosDeuda?.nombre_marca_pdf || response.data?.empresa?.nombre || response.data?.empresa?.nombre_empresa || null
                };

                generarPDF(response.data, {
                    ...datosDeuda,
                    nombre: datosDeuda?.nombre || 'Cliente',
                    dpi: datosDeuda?.dpi || 'N/A',
                    codigo_contrato: datosDeuda?.codigo_contrato || 'N/A',
                    nombre_contrato: datosDeuda?.nombre_contrato || 'Contrato',
                    saldo_pendiente: datosDeuda?.saldo_pendiente || 0
                }, empresaPdf);
                
                const montoCuotaFinanciadaCobrada = Math.max(parseFloat(montoTerreno || 0) + parseFloat(montoInteresSeleccionado || 0), 0);
                const cuotasPagadasPrevias = Number(datosDeuda?.cuotas_pagadas ?? 0);
                const cuotasPendientesPrevias = Number(datosDeuda?.cuotas_pendientes ?? 0);
                const cuotasPagadasActualizadas = Math.max(Number(response?.data?.cuotas_pagadas ?? cuotasPagadasPrevias), 0);
                const cuotasPendientesActualizadas = Math.max(Number(response?.data?.cuotas_pendientes ?? cuotasPendientesPrevias), 0);
                setDatosDeuda(prev => ({
                    ...prev,
                    saldo_pendiente: Math.max(parseFloat(prev?.saldo_pendiente || 0) - montoCuotaFinanciadaCobrada, 0),
                    enganche_pendiente: Math.max(parseFloat(prev?.enganche_pendiente || 0) - parseFloat(montoEngancheContratoAplicado || 0), 0),
                    cuotas_pagadas: cuotasPagadasActualizadas,
                    cuotas_pendientes: cuotasPendientesActualizadas
                }));

                if (Number(response?.data?.monto_servicios_mes_inicial || 0) > 0) {
                    const serviciosIniciales = Array.isArray(response?.data?.servicios_cobrados_mes_inicial)
                        ? response.data.servicios_cobrados_mes_inicial
                        : [];
                    setResumenServiciosIniciales({
                        monto: Number(response.data.monto_servicios_mes_inicial || 0),
                        servicios: serviciosIniciales
                    });

                    Swal.fire({
                        icon: 'info',
                        title: 'Servicios iniciales agregados automáticamente',
                        text: `Se cobraron Q${Number(response.data.monto_servicios_mes_inicial || 0).toFixed(2)} por amenidades del mes inicial en este mismo recibo.`,
                        timer: 2800,
                        showConfirmButton: false
                    });
                } else {
                    setResumenServiciosIniciales(null);
                }
                
                // RECARGAR MESES PENDIENTES DESPUÉS DEL PAGO
                try {
                    const resMeses = await axios.get(`${API_BASE_URL}/api/caja/meses-pendientes?id_contrato=${datosDeuda.id_contrato}`);
                    const mesesActualizados = resMeses?.data?.meses || [];
                    const mesesDetalleActualizados = Array.isArray(resMeses?.data?.meses_detalle) ? resMeses.data.meses_detalle : [];
                    const mapaMesesActualizados = {};
                    mesesDetalleActualizados.forEach((item) => {
                        const mes = String(item?.mes || '').trim();
                        const numero = Number(item?.numero_cuota || 0);
                        if (mes && Number.isInteger(numero) && numero > 0) {
                            mapaMesesActualizados[mes] = numero;
                        }
                    });
                    const mesEngancheActualizado = String(resMeses?.data?.mes_enganche || '').trim();
                    const mesesActualizadosOrdenados = asegurarMesInicioFinanciadoEnCaja(mesesActualizados, Number(resMeses?.data?.mes_inicio_pagos || datosDeuda?.mes_inicio_pagos || 0), Number(resMeses?.data?.anio_inicio_pagos || datosDeuda?.anio_inicio_pagos || 0));
                    const mapaMesesActualizadosOrdenado = { ...mapaMesesActualizados };
                    const mesInicioPagosActualizado = Number(resMeses?.data?.mes_inicio_pagos || datosDeuda?.mes_inicio_pagos || 0);
                    const anioInicioPagosActualizado = Number(resMeses?.data?.anio_inicio_pagos || datosDeuda?.anio_inicio_pagos || 0);
                    if (mesInicioPagosActualizado >= 1 && mesInicioPagosActualizado <= 12 && anioInicioPagosActualizado >= 1900) {
                        const etiquetaInicio = etiquetaMesDesdeFecha(new Date(anioInicioPagosActualizado, mesInicioPagosActualizado - 1, 1));
                        if (etiquetaInicio && !mapaMesesActualizadosOrdenado[etiquetaInicio]) {
                            mapaMesesActualizadosOrdenado[etiquetaInicio] = 1;
                        }
                    }
                    setMesesPendientes(mesesActualizadosOrdenados);
                    setMesesDetalleMap(mapaMesesActualizadosOrdenado);
                    setMesEngancheContrato(mesEngancheActualizado);
                    const engancheRefrescado = Math.max(Number((response?.data?.enganche_pendiente_restante ?? datosDeuda?.enganche_pendiente) || 0), 0);
                    const mesesSeleccionadosActualizados = engancheRefrescado > 0
                        ? []
                        : (mesesActualizadosOrdenados.length ? [mesesActualizadosOrdenados[0]] : []);
                    setMesesSeleccionados(mesesSeleccionadosActualizados);
                    const mesEngancheVisibleActualizado = String(mesEngancheActualizado || '').trim() || obtenerEtiquetaInicioFinanciadoContrato() || '';
                    setMontoEngancheContratoSeleccionado(engancheRefrescado);
                    const opcionEngancheActualizada = engancheRefrescado > 0
                        ? [{ value: '0', mes: mesEngancheVisibleActualizado || mesEngancheActualizado || '', label: 'Enganche / Cuota 0' }]
                        : [];
                    const opcionesMesesActualizadas = mesesActualizadosOrdenados.map((mes, index) => {
                        const numeroCuotaReal = Number(mapaMesesActualizadosOrdenado?.[mes] || index + 1);
                        return {
                            value: getValorCuotaMes(mes, numeroCuotaReal, engancheRefrescado, mesesActualizadosOrdenados, mesEngancheActualizado),
                            mes,
                            label: getEtiquetaCuotaMes(mes, numeroCuotaReal, engancheRefrescado, mesesActualizadosOrdenados, mesEngancheActualizado)
                        };
                    });
                    const opcionesActualizadas = [...opcionEngancheActualizada, ...opcionesMesesActualizadas];
                    setOpcionesCuota(opcionesActualizadas.length ? opcionesActualizadas : [{ value: 'sin-cuotas', mes: '', label: 'Sin cuotas pendientes' }]);
                    setNumCuota(opcionesActualizadas[0]?.value || '0');
                    if (engancheRefrescado > 0) {
                        setMesPagado('');
                    } else if (mesesActualizadosOrdenados.length) {
                        setMesPagado(mesesActualizadosOrdenados[0]);
                    }
                    const primerMes = mesesActualizadosOrdenados[0] || '';
                    const mesParaServicios = engancheRefrescado > 0
                        ? mesEngancheVisibleActualizado
                        : primerMes;
                    const serviciosRes = await axios.get(`${API_BASE_URL}/api/caja/servicios-contrato/${datosDeuda.id_contrato}?mes=${encodeURIComponent(mesParaServicios)}`);
                    const servicios = filtrarServiciosPorRol(serviciosRes?.data?.servicios || []);
                    setServiciosContrato(servicios);
                    const serviciosActivos = servicios.filter((s) => !s.ya_pagado_mes).map((s) => s.id_servicio);
                    setServiciosSeleccionados(serviciosActivos);
                    recalcularTotalesCobro(mesesSeleccionadosActualizados, serviciosActivos, {
                        ...datosDeuda,
                        saldo_pendiente: Math.max(parseFloat(datosDeuda?.saldo_pendiente || 0) - montoTerreno - parseFloat(montoEngancheSeleccionado || 0), 0),
                        enganche_pendiente: engancheRefrescado
                    }, servicios, null, engancheRefrescado, mesEngancheActualizado);
                } catch (errMeses) {
                    console.error('Error al recargar meses pendientes:', errMeses);
                }

                try {
                    await axios.post(`${API_BASE_URL}/api/morosidad/generar-automatico`, {
                        id_contrato: datosDeuda.id_contrato
                    });
                    const morasRes = await axios.get(`${API_BASE_URL}/api/caja/moras-pendientes/${datosDeuda.id_contrato}`);
                    const moras = Array.isArray(morasRes?.data?.moras) ? morasRes.data.moras : [];
                    setMorasPendientes(moras);
                    setMorasSeleccionadas(moras.map((mora) => Number(mora.id_morosidad)).filter((id) => Number.isInteger(id) && id > 0));
                } catch (moraError) {
                    console.error('Error al recargar moras pendientes:', moraError);
                }
                
                setReferencia(''); 
                setBancoPago('');
                setFechaOperacion('');
                setMontoEngancheContratoSeleccionado(0);
                setMontoEngancheContratoAplicado(0);
                setMontoEngancheSeleccionado(0);
                setShowModalCobro(false);
                await consultarSiguienteCorrelativo(datosDeuda.id_contrato);
            } else {
                mostrarToast("El cobro no se completó correctamente.", "error");
            }
        } catch (error) {
            const status = Number(error?.response?.status || 0);
            const mensajeBackend = error?.response?.data?.message || error?.response?.data;
            const esFallaComunicacion = !error?.response || status === 502 || status === 503 || status === 504;
            const mensaje = esFallaComunicacion
                ? 'No hay comunicacion con el servidor de Caja. Verifica que el backend este en linea e intenta de nuevo en unos segundos.'
                : `Error al procesar el cobro: ${mensajeBackend || error?.message || 'Error desconocido'}`;
            mostrarToast(mensaje, "error");
        }
    };

    // Generador de recibo estilo formato institucional
    const generarPDF = (recibo, residente, empresa) => {
        try {
            // Carta completa (landscape) para evitar salto a segunda hoja
            const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'letter' });
            const logoEmpresa = normalizeImageDataUrl(empresa?.logo_empresa || residente?.logo_empresa_pdf || empresa?.logo || '');
            const logoProyecto = normalizeImageDataUrl(empresa?.logo_proyecto || residente?.logo_proyecto || '');
            const detalleCobro = Array.isArray(recibo?.detalle_cobro) ? recibo.detalle_cobro : [];
            const montoTotal = parseFloat(recibo?.total_cobrado || recibo?.monto_pagado || 0);
            const abonoExtra = parseFloat(recibo?.monto_servicios_pagado || 0) + parseFloat(recibo?.monto_mora || 0);
            const interesAplicado = parseFloat(recibo?.monto_interes_pagado || 0);
            const referencia = String(recibo?.no_referencia || '').trim();
            const bancoPago = String(recibo?.banco_pago || '').trim();
            const fechaOperacion = String(recibo?.fecha_operacion || '').trim();
            const boletaReferencia = String(recibo?.boleta_referencia || referencia || '').trim();
            const matchRef = referencia.match(/^([A-Za-z]+)-([0-9]+)$/);
            const serie = matchRef ? matchRef[1].toUpperCase() : 'B';
            const numero = matchRef ? matchRef[2].slice(-5) : String(Date.now()).slice(-5);
            const fecha = recibo?.fecha ? new Date(recibo.fecha) : new Date();
            const mesesPagadosRecibo = Array.isArray(recibo?.meses_pagados)
                ? recibo.meses_pagados.map((mes) => String(mes || '').trim()).filter(Boolean)
                : [];
            const cuotaInicio = Number(recibo?.numero_cuota_inicio || recibo?.numero_cuota || 0);
            const cuotaFin = Number(recibo?.numero_cuota_fin || cuotaInicio || 0);
            const cantidadCuotasPagadas = Number(recibo?.cantidad_cuotas_pagadas || 0);
            const saldoRestante = Number(recibo?.saldo_pendiente_restante || residente?.saldo_pendiente || 0);
            const cuotaDisplay = Number.isInteger(cuotaInicio) && cuotaInicio > 0
                ? ((Number.isInteger(cuotaFin) && cuotaFin > cuotaInicio)
                    ? `${cuotaInicio}-${cuotaFin}`
                    : String(cuotaInicio))
                : 'N/A';
            const conceptos = detalleCobro.length ? [...new Set(detalleCobro.map((d) => String(d?.concepto || '').trim()).filter(Boolean))].join(', ') : 'Pago de cuota de financiamiento';
            const metodo = String(recibo?.metodo_pago || metodoPago || '')
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .toLowerCase();
            const usuarioActivo = getUsuarioSesion();
            const usarFormatoJuridico = USAR_FORMATO_RECIBO_JURIDICO && esRolJuridico(usuarioActivo);

            if (usarFormatoJuridico) {
                const pageW = doc.internal.pageSize.getWidth();
                const pageH = doc.internal.pageSize.getHeight();
                const margenX = 8;
                const ancho = pageW - (margenX * 2);
                const contenidoY = 36;
                const contenidoH = 145;
                const nombreEmpresa = String(empresa?.nombre_empresa || empresa?.nombre || residente?.nombre_marca_pdf || 'CORPORACION DE INVERSION INMOBILIARIA').toUpperCase();
                const nombreProyecto = String(empresa?.nombre_proyecto || residente?.nombre_proyecto_pdf || 'Proyecto');
                const fechaDoc = fecha instanceof Date && !Number.isNaN(fecha.getTime()) ? fecha : new Date();
                const d = String(fechaDoc.getDate()).padStart(2, '0');
                const m = String(fechaDoc.getMonth() + 1).padStart(2, '0');
                const yFull = String(fechaDoc.getFullYear());

                doc.setDrawColor(188, 177, 117);
                doc.setLineWidth(0.35);
                if (typeof doc.roundedRect === 'function') {
                    doc.roundedRect(margenX, contenidoY, ancho, contenidoH, 3, 3, 'S');
                } else {
                    doc.rect(margenX, contenidoY, ancho, contenidoH);
                }

                if (logoEmpresa) {
                    try {
                        doc.addImage(logoEmpresa, getImageFormatFromDataUrl(logoEmpresa), margenX + 3, 8.5, 31, 18, `jur-logo-${Date.now()}`, 'FAST');
                    } catch {
                        // no-op
                    }
                }

                doc.setFont('Helvetica', 'bold');
                doc.setFontSize(10.8);
                doc.text(nombreEmpresa, pageW / 2, 14.5, { align: 'center' });
                doc.setFont('Helvetica', 'normal');
                doc.setFontSize(7.8);
                doc.text('15 Avenida "A" 24-22, Zona 13, Oficina #5', pageW / 2, 20, { align: 'center' });
                doc.text('PBX: 2220-6406  Telefono: 5825-5903', pageW / 2, 24.2, { align: 'center' });

                doc.setFont('Helvetica', 'bold');
                doc.setFontSize(8.8);
                doc.text('Recibo Juridico', pageW - 42.5, 14.2);
                doc.rect(pageW - 42.5, 15.9, 37.5, 11.8);
                doc.setTextColor(166, 35, 35);
                doc.setFontSize(11.8);
                doc.text(`NO. ${String(numero).padStart(5, '0')}`, pageW - 23.8, 23.9, { align: 'center' });
                doc.setTextColor(0, 0, 0);

                doc.setTextColor(195, 195, 195);
                doc.setFont('Helvetica', 'bold');
                doc.setFontSize(28);
                doc.text('CORPORACION DE', pageW / 2, 102, { align: 'center' });
                doc.text('INVERSION INMOBILIARIA', pageW / 2, 116, { align: 'center' });
                doc.setTextColor(0, 0, 0);

                let rY = contenidoY + 8;
                doc.setFont('Helvetica', 'bold');
                doc.setFontSize(11.5);
                doc.text('DATOS DEL CLIENTE', margenX + 4, rY);
                doc.setDrawColor(210, 190, 92);
                doc.setLineWidth(0.45);
                doc.line(margenX + 4, rY + 1.8, margenX + 34, rY + 1.8);

                rY += 11;
                doc.setDrawColor(60, 60, 60);
                doc.setLineWidth(0.2);
                doc.setFontSize(8.3);
                doc.text('Fecha:', margenX + 4, rY);
                const fechaX = margenX + 18;
                const boxW = 8;
                const boxH = 8;
                [d[0], d[1], m[0], m[1], yFull[0], yFull[1], yFull[2], yFull[3]].forEach((char, idx) => {
                    const offsetX = idx < 2 ? idx * (boxW + 1) : idx < 4 ? (2 * (boxW + 1)) + 4 + ((idx - 2) * (boxW + 1)) : (4 * (boxW + 1)) + 8 + ((idx - 4) * (boxW + 1));
                    doc.rect(fechaX + offsetX, rY - 5.8, boxW, boxH);
                    doc.text(char, fechaX + offsetX + (boxW / 2), rY - 0.4, { align: 'center' });
                });
                doc.text('/', fechaX + (2 * (boxW + 1)) + 1.4, rY - 0.8);
                doc.text('/', fechaX + (4 * (boxW + 1)) + 5.2, rY - 0.8);

                const amountBoxX = pageW - 47;
                doc.setFont('Helvetica', 'bold');
                doc.setFontSize(11.3);
                doc.text('Por: Q', amountBoxX - 22, rY + 0.1);
                doc.rect(amountBoxX, rY - 5.8, 42, 8.2);
                doc.setFont('Helvetica', 'normal');
                doc.setFontSize(10.4);
                doc.text(montoTotal.toFixed(2), amountBoxX + 2, rY - 0.2);

                const filaAncho = ancho - 4;
                const filaX = margenX + 2;
                const filaH = 10.5;
                rY += 6;
                doc.rect(filaX, rY, filaAncho, filaH);
                doc.rect(filaX, rY + filaH, filaAncho, filaH);
                doc.rect(filaX, rY + (filaH * 2), filaAncho, filaH);
                doc.rect(filaX, rY + (filaH * 3), filaAncho, filaH);

                doc.setFont('Helvetica', 'bold');
                doc.setFontSize(8.3);
                doc.text('Recibimos de:', filaX + 2, rY + 6.8);
                doc.text('Cantidad de:', filaX + 2, rY + 17.3);
                doc.text('Por cancelacion de:', filaX + 2, rY + 27.8);
                doc.text('Proyecto:', filaX + 2, rY + 38.3);
                doc.setFont('Helvetica', 'normal');
                doc.setFontSize(10.3);
                doc.text(doc.splitTextToSize(String(residente?.nombre || 'N/A'), filaAncho - 34).slice(0, 1), filaX + 30, rY + 6.8);
                doc.text(doc.splitTextToSize(montoALetrasRecibo(montoTotal), filaAncho - 34).slice(0, 1), filaX + 30, rY + 17.3);
                doc.text(doc.splitTextToSize(String(conceptos), filaAncho - 40).slice(0, 1), filaX + 40, rY + 27.8);
                doc.text(doc.splitTextToSize(nombreProyecto, filaAncho - 34).slice(0, 1), filaX + 23, rY + 38.3);

                const mesesJuridicoTexto = mesesPagadosRecibo.length ? mesesPagadosRecibo.join(', ') : (String(recibo?.mes_pagado || '').trim() || 'N/A');
                const resumenCuotasInteres = `Cuota(s): ${cuotaDisplay} | Mes(es): ${mesesJuridicoTexto} | Interes aplicado: Q${Math.max(interesAplicado, 0).toFixed(2)} | Saldo restante: Q${Math.max(saldoRestante, 0).toFixed(2)}`;
                doc.setFont('Helvetica', 'bold');
                doc.setFontSize(7.7);
                doc.text(doc.splitTextToSize(resumenCuotasInteres, filaAncho - 4).slice(0, 1), filaX + 2, rY + (filaH * 4) - 1.2);

                const pagosY = rY + (filaH * 4);
                doc.rect(filaX, pagosY, filaAncho, 24);
                doc.setFont('Helvetica', 'bold');
                doc.setFontSize(8.2);
                doc.text('Boleta:', filaX + 2, pagosY + 5.6);
                doc.text('Transferencia:', filaX + 52, pagosY + 5.6);
                doc.text('Cheque:', filaX + 114, pagosY + 5.6);
                doc.text('Efectivo:', filaX + 156, pagosY + 5.6);

                const referenciaBancaria = boletaReferencia;
                const boletaValor = metodo.includes('deposit') ? referenciaBancaria : '';
                const transferenciaValor = metodo.includes('transfer') ? referenciaBancaria : '';
                const chequeValor = metodo.includes('cheque') ? referenciaBancaria : '';
                const efectivoValor = metodo.includes('efectivo') ? 'X' : '';
                doc.setFont('Helvetica', 'normal');
                doc.setFontSize(10.1);
                doc.text(doc.splitTextToSize(boletaValor || '', 44).slice(0, 1), filaX + 2, pagosY + 16);
                doc.text(doc.splitTextToSize(transferenciaValor || '', 56).slice(0, 1), filaX + 52, pagosY + 16);
                doc.text(doc.splitTextToSize(chequeValor || '', 40).slice(0, 1), filaX + 114, pagosY + 16);
                doc.text(efectivoValor, filaX + 160, pagosY + 16);

                if (metodo.includes('deposit') || metodo.includes('transfer')) {
                    doc.setFont('Helvetica', 'bold');
                    doc.setFontSize(7.6);
                    doc.text(`Banco: ${bancoPago || 'N/A'}`, filaX + 2, pagosY + 22.4);
                    doc.text(`Fecha op.: ${fechaOperacion || 'N/A'}`, filaX + 82, pagosY + 22.4);
                    doc.text(`Ref.: ${boletaReferencia || 'N/A'}`, filaX + 132, pagosY + 22.4);
                }

                const firmaY = pagosY + 24;
                doc.rect(filaX, firmaY, filaAncho, 22);
                doc.setFont('Helvetica', 'bold');
                doc.setFontSize(8.5);
                doc.text('Firma:', filaX + 2, firmaY + 6.2);
                if (logoProyecto) {
                    try {
                        doc.addImage(logoProyecto, getImageFormatFromDataUrl(logoProyecto), filaX + 62, firmaY + 1.8, 32, 13.2, `jur-proy-${Date.now()}`, 'FAST');
                    } catch {
                        // no-op
                    }
                }

                doc.setFont('Helvetica', 'italic');
                doc.setFontSize(6.7);
                doc.text(
                    doc.splitTextToSize('Los pagos mediante cheque estan regulados por las disposiciones contenidas en el Articulo 494 al 543 del Codigo de Comercio. Es importante tener en cuenta que todo cheque recibido se acepta bajo reserva de cobro; en caso de presentarse un cheque sin fondos disponibles, se aplicara un recargo de Q75.00 y se debitara en el proximo pago. Este recibo se extiende previo a la confirmacion de la transaccion bancaria.', ancho - 4).slice(0, 2),
                    margenX + 2,
                    pageH - 7.5
                );

                const juridicoFileName = `Recibo_Juridico_${String(recibo?.no_referencia || recibo?.numero_recibo || 'sin_numero').replace(/[^A-Za-z0-9_-]/g, '_')}.pdf`;
                doc.save(juridicoFileName);
                return;
            }

            renderFacturaComprobante(doc, {
                logo: logoEmpresa,
                empresa: {
                    nombre: empresa?.nombre_empresa || empresa?.nombre || residente?.nombre_marca_pdf || "CORPORACION DE INVERSION INMOBILIARIA",
                    nombre_proyecto: empresa?.nombre_proyecto || residente?.nombre_proyecto_pdf || residente?.nombre_proyecto,
                    nit: empresa?.nit,
                    pais: empresa?.pais,
                    moneda: empresa?.moneda
                },
                documentoNo: referencia || recibo?.numero_recibo,
                fechaEmision: fecha,
                cliente: {
                    nombre: residente?.nombre,
                    direccion: residente?.direccion_notificacion || residente?.direccion,
                    identificacion: residente?.numero_identificacion,
                    dpi: residente?.dpi,
                    nit: residente?.nit
                },
                contrato: residente?.codigo_contrato,
                propiedad: { lote: residente?.numero_lote, manzana: residente?.manzana },
                pago: {                    metodo: recibo?.metodo_pago || metodoPago,
                    referencia,
                    banco: bancoPago,
                    fechaOperacion,
                    boletaReferencia
                },
                rolUsuarioCobro: getUsuarioSesion()?.nombre_rol || 'Sin rol registrado',
                notaPie: Array.isArray(recibo?.moras_exoneradas) && recibo.moras_exoneradas.length
                    ? formatearNotaMoraExonerada(recibo.moras_exoneradas)
                    : undefined,
                filas: detalleCobro.length
                    ? buildConsolidatedInvoiceRows(detalleCobro, {
                        usarCuotaCeroEnganche: Math.max(parseFloat(residente?.enganche || 0), 0) > 0,
                        numeroCuotaInicio: cuotaInicio
                    })
                    : [[conceptos, mesesPagadosRecibo.join(", ") || "N/A", `Q ${montoTotal.toFixed(2)}`]],
                resumen: [
                    { label: "Subtotal deuda pagada", valor: montoTotal },
                    { label: "Total Cobrado Hoy", valor: montoTotal, bold: true }
                ],
                anulada: false
            });

            const fileName = `Factura_${String(recibo?.no_referencia || recibo?.numero_recibo || "sin_numero").replace(/[^A-Za-z0-9_-]/g, "_")}.pdf`;
            doc.save(fileName);
        } catch (error) {
            console.error('Error al generar PDF:', error);
            mostrarToast('El cobro se registró, pero no se pudo generar el PDF automáticamente.', 'warning');
        }

    };

        const criterioBusqueda = normalizeSearchValue(busqueda);
        const listaFiltrada = listaResidentesPendientes.filter((r) => {
            if (!criterioBusqueda) return true;

            return [r.nombre, r.dpi, r.numero_identificacion, r.codigo_contrato]
                .some((valor) => normalizeSearchValue(valor).includes(criterioBusqueda));
        });

    const handleBusquedaChange = (e) => {
      setBusqueda(e.target.value);
      setCurrentPage(1);
    };

    const { paginatedItems: listaResidentesPaginada, totalPages, startIndex, endIndex } = getPaginatedData(listaFiltrada, currentPage, itemsPerPage);
    const planFinancieroContrato = calcularPlanFinancieroContrato(datosDeuda || {});
    const saldoTerrenoPendiente = planFinancieroContrato.saldoPendiente;
    const enganchePendienteContrato = Math.max(Number(datosDeuda?.enganche_pendiente || 0), 0);
    const enganchePendiente = Math.max(
        enganchePendienteContrato,
        Math.max(parseFloat(montoEngancheContratoSeleccionado || 0), 0),
        Math.max(parseFloat(montoEngancheContratoAplicado || 0), 0)
    );
    const tieneCuotaCeroPendiente = enganchePendienteContrato > 0 && !esConvenioEnganche();
    const porcentajeInteresContrato = planFinancieroContrato.interesPorcentaje;
    const interesCalculadoContrato = planFinancieroContrato.interesTotalContrato;
    const cuotaInicioFinanciadaVista = 1;
    const tablaAmortizacionVista = planFinancieroContrato?.tablaAmortizacion || [];
    const primeraCuotaFinanciada = tablaAmortizacionVista[0] || {};
    const numeroUltimaCuota = planFinancieroContrato.tablaContratoCompleta.slice(-1)[0]?.numero_cuota;
    const esUltimaCuota = (numero) => Number(numero) > 0 && Number(numero) === numeroUltimaCuota;
    const capitalPorCuotaRegular = Number(primeraCuotaFinanciada.capital_cuota || 0);
    const interesPorCuotaRegular = Number(primeraCuotaFinanciada.interes_mes || 0);
    const cuotaRegularSinDecimales = Number(primeraCuotaFinanciada.cuota_estimada || 0);
    const obtenerFilaAmortizacionVista = (numeroCuota) => (
        planFinancieroContrato.tablaContratoCompleta.find((fila) => fila.numero_cuota === numeroCuota) || null
    );
    const obtenerInteresPorNumeroCuotaVista = (numeroCuota) => (
        redondear2(obtenerFilaAmortizacionVista(numeroCuota)?.interes_mes || 0)
    );

    const obtenerNumeroCuotaMesVista = (mesEtiqueta = '') => {
        const numeroMap = Number(mesesDetalleMap?.[mesEtiqueta] || 0);
        if (Number.isInteger(numeroMap) && numeroMap > 0) {
            return obtenerNumeroCuotaVisual(numeroMap);
        }
        const idx = (mesesPendientes || []).indexOf(mesEtiqueta);
        return idx >= 0 ? idx + 1 : null;
    };

    const obtenerNumeroCuotaRealMesVista = (mesEtiqueta = '') => {
        const numeroMap = Number(mesesDetalleMap?.[mesEtiqueta] || 0);
        if (Number.isInteger(numeroMap) && numeroMap > 0) {
            return numeroMap;
        }
        const idx = (mesesPendientes || []).indexOf(mesEtiqueta);
        return idx >= 0 ? idx + 1 : null;
    };

    const primerMesSeleccionado = mesesSeleccionados.length ? mesesSeleccionados[0] : '';
    const numeroCuotaPrimerMes = obtenerNumeroCuotaMesVista(primerMesSeleccionado);
    const interesMensualSeleccionado = obtenerInteresPorNumeroCuotaVista(numeroCuotaPrimerMes);
    // En la lista de cuotas pactadas se muestra un único importe contractual:
    // cuota financiada + recargo vencido. La mora conserva su desglose interno
    // para recibos, auditoría y anulaciones, pero no se presenta por separado.
    const obtenerCuotaPactadaConRecargoVista = (mesEtiqueta = '') => {
        const esCuotaEnganche = esMesEngancheVisual(mesEtiqueta);
        let cuotaFinanciada = 0;
        if (esCuotaEnganche) {
            cuotaFinanciada = Math.max(
                Math.min(parseFloat(montoEngancheContratoSeleccionado || enganchePendiente || 0), enganchePendiente),
                0
            );
        } else if (esConvenioEnganche()) {
            cuotaFinanciada = obtenerMontoPagoConvenioEnganche(obtenerNumeroCuotaRealMesVista(mesEtiqueta));
        } else {
            const numeroCuota = obtenerNumeroCuotaMesVista(mesEtiqueta);
            const indicePendiente = (mesesPendientes || []).indexOf(mesEtiqueta);
            const filaFinanciera = obtenerFilaAmortizacionVista(numeroCuota)
                || (indicePendiente >= 0 ? tablaAmortizacionVista[indicePendiente] : null);
            cuotaFinanciada = Number(filaFinanciera?.capital_cuota || 0)
                + Number(filaFinanciera?.interes_mes || 0);
        }
        const recargoVencido = esCuotaEnganche || esUsuarioGestorCobros
            ? 0
            : obtenerMorasAplicables([mesEtiqueta])
                .reduce((sum, item) => sum + Number(item?.monto_mora || 0), 0);
        // La tarjeta del mes muestra solamente cuota financiada + mora. Los servicios,
        // cargos y abonos tienen su propio desglose; agregarlos aquí hacía parecer que
        // la primera cuota conservaba Q500 de mora aun después de exonerarla.
        return redondear2(cuotaFinanciada + recargoVencido);
    };
    const obtenerMoraMesVista = (mesEtiqueta = '') => redondear2(
        obtenerMorasAplicables([mesEtiqueta])
            .reduce((sum, item) => sum + Number(item?.monto_mora || 0), 0)
    );
    const capitalSeleccionado = parseFloat(montoTerrenoSeleccionado || 0);
    const engancheSeleccionado = parseFloat(montoEngancheContratoAplicado || 0);
    const abonoCapitalSeleccionado = parseFloat(montoEngancheSeleccionado || 0);
    const interesCalculadoSeleccion = parseFloat(montoInteresSeleccionado || 0);
    const totalSeleccionCapitalInteres = parseFloat((capitalSeleccionado + engancheSeleccionado + abonoCapitalSeleccionado + interesCalculadoSeleccion).toFixed(2));
    const serviciosSeleccionadosDetalleVista = (serviciosContrato || [])
        .filter((servicio) => serviciosSeleccionados.includes(servicio.id_servicio));
    const serviciosMensualesVista = serviciosSeleccionadosDetalleVista
        .filter((servicio) => !servicio.es_extraordinario && !esCobroUnicoServicio(servicio))
        .reduce((sum, servicio) => sum + parseFloat(servicio.costo_servicio || 0), 0);
    const serviciosUnicosVista = serviciosSeleccionadosDetalleVista
        .filter((servicio) => !servicio.es_extraordinario && esCobroUnicoServicio(servicio))
        .reduce((sum, servicio) => sum + parseFloat(servicio.costo_servicio || 0), 0);
    const totalEngancheConServiciosVista = redondear2(
        Math.max(Number(montoEngancheContratoAplicado || montoEngancheContratoSeleccionado || enganchePendienteContrato), 0)
        + Math.max(Number(montoServiciosSeleccionado || 0), 0)
    );
    const moraTotalDistribuidaVista = parseFloat(
        obtenerMorasAplicables(mesesSeleccionados)
            .reduce((sum, mora) => sum + Number(mora?.monto_mora || 0), 0)
            .toFixed(2)
    );
    const moraExoneradaTotalVista = (quitarMoraTodo || quitarMoraMesesSeleccionados)
        ? parseFloat((morasPendientes || [])
            .filter((mora) => (mesesSeleccionados || []).some((mes) => compararMesesMoraLocal(mes, mora?.mes_atrasado)))
            .reduce((sum, mora) => sum + Number(mora?.monto_mora || 0), 0)
            .toFixed(2))
        : 0;
    const moraPendienteTotalVista = parseFloat(
        (morasPendientes || []).reduce((sum, mora) => sum + Number(mora?.monto_mora || 0), 0).toFixed(2)
    );
    const serviciosSeleccionadosTotalVista = Number(montoServiciosSeleccionado || 0);
    const totalCobroJuridicoVista = esUsuarioJuridico
        ? Number((serviciosSeleccionadosTotalVista + moraTotalDistribuidaVista).toFixed(2))
        : Number(montoTotalSeleccionado || 0);
    const tieneMesesPendientesTerreno = saldoTerrenoPendiente > 0;
    const tieneEnganchePendiente = enganchePendiente > 0;
    const tienePermisoCobroSeleccion = usuarioTienePermisoCobro(datosDeuda || {});
    const tieneServiciosPendientes = (serviciosContrato || []).some((s) => !s.ya_pagado_mes);
    const puedeGenerarCobro = !!datosDeuda
        && (tieneMesesPendientesTerreno || tieneServiciosPendientes || tieneEnganchePendiente)
        && puedeCobrarContrato(datosDeuda);
    const financiamientoSolvente = !!datosDeuda && saldoTerrenoPendiente <= 0;
    const posibleCobroServiciosIniciales =
        !!datosDeuda
        && mesesSeleccionados.includes(mesesPendientes[0] || '')
        && montoTerrenoSeleccionado > 0
        && (serviciosContrato || []).some((s) => !s.ya_pagado_mes);

    return (
        <div className="container mt-4">
            {estadoCorrelativoUsuario && estadoCorrelativoUsuario.disponible && (
                <div className="alert alert-info text-center fw-bold mb-3">
                    <div>{estadoCorrelativoUsuario.mensaje || 'Tienes correlativos asignados.'}</div>
                    <div className="small mt-1">
                        <strong>Inicio:</strong> {estadoCorrelativoUsuario.correlativo_inicio || estadoCorrelativoUsuario.correlativo || 'N/A'}
                        {' | '}
                        <strong>Fin:</strong> {estadoCorrelativoUsuario.correlativo_fin || 'N/A'}
                    </div>
                </div>
            )}

            {estadoCorrelativoUsuario && !estadoCorrelativoUsuario.disponible && (
                <div className="alert alert-warning text-center fw-bold mb-4">
                    {estadoCorrelativoUsuario.mensaje || 'No tienes correlativos asignados.'}
                </div>
            )}

            <div className="module-header">
            <div className="row align-items-center bg-light p-3 rounded shadow-sm">
                <div className="col-md-5">
                    <h3 className="fw-bold m-0">💰 MÓDULO DE CAJA</h3>
                </div>
                <div className="col-md-7">
                    <div className="input-group">
                        <input
                            type="text"
                            className="form-control"
                            placeholder="Buscar por nombre, apellido, DPI o número de contrato..."
                            value={busqueda}
                            onChange={handleBusquedaChange}
                            onKeyDown={(e) => e.key === 'Enter' && buscarResidente()}
                        />
                        <button className="btn btn-primary fw-bold" onClick={buscarResidente}>
                            🔍 Buscar
                        </button>
                        <button className="btn btn-secondary fw-bold" onClick={limpiarBusquedaCaja}>
                            🧹 Limpiar
                        </button>
                    </div>
                </div>
            </div>
            </div>

            {esUsuarioJuridico && (
                <div className="alert alert-info text-center fw-bold mt-3 mb-3">
                    ⚖️ Rol Jurídico: puede cobrar servicios, cargos extraordinarios y mora usando la factura de Caja.
                </div>
            )}
            {esUsuarioGestorCobros && (
                <div className="alert alert-info text-center fw-bold mt-3 mb-3">
                    💼 Gestor de Cobros: puede cobrar enganche y cuotas financiadas usando la factura de Caja.
                </div>
            )}

            {/* ✅ Lista inicial de residentes (pendientes y solventes) */}
            {!datosDeuda && !listaResidentes.length && listaResidentesPendientes.length > 0 && (
                <div className="card mb-4 shadow-sm border-info">
                    <div className="card-header bg-info text-white fw-bold">
                        📋 Clientes activos (pendientes y solventes) - click para seleccionar
                    </div>
                    <ul className="list-group list-group-flush" style={{ maxHeight: '400px', overflowY: 'auto' }}>
                        {listaResidentesPaginada.map((r) => (
                            (() => {
                                const tieneAsignacion = contratoTieneAsignacionValida(r);
                                return (
                            <li
                                key={r.id_residente}
                                className="list-group-item list-group-item-action d-flex justify-content-between align-items-center"
                                onClick={() => seleccionarResidente(r)}
                                style={{ cursor: 'pointer' }}
                            >
                                <div>
                                    <strong className="fs-6">📦 {r.nombre}</strong>
                                    <br />
                                    <span className="text-muted">DPI: {r.dpi} | Contrato: {r.codigo_contrato}</span>
                                    <br />
                                    <span className="text-muted">Proyecto: {r.nombre_proyecto || 'Sin proyecto'} | Empresa: {r.nombre_marca_pdf || 'Sin empresa'}</span>
                                    {!esUsuarioJuridico && !tieneAsignacion && (
                                        <>
                                            <br />
                                            <span className="text-danger fw-bold">Sin asignacion de empresa/proyecto: visible para control, cobro bloqueado.</span>
                                        </>
                                    )}
                                    {!esUsuarioJuridico && tieneAsignacion && !usuarioTienePermisoCobro(r) && (
                                        <>
                                            <br />
                                            <span className="text-warning fw-bold">Sin correlativo asignado para esta empresa: puede ver, no cobrar.</span>
                                        </>
                                    )}
                                </div>
                                <span className={`badge ${parseFloat(r.saldo_pendiente || 0) <= 0 ? 'bg-success' : 'bg-warning text-dark'}`}>
                                    {parseFloat(r.saldo_pendiente || 0) <= 0 ? 'SOLVENTE' : 'PENDIENTE'}
                                </span>
                            </li>
                                );
                            })()
                        ))}
                    </ul>
                    <div className="card-footer bg-white">
                        <PaginationControls
                            currentPage={currentPage}
                            totalPages={totalPages}
                            onPageChange={setCurrentPage}
                            startIndex={startIndex}
                            endIndex={endIndex}
                            totalItems={listaFiltrada.length}
                        />
                    </div>
                </div>
            )}

            {/* Resultados de búsqueda */}
            {!datosDeuda && listaResidentes.length > 0 && (
                <div className="card mb-4 shadow-sm border-primary">
                    <div className="card-header bg-primary text-white fw-bold">
                        🔎 Resultados de búsqueda
                    </div>
                    <ul className="list-group list-group-flush">
                        {listaResidentes.map((r) => (
                            (() => {
                                const tieneAsignacion = contratoTieneAsignacionValida(r);
                                return (
                            <li
                                key={r.id_residente}
                                className="list-group-item list-group-item-action d-flex justify-content-between align-items-center"
                                onClick={() => seleccionarResidente(r)}
                                style={{ cursor: 'pointer' }}
                            >
                                <div>
                                    <strong>{r.nombre}</strong>
                                    <br />
                                    <small className="text-muted">DPI: {r.dpi} | Contrato: {r.codigo_contrato}</small>
                                    <br />
                                    <small className="text-muted">Proyecto: {r.nombre_proyecto || 'Sin proyecto'} | Empresa: {r.nombre_marca_pdf || 'Sin empresa'}</small>
                                    {!esUsuarioJuridico && !tieneAsignacion && (
                                        <>
                                            <br />
                                            <small className="text-danger fw-bold">Sin asignacion de empresa/proyecto: visible para control, cobro bloqueado.</small>
                                        </>
                                    )}
                                    {!esUsuarioJuridico && tieneAsignacion && !usuarioTienePermisoCobro(r) && (
                                        <>
                                            <br />
                                            <small className="text-warning fw-bold">Sin correlativo asignado para esta empresa: puede ver, no cobrar.</small>
                                        </>
                                    )}
                                </div>
                                <span className={`badge ${esUsuarioJuridico || usuarioTienePermisoCobro(r) ? 'bg-secondary' : 'bg-warning text-dark'}`}>
                                    {esUsuarioJuridico || usuarioTienePermisoCobro(r) ? 'Seleccionar' : 'Ver sin cobro'}
                                </span>
                            </li>
                                );
                            })()
                        ))}
                    </ul>
                </div>
            )}

            {/* Resumen del residente seleccionado */}
            {datosDeuda && (
                <div className="card mb-4 shadow-sm border-success">
                    <div className="card-header bg-success text-white fw-bold">✅ Cliente seleccionado</div>
                    <div className="card-body">
                        <div className="row">
                            <div className="col-md-8">
                                <h5 className="mb-1">{datosDeuda.nombre}</h5>
                                <div><strong>Contrato:</strong> {datosDeuda.codigo_contrato}</div>
                                <div><strong>DPI:</strong> {datosDeuda.dpi || 'N/A'}</div>
                                <div><strong>NIT:</strong> {getNitDisplay(datosDeuda.nit)}</div>
                            </div>
                            <div className="col-md-4 text-md-end mt-3 mt-md-0">
                                <div><strong>Saldo pendiente:</strong> Q{getSaldoDisplay(datosDeuda?.saldo_pendiente).toFixed(2)}</div>
                                <div><strong>Capital pendiente:</strong> Q{getSaldoDisplay(datosDeuda?.saldo_pendiente).toFixed(2)}</div>
                                <div><strong>Capital financiado:</strong> Q{Math.round(planFinancieroContrato.capitalBaseInteres)}</div>
                                {tieneCuotaCeroPendiente && (
                                    <div><strong>Cuota 0:</strong> Enganche Q{Math.round(enganchePendienteContrato)}</div>
                                )}
                                <div><strong>Capital por cuota:</strong> Q{capitalPorCuotaRegular.toFixed(2)}</div>
                                <div><strong>Interés pendiente ({porcentajeInteresContrato.toFixed(2)}%):</strong> Q{interesCalculadoContrato.toFixed(2)}</div>
                                <div><strong>Interés por cuota:</strong> Q{interesPorCuotaRegular.toFixed(2)}</div>
                                <div><strong>Cuota {cuotaInicioFinanciadaVista}+ (capital + interés):</strong> Q{formatearCuota(cuotaRegularSinDecimales, esUltimaCuota(primeraCuotaFinanciada.numero_cuota))}</div>
                            </div>
                        </div>
                        <hr />
                        {cobroAsignadoEnCaja
                            && Number(cobroAsignadoEnCaja.id_contrato || 0) === Number(datosDeuda.id_contrato || 0)
                            && (
                                <div className="alert alert-warning fw-bold">
                                    Cobro asignado #{cobroAsignadoEnCaja.id_cobro_asignado} · Mes {cobroAsignadoEnCaja.fecha_aplicacion}
                                    · Monto asignado Q{Number(cobroAsignadoEnCaja.monto_asignado || 0).toFixed(2)}.
                                    Se marcará pagado solo si el recibo coincide con ese mes y monto.
                                </div>
                            )}
                        {financiamientoSolvente && (
                            <div className="alert alert-success text-center fw-bold mb-3">
                                ✅ FINANCIAMIENTO SOLVENTE. La cuota financiada se encuentra en cero y el contrato puede generar finiquito.
                            </div>
                        )}
                        {saldoTerrenoPendiente <= 0 && tieneServiciosPendientes && (
                            <div className="alert alert-info text-center fw-bold mb-3">
                                ℹ️ Terreno solvente. Puede cobrar únicamente servicios (agua/drenaje u otros asignados).
                            </div>
                        )}
                        {!esUsuarioJuridico && !contratoTieneAsignacionValida(datosDeuda) && (
                            <div className="alert alert-warning text-center fw-bold mb-3">
                                ⚠️ Este contrato no tiene empresa y/o proyecto asignado. Puede consultarse, pero no se permite generar cobro.
                            </div>
                        )}
                        {!esUsuarioJuridico && contratoTieneAsignacionValida(datosDeuda) && !tienePermisoCobroSeleccion && (
                            <div className="alert alert-warning text-center fw-bold mb-3">
                                ⚠️ Este contrato no está dentro de tus correlativos asignados. Puedes verlo en Caja, pero no generar cobro.
                            </div>
                        )}
                        <div className="d-flex justify-content-end">
                                <button
                                className="btn btn-success fw-bold"
                                onClick={abrirModalCobroConDatosActualizados}
                                    disabled={!puedeGenerarCobro}
                            >
                                💳 Generar Cobro
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {showModalCobro && datosDeuda && (
                <div className="modal show d-block" style={{ backgroundColor: 'rgba(0,0,0,0.6)' }}>
                    <div className="modal-dialog modal-lg modal-dialog-scrollable">
                        <div className="modal-content shadow-lg">
                            <div className="modal-header bg-success text-white">
                                <h5 className="modal-title fw-bold">💳 Generar Cobro — {datosDeuda.nombre}</h5>
                                <button type="button" className="btn-close btn-close-white" onClick={() => {
                                    setShowModalCobro(false);
                                    setCobroAsignadoEnCaja(null);
                                    limpiarPrefillCaja();
                                }}></button>
                            </div>

                            <div className="modal-body">
                                {/* Resumen del residente dentro del modal */}
                                <div className="alert alert-success py-2 mb-3">
                                    <div className="row">
                                        <div className="col-md-6">
                                            <small><strong>Contrato:</strong> {datosDeuda.codigo_contrato}</small><br />
                                            <small><strong>N° Identificación:</strong> {datosDeuda.numero_identificacion || 'Sin asignar'}</small>
                                            <br /><small><strong>NIT:</strong> {getNitDisplay(datosDeuda.nit)}</small>
                                        </div>
                                        <div className="col-md-6 text-end">
                                            <small><strong>Saldo pendiente:</strong> Q{getSaldoDisplay(datosDeuda?.saldo_pendiente).toFixed(2)}</small><br />
                                            <small><strong>Capital pendiente:</strong> Q{getSaldoDisplay(datosDeuda?.saldo_pendiente).toFixed(2)}</small><br />
                                            <small><strong>Cuota fija:</strong> Q{planFinancieroContrato.capitalPorCuota.toFixed(2)}</small><br />
                                            <small><strong>Interés por cuota:</strong> Q{interesMensualSeleccionado.toFixed(2)}</small><br />
                                            <small><strong>Cuota pactada:</strong> Q{formatearCuota(planFinancieroContrato.cuotaTotalConInteres, esUltimaCuota(primeraCuotaFinanciada.numero_cuota))}</small>
                                        </div>
                                    </div>
                                </div>

                                {!esUsuarioJuridico && moraPendienteTotalVista > 0 && (
                                    <div className="alert alert-danger py-2 mb-3">
                                        <div className="fw-bold">⚠️ El cliente tiene mora pendiente: Q{moraPendienteTotalVista.toFixed(2)}</div>
                                        <small>Debe pasar al área Jurídico para pagar o exonerar la mora. Una vez resuelta, podrá cobrar el enganche, las cuotas financiadas o el pago total en Caja.</small>
                                    </div>
                                )}

                                {estadoCorrelativo && (
                                    <div className={`alert ${estadoCorrelativo.disponible ? 'alert-info' : 'alert-warning'} py-2 mb-3`}>
                                        <div className="d-flex justify-content-between align-items-start gap-3 flex-wrap">
                                            <div>
                                                <div className="fw-bold">Siguiente correlativo disponible</div>
                                                <div>{estadoCorrelativo.correlativo || 'No disponible'}</div>
                                                <small>{estadoCorrelativo.mensaje || ''}</small>
                                            </div>
                                            <div className="text-end small">
                                                <div><strong>Origen:</strong> {estadoCorrelativo.origen || 'N/A'}</div>
                                                {estadoCorrelativo.id_asignacion && <div><strong>Lote:</strong> {estadoCorrelativo.id_asignacion}</div>}
                                                {estadoCorrelativo.correlativo_fin && <div><strong>Hasta:</strong> {estadoCorrelativo.correlativo_fin}</div>}
                                            </div>
                                        </div>
                                    </div>
                                )}

                                <form onSubmit={ejecutarCobro} id="formCobro">
                                    {posibleCobroServiciosIniciales && (
                                        <div className="alert alert-warning py-2 mb-3">
                                            ⚠️ Al incluir el primer mes del contrato en este cobro, el sistema puede agregar automáticamente amenidades/servicios iniciales en el mismo recibo.
                                        </div>
                                    )}

                                    {resumenServiciosIniciales && (
                                        <div className="alert alert-info py-2 mb-3">
                                            <strong>Servicios iniciales agregados:</strong> Q{Number(resumenServiciosIniciales.monto || 0).toFixed(2)}
                                            {Array.isArray(resumenServiciosIniciales.servicios) && resumenServiciosIniciales.servicios.length > 0 && (
                                                <div className="small mt-1">
                                                    {resumenServiciosIniciales.servicios.map((item) => item?.nombre_servicio).filter(Boolean).join(', ')}
                                                </div>
                                            )}
                                        </div>
                                    )}

                                    {/* Qué está pagando: Jurídico trabaja únicamente con servicios y mora. */}
                                    {!esUsuarioJuridico && <div className="mb-3">
                                        <label className="form-label fw-bold">¿Qué está pagando?</label>
                                        <select 
                                            className="form-select" 
                                            value={numCuota} 
                                            onChange={(e) => {
                                                const nuevaCuota = e.target.value;
                                                if (String(nuevaCuota) !== '0' && tieneCuotaCeroPendiente) {
                                                    mostrarToast('Debe pagar completamente el Enganche / Cuota 0 antes de seleccionar cuotas financiadas.', 'warning');
                                                    setNumCuota('0');
                                                    return;
                                                }
                                                setNumCuota(nuevaCuota);

                                                const opcionSeleccionada = (opcionesCuota || []).find((opcion) => String(opcion?.value) === String(nuevaCuota));
                                                const mesObjetivo = String(opcionSeleccionada?.mes || '').trim();
                                                if (!mesObjetivo || String(nuevaCuota) === '0') {
                                                    setMesesSeleccionados([]);
                                                    setMesPagado('');
                                                    recalcularTotalesCobro([], serviciosSeleccionados, datosDeuda, serviciosContrato, null, montoEngancheContratoSeleccionado);
                                                    return;
                                                }

                                                const mesesASeleccionar = [mesObjetivo];

                                                setMesesSeleccionados(mesesASeleccionar);
                                                recalcularTotalesCobro(mesesASeleccionar, serviciosSeleccionados, datosDeuda, serviciosContrato, null, montoEngancheContratoSeleccionado);
                                                setMesPagado(mesObjetivo);
                                            }} 
                                            required
                                            disabled={!opcionesCuota.length}
                                        >
                                            {opcionesCuota.map((opcion) => (
                                                <option
                                                    key={`${opcion.value}-${opcion.mes || 'enganche'}`}
                                                    value={opcion.value}
                                                    disabled={tieneCuotaCeroPendiente && String(opcion.value) !== '0'}
                                                >
                                                    {opcion.label}
                                                </option>
                                            ))}
                                        </select>
                                    </div>}

                                    {/* Monto fijo y total a pagar */}
                                    {!esUsuarioJuridico && <div className="alert alert-info py-2 mb-3 d-flex justify-content-between align-items-center">
                                        <span>
                                            <strong>Capital por mes (cuota {cuotaInicioFinanciadaVista}+):</strong> Q{capitalPorCuotaRegular.toFixed(2)}
                                            <br />
                                            <strong>Interés ({porcentajeInteresContrato.toFixed(1)}% anual):</strong> Q{interesMensualSeleccionado.toFixed(2)} / cuota
                                            {tieneCuotaCeroPendiente && (
                                                <>
                                                    <br />
                                                    <strong>Cuota 0 (enganche):</strong> Q{enganchePendienteContrato.toFixed(2)}
                                                    <br />
                                                    <strong>Enganche pendiente:</strong> Q{enganchePendiente.toFixed(2)}
                                                </>
                                            )}
                                            <br />
                                            <strong>Servicios mensuales seleccionados:</strong> Q{serviciosMensualesVista.toFixed(2)} / mes
                                            <br />
                                            <strong>Servicios únicos seleccionados:</strong> Q{serviciosUnicosVista.toFixed(2)}
                                            <br />
                                            <strong>Cargos extraordinarios:</strong> Q{montoCargosExtraSeleccionado.toFixed(2)}
                                            <br />
                                            <strong>Total financiado seleccionado ({porcentajeInteresContrato.toFixed(2)}%):</strong> Q{capitalSeleccionado.toFixed(2)} + Q{engancheSeleccionado.toFixed(2)} + Q{abonoCapitalSeleccionado.toFixed(2)} + Q{interesCalculadoSeleccion.toFixed(2)}
                                        </span>
                                        <span className="fw-bold text-success">
                                            Total ({mesesSeleccionados.length} mes(es)): Q{montoTotalSeleccionado.toFixed(2)}
                                            <br />
                                            Total financiado: Q{totalSeleccionCapitalInteres.toFixed(2)}
                                            <br />
                                            Servicios: Q{montoServiciosSeleccionado.toFixed(2)}
                                            {moraTotalDistribuidaVista > 0 && (
                                                <>
                                                    {!esUsuarioGestorCobros && (
                                                        <>
                                                            <br />
                                                            Mora seleccionada: Q{moraTotalDistribuidaVista.toFixed(2)}
                                                            <br />
                                                            Total con mora: Q{(montoTotalSeleccionado + moraTotalDistribuidaVista).toFixed(2)}
                                                        </>
                                                    )}
                                                </>
                                            )}
                                        </span>
                                    </div>}

                                    {!esUsuarioJuridico && tieneCuotaCeroPendiente && (
                                        <div className="mb-3 border rounded p-3 bg-light">
                                            <label className="form-label fw-bold">Enganche del contrato:</label>
                                            <div className="input-group">
                                                <span className="input-group-text">Q</span>
                                                <input
                                                    className="form-control"
                                                    type="number"
                                                    step="0.01"
                                                    min="0"
                                                    max={enganchePendiente}
                                                    value={montoEngancheContratoSeleccionado}
                                                    onChange={(e) => {
                                                        const valor = Math.max(parseFloat(e.target.value || 0), 0);
                                                        setMontoEngancheContratoSeleccionado(valor);
                                                        recalcularTotalesCobro(mesesSeleccionados, serviciosSeleccionados, datosDeuda, serviciosContrato, null, valor);
                                                    }}
                                                />
                                            </div>
                                            <small className="text-muted">Este valor viene del contrato y se aplica a la cuota 0 mientras el enganche siga pendiente.</small>
                                        </div>
                                    )}

                                    {!esUsuarioJuridico && <div className="mb-3 border rounded p-3 bg-light">
                                        <label className="form-label fw-bold">Abono a capital (sin interés):</label>
                                        <div className="input-group">
                                            <span className="input-group-text">Q</span>
                                            <input
                                                className="form-control"
                                                type="number"
                                                step="0.01"
                                                min="0"
                                                value={montoEngancheSeleccionado}
                                                onChange={(e) => {
                                                    const valor = Math.max(parseFloat(e.target.value || 0), 0);
                                                    setMontoEngancheSeleccionado(valor);
                                                }}
                                            />
                                            <button
                                                type="button"
                                                className="btn btn-outline-primary"
                                                onClick={agregarAbonoCapital}
                                            >
                                                Agregar
                                            </button>
                                            <button
                                                type="button"
                                                className="btn btn-outline-secondary"
                                                onClick={() => {
                                                    setMontoEngancheSeleccionado(0);
                                                    recalcularTotalesCobro(mesesSeleccionados, serviciosSeleccionados, datosDeuda, serviciosContrato, 0);
                                                }}
                                            >
                                                Limpiar
                                            </button>
                                        </div>
                                        <small className="text-muted">El abono a capital es adicional al enganche: reduce saldo y no genera interés.</small>
                                    </div>}

                                    {/* Servicios asignados al contrato */}
                                    {!esUsuarioGestorCobros && <div className="mb-4">
                                        <label className="form-label fw-bold">🧾 Servicios a cobrar (agua, luz, drenaje y otros activos):</label>
                                        <div className="border rounded-3 p-3 bg-light">
                                            {serviciosContrato.length > 0 ? (
                                                <div className="d-flex flex-column gap-2">
                                                    {serviciosContrato.map((servicio) => (
                                                        (() => {
                                                            const esUnico = esCobroUnicoServicio(servicio);
                                                            return (
                                                        <div
                                                            key={servicio.id_servicio}
                                                            className={`d-flex align-items-center p-3 border rounded-2 ${serviciosSeleccionados.includes(servicio.id_servicio) ? 'bg-success bg-opacity-10 border-success border-2' : 'bg-white border-secondary'}`}
                                                            style={{ cursor: 'pointer' }}
                                                            onClick={() => toggleServicioSeleccionado(servicio.id_servicio)}
                                                        >
                                                            <input
                                                                type="checkbox"
                                                                className="form-check-input me-3"
                                                                checked={serviciosSeleccionados.includes(servicio.id_servicio)}
                                                                onChange={() => toggleServicioSeleccionado(servicio.id_servicio)}
                                                                onClick={(e) => e.stopPropagation()}
                                                                style={{ cursor: 'pointer', width: '20px', height: '20px' }}
                                                            />
                                                            <div className="flex-grow-1">
                                                                <span className="fw-bold fs-6 text-dark">{servicio.nombre_servicio}</span>
                                                                <span className={`badge ms-2 ${esUnico ? 'bg-secondary' : 'bg-info text-dark'}`}>
                                                                    {esUnico ? 'Cobro unico' : 'Mensual'}
                                                                </span>
                                                            </div>
                                                            <span className="badge bg-primary">Q{parseFloat(servicio.costo_servicio || 0).toFixed(2)}{esUnico ? ' pago unico' : ' / mes'}</span>
                                                        </div>
                                                            );
                                                        })()
                                                    ))}
                                                </div>
                                            ) : (
                                                <div className="text-center py-3 text-muted">No hay servicios activos asignados a este contrato.</div>
                                            )}
                                            {esUsuarioJuridico && mesesSeleccionados.length > 0 && serviciosSeleccionadosTotalVista > 0 && (
                                                <div className="mt-3 border-top pt-3">
                                                    <div className="fw-bold mb-2">📅 Servicios distribuidos por mes:</div>
                                                    <div className="d-flex flex-column gap-2">
                                                        {mesesSeleccionados.map((mes, index) => {
                                                            const serviciosDelMes = serviciosMensualesVista
                                                                + (index === 0 ? serviciosUnicosVista + montoCargosExtraSeleccionado : 0);
                                                            return (
                                                                <div key={`servicios-${mes}`} className="d-flex justify-content-between align-items-center bg-white border rounded px-3 py-2">
                                                                    <span>{mes}{index === 0 && (serviciosUnicosVista + montoCargosExtraSeleccionado > 0 ? ' (incluye cargos únicos)' : '')}</span>
                                                                    <strong>Q{serviciosDelMes.toFixed(2)}</strong>
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    </div>}

                                    {/* Selección de meses pendientes como lista de items */}
                                    {!esUsuarioJuridico && <div className="mb-4">
                                        <label className="form-label fw-bold">
                                            📅 {esConvenioEnganche() ? 'Pagos del convenio de enganche:' : 'Cuotas financiadas (seleccione cuáles paga el cliente):'}
                                        </label>
                                        {esUsuarioGestorCobros && moraPendienteTotalVista > 0 && (
                                            <div className="alert alert-warning border-warning fw-bold mb-3">
                                                ⚠️ Existe mora pendiente por <strong>Q{moraPendienteTotalVista.toFixed(2)}</strong>.
                                                El cobro está bloqueado hasta que el departamento Jurídico cobre o exonere la mora.
                                            </div>
                                        )}
                                        <div className="border rounded-3 p-3 bg-light">
                                            {tieneCuotaCeroPendiente && (
                                                <>
                                                    <div
                                                        className="d-flex align-items-center p-3 mb-3 border rounded-2 bg-success bg-opacity-10 border-success border-2"
                                                        style={{ cursor: 'pointer' }}
                                                        onClick={() => {
                                                            setNumCuota('0');
                                                            setMesesSeleccionados([]);
                                                            setMesPagado('');
                                                            recalcularTotalesCobro([], serviciosSeleccionados, datosDeuda, serviciosContrato, null, montoEngancheContratoSeleccionado);
                                                        }}
                                                    >
                                                        <input
                                                            type="checkbox"
                                                            className="form-check-input me-3"
                                                            checked
                                                            readOnly
                                                            style={{ cursor: 'pointer', width: '20px', height: '20px' }}
                                                        />
                                                        <div className="flex-grow-1">
                                                            <span className="fw-bold fs-5 text-dark">Enganche / Cuota 0</span>
                                                            {montoServiciosSeleccionado > 0 && (
                                                                <div className="small text-muted">
                                                                    Enganche Q{Number(montoEngancheContratoAplicado || montoEngancheContratoSeleccionado || enganchePendienteContrato).toFixed(2)}
                                                                    {' + '}servicios Q{Number(montoServiciosSeleccionado).toFixed(2)}
                                                                </div>
                                                            )}
                                                        </div>
                                                        <span className="badge bg-primary fs-6">
                                                            Q{totalEngancheConServiciosVista.toFixed(2)}
                                                        </span>
                                                        <span className="ms-2 text-success fw-bold">✓ Seleccionado</span>
                                                    </div>
                                                    <div className="alert alert-warning py-2 mb-3">
                                                        Las cuotas financiadas se habilitarán cuando el enganche quede completamente pagado.
                                                    </div>
                                                </>
                                            )}
                                            {mesesPendientes.length > 0 ? (
                                                <div className="d-flex flex-column gap-2">
                                                    {mesesPendientes.map((mes) => (
                                                        <div 
                                                            key={mes} 
                                                            className={`d-flex align-items-center p-3 border rounded-2 cursor-pointer transition ${
                                                                mesesSeleccionados.includes(mes) 
                                                                    ? 'bg-success bg-opacity-10 border-success border-2' 
                                                                    : 'bg-white border-secondary'
                                                            }`}
                                                            style={{
                                                                cursor: tieneCuotaCeroPendiente ? 'not-allowed' : 'pointer',
                                                                opacity: tieneCuotaCeroPendiente ? 0.55 : 1
                                                            }}
                                                            onClick={() => toggleMesSeleccionado(mes)}
                                                        >
                                                            <input
                                                                type="checkbox"
                                                                className="form-check-input me-3"
                                                                checked={mesesSeleccionados.includes(mes)}
                                                                onChange={() => toggleMesSeleccionado(mes)}
                                                                onClick={(e) => e.stopPropagation()}
                                                                disabled={tieneCuotaCeroPendiente}
                                                                style={{ cursor: 'pointer', width: '20px', height: '20px' }}
                                                            />
                                                            <div className="flex-grow-1">
                                                                <span className="fw-bold fs-5 text-dark">
                                                                    {getEtiquetaCuotaMes(mes, obtenerNumeroCuotaRealMesVista(mes))}
                                                                </span>
                                                                {(() => {
                                                                    const fechas = obtenerFechasVencimientoMes(mes);
                                                                    if (!fechas) return null;
                                                                    return (
                                                                        <div className="small text-muted">
                                                                            Fecha de pago: {formatearFechaCorta(fechas.fechaVencimiento)}
                                                                            {' '}| Límite con gracia: {formatearFechaCorta(fechas.fechaLimiteGracia)}
                                                                        </div>
                                                                    );
                                                                })()}
                                                            </div>
                                                            <div className="text-end">
                                                                <div className="small text-muted">
                                                                    Cuota: Q{formatearCuota(obtenerCuotaPactadaConRecargoVista(mes) - (esUsuarioGestorCobros ? 0 : obtenerMoraMesVista(mes)), esUltimaCuota(obtenerNumeroCuotaRealMesVista(mes)))}
                                                                </div>
                                                                {!esUsuarioGestorCobros && obtenerMoraMesVista(mes) > 0 && (
                                                                    <div className="small text-danger fw-bold">
                                                                        Mora: Q{obtenerMoraMesVista(mes).toFixed(2)}
                                                                    </div>
                                                                )}
                                                                <span className="badge bg-primary fs-6">
                                                                    Total: Q{formatearCuota(obtenerCuotaPactadaConRecargoVista(mes), esUltimaCuota(obtenerNumeroCuotaRealMesVista(mes)))}
                                                                </span>
                                                            </div>
                                                            {mesesSeleccionados.includes(mes) && (
                                                                <span className="ms-2 text-success fw-bold">✓ Seleccionado</span>
                                                            )}
                                                        </div>
                                                    ))}
                                                </div>
                                            ) : (
                                                <div className="text-center py-4 text-muted">
                                                    <p className="mb-0">✓ No hay meses pendientes - Todo pagado</p>
                                                </div>
                                            )}
                                        </div>
                                        {mesesSeleccionados.length > 0 && (
                                            <div className="alert alert-success mt-3 mb-0">
                                                <strong>Total seleccionado:</strong> Q{(montoTotalSeleccionado + (esUsuarioGestorCobros ? 0 : moraTotalDistribuidaVista)).toFixed(2)}
                                            </div>
                                        )}
                                    </div>}

                                    {esUsuarioJuridico && (
                                        <div className="mb-4 border rounded p-3 bg-light">
                                            <label className="form-label fw-bold">⚠️ Mora pendiente por mes:</label>
                                            {morasPendientes.length > 0 ? (
                                                <div className="d-flex flex-column gap-2 mb-3">
                                                    {morasPendientes.map((mora) => {
                                                        const mesMora = String(mora?.mes_atrasado || '').trim();
                                                        const montoMoraMes = Number(mora?.monto_mora || 0);
                                                        const seleccionado = mesesSeleccionados.some((mes) => compararMesesMoraLocal(mes, mesMora));
                                                        return (
                                                            <button
                                                                type="button"
                                                                key={mora.id_morosidad}
                                                                className={`btn text-start d-flex justify-content-between align-items-center ${seleccionado ? 'btn-warning border-dark' : 'btn-light border-secondary'}`}
                                                                onClick={() => toggleMoraMesJuridico(mesMora)}
                                                            >
                                                                <span>
                                                                    <strong>{mesMora}</strong><br />
                                                                    <small>{seleccionado ? 'Mora seleccionada' : 'Mora pendiente'}</small>
                                                                    {(() => {
                                                                        const fechas = obtenerFechasVencimientoMes(mesMora);
                                                                        if (!fechas) return null;
                                                                        return (
                                                                            <>
                                                                                <br />
                                                                                <small>
                                                                                    Fecha de pago: {formatearFechaCorta(fechas.fechaVencimiento)}
                                                                                    {' '}| Límite con gracia: {formatearFechaCorta(fechas.fechaLimiteGracia)}
                                                                                </small>
                                                                            </>
                                                                        );
                                                                    })()}
                                                                </span>
                                                                <span className="badge bg-danger">Q{montoMoraMes.toFixed(2)}</span>
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            ) : (
                                                <div className="text-muted mb-3">No hay mora pendiente registrada.</div>
                                            )}
                                            <div className="alert alert-success py-2 mb-3">
                                                <div><strong>Servicios mensuales por mes:</strong> Q{(serviciosMensualesVista * Math.max(mesesSeleccionados.length, 1)).toFixed(2)}</div>
                                                <div><strong>Cobros únicos:</strong> Q{serviciosUnicosVista.toFixed(2)}</div>
                                                <div><strong>Cargos extraordinarios:</strong> Q{Number(montoCargosExtraSeleccionado || 0).toFixed(2)}</div>
                                                <div><strong>Servicios seleccionados:</strong> Q{serviciosSeleccionadosTotalVista.toFixed(2)}</div>
                                                <div><strong>Mora seleccionada:</strong> Q{moraTotalDistribuidaVista.toFixed(2)}</div>
                                                {moraExoneradaTotalVista > 0 && (
                                                    <div className="text-warning-emphasis"><strong>Mora a exonerar:</strong> Q{moraExoneradaTotalVista.toFixed(2)}</div>
                                                )}
                                                <div className="fs-5"><strong>Total a cobrar:</strong> Q{totalCobroJuridicoVista.toFixed(2)}</div>
                                            </div>
                                            <label className="form-label fw-bold">📅 Mes de referencia del servicio o mora:</label>
                                            <select
                                                className="form-select"
                                                value={mesPagado}
                                                onChange={async (e) => {
                                                    const mesSeleccionado = e.target.value;
                                                    setMesPagado(mesSeleccionado);
                                                    setMesesSeleccionados(mesSeleccionado ? [mesSeleccionado] : []);
                                                    try {
                                                        const serviciosRes = await axios.get(`${API_BASE_URL}/api/caja/servicios-contrato/${datosDeuda.id_contrato}?mes=${encodeURIComponent(mesSeleccionado)}`);
                                                        const servicios = filtrarServiciosPorRol(serviciosRes?.data?.servicios || []);
                                                        setServiciosContrato(servicios);
                                                        const seleccionables = servicios.filter((s) => !s.ya_pagado_mes).map((s) => s.id_servicio);
                                                        setServiciosSeleccionados(seleccionables);
                                                        recalcularTotalesCobro([mesSeleccionado], seleccionables, datosDeuda, servicios);
                                                    } catch (error) {
                                                        console.error('No se pudieron refrescar servicios por mes:', error);
                                                    }
                                                }}
                                            >
                                                {(mesesPendientes.length > 0 ? mesesPendientes : [mesPagado || etiquetaMesDesdeFecha(new Date())]).map((mes) => (
                                                    <option key={mes} value={mes}>{mes}</option>
                                                ))}
                                            </select>
                                            <small className="text-muted">Este mes no representa una cuota financiada; solo identifica el período del servicio o la mora.</small>
                                        </div>
                                    )}

                                    <div className="row mb-3">
                                        {/* Mes principal */}
                                        {!esUsuarioJuridico && <div className="col-md-6">
                                            <label className="form-label fw-bold">Mes que se está cobrando:</label>
                                            <select className="form-select" value={mesPagado} onChange={async (e) => {
                                                const mesSeleccionado = e.target.value;
                                                setMesPagado(mesSeleccionado);
                                                try {
                                                    const serviciosRes = await axios.get(`${API_BASE_URL}/api/caja/servicios-contrato/${datosDeuda.id_contrato}?mes=${encodeURIComponent(mesSeleccionado)}`);
                                                    const servicios = filtrarServiciosPorRol(serviciosRes?.data?.servicios || []);
                                                    setServiciosContrato(servicios);
                                                    const seleccionables = servicios
                                                        .filter((s) => !s.ya_pagado_mes && serviciosSeleccionados.includes(s.id_servicio))
                                                        .map((s) => s.id_servicio);
                                                    setServiciosSeleccionados(seleccionables);
                                                    recalcularTotalesCobro(mesesSeleccionados, seleccionables, datosDeuda, servicios);
                                                } catch (error) {
                                                    console.error('No se pudieron refrescar servicios por mes:', error);
                                                }
                                            }} disabled={!mesesPendientes.length}>
                                                {(mesesPendientes.length > 0 ? mesesPendientes : ['Sin meses pendientes']).map((mes) => (
                                                    <option key={mes} value={mes}>{mes}</option>
                                                ))}
                                            </select>
                                        </div>}
                                        {/* Monto */}
                                        <div className="col-md-6">
                                            <label className="form-label fw-bold">{mesesSeleccionados.length > 1 ? 'Monto total a abonar (Q):' : 'Monto a abonar (Q):'}</label>
                                            <input className="form-control" type="number" step="0.01" required value={montoAPagar} onChange={(e) => setMontoAPagar(e.target.value)} />
                                            {mesesSeleccionados.length > 1 && (
                                                <small className="text-muted">El monto fijo se aplica por cada mes seleccionado.</small>
                                            )}
                                        </div>
                                    </div>

                                    <div className="row mb-3">
                                        <div className="col-md-12">
                                            <label className="form-label fw-bold">Método de pago:</label>
                                            <select
                                                className="form-select"
                                                value={metodoPago}
                                                onChange={(e) => {
                                                    const siguienteMetodo = e.target.value;
                                                    setMetodoPago(siguienteMetodo);
                                                    if (siguienteMetodo === 'Efectivo') {
                                                        setBancoPago('');
                                                        setFechaOperacion('');
                                                        setReferencia('');
                                                    }
                                                }}
                                            >
                                                <option value="Efectivo">Efectivo</option>
                                                <option value="Depósito Bancario">Depósito Bancario</option>
                                                <option value="Transferencia">Transferencia</option>
                                                <option value="Cheque de Caja">Cheque de Caja</option>
                                            </select>
                                        </div>
                                    </div>

                                    {metodoPago !== 'Efectivo' && (
                                        <div className="row mb-3 g-3">
                                            <div className="col-md-6">
                                                <label className="form-label fw-bold">Banco:</label>
                                                <select
                                                    className="form-select"
                                                    required
                                                    value={bancoPago}
                                                    onChange={(e) => setBancoPago(e.target.value)}
                                                >
                                                    <option value="">Seleccione un banco</option>
                                                    {BANCOS_GUATEMALA.map((banco) => (
                                                        <option key={banco} value={banco}>{banco}</option>
                                                    ))}
                                                </select>
                                            </div>
                                            <div className="col-md-6">
                                                <label className="form-label fw-bold">Fecha de depósito / transferencia:</label>
                                                <input
                                                    className="form-control"
                                                    type="date"
                                                    required
                                                    value={fechaOperacion}
                                                    onChange={(e) => setFechaOperacion(e.target.value)}
                                                />
                                            </div>
                                            <div className="col-12">
                                                <label className="form-label fw-bold">No. de Referencia / Boleta:</label>
                                                <input
                                                    className="form-control"
                                                    type="text"
                                                    required
                                                    placeholder="Ej. # Boleta o Transferencia"
                                                    value={referencia}
                                                    onChange={(e) => setReferencia(e.target.value)}
                                                />
                                            </div>
                                        </div>
                                    )}

                                    <div className="mb-3">
                                        <label className="form-label fw-bold">Marca de Empresa en PDF:</label>
                                        <input className="form-control" type="text" value="Automática (usa la empresa ya asociada al contrato)" readOnly />
                                        <small className="text-muted">El sistema toma automáticamente el logo y nombre ya registrados para ese contrato/cliente.</small>
                                    </div>
                                </form>
                            </div>

                            <div className="modal-footer">
                                <button className="btn btn-secondary" onClick={() => {
                                    setShowModalCobro(false);
                                    setCobroAsignadoEnCaja(null);
                                    limpiarPrefillCaja();
                                }}>Cancelar</button>
                                <button type="submit" form="formCobro" className="btn btn-success fw-bold px-4">
                                    ✅ Procesar Cobro y Descargar PDF
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default Caja;
