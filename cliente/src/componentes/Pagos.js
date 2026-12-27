import { useState, useEffect } from 'react';
import Axios from "axios";
import 'bootstrap/dist/css/bootstrap.min.css';
import Swal from 'sweetalert2';
import { API_BASE_URL } from '../config';
import { getPaginatedData, PaginationControls } from '../utils/paginationUtils';

function Pagos() {
  const [id_pago, setId_pago] = useState("");
  const [id_contrato, setId_contrato] = useState("");
  const [id_usuario, setId_usuario] = useState("");
  const [busquedaContrato, setBusquedaContrato] = useState("");
  const [resultadosContratos, setResultadosContratos] = useState([]);
  const [buscandoContrato, setBuscandoContrato] = useState(false);
  const [monto_total_pagado, setMonto_total_pagado] = useState("");
  const [forma_pago, setForma_pago] = useState("");
  const [no_referencia, setNo_referencia] = useState("");
  
  const [pagosList, setPagos] = useState([]);
  const [usuariosList, setUsuarios] = useState([]);
  const [busqueda, setBusqueda] = useState("");

  const [showRegModal, setShowRegModal] = useState(false);  
  const [showEditModal, setShowEditModal] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 10; 

  const API_URL = `${API_BASE_URL}/api/pagos`;

  const cargarDatosRelacionales = () => {
    Axios.get(`${API_BASE_URL}/api/usuarios`)
      .then((res) => setUsuarios(res.data))
      .catch((err) => console.error("Error al cargar usuarios", err));
  };

  const getPagos = () => {
    Axios.get(API_URL)
      .then((response) => { setPagos(response.data); })
      .catch((error) => { console.error("Error al obtener pagos", error); });
  };

  useEffect(() => { 
    getPagos(); 
    cargarDatosRelacionales();
  }, []);

  useEffect(() => {
    const criterio = busquedaContrato.trim();
    if ((!showRegModal && !showEditModal) || id_contrato || !criterio) {
      setResultadosContratos([]);
      setBuscandoContrato(false);
      return undefined;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      setBuscandoContrato(true);
      Axios.get(`${API_BASE_URL}/api/contratos_residentes/buscar-para-pago`, {
        params: { criterio },
        signal: controller.signal
      })
        .then((res) => setResultadosContratos(Array.isArray(res.data) ? res.data : []))
        .catch((error) => {
          if (error.code !== 'ERR_CANCELED') {
            console.error('Error al buscar contratos para pago:', error);
            setResultadosContratos([]);
          }
        })
        .finally(() => setBuscandoContrato(false));
    }, 250);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [busquedaContrato, id_contrato, showRegModal, showEditModal]);

  const addPago = () => {
    if (!id_contrato || !id_usuario || !monto_total_pagado.trim() || !forma_pago.trim()) {
      Swal.fire({
        position: "top-end",
        icon: "warning",
        title: 'CAMPOS INCOMPLETOS',
        showConfirmButton: false,
        timer: 3000
      });
      return; 
    }

    Axios.post(`${API_URL}/crear`, { id_contrato, id_usuario, monto_total_pagado, forma_pago, no_referencia })
    .then(() => {
      getPagos();
      limpiarCampos();
      setShowRegModal(false);
      Swal.fire({
        position: "top-end",
        icon: "success",
        title: `Pago registrado con éxito`,
        showConfirmButton: false,
        timer: 3000
      });
    })
    .catch((error) => {
      Swal.fire({
        title: "<strong>Error al registrar</strong>",
        text: error.response?.data?.message || 'Hubo un error en el servidor',
        icon: 'error',
        timer: 3500,
        showConfirmButton: false
      });
    });
  };

  const actualizarPago = () => {
    if (!id_contrato || !id_usuario || !monto_total_pagado.trim() || !forma_pago.trim()) {
      Swal.fire({ icon: 'warning', title: 'Campos incompletos' });
      return;
    }

    Axios.put(`${API_URL}/actualizar`, { id_pago, id_contrato, id_usuario, monto_total_pagado, forma_pago, no_referencia })
    .then(() => {
      getPagos();
      limpiarCampos();
      setShowEditModal(false);
      Swal.fire({
        html: '<strong>¡Éxito!</strong><p>Pago maestro modificado correctamente</p>',
        icon: 'success',
        timer: 3000,
        showConfirmButton: false
      });
    })
    .catch((error) => {
      console.error(error);
      Swal.fire({ icon: 'error', title: 'Error al actualizar el pago' });
    });
  };

  const deletePago = (val) => {
    Swal.fire({
      title: "Confirmar eliminación",
      html: `<i>¿Desea eliminar el pago maestro con ID <strong>#${val.id_pago}</strong>?</i>`,
      icon: "warning",
      showCancelButton: true,
      confirmButtonColor: "#3085d6",
      cancelButtonColor: "#d33",
      confirmButtonText: "Sí, eliminar",
      cancelButtonText: "Cancelar"
    }).then((result) => {
      if (result.isConfirmed) {
        Axios.delete(`${API_URL}/delete/${val.id_pago}`)
        .then(() => {
          getPagos();
          Swal.fire('¡Eliminado!', 'El registro de pago fue removido.', 'success');
        })
        .catch((error) => {
          Swal.fire({
            title: "Operación Bloqueada",
            text: error.response?.data?.message || 'No se puede borrar porque contiene desgloses activos.',
            icon: 'warning'
          });
        });
      }
    });
  };

  const abrirEditarModal = (val) => {
    setId_pago(val.id_pago);
    setId_contrato(val.id_contrato);
    setBusquedaContrato(`${val.codigo_contrato || `Contrato #${val.id_contrato}`} — ${val.nombre_residente || 'Cliente no disponible'}`);
    setId_usuario(val.id_usuario);
    setMonto_total_pagado(String(val.monto_total_pagado));
    setForma_pago(val.forma_pago);
    setNo_referencia(val.no_referencia || ""); 
    setShowEditModal(true);
  };

  const limpiarCampos = () => {
    setId_pago("");
    setId_contrato("");
    setId_usuario("");
    setBusquedaContrato("");
    setResultadosContratos([]);
    setMonto_total_pagado("");
    setForma_pago("");
    setNo_referencia("");
  };

  const pagosFiltrados = pagosList.filter((item) => {
    const criterio = busqueda.toLowerCase();
    return [
      item.id_pago,
      item.id_contrato,
      item.codigo_contrato,
      item.nombre_residente,
      item.nombre_usuario,
      item.nombre_rol,
      item.forma_pago,
      item.no_referencia
    ].some((valor) => String(valor || '').toLowerCase().includes(criterio));
  });

  // Paginación
  const { paginatedItems: pagosPaginados, totalPages, startIndex, endIndex } = getPaginatedData(pagosFiltrados, currentPage, itemsPerPage);

  const handleBusquedaChange = (e) => {
    setBusqueda(e.target.value);
    setCurrentPage(1);
  };

  const seleccionarContrato = (contrato) => {
    setId_contrato(String(contrato.id_contrato));
    setBusquedaContrato(`${contrato.codigo_contrato || `Contrato #${contrato.id_contrato}`} — ${contrato.nombre_residente || 'Cliente no disponible'}`);
    setResultadosContratos([]);
  };

  const renderSelectorContrato = () => (
    <div className="mb-3">
      <label className="form-label fw-bold">Cliente / Contrato:</label>
      <div className="position-relative">
        <input
          type="search"
          className="form-control"
          value={busquedaContrato}
          autoComplete="off"
          placeholder="Escriba cliente, DPI, ID o código de contrato"
          onChange={(event) => {
            setId_contrato("");
            setBusquedaContrato(event.target.value);
          }}
        />
        {buscandoContrato && <small className="text-muted">Buscando contratos...</small>}
        {!id_contrato && resultadosContratos.length > 0 && (
          <div className="list-group position-absolute w-100 shadow" style={{ zIndex: 1060, maxHeight: '240px', overflowY: 'auto' }}>
            {resultadosContratos.map((contrato) => (
              <button
                type="button"
                key={contrato.id_contrato}
                className="list-group-item list-group-item-action"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => seleccionarContrato(contrato)}
              >
                <strong>{contrato.nombre_residente || 'Cliente no disponible'}</strong>
                <small className="d-block text-muted">
                  ID cliente #{contrato.id_residente} · {contrato.codigo_contrato || `Contrato #${contrato.id_contrato}`} · ID contrato #{contrato.id_contrato}
                </small>
              </button>
            ))}
          </div>
        )}
      </div>
      {id_contrato && <small className="form-text text-success">Contrato #{id_contrato} seleccionado.</small>}
    </div>
  );

  return (
    <div className='container mt-4'>
      <div className="module-header">
      <div className="row align-items-center bg-light p-3 rounded shadow-sm">
        <div className="col-md-4">
          <h3 className="m-0 text-dark fw-bold">GESTIÓN DE PAGOS</h3>
        </div>
        <div className="col-md-5">
          <div className="input-group">
            <span className="input-group-text bg-info text-dark">🔍</span>
            <input 
              type="text" 
              className="form-control" 
              placeholder="Buscar por ID, cliente, contrato o forma de pago..."
              value={busqueda}
              onChange={handleBusquedaChange}
            />
          </div>
        </div>
        <div className="col-md-3 text-end">
          <button className="btn btn-info fw-bold w-100 text-dark" onClick={() => { limpiarCampos(); setShowRegModal(true); }}>
            ➕ REGISTRAR PAGO
          </button>
        </div>
      </div>
      </div>
      
      <div className="table-responsive">
        <table className="table table-striped table-bordered align-middle shadow-sm">
          <thead className="table-dark">
            <tr>
              <th>ID PAGO</th>
              <th>CONTRATO</th>
              <th>CLIENTE</th>
              <th>RECEPTOR (USUARIO / ROL)</th>
              <th>FORMA PAGO</th>
              <th>NO. REFERENCIA</th>
              <th>TOTAL PAGADO</th>
              <th>FECHA HORA</th>
              <th>OPCIONES</th>
            </tr>
          </thead>
          <tbody>
            {pagosPaginados.length > 0 ? (
              pagosPaginados.map((val) => (
                <tr key={val.id_pago}>
                  <th>#{val.id_pago}</th>
                  <td>{val.codigo_contrato || `Contrato #${val.id_contrato}`}</td>
                  <td>{val.nombre_residente || 'Cliente no disponible'}</td>
                  <td>
                    {val.nombre_usuario || `Usuario #${val.id_usuario}`}
                    {val.nombre_rol && <small className="d-block text-muted">{val.nombre_rol}</small>}
                  </td>
                  <td><span className="badge bg-secondary">{String(val.forma_pago || '').toUpperCase()}</span></td>
                  <td>{val.no_referencia || <span className="text-muted">N/A</span>}</td>
                  <td className="fw-bold text-success">Q {parseFloat(val.monto_total_pagado).toFixed(2)}</td>
                  <td>{val.fecha_pago ? new Date(val.fecha_pago).toLocaleString() : '—'}</td>
                  <td>
                    <div className="btn-group">
                      <button onClick={() => abrirEditarModal(val)} className="btn btn-warning btn-sm m-1 fw-bold text-dark">EDITAR</button>
                      <button onClick={() => deletePago(val)} className="btn btn-danger btn-sm m-1 fw-bold">ELIMINAR</button>
                    </div>
                  </td>
                </tr>
              ))
            ) : (
              <tr><td colSpan="9" className="text-center text-muted py-3">No se encontraron pagos registrados.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {/* PAGINACIÓN */}
      <PaginationControls
        currentPage={currentPage}
        totalPages={totalPages}
        onPageChange={setCurrentPage}
        startIndex={startIndex}
        endIndex={endIndex}
        itemsCount={pagosFiltrados.length}
      />

      {/* MODAL REGISTRO */}
      {showRegModal && (
        <div className="modal show d-block" tabIndex="-1" style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}>
          <div className="modal-dialog">
            <div className="modal-content shadow-lg">
              <div className="modal-header bg-info text-dark">
                <h5 className="modal-title fw-bold">Ingresar Nuevo Pago</h5>
                <button type="button" className="btn-close" onClick={() => { setShowRegModal(false); limpiarCampos(); }}></button>
              </div>
              <div className="modal-body">
                {renderSelectorContrato()}
                <div className="mb-3">
                  <label className="form-label fw-bold">Usuario / Rol Receptor del Cobro:</label>
                  <select value={id_usuario} onChange={(e) => setId_usuario(e.target.value)} className="form-select">
                    <option value="">-- Seleccione Usuario --</option>
                    {usuariosList.map(u => (
                      <option key={u.id_usuario} value={u.id_usuario}>
                        #{u.id_usuario} · {u.nombre || u.nombre_usuario || u.usuario} · {u.nombre_rol || 'Sin rol'}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="mb-3">
                  <label className="form-label fw-bold">Monto Total Recibido (Q):</label>
                  <input type="number" step="0.01" value={monto_total_pagado} onChange={(e) => setMonto_total_pagado(e.target.value)} className="form-control" placeholder="0.00" />
                </div>
                <div className="mb-3">
                  <label className="form-label fw-bold">Forma de Pago:</label>
                  <select value={forma_pago} onChange={(e) => setForma_pago(e.target.value)} className="form-select">
                    <option value="">-- Seleccione Método --</option>
                    <option value="efectivo">Efectivo</option>
                    <option value="deposito">Depósito Bancario</option>
                    <option value="transferencia">Transferencia Electrónica</option>
                    <option value="cheque">Cheque</option>
                  </select>
                </div>
                <div className="mb-3">
                  <label className="form-label fw-bold">No. de Referencia / Boleta (Opcional):</label>
                  <input type="text" value={no_referencia} onChange={(e) => setNo_referencia(e.target.value)} className="form-control" placeholder="Ej: DEP-84920" />
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => { setShowRegModal(false); limpiarCampos(); }}>Cancelar</button>
                <button type="button" className="btn btn-info fw-bold text-dark" onClick={addPago}>Guardar Recibo</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL EDICIÓN */}
      {showEditModal && (
        <div className="modal show d-block" tabIndex="-1" style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}>
          <div className="modal-dialog">
            <div className="modal-content shadow-lg">
              <div className="modal-header bg-warning text-dark">
                <h5 className="modal-title fw-bold">Modificar Comprobante #{id_pago}</h5>
                <button type="button" className="btn-close" onClick={() => { setShowEditModal(false); limpiarCampos(); }}></button>
              </div>
              <div className="modal-body">
                {renderSelectorContrato()}
                <div className="mb-3">
                  <label className="form-label fw-bold">Usuario / Rol Receptor:</label>
                  <select value={id_usuario} onChange={(e) => setId_usuario(e.target.value)} className="form-select">
                    {usuariosList.map(u => (
                      <option key={u.id_usuario} value={u.id_usuario}>
                        #{u.id_usuario} · {u.nombre || u.nombre_usuario || u.usuario} · {u.nombre_rol || 'Sin rol'}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="mb-3">
                  <label className="form-label fw-bold">Monto Total Recibido (Q):</label>
                  <input type="number" step="0.01" value={monto_total_pagado} onChange={(e) => setMonto_total_pagado(e.target.value)} className="form-control" />
                </div>
                <div className="mb-3">
                  <label className="form-label fw-bold">Forma de Pago:</label>
                  <select value={forma_pago} onChange={(e) => setForma_pago(e.target.value)} className="form-select">
                    <option value="efectivo">Efectivo</option>
                    <option value="deposito">Depósito Bancario</option>
                    <option value="transferencia">Transferencia Electrónica</option>
                    <option value="cheque">Cheque</option>
                  </select>
                </div>
                <div className="mb-3">
                  <label className="form-label fw-bold">No. de Referencia:</label>
                  <input type="text" value={no_referencia} onChange={(e) => setNo_referencia(e.target.value)} className="form-control" />
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => { setShowEditModal(false); limpiarCampos(); }}>Cancelar</button>
                <button type="button" className="btn btn-warning fw-bold text-dark" onClick={actualizarPago}>Guardar Cambios</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default Pagos;