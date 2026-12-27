import { useCallback, useEffect, useMemo, useState } from 'react';
import Axios from 'axios';
import Swal from 'sweetalert2';
import 'bootstrap/dist/css/bootstrap.min.css';
import { API_BASE_URL } from '../config';
import { getPaginatedData, PaginationControls } from '../utils/paginationUtils';

const API_URL = `${API_BASE_URL}/api/cobros_asignados`;
const PREFILL_CAJA_KEY = 'prefill_caja_desde_cuenta_estado';
const ESTADOS = ['activo', 'pagado', 'anulado', 'exonerado'];

const obtenerUsuarioSesion = () => {
  try {
    return JSON.parse(localStorage.getItem('usuario') || '{}');
  } catch {
    return {};
  }
};

const formatoFecha = (valor) => {
  if (!valor) return '—';
  const fechaTexto = String(valor).replace(' ', 'T');
  const fecha = new Date(fechaTexto);
  return Number.isNaN(fecha.getTime()) ? '—' : fecha.toLocaleDateString('es-GT');
};

const formatoMonto = (valor) => `Q ${Number(valor || 0).toLocaleString('es-GT', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
})}`;

const mesActual = () => {
  const hoy = new Date();
  return `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}`;
};

function CobrosAsignados() {
  const usuarioSesion = obtenerUsuarioSesion();
  const [cobros, setCobros] = useState([]);
  const [usuarios, setUsuarios] = useState([]);
  const [busqueda, setBusqueda] = useState('');
  const [filtroEstado, setFiltroEstado] = useState('todos');
  const [errorCarga, setErrorCarga] = useState('');
  const [cargando, setCargando] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [cobroEditando, setCobroEditando] = useState(null);
  const [contratoBusqueda, setContratoBusqueda] = useState('');
  const [contratosEncontrados, setContratosEncontrados] = useState([]);
  const [contratoSeleccionado, setContratoSeleccionado] = useState(null);
  const [buscandoContrato, setBuscandoContrato] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 10;

  const [formulario, setFormulario] = useState({
    id_usuario_asignado: '',
    monto: '',
    fecha_aplicacion: mesActual(),
    descripcion: '',
    observaciones: ''
  });

  const cargarDatos = useCallback(async () => {
    setCargando(true);
    setErrorCarga('');
    try {
      const [cobrosResultado, usuariosResultado] = await Promise.allSettled([
        Axios.get(`${API_URL}?_=${Date.now()}`),
        Axios.get(`${API_BASE_URL}/api/usuarios`)
      ]);
      if (cobrosResultado.status === 'rejected') throw cobrosResultado.reason;
      setCobros(Array.isArray(cobrosResultado.value.data) ? cobrosResultado.value.data : []);
      if (usuariosResultado.status === 'fulfilled') {
        setUsuarios(Array.isArray(usuariosResultado.value.data) ? usuariosResultado.value.data : []);
      } else {
        console.error('Error al cargar usuarios para asignar cobros:', usuariosResultado.reason);
        setUsuarios([]);
        setErrorCarga('Los cobros se cargaron, pero no fue posible obtener la lista de usuarios.');
      }
    } catch (error) {
      console.error('Error al cargar cobros asignados:', error);
      setErrorCarga(error.response?.data?.message || 'No se pudieron cargar los cobros asignados.');
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    cargarDatos();
  }, [cargarDatos]);

  useEffect(() => {
    const criterio = contratoBusqueda.trim();
    if (!showModal || cobroEditando || !criterio) {
      setContratosEncontrados([]);
      setBuscandoContrato(false);
      return undefined;
    }

    const temporizador = setTimeout(async () => {
      setBuscandoContrato(true);
      try {
        const respuesta = await Axios.get(`${API_BASE_URL}/api/contratos_residentes/buscar-para-pago`, {
          params: { criterio }
        });
        setContratosEncontrados(Array.isArray(respuesta.data) ? respuesta.data : []);
      } catch (error) {
        console.error('Error al buscar contratos para cobros asignados:', error);
        setContratosEncontrados([]);
      } finally {
        setBuscandoContrato(false);
      }
    }, 250);

    return () => clearTimeout(temporizador);
  }, [contratoBusqueda, showModal, cobroEditando]);

  const abrirNuevo = () => {
    setCobroEditando(null);
    setContratoSeleccionado(null);
    setContratoBusqueda('');
    setContratosEncontrados([]);
    setFormulario({
      id_usuario_asignado: '',
      monto: '',
      fecha_aplicacion: mesActual(),
      descripcion: '',
      observaciones: ''
    });
    setShowModal(true);
  };

  const abrirEdicion = (cobro) => {
    setCobroEditando(cobro);
    setContratoSeleccionado({
      id_contrato: cobro.id_contrato,
      codigo_contrato: cobro.codigo_contrato,
      nombre_residente: cobro.nombre_residente
    });
    setContratoBusqueda(`${cobro.nombre_residente || 'Cliente'} · ${cobro.codigo_contrato || `Contrato #${cobro.id_contrato}`}`);
    setFormulario({
      id_usuario_asignado: String(cobro.id_usuario_asignado || ''),
      monto: String(cobro.monto || ''),
      fecha_aplicacion: String(cobro.fecha_aplicacion || '').slice(0, 7),
      descripcion: cobro.descripcion || '',
      observaciones: cobro.observaciones || ''
    });
    setShowModal(true);
  };

  const seleccionarContrato = (contrato) => {
    setContratoSeleccionado(contrato);
    setContratoBusqueda(`${contrato.nombre_residente || 'Cliente'} · ${contrato.codigo_contrato || `Contrato #${contrato.id_contrato}`}`);
    setContratosEncontrados([]);
  };

  const actualizarFormulario = (campo, valor) => {
    setFormulario((anterior) => ({ ...anterior, [campo]: valor }));
  };

  const guardarCobro = async (event) => {
    event.preventDefault();
    if (!contratoSeleccionado?.id_contrato) {
      Swal.fire('Seleccione un contrato', 'Busque y seleccione el cliente y su contrato.', 'warning');
      return;
    }

    const monto = Number(formulario.monto);
    if (!Number.isFinite(monto) || monto <= 0) {
      Swal.fire('Monto inválido', 'El monto del cobro debe ser mayor que cero.', 'warning');
      return;
    }

    setGuardando(true);
    try {
      const payload = {
        ...(cobroEditando ? { id_cobro_asignado: cobroEditando.id_cobro_asignado } : {}),
        id_contrato: Number(contratoSeleccionado.id_contrato),
        id_usuario_asignado: Number(formulario.id_usuario_asignado),
        monto,
        fecha_aplicacion: formulario.fecha_aplicacion,
        descripcion: formulario.descripcion.trim(),
        observaciones: formulario.observaciones.trim(),
        id_usuario: Number(usuarioSesion.id_usuario || 0) || null,
        nombre_usuario: usuarioSesion.nombre || usuarioSesion.nombre_usuario || ''
      };
      const respuesta = cobroEditando
        ? await Axios.put(`${API_URL}/actualizar`, payload)
        : await Axios.post(`${API_URL}/crear`, payload);

      if (respuesta.data?.detalle) {
        setCobros((actuales) => {
          const restantes = actuales.filter((item) => (
            Number(item.id_cobro_asignado) !== Number(respuesta.data.detalle.id_cobro_asignado)
          ));
          return [respuesta.data.detalle, ...restantes];
        });
      } else {
        await cargarDatos();
      }
      setShowModal(false);
      Swal.fire({
        icon: 'success',
        title: cobroEditando ? 'Cobro actualizado' : 'Cobro asignado',
        timer: 1700,
        showConfirmButton: false
      });
    } catch (error) {
      console.error('Error al guardar cobro asignado:', error);
      Swal.fire(
        'No se pudo guardar',
        error.response?.data?.message || 'Verifique los datos e intente nuevamente.',
        'error'
      );
    } finally {
      setGuardando(false);
    }
  };

  const cambiarEstado = async (cobro, nuevoEstado) => {
    const etiquetas = {
      pagado: 'marcar como pagado manualmente',
      anulado: 'anular',
      exonerado: 'exonerar',
      activo: 'reactivar'
    };
    const confirmacion = await Swal.fire({
      icon: nuevoEstado === 'pagado' ? 'question' : 'warning',
      title: `¿Desea ${etiquetas[nuevoEstado]} este cobro?`,
      text: nuevoEstado === 'pagado'
        ? 'La confirmación manual registra el estado y la fecha, pero no crea recibo ni modifica el saldo del contrato.'
        : `Cobro #${cobro.id_cobro_asignado}: ${cobro.descripcion}`,
      showCancelButton: true,
      confirmButtonText: 'Sí, continuar',
      cancelButtonText: 'Cancelar'
    });
    if (!confirmacion.isConfirmed) return;

    try {
      const respuesta = await Axios.put(`${API_URL}/estado/${cobro.id_cobro_asignado}`, {
        estado: nuevoEstado,
        id_usuario: Number(usuarioSesion.id_usuario || 0) || null,
        nombre_usuario: usuarioSesion.nombre || usuarioSesion.nombre_usuario || ''
      });
      if (respuesta.data?.detalle) {
        setCobros((actuales) => actuales.map((item) => (
          Number(item.id_cobro_asignado) === Number(cobro.id_cobro_asignado)
            ? respuesta.data.detalle
            : item
        )));
      } else {
        await cargarDatos();
      }
      Swal.fire({ icon: 'success', title: 'Estado actualizado', timer: 1500, showConfirmButton: false });
    } catch (error) {
      console.error('Error al actualizar estado de cobro asignado:', error);
      Swal.fire(
        'No se pudo actualizar',
        error.response?.data?.message || 'Verifique la conexión e intente nuevamente.',
        'error'
      );
    }
  };

  const cobrarEnCaja = (cobro) => {
    if (!cobro?.id_contrato || !cobro?.codigo_contrato) {
      Swal.fire('Contrato no disponible', 'No se puede enviar este cobro a Caja porque no se encontró el contrato.', 'warning');
      return;
    }
    localStorage.setItem(PREFILL_CAJA_KEY, JSON.stringify({
      source: 'cobro_asignado',
      createdAt: new Date().toISOString(),
      id_cobro_asignado: Number(cobro.id_cobro_asignado),
      id_contrato: Number(cobro.id_contrato),
      id_residente: Number(cobro.id_residente || 0) || null,
      codigo_contrato: String(cobro.codigo_contrato),
      fecha_aplicacion: String(cobro.fecha_aplicacion || '').slice(0, 7),
      monto_asignado: Number(cobro.monto || 0)
    }));
    window.location.href = '/caja';
  };

  const ejecutarAccion = (cobro, event) => {
    const accion = event.target.value;
    event.target.value = '';
    if (accion === 'editar') abrirEdicion(cobro);
    if (accion === 'caja') cobrarEnCaja(cobro);
    if (accion === 'pagado') cambiarEstado(cobro, 'pagado');
    if (accion === 'anulado') cambiarEstado(cobro, 'anulado');
    if (accion === 'exonerado') cambiarEstado(cobro, 'exonerado');
    if (accion === 'reactivar') cambiarEstado(cobro, 'activo');
  };

  const cobrosFiltrados = useMemo(() => {
    const criterio = busqueda.trim().toLowerCase();
    return cobros.filter((cobro) => {
      const coincideEstado = filtroEstado === 'todos' || String(cobro.estado || 'activo').toLowerCase() === filtroEstado;
      if (!coincideEstado) return false;
      if (!criterio) return true;
      return [
        cobro.id_cobro_asignado,
        cobro.codigo_contrato,
        cobro.id_contrato,
        cobro.nombre_residente,
        cobro.nombre_usuario_asignado,
        cobro.nombre_rol,
        cobro.descripcion,
        cobro.observaciones,
        cobro.estado,
        cobro.fecha_aplicacion
      ].some((valor) => String(valor || '').toLowerCase().includes(criterio));
    });
  }, [cobros, busqueda, filtroEstado]);

  const conteos = useMemo(() => ESTADOS.reduce((resultado, estado) => {
    resultado[estado] = cobros.filter((item) => String(item.estado || 'activo').toLowerCase() === estado).length;
    return resultado;
  }, {}), [cobros]);

  const { paginatedItems, totalPages, startIndex, endIndex } = getPaginatedData(cobrosFiltrados, currentPage, itemsPerPage);

  return (
    <div className="container-fluid mt-4">
      <div className="row align-items-center bg-light p-3 rounded mb-3">
        <div className="col-lg-4">
          <h4 className="m-0 fw-bold">COBROS ASIGNADOS</h4>
          <small className="text-muted">Asigne cobros y confirme el pago desde Caja o manualmente.</small>
        </div>
        <div className="col-lg-5 my-2 my-lg-0">
          <input
            type="search"
            className="form-control"
            value={busqueda}
            onChange={(event) => {
              setBusqueda(event.target.value);
              setCurrentPage(1);
            }}
            placeholder="Buscar cliente, contrato, usuario o descripción..."
            aria-label="Buscar cobros asignados"
          />
        </div>
        <div className="col-lg-3 text-end">
          <button type="button" className="btn btn-primary fw-bold w-100" onClick={abrirNuevo}>
            + ASIGNAR COBRO
          </button>
        </div>
      </div>

      <div className="row g-2 mb-3">
        {ESTADOS.map((estado) => (
          <div className="col-6 col-md-3" key={estado}>
            <div className="border rounded p-2 bg-white">
              <div className="text-muted small">{estado.toUpperCase()}</div>
              <strong>{conteos[estado] || 0}</strong>
            </div>
            <div className="alert alert-info py-2">
              Los cambios de estado de esta asignación no anulan facturas ni modifican el saldo del contrato. Para pagos contabilizados, use Caja.
            </div>
          </div>
        ))}
      </div>

      <div className="d-flex justify-content-end mb-2">
        <select
          className="form-select form-select-sm"
          value={filtroEstado}
          onChange={(event) => {
            setFiltroEstado(event.target.value);
            setCurrentPage(1);
          }}
          style={{ maxWidth: '220px' }}
          aria-label="Filtrar por estado"
        >
          <option value="todos">Todos los estados</option>
          {ESTADOS.map((estado) => <option key={estado} value={estado}>{estado.toUpperCase()}</option>)}
        </select>
      </div>

      {errorCarga && <div className="alert alert-danger" role="alert">{errorCarga}</div>}

      <div className="table-responsive">
        <table className="table table-bordered table-striped shadow-sm align-middle" style={{ minWidth: '1250px' }}>
          <thead className="table-primary">
            <tr>
              <th>ID</th>
              <th>CONTRATO / CLIENTE</th>
              <th>ASIGNADO A</th>
              <th>MONTO</th>
              <th>MES A APLICAR</th>
              <th>DESCRIPCIÓN / OBSERVACIONES</th>
              <th>ESTADO</th>
              <th>FECHA DE COBRO</th>
              <th>ACCIONES</th>
            </tr>
          </thead>
          <tbody>
            {cargando ? (
              <tr><td colSpan="9" className="text-center py-4">Cargando cobros asignados...</td></tr>
            ) : paginatedItems.length ? paginatedItems.map((cobro) => {
              const estado = String(cobro.estado || 'activo').toLowerCase();
              const colorEstado = {
                activo: 'primary',
                pagado: 'success',
                anulado: 'secondary',
                exonerado: 'info'
              }[estado] || 'secondary';
              const tieneReciboCaja = Number(cobro.id_pago || 0) > 0;
              return (
                <tr key={cobro.id_cobro_asignado}>
                  <th>#{cobro.id_cobro_asignado}</th>
                  <td>
                    <strong>{cobro.nombre_residente || 'Cliente no disponible'}</strong>
                    <small className="d-block text-muted">
                      {cobro.codigo_contrato || `Contrato #${cobro.id_contrato}`}
                    </small>
                  </td>
                  <td>
                    {cobro.nombre_usuario_asignado || `Usuario #${cobro.id_usuario_asignado}`}
                    <small className="d-block text-muted">{cobro.nombre_rol || 'Sin rol'}</small>
                  </td>
                  <td className="fw-bold">{formatoMonto(cobro.monto)}</td>
                  <td>{cobro.fecha_aplicacion ? String(cobro.fecha_aplicacion).slice(0, 7) : '—'}</td>
                  <td>
                    <strong>{cobro.descripcion}</strong>
                    {cobro.observaciones && <small className="d-block text-muted">{cobro.observaciones}</small>}
                  </td>
                  <td><span className={`badge bg-${colorEstado}`}>{estado.toUpperCase()}</span></td>
                  <td>
                    {formatoFecha(cobro.fecha_cobrado)}
                    {tieneReciboCaja && <small className="d-block text-muted">Recibo #{cobro.id_pago}</small>}
                    {cobro.confirmado_en === 'manual' && <small className="d-block text-muted">Confirmado manualmente</small>}
                  </td>
                  <td>
                    <select
                      className="form-select form-select-sm"
                      defaultValue=""
                      aria-label={`Acciones para cobro asignado ${cobro.id_cobro_asignado}`}
                      onChange={(event) => ejecutarAccion(cobro, event)}
                      style={{ minWidth: '185px' }}
                    >
                      <option value="" disabled>Seleccionar acción...</option>
                      {estado === 'activo' && (
                        <>
                          <option value="editar">Editar</option>
                          <option value="caja">Cobrar en Caja</option>
                          <option value="pagado">Confirmar manual (sin recibo)</option>
                          <option value="anulado">Anular cobro</option>
                          <option value="exonerado">Exonerar</option>
                        </>
                      )}
                      {(estado === 'anulado' || estado === 'exonerado') && <option value="reactivar">Reactivar</option>}
                      {estado === 'pagado' && tieneReciboCaja && <option value="caja" disabled>Pagado en Caja</option>}
                      {estado === 'pagado' && !tieneReciboCaja && <option value="reactivar">Reactivar pago manual</option>}
                    </select>
                  </td>
                </tr>
              );
            }) : (
              <tr>
                <td colSpan="9" className="text-center text-muted py-4">
                  No hay cobros que coincidan con la búsqueda.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <PaginationControls
        currentPage={currentPage}
        totalPages={totalPages}
        onPageChange={setCurrentPage}
        startIndex={startIndex}
        endIndex={endIndex}
        itemsCount={cobrosFiltrados.length}
      />

      {showModal && (
        <div className="modal show d-block" role="dialog" aria-modal="true" style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}>
          <div className="modal-dialog modal-lg modal-dialog-centered">
            <form className="modal-content" onSubmit={guardarCobro}>
              <div className="modal-header bg-primary text-white">
                <h5 className="modal-title">{cobroEditando ? 'Editar cobro asignado' : 'Asignar nuevo cobro'}</h5>
                <button type="button" className="btn-close btn-close-white" aria-label="Cerrar" onClick={() => setShowModal(false)} />
              </div>
              <div className="modal-body">
                <div className="mb-3">
                  <label htmlFor="contrato-cobro-asignado" className="form-label fw-bold">Cliente / contrato</label>
                  <input
                    id="contrato-cobro-asignado"
                    className="form-control"
                    value={contratoBusqueda}
                    onChange={(event) => {
                      setContratoBusqueda(event.target.value);
                      setContratoSeleccionado(null);
                    }}
                    placeholder="Escriba nombre, DPI, ID o código de contrato"
                    autoComplete="off"
                    disabled={Boolean(cobroEditando)}
                  />
                  {buscandoContrato && <small className="text-muted">Buscando contratos...</small>}
                  {contratosEncontrados.length > 0 && (
                    <div className="list-group mt-1" style={{ maxHeight: '190px', overflowY: 'auto' }}>
                      {contratosEncontrados.map((contrato) => (
                        <button
                          type="button"
                          className="list-group-item list-group-item-action"
                          key={contrato.id_contrato}
                          onClick={() => seleccionarContrato(contrato)}
                        >
                          <strong>{contrato.nombre_residente}</strong>
                          <small className="d-block text-muted">
                            {contrato.codigo_contrato || `Contrato #${contrato.id_contrato}`}
                          </small>
                        </button>
                      ))}
                    </div>
                  )}
                  {contratoSeleccionado && (
                    <div className="alert alert-success py-2 mt-2 mb-0">
                      {contratoSeleccionado.nombre_residente || 'Cliente'} · {contratoSeleccionado.codigo_contrato || `Contrato #${contratoSeleccionado.id_contrato}`}
                    </div>
                  )}
                </div>

                <div className="row g-3">
                  <div className="col-md-6">
                    <label htmlFor="usuario-cobro-asignado" className="form-label fw-bold">Usuario / rol encargado de cobrar</label>
                    <select
                      id="usuario-cobro-asignado"
                      className="form-select"
                      value={formulario.id_usuario_asignado}
                      onChange={(event) => actualizarFormulario('id_usuario_asignado', event.target.value)}
                      required
                    >
                      <option value="">Seleccione usuario...</option>
                      {usuarios.map((usuario) => (
                        <option key={usuario.id_usuario} value={usuario.id_usuario}>
                          #{usuario.id_usuario} · {usuario.nombre || usuario.nombre_usuario || usuario.usuario || 'Usuario'}
                          {' · '}{usuario.nombre_rol || 'Sin rol'}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="col-md-6">
                    <label htmlFor="monto-cobro-asignado" className="form-label fw-bold">Monto a cobrar (Q)</label>
                    <input
                      id="monto-cobro-asignado"
                      type="number"
                      className="form-control"
                      min="0.01"
                      step="0.01"
                      value={formulario.monto}
                      onChange={(event) => actualizarFormulario('monto', event.target.value)}
                      required
                    />
                  </div>
                  <div className="col-md-6">
                    <label htmlFor="mes-cobro-asignado" className="form-label fw-bold">Mes a aplicar</label>
                    <input
                      id="mes-cobro-asignado"
                      type="month"
                      className="form-control"
                      value={formulario.fecha_aplicacion}
                      onChange={(event) => actualizarFormulario('fecha_aplicacion', event.target.value)}
                      required
                    />
                  </div>
                  <div className="col-md-6">
                    <label htmlFor="descripcion-cobro-asignado" className="form-label fw-bold">Descripción del cobro</label>
                    <input
                      id="descripcion-cobro-asignado"
                      className="form-control"
                      maxLength="255"
                      value={formulario.descripcion}
                      onChange={(event) => actualizarFormulario('descripcion', event.target.value)}
                      required
                    />
                  </div>
                  <div className="col-12">
                    <label htmlFor="observaciones-cobro-asignado" className="form-label fw-bold">Observaciones</label>
                    <textarea
                      id="observaciones-cobro-asignado"
                      className="form-control"
                      rows="3"
                      value={formulario.observaciones}
                      onChange={(event) => actualizarFormulario('observaciones', event.target.value)}
                    />
                  </div>
                </div>
                {!cobroEditando && <small className="text-muted d-block mt-3">El estado inicial será ACTIVO. La fecha de cobro se registrará al confirmar el pago.</small>}
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowModal(false)} disabled={guardando}>
                  Cancelar
                </button>
                <button type="submit" className="btn btn-primary" disabled={guardando}>
                  {guardando ? 'Guardando...' : 'Guardar cobro'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default CobrosAsignados;
